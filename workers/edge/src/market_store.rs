//! A listing belongs to the signed-in account, independent of its channels.
//! The Worker supplies identity, operator access and validated product data.
//! A live snapshot changes only on approval, removal or unpublishing.

use moomu_core::auth::hash_secret;
use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

const MAX_LISTINGS: i64 = 12;
const WRITES_PER_MINUTE: i64 = 60;

pub(crate) fn seller_id(actor: &str) -> String {
    let digest = hash_secret(&format!("moomu:market:seller:{actor}"));
    format!("s{}", &digest[..24])
}

pub(crate) const DIRECTORY_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS market_listings (
    id          TEXT PRIMARY KEY,
    owner       TEXT NOT NULL,
    revision    INTEGER NOT NULL,
    status      TEXT NOT NULL,
    note        TEXT NOT NULL,
    product     TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    live        TEXT,
    live_at     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS market_seller ON market_listings(owner, updated_at);
CREATE INDEX IF NOT EXISTS market_public ON market_listings(live_at) WHERE live IS NOT NULL;
CREATE INDEX IF NOT EXISTS market_queue ON market_listings(status, updated_at);
CREATE TABLE IF NOT EXISTS market_rate (
    actor   TEXT PRIMARY KEY,
    minute  INTEGER NOT NULL,
    writes  INTEGER NOT NULL
)";

pub(crate) fn forget(sql: &SqlStorage, account_id: &str) -> Result<()> {
    sql.exec(
        "DELETE FROM market_listings WHERE owner = ?",
        vec![account_id.into()],
    )?;
    sql.exec(
        "DELETE FROM market_rate WHERE actor = ?",
        vec![account_id.into()],
    )?;
    Ok(())
}

#[derive(Deserialize)]
struct Command {
    #[serde(default)]
    actor: String,
    #[serde(default)]
    operator: bool,
    id: Option<String>,
    revision: Option<i64>,
    product: Option<Value>,
    note: Option<String>,
    #[serde(default, rename = "codeReviewed")]
    code_reviewed: bool,
}

#[derive(Deserialize)]
struct Row {
    id: String,
    owner: String,
    revision: i64,
    status: String,
    note: String,
    #[serde(deserialize_with = "parse_product")]
    product: Value,
    updated_at: i64,
    live: Option<String>,
    live_at: i64,
}

fn parse_product<'de, D: serde::Deserializer<'de>>(de: D) -> std::result::Result<Value, D::Error> {
    serde_json::from_str(&String::deserialize(de)?).map_err(serde::de::Error::custom)
}

impl Row {
    // This is also the purchase snapshot. Keep review notes and studio-only
    // information out of it, even if the listing has been returned before.
    fn listing(&self) -> Value {
        json!({
            "id": self.id,
            "sellerId": seller_id(&self.owner),
            "revision": self.revision,
            "status": self.status,
            "product": self.product,
            "updatedAt": self.updated_at,
            "published": self.live.is_some(),
        })
    }

    fn studio(&self) -> Result<Value> {
        let mut current = self.listing();
        let approved = self
            .live
            .as_deref()
            .map(serde_json::from_str::<Value>)
            .transpose()?;
        current["note"] = json!(self.note);
        current["publishedPriceCents"] =
            json!(approved.and_then(|v| v["product"]["priceCents"].as_u64()));
        Ok(current)
    }

    // Moderators can see a submitted edit, never the seller's private work
    // in progress. Removing a live snapshot requires the current row revision.
    fn review(&self) -> Result<Value> {
        if self.status == "pending" {
            return self.studio();
        }
        let mut current: Value = serde_json::from_str(self.live.as_deref().unwrap_or_default())?;
        current["revision"] = self.revision.into();
        current["publishedPriceCents"] = current["product"]["priceCents"].clone();
        Ok(current)
    }
}

fn studio(sql: &SqlStorage, cmd: &Command) -> Result<Response> {
    let listings = sql
        .exec(
            "SELECT * FROM market_listings WHERE owner = ? ORDER BY updated_at DESC, id",
            vec![cmd.actor.as_str().into()],
        )?
        .to_array::<Row>()?
        .iter()
        .map(Row::studio)
        .collect::<Result<Vec<_>>>()?;
    let review = if cmd.operator {
        sql.exec(
            "SELECT * FROM market_listings WHERE owner != ?
             AND (status = 'pending' OR live IS NOT NULL)
             ORDER BY status != 'pending', updated_at, id",
            vec![cmd.actor.as_str().into()],
        )?
        .to_array::<Row>()?
        .iter()
        .map(Row::review)
        .collect::<Result<Vec<_>>>()?
    } else {
        Vec::new()
    };
    Response::from_json(&json!({"listings":listings, "review":review, "operator":cmd.operator}))
}

#[derive(Deserialize)]
struct Card {
    live: String,
    formats: String,
}

impl Card {
    fn public(&self, include_paid: bool) -> Result<Option<Value>> {
        let mut listing: Value = serde_json::from_str(&self.live)?;
        let Some(product) = listing["product"].as_object_mut() else {
            return Ok(None);
        };
        product.remove("sources");
        if product.get("priceCents").and_then(Value::as_u64) != Some(0) {
            if !include_paid {
                return Ok(None);
            }
            product.remove("creative");
        }
        let formats: serde_json::Map<String, Value> = serde_json::from_str(&self.formats)?;
        if !formats.is_empty() {
            let coded: Vec<_> = product["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|id| formats.contains_key(*id))
                .collect();
            product.insert("codedParts".into(), json!(coded));
            product.insert("formats".into(), Value::Object(formats));
        }
        Ok(Some(listing))
    }
}

fn catalog(sql: &SqlStorage, include_paid: bool) -> Result<Response> {
    // Discard the source in SQLite so browsing a catalog never allocates
    // every widget's HTML, CSS, JS and settings in Worker memory.
    let mut listings = Vec::new();
    for row in sql
        .exec(
            "SELECT json_remove(live, '$.product.sources') AS live,
            (SELECT json_group_object(key, json_extract(value, '$.format'))
             FROM json_each(live, '$.product.sources')) AS formats
         FROM market_listings WHERE live IS NOT NULL ORDER BY live_at DESC, id",
            None,
        )?
        .to_array::<Card>()?
    {
        if let Some(listing) = row.public(include_paid)? {
            listings.push(listing);
        }
    }
    Response::from_json(&json!({"listings":listings}))
}

#[derive(Deserialize)]
struct Published {
    owner: String,
    live: String,
}

/// Order lookup includes the owner's private ID and may return paid designs.
/// The separate public operation requires an exact free, approved version.
fn offer(sql: &SqlStorage, cmd: &Command, public: bool) -> Result<Response> {
    let rows = sql
        .exec(
            "SELECT owner, live FROM market_listings WHERE id = ? AND live IS NOT NULL",
            vec![cmd.id.as_deref().into()],
        )?
        .to_array::<Published>()?;
    let Some(row) = rows.first() else {
        return Response::error("Listing is unavailable.", 404);
    };
    let listing: Value = serde_json::from_str(&row.live)?;
    if public {
        if !free_design(&listing, cmd) {
            return Response::error("Listing is unavailable.", 404);
        }
        return Response::from_json(&json!({"listing":listing}));
    }
    Response::from_json(&json!({"listing":listing, "owner":row.owner}))
}

fn free_design(listing: &Value, cmd: &Command) -> bool {
    cmd.revision.is_some()
        && cmd.revision == listing["revision"].as_i64()
        && listing["status"] == "live"
        && listing["published"] == true
        && listing["product"]["priceCents"].as_u64() == Some(0)
}
fn allowed(sql: &SqlStorage, actor: &str, now: i64) -> Result<bool> {
    let result = sql.exec(
        "INSERT INTO market_rate (actor, minute, writes) VALUES (?, ?, 1)
         ON CONFLICT(actor) DO UPDATE SET minute = excluded.minute,
            writes = CASE WHEN minute = excluded.minute THEN writes + 1 ELSE 1 END
         WHERE minute != excluded.minute OR writes < ?",
        vec![
            actor.into(),
            (now / 60_000).into(),
            WRITES_PER_MINUTE.into(),
        ],
    )?;
    Ok(result.rows_written() > 0)
}

fn create(sql: &SqlStorage, cmd: &Command, now: i64) -> Result<Response> {
    let Some(product) = cmd.product.as_ref().filter(|p| p.is_object()) else {
        return Response::error("Add a design first.", 400);
    };
    if cmd.revision.unwrap_or_default() != 0 {
        return Response::error("An existing listing needs its ID.", 400);
    }
    let id = format!("m{}", crate::util::random_hex(12)?);
    let created = sql.exec(
        "INSERT INTO market_listings (id, owner, revision, status, note, product, updated_at)
         SELECT ?, ?, 1, 'draft', '', ?, ?
         WHERE (SELECT COUNT(*) FROM market_listings WHERE owner = ?) < ?",
        vec![
            id.as_str().into(),
            cmd.actor.as_str().into(),
            product.to_string().into(),
            now.into(),
            cmd.actor.as_str().into(),
            MAX_LISTINGS.into(),
        ],
    )?;
    if created.rows_written() == 0 {
        return Response::error(
            "You can keep 12 listings. Delete an unused listing to add another.",
            409,
        );
    }
    Response::from_json(&json!({"id":id}))
}

const CONFLICT: &str = "This listing changed. Refresh the studio and try again.";

fn mutate(sql: &SqlStorage, op: &str, cmd: Command, now: i64) -> Result<Response> {
    if !allowed(sql, &cmd.actor, now)? {
        return Response::error("Too many listing changes. Try again in a minute.", 429);
    }
    if op == "save" && cmd.id.is_none() {
        return create(sql, &cmd, now);
    }
    let (Some(id), Some(revision)) = (&cmd.id, cmd.revision) else {
        return Response::error("A listing ID and revision are required.", 400);
    };
    let Some(mut row) = sql
        .exec(
            "SELECT * FROM market_listings WHERE id = ?",
            vec![id.as_str().into()],
        )?
        .to_array::<Row>()?
        .pop()
    else {
        return Response::error("Listing not found.", 404);
    };
    if let Err((message, status)) = apply(&mut row, op, &cmd, now) {
        return Response::error(message, status);
    }
    let result = if op == "delete" {
        sql.exec(
            "DELETE FROM market_listings WHERE id = ? AND revision = ?",
            vec![id.as_str().into(), revision.into()],
        )?
    } else {
        sql.exec(
            "UPDATE market_listings SET revision = ?, status = ?, note = ?, product = ?,
             updated_at = ?, live = ?, live_at = ? WHERE id = ? AND revision = ?",
            vec![
                row.revision.into(),
                row.status.into(),
                row.note.into(),
                row.product.to_string().into(),
                row.updated_at.into(),
                row.live.into(),
                row.live_at.into(),
                id.as_str().into(),
                revision.into(),
            ],
        )?
    };
    if result.rows_written() == 0 {
        return Response::error(CONFLICT, 409);
    }
    Response::from_json(&json!({"id":id}))
}

fn apply(
    row: &mut Row,
    op: &str,
    cmd: &Command,
    now: i64,
) -> std::result::Result<(), (&'static str, u16)> {
    if matches!(op, "approve" | "return" | "remove") {
        if !cmd.operator || row.owner == cmd.actor {
            return Err(("Another operator must review this listing.", 403));
        }
    } else if row.owner != cmd.actor {
        return Err(("Listing not found.", 404));
    }
    if Some(row.revision) != cmd.revision {
        return Err((CONFLICT, 409));
    }
    let pending = row.status == "pending";
    let published = row.live.is_some();
    let note = cmd.note.as_deref().unwrap_or_default().trim();
    if matches!(op, "return" | "remove") && note.is_empty() {
        return Err(("Explain the decision to the seller.", 400));
    }
    let next = match op {
        "save" if !pending => {
            let Some(product) = cmd.product.as_ref().filter(|p| p.is_object()) else {
                return Err(("A design is required.", 400));
            };
            if matches!(row.status.as_str(), "removed" | "changes") && product == &row.product {
                return Err(("Update the design before requesting another review.", 409));
            }
            row.product.clone_from(product);
            "draft"
        }
        "submit" if row.status == "draft" => {
            let description = row.product["description"].as_str().unwrap_or_default();
            if description.trim().chars().count() < 20 {
                return Err(("Write at least 20 characters describing this design.", 400));
            }
            "pending"
        }
        "withdraw" if pending => "draft",
        "approve" if pending => {
            if !cmd.code_reviewed
                && row.product["sources"]
                    .as_object()
                    .is_some_and(|s| !s.is_empty())
            {
                return Err((
                    "Review the custom code for every piece and confirm before approving.",
                    400,
                ));
            }
            "live"
        }
        "return" if pending => "changes",
        "remove" if published => "removed",
        "archive" if published && row.status == "live" => "archived",
        "archive" if published => row.status.as_str(),
        "delete" if !published && !pending => return Ok(()),
        _ => {
            return Err((
                "This action is unavailable for the current listing status.",
                409,
            ))
        }
    };
    row.status = next.to_owned();
    row.revision += 1;
    row.updated_at = now;
    match op {
        "return" | "remove" => row.note = note.to_owned(),
        "archive" => {}
        _ => row.note.clear(),
    }
    match op {
        "approve" => {
            let mut listing = row.listing();
            listing["published"] = true.into();
            row.live = Some(listing.to_string());
            row.live_at = now;
        }
        "archive" | "remove" => {
            row.live = None;
            row.live_at = 0;
        }
        _ => {}
    }
    Ok(())
}

pub(crate) async fn directory(sql: &SqlStorage, op: &str, mut req: Request) -> Result<Response> {
    let cmd: Command = serde_json::from_slice(&req.bytes().await?)?;
    // No further awaits. Approval, deletion and publication all use the
    // revision the caller actually saw, in a single DirectoryDo turn.
    match op {
        "catalog" | "offers" => catalog(sql, op == "offers"),
        "offer" | "design" => offer(sql, &cmd, op == "design"),
        _ if cmd.actor.is_empty() => Response::error("Sign in to Moomu first.", 401),
        "studio" => studio(sql, &cmd),
        "save" | "submit" | "withdraw" | "archive" | "approve" | "return" | "remove" | "delete" => {
            mutate(sql, op, cmd, Date::now().as_millis() as i64)
        }
        _ => Response::error("Not found", 404),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(price: u32) -> Row {
        let product = json!({
            "title": "Folio", "priceCents": price, "creative": {"font": "serif"},
            "description": "A quiet, paper-inspired stream alert."
        });
        serde_json::from_value(json!({
            "id":"m1","owner":"private-account","revision":1,"status":"draft","note":"",
            "product":product.to_string(),"updated_at":1,"live":null,"live_at":0
        }))
        .unwrap()
    }

    fn command(row: &Row, reviewer: bool) -> Command {
        Command {
            actor: if reviewer {
                "reviewer".into()
            } else {
                row.owner.clone()
            },
            operator: reviewer,
            id: Some(row.id.clone()),
            revision: Some(row.revision),
            product: Some(row.product.clone()),
            note: None,
            code_reviewed: false,
        }
    }

    fn publish(price: u32) -> Row {
        let mut row = draft(price);
        let submit = command(&row, false);
        apply(&mut row, "submit", &submit, 2).unwrap();
        let approve = command(&row, true);
        apply(&mut row, "approve", &approve, 3).unwrap();
        row
    }

    #[test]
    fn no_paid_files_or_private_info_in_public_offers() {
        for price in [0, 500] {
            let row = publish(price);
            let offer = Card {
                live: row.live.unwrap(),
                formats: "{}".to_owned(),
            };
            let listing = offer.public(true).unwrap().unwrap();
            assert!(!listing.to_string().contains(&row.owner));
            assert_eq!(listing["sellerId"], seller_id(&row.owner));
            assert_eq!(listing["status"], "live");
            assert_eq!(listing["published"], true);
            assert!(listing.get("note").is_none());
            assert!(listing.get("publishedPriceCents").is_none());
            assert_eq!(listing["product"].get("creative").is_some(), price == 0);
            assert_eq!(offer.public(false).unwrap().is_some(), price == 0);
        }
    }

    #[test]
    fn reviewed_source_is_retrieved_only_for_the_exact_free_revision() {
        for price in [0, 500] {
            let mut row = draft(price);
            row.product["parts"] = json!(["chat", "screen", "alert"]);
            let formats = json!({"alert":"moomu","chat":"streamelements"});
            row.product["sources"] = json!({
                "alert":{"format":"moomu","html":"private code"},
                "chat":{"format":"streamelements","js":"private code"}
            });
            let submit = command(&row, false);
            apply(&mut row, "submit", &submit, 2).unwrap();
            let mut approve = command(&row, true);
            assert_eq!(apply(&mut row, "approve", &approve, 3).unwrap_err().1, 400);
            assert!(row.live.is_none());
            approve.code_reviewed = true;
            apply(&mut row, "approve", &approve, 3).unwrap();
            let listing = row.review().unwrap();
            let mut query = command(&row, false);
            assert_eq!(free_design(&listing, &query), price == 0);
            query.revision = Some(2);
            assert!(!free_design(&listing, &query));
            assert_eq!(listing["product"]["sources"], row.product["sources"]);
            let card = Card {
                live: row.live.unwrap(),
                formats: formats.to_string(),
            };
            let card = card.public(true).unwrap().unwrap();
            assert!(card["product"].get("sources").is_none());
            assert!(!card.to_string().contains("private code"));
            assert_eq!(card["product"]["codedParts"], json!(["chat", "alert"]));
            assert_eq!(card["product"]["formats"], formats);
        }
    }

    #[test]
    fn approval_requires_an_independent_operator_and_the_submitted_revision() {
        let mut row = draft(0);
        let mut self_review = command(&row, false);
        self_review.operator = true;
        apply(&mut row, "submit", &self_review, 2).unwrap();
        self_review.revision = Some(2);
        assert_eq!(
            apply(&mut row, "approve", &self_review, 3).unwrap_err().1,
            403
        );
        let mut other = command(&row, true);
        other.operator = false;
        assert_eq!(apply(&mut row, "approve", &other, 3).unwrap_err().1, 403);
        assert_eq!(apply(&mut row, "withdraw", &other, 3).unwrap_err().1, 404);
        other.operator = true;
        apply(&mut row, "withdraw", &self_review, 3).unwrap();
        let resubmit = command(&row, false);
        apply(&mut row, "submit", &resubmit, 4).unwrap();
        assert_eq!(apply(&mut row, "approve", &other, 5).unwrap_err().1, 409);
        assert!(row.live.is_none());
    }

    #[test]
    fn drafts_stay_private_and_archiving_preserves_pending_edits() {
        let mut row = publish(500);
        let snapshot = row.live.clone();
        let mut edit = command(&row, false);
        edit.product.as_mut().unwrap()["priceCents"] = json!(0);
        edit.product.as_mut().unwrap()["seller"] = json!("Another byline");
        apply(&mut row, "save", &edit, 4).unwrap();
        let studio = row.studio().unwrap();
        assert_eq!(studio["publishedPriceCents"], 500);
        assert_eq!(studio["product"]["priceCents"], 0);
        assert_eq!(studio["sellerId"], row.review().unwrap()["sellerId"]);
        assert_eq!(row.review().unwrap()["product"]["priceCents"], 500);
        assert_eq!(row.review().unwrap()["revision"], 4);
        let submit = command(&row, false);
        apply(&mut row, "submit", &submit, 5).unwrap();
        assert_eq!(row.review().unwrap()["product"]["priceCents"], 0);
        assert_eq!(row.live, snapshot);
        let archive = command(&row, false);
        apply(&mut row, "archive", &archive, 6).unwrap();
        assert!(row.live.is_none());
        assert_eq!(
            row.studio().unwrap().get("publishedPriceCents"),
            Some(&Value::Null)
        );
        assert_eq!(row.status, "pending");
        let approve = command(&row, true);
        apply(&mut row, "approve", &approve, 7).unwrap();
        assert_eq!(row.studio().unwrap()["publishedPriceCents"], 0);
        assert_eq!(row.review().unwrap()["product"]["priceCents"], 0);
    }

    #[test]
    fn operator_can_return_an_edit_and_remove_the_previous_approval() {
        let mut row = publish(0);
        let mut edit = command(&row, false);
        edit.product.as_mut().unwrap()["title"] = json!("Pending edit");
        apply(&mut row, "save", &edit, 4).unwrap();
        let submit = command(&row, false);
        apply(&mut row, "submit", &submit, 5).unwrap();
        let mut review = command(&row, true);
        review.note = Some("Check your title.".into());
        apply(&mut row, "return", &review, 6).unwrap();
        assert_eq!(row.studio().unwrap()["note"], "Check your title.");
        assert_eq!(row.review().unwrap()["product"]["title"], "Folio");
        assert!(!row.live.as_ref().unwrap().contains("Check your title."));
        edit.revision = Some(6);
        edit.product.as_mut().unwrap()["title"] = json!("New title");
        apply(&mut row, "save", &edit, 7).unwrap();
        let submit = command(&row, false);
        apply(&mut row, "submit", &submit, 8).unwrap();
        review.revision = Some(8);
        apply(&mut row, "remove", &review, 9).unwrap();
        assert!(row.live.is_none());
        assert_eq!(row.status, "removed");
    }

    #[test]
    fn removal_blocks_resubmission_and_short_descriptions_cannot_be_submitted() {
        let mut row = publish(0);
        let mut remove = command(&row, true);
        assert_eq!(apply(&mut row, "remove", &remove, 4).unwrap_err().1, 400);
        remove.note = Some("Please correct the description.".into());
        apply(&mut row, "remove", &remove, 4).unwrap();
        assert!(row.live.is_none());
        let mut edit = command(&row, false);
        assert_eq!(apply(&mut row, "submit", &edit, 5).unwrap_err().1, 409);
        assert_eq!(apply(&mut row, "save", &edit, 5).unwrap_err().1, 409);
        edit.product.as_mut().unwrap()["description"] =
            json!("              Too short             ");
        apply(&mut row, "save", &edit, 5).unwrap();
        let submit = command(&row, false);
        assert_eq!(apply(&mut row, "submit", &submit, 6).unwrap_err().1, 400);
    }
}
