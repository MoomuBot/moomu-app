//! Test-mode marketplace orders. No channel, tip credentials, or tip events
//! participate. Only a signed Connect event can turn an order into a purchase.
use crate::{auth, util::random_hex};
use moomu_core::tips::{verify_stripe, Form, STRIPE_VERSION};
use serde_json::{json, Value};
use worker::*;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS market_orders (
    id TEXT PRIMARY KEY,
    buyer TEXT,
    seller TEXT,
    account TEXT NOT NULL,
    item TEXT NOT NULL,
    revision INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    price INTEGER NOT NULL,
    fee INTEGER NOT NULL,
    created INTEGER NOT NULL,
    session TEXT UNIQUE,
    intent TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending'
);
CREATE UNIQUE INDEX IF NOT EXISTS market_once ON market_orders(buyer,item)
    WHERE status IN ('pending','paid','disputed');
CREATE INDEX IF NOT EXISTS market_sales ON market_orders(seller,created);
CREATE INDEX IF NOT EXISTS market_purchases ON market_orders(buyer,status);
CREATE INDEX IF NOT EXISTS market_pending ON market_orders(account) WHERE status='pending';
CREATE TABLE IF NOT EXISTS market_reversals (
    account TEXT NOT NULL,
    intent TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY(account,intent)
)";

pub(crate) fn forget(sql: &SqlStorage, actor: &str) -> Result<()> {
    // An account closing must not erase another buyer's licensed copy.
    sql.exec(
        "UPDATE market_orders SET buyer=NULL WHERE buyer=?",
        vec![actor.into()],
    )?;
    sql.exec(
        "UPDATE market_orders SET seller=NULL WHERE seller=?",
        vec![actor.into()],
    )?;
    sql.exec(
        "DELETE FROM market_orders WHERE buyer IS NULL AND seller IS NULL",
        None,
    )?;
    Ok(())
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}

fn test_key(env: &Env) -> Option<String> {
    let key = env.secret("MOOMU_MARKET_STRIPE_KEY").ok()?.to_string();
    (key.starts_with("sk_test_") && key.len() > 8).then_some(key)
}

fn signing_key(env: &Env) -> Option<String> {
    let key = env.secret("MOOMU_MARKET_WEBHOOK_SECRET").ok()?.to_string();
    (!key.trim().is_empty()).then_some(key)
}

fn merchant(env: &Env, seller: &str) -> Option<String> {
    let map = env.secret("MOOMU_MARKET_TEST_ACCOUNTS").ok()?.to_string();
    let accounts: Value = serde_json::from_str(&map).ok()?;
    let id = accounts[seller].as_str()?;
    let suffix = id.strip_prefix("acct_")?;
    (!suffix.is_empty() && suffix.bytes().all(|c| c.is_ascii_alphanumeric())).then(|| id.into())
}

pub(crate) fn enabled(env: &Env, seller_id: &str) -> bool {
    test_key(env).is_some() && signing_key(env).is_some() && merchant(env, seller_id).is_some()
}

fn stripe_headers(key: &str, account: &str) -> Result<Headers> {
    let headers = Headers::new();
    headers.set("Authorization", &format!("Bearer {key}"))?;
    headers.set("Stripe-Account", account)?;
    headers.set("Stripe-Version", STRIPE_VERSION)?;
    Ok(headers)
}

#[derive(serde::Deserialize)]
struct Order {
    id: String,
    expires: i64,
    session: Option<String>,
    price: i64,
}

fn confirmed_expired(order: &Order, session: &Value) -> bool {
    session["status"] == "expired"
        && session["payment_status"] == "unpaid"
        && session["livemode"] == false
        && session["object"] == "checkout.session"
        && session["mode"] == "payment"
        && session["currency"] == "usd"
        && session["amount_total"] == order.price
        && session["client_reference_id"] == order.id
        && session["metadata"]["market_order"] == order.id
        && order
            .session
            .as_deref()
            .is_some_and(|id| session["id"] == id)
}

