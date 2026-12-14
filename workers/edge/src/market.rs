//! The seller is a browser account, independent of channel membership,
//! app tokens and the account that receives a channel's tips.
use crate::{auth, market_billing as billing, market_gallery as gallery};
use moomu_core::marketplace::{valid_text, Product};
use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

const MAX_LISTING_BYTES: usize = 800_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: Option<String>,
    revision: Option<u32>,
    product: Option<Product>,
    note: Option<String>,
    rights: Option<bool>,
    #[serde(default)]
    code_reviewed: bool,
}

pub(crate) fn valid_id(id: &str) -> bool {
    id.strip_prefix('m')
        .is_some_and(|hex| hex.len() == 24 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

// Only a pinned revision can be installed. A stale card must never load a
// replacement design, change format or silently switch to a paid version.
fn design_query(url: &Url) -> Option<Value> {
    let (mut id, mut revision) = (None, None);
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "id" if id.is_none() && valid_id(&value) => id = Some(value),
            "revision" if revision.is_none() => {
                revision = Some(value.parse::<u32>().ok().filter(|v| *v > 0)?);
            }
            _ => return None,
        }
    }
    Some(json!({"id":id?, "revision":revision?}))
}

pub(crate) async fn send(env: &Env, op: &str, data: Value) -> Result<Response> {
    let stub = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    auth::post(&stub, &format!("/market/{op}"), &data).await
}

pub(crate) fn is_operator(env: &Env, session: &auth::Session) -> bool {
    session
        .me
        .identities
        .iter()
        .any(|i| i.platform == "twitch" && crate::grants::is_operator_id(env, &i.id))
}

pub(crate) async fn handle(mut req: Request, env: &Env, op: &str) -> Result<Response> {
    let method = req.method();
    if matches!(method, Method::Get | Method::Head) && op == "media" {
        return gallery::read(req, env).await;
    }
    if method == Method::Get && op == "design" {
        let Some(query) = design_query(&req.url()?) else {
            return Response::error("Choose a listing and its published revision.", 400);
        };
        return send(env, op, query).await;
    }
    if method == Method::Get && op == "catalog" {
        let mut res = send(env, "offers", json!({})).await?;
        if res.status_code() != 200 {
            return Ok(res);
        }
        let mut catalog = res.json::<Value>().await?;
        if let Some(list) = catalog["listings"].as_array_mut() {
            list.retain(|row| {
                row["product"]["priceCents"] == 0
                    || row["sellerId"]
                        .as_str()
                        .is_some_and(|s| billing::enabled(env, s))
            });
        }
        return Response::from_json(&catalog);
    }
    if method == Method::Post && op == "webhook" {
        return billing::handle(req, env, op, "").await;
    }
    let Some(session) = auth::session(&req, env).await? else {
        return Response::error("Sign in to manage your marketplace account.", 401);
    };
    if method != Method::Get && !auth::same_origin(&req) {
        return Response::error("Forbidden", 403);
    }
    let actor = &session.token.account_id;
    let operator = is_operator(env, &session);
    match (method, op) {
        (Method::Post, "upload") => gallery::upload(req, env, actor).await,
        (Method::Get, "studio") => {
            let mut res = send(env, op, json!({"actor":actor,"operator":operator})).await?;
            if res.status_code() != 200 {
                return Ok(res);
            }
            let mut studio = res.json::<Value>().await?;
            let seller_id = crate::market_store::seller_id(actor);
            studio["sellerId"] = json!(seller_id);
            studio["checkout"] = json!(if billing::enabled(env, &seller_id) {
                "test"
            } else {
                "closed"
            });
            Response::from_json(&studio)
        }
        (Method::Get, "sales" | "purchases") | (Method::Post, "checkout") => {
            billing::handle(req, env, op, actor).await
        }
        (
            Method::Post,
            "save" | "submit" | "withdraw" | "archive" | "approve" | "return" | "remove" | "delete",
        ) => {
            if matches!(op, "approve" | "return" | "remove") && !operator {
                return Response::error("Review access required.", 403);
            }
            let length = req
                .headers()
                .get("Content-Length")?
                .and_then(|s| s.parse::<usize>().ok());
            let limit = if op == "save" {
                MAX_LISTING_BYTES
            } else {
                8192
            };
            if !length.is_some_and(|n| (1..=limit).contains(&n)) {
                return Response::error("Send a smaller listing request.", 413);
            }
            let bytes = req.bytes().await?;
            if bytes.len() > limit {
                return Response::error("Send a smaller listing request.", 413);
            }
            // Deserialize the wire JSON so deny_unknown_fields also sees
            // unrecognized object keys on wasm.
            let Ok(edit) = serde_json::from_slice::<Edit>(&bytes) else {
                return Response::error("Check your listing fields and try again.", 400);
            };
            if (op != "save" && edit.id.is_none())
                || edit.id.is_some() != edit.revision.is_some()
                || edit.id.as_ref().is_some_and(|id| !valid_id(id))
            {
                return Response::error("Choose an existing listing and its revision.", 400);
            }
            if op == "submit" && edit.rights != Some(true) {
                return Response::error(
                    "Confirm you have permission to distribute this design.",
                    400,
                );
            }
            let mut body = json!({"actor":actor,"operator":operator});
            if let Some(id) = edit.id {
                body["id"] = json!(id);
                body["revision"] = json!(edit.revision);
            }
            if op == "approve" {
                body["codeReviewed"] = json!(edit.code_reviewed);
            }
            if op == "save" {
                let Some(mut product) = edit.product else {
                    return Response::error("Add your design.", 400);
                };
                if let Err(msg) = product.validate() {
                    return Response::error(msg, 400);
                }
                if !product.gallery.is_empty() {
                    let ids = product
                        .gallery
                        .iter()
                        .map(|item| &item.id)
                        .collect::<Vec<_>>();
                    let check =
                        auth::post(&auth::account(env, actor)?, "/gallery/claim", &ids).await?;
                    if check.status_code() != 204 {
                        return Ok(check);
                    }
                }
                body["product"] = json!(product);
            }
            if matches!(op, "return" | "remove") {
                let note = edit.note.unwrap_or_default();
                if !valid_text(note.trim(), 3, 300) {
                    return Response::error("Explain the issue in 3 to 300 characters.", 400);
                }
                body["note"] = json!(note.trim());
            }
            send(env, op, body).await
        }
        _ => Response::error("Not found", 404),
    }
}