async fn check_expiration(key: &str, account: &str, order: &Order) -> Result<bool> {
    let Some(id) = order.session.as_deref() else {
        return Ok(false);
    };
    if !id.starts_with("cs_test_") || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
        return Ok(false);
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Get)
        .with_redirect(RequestRedirect::Manual)
        .with_headers(stripe_headers(key, account)?);
    let req = Request::new_with_init(
        &format!("https://api.stripe.com/v1/checkout/sessions/{id}"),
        &init,
    )?;
    let mut reply = Fetch::Request(req).send().await?;
    Ok(reply.status_code() == 200 && confirmed_expired(order, &reply.json().await?))
}

pub(crate) async fn handle(mut req: Request, env: &Env, op: &str, actor: &str) -> Result<Response> {
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let size = req
        .headers()
        .get("Content-Length")?
        .and_then(|s| s.parse::<usize>().ok());
    if op == "webhook" {
        let Some(secret) = signing_key(env) else {
            return Response::error("Marketplace webhooks are disabled", 503);
        };
        let sig = req.headers().get("Stripe-Signature")?.unwrap_or_default();
        if sig.is_empty() {
            return Response::error("Missing Stripe signature", 400);
        }
        if size.is_some_and(|n| n > 512 * 1024) {
            return Response::error("Event too large", 413);
        }
        let body = req.bytes().await?;
        let now = Date::now().as_millis() as i64 / 1000;
        return match verified_event(&secret, &sig, &body, now) {
            Err(()) => Response::error("Invalid Stripe event", 400),
            Ok(None) => Response::ok("ignored"),
            Ok(Some(event)) => auth::post(&dir, "/market/billing/event", &event).await,
        };
    }
    if actor.is_empty() {
        return Response::error("Sign in first", 401);
    }
    match op {
        "purchases" | "sales" => {
            auth::post(
                &dir,
                &format!("/market/billing/{op}"),
                &json!({"actor":actor}),
            )
            .await
        }
        "checkout" if matches!(size, Some(1..=1024)) => checkout(req, env, &dir, actor).await,
        "checkout" => Response::error("Send the listing ID and revision only", 413),
        _ => Response::error("Not found", 404),
    }
}

async fn checkout(mut req: Request, env: &Env, dir: &Stub, actor: &str) -> Result<Response> {
    let input = serde_json::from_slice::<Value>(&req.bytes().await?).unwrap_or_default();
    let id = s(&input, "id");
    if id.len() != 25
        || !id.starts_with('m')
        || !id[1..].bytes().all(|c| c.is_ascii_hexdigit())
        || input["revision"].as_i64().is_none()
    {
        return Response::error("Choose a listing and revision", 400);
    }
    let mut res = auth::post(dir, "/market/offer", &json!({"id":id})).await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    let offer: Value = res.json().await?;
    let listing = &offer["listing"];
    let seller = s(&offer, "owner");
    if seller.is_empty() || seller == actor {
        return Response::error("You can’t buy your own design", 403);
    }
    let price = listing["product"]["priceCents"].as_i64().unwrap_or(0);
    if listing["id"] != id
        || listing["revision"] != input["revision"]
        || listing["status"] != "live"
        || listing["published"] != true
        || !(500..=15000).contains(&price)
    {
        return Response::error("This offer changed. Open the listing again.", 409);
    }
    let (Some(key), Some(account), Some(_)) = (
        test_key(env),
        merchant(env, s(listing, "sellerId")),
        signing_key(env),
    ) else {
        return Response::error("Test checkout is unavailable for this seller", 503);
    };
    let fee = (price + 5) / 10;
    let reservation = json!({
        "buyer":actor, "seller":seller, "account":account,
        "id":id, "revision":listing["revision"], "price":price, "fee":fee
    });
    let mut res = auth::post(dir, "/market/billing/reserve", &reservation).await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    let mut order: Order = res.json().await?;
    // A missed expiration webhook must not lock the item forever. The clock
    // can trigger an authenticated check, never release an attached session.
    if order.expires <= Date::now().as_millis() as i64 / 1000 {
        if !check_expiration(&key, &account, &order)
            .await
            .unwrap_or(false)
        {
            return Response::error("Could not confirm the earlier checkout expired. Check your purchases before retrying.", 409);
        }
        let expiry = json!({"id":order.id,"account":account,"session":order.session,
            "price":order.price,"expired":true});
        let released = auth::post(dir, "/market/billing/event", &expiry).await?;
        if released.status_code() != 200 {
            return Ok(released);
        }
        let mut retry = auth::post(dir, "/market/billing/reserve", &reservation).await?;
        if retry.status_code() != 200 {
            return Ok(retry);
        }
        order = retry.json().await?;
    }
    if order.price != price || order.expires <= Date::now().as_millis() as i64 / 1000 {
        return Response::error("Check your purchases before trying again.", 409);
    }
    let oid = order.id.as_str();
    let origin = crate::site::public(env).unwrap_or(auth::origin(&req)?);
    let form = Form::new()
        .add("mode", "payment")
        .add("payment_method_types[]", "card")
        .add("adaptive_pricing[enabled]", "false")
        .add("expires_at", order.expires)
        .add("client_reference_id", oid)
        .add("metadata[market_order]", oid)
        .add("payment_intent_data[metadata][market_order]", oid)
        .add("payment_intent_data[application_fee_amount]", fee)
        .add("line_items[0][price_data][currency]", "usd")
        .add("line_items[0][price_data][unit_amount]", price)
        .add(
            "line_items[0][price_data][product_data][name]",
            s(&listing["product"], "title"),
        )
        .add("line_items[0][quantity]", 1)
        .add(
            "success_url",
            format!("{origin}/app/marketplace?type=purchases&checkout=return"),
        )
        .add("cancel_url", format!("{origin}/app/marketplace?item={id}"));
    let headers = stripe_headers(&key, &account)?;
    headers.set("Idempotency-Key", &format!("market-{oid}"))?;
    headers.set("Content-Type", "application/x-www-form-urlencoded")?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        // Workers supports manual redirects. Never forward the test account
        // credentials. Only a 200 from the original endpoint is accepted.
        .with_redirect(RequestRedirect::Manual)
        .with_headers(headers)
        .with_body(Some(form.encode().into()));
    let request = Request::new_with_init("https://api.stripe.com/v1/checkout/sessions", &init)?;
    let mut reply = Fetch::Request(request).send().await?;
    let session = reply.json::<Value>().await.unwrap_or_default();
    let url = s(&session, "url");
    if reply.status_code() != 200
        || session["livemode"] != false
        || !s(&session, "id").starts_with("cs_test_")
        || session["client_reference_id"] != oid
        || session["currency"] != "usd"
        || session["amount_total"] != price
        || !url.starts_with("https://checkout.stripe.com/")
    {
        return Response::error("Stripe couldn’t start test checkout", 502);
    }
    let attached = auth::post(
        dir,
        "/market/billing/attach",
        &json!({"id":oid,"session":session["id"]}),
    )
    .await?;
    if attached.status_code() != 200 {
        return Ok(attached);
    }
    Response::from_json(&json!({"url":url}))
}

// Keep payment details out of the directory. All event fields are taken
// from the original signed payload, never the redirect or a client's query.
fn verified_event(
    secret: &str,
    signature: &str,
    body: &[u8],
    now: i64,
) -> std::result::Result<Option<Value>, ()> {
    verify_stripe(secret, signature, body, now).map_err(|_| ())?;
    let event: Value = serde_json::from_slice(body).map_err(|_| ())?;
    Ok(event_data(&event))
}

fn event_data(event: &Value) -> Option<Value> {
    let obj = &event["data"]["object"];
    let account = s(event, "account");
    if event["livemode"] != false || obj["livemode"] != false || !account.starts_with("acct_") {
        return None;
    }
    let kind = s(event, "type");
    let intent = s(obj, "payment_intent");
    let expired = kind == "checkout.session.expired";
    if !expired && !intent.starts_with("pi_") {
        return None;
    }
    match kind {
        "checkout.session.completed"
        | "checkout.session.async_payment_succeeded"
        | "checkout.session.expired" => {
            let order = s(obj, "client_reference_id");
            let session = s(obj, "id");
            let price = obj["amount_total"].as_i64()?;
            if obj["object"] != "checkout.session"
                || obj["mode"] != "payment"
                || obj["currency"] != "usd"
                || !session.starts_with("cs_test_")
                || !(500..=15000).contains(&price)
                || order.is_empty()
                || obj["metadata"]["market_order"] != order
                || (expired && (obj["status"] != "expired" || obj["payment_status"] != "unpaid"))
                || (!expired && (obj["payment_status"] != "paid" || obj["status"] != "complete"))
            {
                return None;
            }
            Some(
                json!({"id":order,"account":account,"session":session,"price":price,"intent":intent,"expired":expired}),
            )
        }
        "charge.refunded" if obj["object"] == "charge" && obj["refunded"] == true => {
            Some(json!({"account":account,"intent":intent,"reversal":"refunded"}))
        }
        "charge.dispute.created" if obj["object"] == "dispute" => {
            Some(json!({"account":account,"intent":intent,"reversal":"disputed"}))
        }
        _ => None,
    }
}

/// Private DirectoryDo operations. All read/modify/write steps below are
/// synchronous after the request body, with no external calls in between.
pub(crate) async fn directory(sql: &SqlStorage, op: &str, mut req: Request) -> Result<Response> {
    let b: Value = serde_json::from_slice(&req.bytes().await?)?;
    let actor = s(&b, "actor");
    let id = s(&b, "id");
    let account = s(&b, "account");
    let session = s(&b, "session");
    let intent = s(&b, "intent");
    match op {
        "reserve" => {
            let now = Date::now().as_millis() as i64;
            let rev = b["revision"].as_i64().unwrap_or_default();
            let buyer = s(&b, "buyer");
            let seller = s(&b, "seller");
            // An interrupted request can retry with the same Stripe key.
            // A returned link is always bound to a stored session. Only
            // abandon unattached attempts after that session's lifetime.
            sql.exec(
                "DELETE FROM market_orders WHERE buyer=? AND item=?
                 AND session IS NULL AND created<?",
                vec![buyer.into(), id.into(), (now - 3_600_000).into()],
            )?;
            // Recheck publication in the same turn that reserves this order.
            // Unapproved edits have their own revision and must never ship.
            sql.exec(
                "INSERT OR IGNORE INTO market_orders
                (id,buyer,seller,account,item,revision,snapshot,price,fee,created)
                SELECT ?,?,owner,?,id,?,live,?,?,? FROM market_listings
                WHERE id=? AND owner=? AND json_extract(live,'$.revision')=?",
                vec![
                    random_hex(16)?.into(),
                    buyer.into(),
                    account.into(),
                    rev.into(),
                    b["price"].as_i64().unwrap_or_default().into(),
                    b["fee"].as_i64().unwrap_or_default().into(),
                    now.into(),
                    id.into(),
                    seller.into(),
                    rev.into(),
                ],
            )?;
            // A stale session can belong to an earlier approved revision.
            // Look it up under the original buyer, seller and Stripe account.
            let row = sql
                .exec(
                    "SELECT o.id, o.created/1000 + 3600 AS expires, o.session, o.price
                 FROM market_orders o JOIN market_listings l ON l.id=o.item AND l.owner=o.seller
                 WHERE o.buyer=? AND o.item=? AND o.seller=? AND o.account=?
                   AND json_extract(l.live,'$.revision')=? AND o.status='pending'
                   AND (l.live=o.snapshot OR
                     (o.session IS NOT NULL AND o.created/1000 + 3600 <= ?))",
                    vec![
                        buyer.into(),
                        id.into(),
                        seller.into(),
                        account.into(),
                        rev.into(),
                        (now / 1000).into(),
                    ],
                )?
                .to_array::<Value>()?
                .into_iter()
                .next();
            return match row {
                Some(order) => Response::from_json(&order),
                None => Response::error(
                    "Check your purchases or finish your previous checkout.",
                    409,
                ),
            };
        }
        "attach" => {
            let updated = sql
                .exec(
                    "UPDATE market_orders SET session=? WHERE id=? AND status='pending'
                AND (session IS NULL OR session=?) RETURNING id",
                    vec![session.into(), id.into(), session.into()],
                )?
                .to_array::<Value>()?;
            if updated.is_empty() {
                return Response::error("Check your purchases before trying again.", 409);
            }
        }
        "event" if b["reversal"].is_string() => {
            let status = s(&b, "reversal");
            // Refunds or disputes may arrive before the completion event.
            sql.exec(
                "INSERT INTO market_reversals(account,intent,status)
                 SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM market_orders
                 WHERE account=? AND status='pending' AND session IS NOT NULL)
                 ON CONFLICT(account,intent) DO UPDATE SET status=excluded.status
                 WHERE excluded.status='refunded'",
                vec![account.into(), intent.into(), status.into(), account.into()],
            )?;
            sql.exec(
                "UPDATE market_orders SET status=? WHERE account=? AND intent=?
                 AND status!='refunded'",
                vec![status.into(), account.into(), intent.into()],
            )?;
        }
        "event" => {
            let price = b["price"].as_i64().unwrap_or_default();
            if b["expired"] == true {
                sql.exec(
                    "DELETE FROM market_orders WHERE id=? AND account=? AND session=? AND price=?
                     AND status='pending'",
                    vec![id.into(), account.into(), session.into(), price.into()],
                )?;
            } else {
                sql.exec(
                    "UPDATE market_orders SET intent=?, status=COALESCE(
                    (SELECT status FROM market_reversals WHERE account=? AND intent=?),'paid')
                    WHERE id=? AND account=? AND session=? AND price=? AND status='pending'",
                    vec![
                        intent.into(),
                        account.into(),
                        intent.into(),
                        id.into(),
                        account.into(),
                        session.into(),
                        price.into(),
                    ],
                )?;
            }
            // Connect also delivers other charges for this seller. Drop the
            // out-of-order buffer as soon as no checkout can still match it.
            sql.exec(
                "DELETE FROM market_reversals WHERE account=? AND NOT EXISTS
                 (SELECT 1 FROM market_orders WHERE account=? AND status='pending'
                  AND session IS NOT NULL)",
                vec![account.into(), account.into()],
            )?;
        }
        "purchases" => {
            let rows = sql
                .exec(
                    "SELECT snapshot FROM market_orders WHERE buyer=? AND status='paid'
                 ORDER BY created DESC",
                    vec![actor.into()],
                )?
                .to_array::<Value>()?;
            let listings = rows
                .iter()
                .map(|r| serde_json::from_str::<Value>(s(r, "snapshot")))
                .collect::<serde_json::Result<Vec<_>>>()?;
            return Response::from_json(&json!({"listings":listings}));
        }
        "sales" => {
            let rows = sql
                .exec(
                    "SELECT id, json_extract(snapshot,'$.product.title') AS title,
                 price AS priceCents, fee AS feeCents, status, created AS createdAt
                 FROM market_orders WHERE seller=? AND status!='pending'
                 ORDER BY created DESC LIMIT 100",
                    vec![actor.into()],
                )?
                .to_array::<Value>()?;
            return Response::from_json(&json!({"sales":rows}));
        }
        _ => return Response::error("Not found", 404),
    }
    Response::ok("ok")
}

#[cfg(test)]
mod tests {
    use super::*;

    // HMAC-SHA256 over the ASCII timestamp, a dot, and these exact bytes.
    const BODY: &[u8] = br#"{"type":"checkout.session.completed","livemode":false,"account":"acct_demo","data":{"object":{"id":"cs_test_demo","object":"checkout.session","livemode":false,"mode":"payment","status":"complete","payment_status":"paid","amount_total":995,"currency":"usd","client_reference_id":"abc","metadata":{"market_order":"abc"},"payment_intent":"pi_demo"}}}"#;
    const SIGNATURE: &str =
        "t=1700000000,v1=61f1fedc5c35c92c88109e1c1a4da320af7afcb78f3419f241e78a37d01ebf17";

    #[test]
    fn signed_test_checkout_requires_fresh_untampered_bytes() {
        let now = 1_700_000_000;
        let secret = "whsec_fixture";
        assert_eq!(
            verified_event(secret, SIGNATURE, BODY, now),
            Ok(Some(json!({
                "account":"acct_demo", "id":"abc", "intent":"pi_demo", "session":"cs_test_demo",
                "price":995, "expired":false
            })))
        );
        assert!(verified_event(secret, SIGNATURE, BODY, now + 301).is_err());
        assert!(verified_event("other", SIGNATURE, BODY, now).is_err());
        let mut changed = BODY.to_vec();
        changed.push(b' ');
        assert!(verified_event(secret, SIGNATURE, &changed, now).is_err());
    }

    #[test]
    fn ignores_unpaid_live_or_unrelated_sessions() {
        let event: Value = serde_json::from_slice(BODY).unwrap();
        for (path, value) in [
            ("/livemode", json!(true)),
            ("/account", Value::Null),
            ("/data/object/livemode", json!(true)),
            ("/data/object/payment_status", json!("unpaid")),
            ("/data/object/currency", json!("eur")),
            ("/data/object/amount_total", json!(0)),
            ("/data/object/metadata/market_order", json!("wrong")),
            ("/data/object/payment_intent", Value::Null),
        ] {
            let mut changed = event.clone();
            *changed.pointer_mut(path).unwrap() = value;
            assert!(event_data(&changed).is_none(), "{path}");
        }
    }

    #[test]
    fn only_the_original_expired_unpaid_session_can_release_a_reservation() {
        let order = Order {
            id: "abc".into(),
            session: Some("cs_test_demo".into()),
            price: 995,
            expires: 1_700_000_000,
        };
        let mut event: Value = serde_json::from_slice(BODY).unwrap();
        event["type"] = "checkout.session.expired".into();
        event["data"]["object"]["status"] = "expired".into();
        assert!(!confirmed_expired(&order, &event["data"]["object"]));
        assert!(event_data(&event).is_none());
        event["data"]["object"]["payment_status"] = "unpaid".into();
        event["data"]["object"]["payment_intent"] = Value::Null;
        let obj = &event["data"]["object"];
        assert!(confirmed_expired(&order, obj));
        assert_eq!(event_data(&event).unwrap()["expired"], true);
        for (path, value) in [
            ("/status", json!("open")),
            ("/status", json!("complete")),
            ("/payment_status", Value::Null),
            ("/livemode", json!(true)),
            ("/id", json!("cs_test_other")),
            ("/client_reference_id", json!("other")),
            ("/metadata/market_order", json!("other")),
            ("/amount_total", json!(996)),
            ("/currency", json!("eur")),
        ] {
            let mut changed = obj.clone();
            *changed.pointer_mut(path).unwrap() = value;
            assert!(!confirmed_expired(&order, &changed), "{path}");
        }
    }

    #[test]
    fn revokes_for_full_refunds_and_new_disputes() {
        let mut event = json!({"account":"acct_demo","livemode":false, "type":"charge.refunded",
            "data":{"object":{"object":"charge","livemode":false,"payment_intent":"pi_demo","refunded":false}}});
        assert!(event_data(&event).is_none());
        event["data"]["object"]["refunded"] = true.into();
        assert_eq!(event_data(&event).unwrap()["reversal"], "refunded");
        event["type"] = "charge.dispute.created".into();
        event["data"]["object"]["object"] = "dispute".into();
        assert_eq!(event_data(&event).unwrap()["reversal"], "disputed");
    }
}
