//! Immutable gallery files belong to a seller account. The directory decides
//! which revision a viewer can see, before any file is read. It never stores
//! or forwards the media itself.
mod files;

use crate::{auth, market, market_billing, market_store};
use moomu_core::{marketplace::gallery_id, media};
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::*;

pub(crate) const ACCOUNT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS market_gallery (
    id TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL,
    preview INTEGER NOT NULL,
    created INTEGER NOT NULL,
    hold_until INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS market_gallery_chunks (
    id TEXT NOT NULL REFERENCES market_gallery(id) ON DELETE CASCADE,
    n INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (id,n)
)";

const CHUNK: usize = 512 * 1024;
const STAGING_MS: i64 = 3_600_000;
const CLAIM_MS: i64 = 120_000;

fn now() -> i64 {
    Date::now().as_millis() as i64
}

fn missing() -> Result<Response> {
    Response::error("Gallery item unavailable.", 404)
}

pub(crate) async fn upload(req: Request, env: &Env, actor: &str) -> Result<Response> {
    let len = req
        .headers()
        .get("Content-Length")?
        .and_then(|v| v.parse::<usize>().ok());
    if !len.is_some_and(|n| (1..=files::MAX_UPLOAD).contains(&n)) {
        return Response::error("Use images up to 3 MB or videos up to 10 MB.", 413);
    }
    // Pass the request body straight through instead of buffering a second
    // copy of a video in the front Worker.
    auth::account(env, actor)?.fetch_with_request(req).await
}

#[derive(Serialize, Deserialize, Default)]
struct Access {
    id: String,
    revision: u32,
    file: String,
    actor: Option<String>,
    operator: bool,
}

#[derive(Serialize, Deserialize)]
struct Read {
    file: String,
    preview: bool,
    head: bool,
    range: Option<String>,
}

pub(crate) async fn read(req: Request, env: &Env) -> Result<Response> {
    let mut access = Access::default();
    let (mut studio, mut preview) = (false, false);
    for (key, value) in req.url()?.query_pairs() {
        match key.as_ref() {
            "id" if access.id.is_empty() && market::valid_id(&value) => {
                access.id = value.into_owned()
            }
            "file" if access.file.is_empty() && gallery_id(&value) => {
                access.file = value.into_owned()
            }
            "revision" if access.revision == 0 => {
                let Ok(n) = value.parse::<u32>() else {
                    return missing();
                };
                if n == 0 {
                    return missing();
                }
                access.revision = n;
            }
            "studio" if !studio && value == "1" => studio = true,
            "preview" if !preview && value == "1" => preview = true,
            _ => return missing(),
        }
    }
    if access.id.is_empty() || access.file.is_empty() || access.revision == 0 {
        return missing();
    }
    if studio {
        let Some(session) = auth::session(&req, env).await? else {
            return missing();
        };
        access.operator = market::is_operator(env, &session);
        access.actor = Some(session.token.account_id);
    }
    let mut authz = market::send(env, "media", json!(access)).await?;
    if authz.status_code() != 200 {
        return missing();
    }
    let owner: String = authz.json().await?;
    let read = Read {
        file: access.file,
        preview,
        head: req.method() == Method::Head,
        range: req.headers().get("Range")?,
    };
    auth::post(&auth::account(env, &owner)?, "/gallery/read", &read).await
}

#[derive(Deserialize)]
struct Visibility {
    owner: String,
    revision: u32,
    status: String,
    approved: Option<u32>,
    price: Option<u32>,
    draft_file: i64,
    live_file: i64,
}

impl Visibility {
    fn allows(&self, access: &Access, test_checkout: bool) -> bool {
        if let Some(actor) = &access.actor {
            if access.revision != self.revision {
                return false;
            }
            if *actor == self.owner {
                return self.draft_file == 1;
            }
            // Match Row::review. A reviewer of a published listing may only
            // see the approved files while a new revision is still private.
            return access.operator
                && if self.status == "pending" {
                    self.draft_file == 1
                } else {
                    self.live_file == 1
                };
        }
        self.approved == Some(access.revision)
            && self.live_file == 1
            && (self.price == Some(0) || test_checkout)
    }
}

/// DirectoryDo only. A file ID by itself is never a capability.
pub(crate) fn authorize(sql: &SqlStorage, env: &Env, bytes: &[u8]) -> Result<Response> {
    let access: Access = serde_json::from_slice(bytes)?;
    let rows = sql.exec(
        "SELECT owner, revision, status, json_extract(live,'$.revision') AS approved,
            json_extract(live,'$.product.priceCents') AS price,
            EXISTS(SELECT 1 FROM json_each(product,'$.gallery')
                   WHERE json_extract(value,'$.id')=?1) AS draft_file,
            EXISTS(SELECT 1 FROM json_each(live,'$.product.gallery')
                   WHERE json_extract(value,'$.id')=?1) AS live_file
         FROM market_listings WHERE id=?2",
        vec![access.file.as_str().into(), access.id.as_str().into()],
    )?;
    let Some(row) = rows.to_array::<Visibility>()?.pop() else {
        return missing();
    };
    let enabled = row.price.is_some_and(|p| p > 0)
        && market_billing::enabled(env, &market_store::seller_id(&row.owner));
    if !row.allows(&access, enabled) {
        return missing();
    }
    Response::from_json(&row.owner)
}

#[derive(Deserialize)]
struct StorageUsed {
    total: i64,
    files: i64,
    recent: i64,
}

fn store(sql: &SqlStorage, body: &[u8], time: i64) -> Result<Response> {
    let Some(item) = files::unpack(body) else {
        return Response::error(
            "Choose a valid JPG, PNG, WebP, MP4 or WebM file and its still preview.",
            400,
        );
    };
    let used = sql
        .exec(
            "SELECT COALESCE(SUM(bytes+preview),0) AS total, COUNT(*) AS files,
                COUNT(*) FILTER (WHERE created>?) AS recent FROM market_gallery",
            vec![(time - 60_000).into()],
        )?
        .to_array::<StorageUsed>()?
        .remove(0);
    if used.recent >= 30 {
        return Response::error("Too many uploads. Try again in a minute.", 429);
    }
    if used.files >= 200 || used.total as usize + body.len() - 4 > media::MAX_TOTAL {
        return Response::error(
            "Your 120 MB gallery storage is full. Remove unused files and save your changes. Unused uploads expire within an hour.",
            409,
        );
    }
    let id = format!("{}.{}", crate::util::random_hex(8)?, item.ext);
    sql.exec(
        "INSERT INTO market_gallery (id,bytes,preview,created,hold_until) VALUES (?,?,?,?,?)",
        vec![
            id.as_str().into(),
            (item.file.len() as i64).into(),
            (item.preview.len() as i64).into(),
            time.into(),
            (time + STAGING_MS).into(),
        ],
    )?;
    for (n, data) in std::iter::once(item.preview)
        .chain(item.file.chunks(CHUNK))
        .enumerate()
    {
        sql.exec(
            "INSERT INTO market_gallery_chunks (id,n,data) VALUES (?,?,?)",
            vec![
                id.as_str().into(),
                (n as i64 - 1).into(),
                data.to_vec().into(),
            ],
        )?;
    }
    Response::from_json(&json!({"id":id}))
}

#[derive(Deserialize)]
struct Size {
    size: usize,
}

fn serve(sql: &SqlStorage, read: Read) -> Result<Response> {
    let id = read.file.as_str();
    let Some(Size { size }) = sql
        .exec(
            "SELECT CASE WHEN ? THEN preview ELSE bytes END AS size FROM market_gallery WHERE id=?",
            vec![i64::from(read.preview).into(), id.into()],
        )?
        .to_array::<Size>()?
        .pop()
    else {
        return missing();
    };
    let range = match read.range.as_deref().filter(|_| !read.head) {
        None => 0..size,
        Some(header) => match files::byte_range(header, size) {
            Some(range) => range,
            None => {
                let mut response = Response::empty()?.with_status(416);
                response
                    .headers_mut()
                    .set("Content-Range", &format!("bytes */{size}"))?;
                response.headers_mut().set("Accept-Ranges", "bytes")?;
                return Ok(response);
            }
        },
    };
    let mut res = if read.head {
        Response::empty()?
    } else {
        let (first, last) = if read.preview {
            (-1, -1)
        } else {
            (
                (range.start / CHUNK) as i64,
                ((range.end - 1) / CHUNK) as i64,
            )
        };
        let mut bytes = Vec::with_capacity(range.len());
        let rows = sql.exec(
            "SELECT data FROM market_gallery_chunks WHERE id=? AND n BETWEEN ? AND ? ORDER BY n",
            vec![id.into(), first.into(), last.into()],
        )?;
        for (i, row) in rows.raw().enumerate() {
            let Some(SqlStorageValue::Blob(data)) = row?.pop() else {
                return missing();
            };
            let start = if i == 0 { range.start % CHUNK } else { 0 };
            let end = data.len().min(start + range.len() - bytes.len());
            let Some(chunk) = data.get(start..end) else {
                return missing();
            };
            bytes.extend_from_slice(chunk);
        }
        if bytes.len() != range.len() {
            return missing();
        }
        Response::from_bytes(bytes)?
    };
    if !read.head && read.range.is_some() {
        res = res.with_status(206);
        res.headers_mut().set(
            "Content-Range",
            &format!("bytes {}-{}/{size}", range.start, range.end - 1),
        )?;
    }
    let h = res.headers_mut();
    h.set(
        "Content-Type",
        if read.preview {
            "image/jpeg"
        } else {
            media::type_of(id)
        },
    )?;
    h.set("Accept-Ranges", "bytes")?;
    h.set("Content-Length", &range.len().to_string())?;
    h.set("X-Content-Type-Options", "nosniff")?;
    h.set("Content-Security-Policy", "default-src 'none'; sandbox")?;
    h.set("Cross-Origin-Resource-Policy", "same-origin")?;
    Ok(res)
}

/// Setting an alarm for an earlier deadline never postpones an outstanding sweep.
async fn schedule(state: &State, at: i64) -> Result<()> {
    let storage = state.storage();
    if storage.get_alarm().await?.is_none_or(|prev| prev > at) {
        storage.set_alarm((at - now()).max(1)).await?;
    }
    Ok(())
}

pub(crate) async fn account(sql: &SqlStorage, state: &State, mut req: Request) -> Result<Response> {
    if req.method() != Method::Post {
        return missing();
    }
    match req.path().as_str() {
        "/v1/marketplace/upload" => {
            let body = req.bytes().await?;
            let time = now();
            let res = store(sql, &body, time)?;
            if res.status_code() == 200 {
                schedule(state, time + STAGING_MS).await?;
            }
            Ok(res)
        }
        "/gallery/read" => serve(sql, req.json().await?),
        "/gallery/claim" => {
            let ids: Vec<String> = req.json().await?;
            // Verify ownership and pin files across the following directory
            // commit. A sweep with an older view cannot reclaim these bytes.
            let check = sql.exec(
                "UPDATE market_gallery SET hold_until=?
                 WHERE id IN (SELECT value FROM json_each(?))",
                vec![
                    (now() + CLAIM_MS).into(),
                    serde_json::to_string(&ids)?.into(),
                ],
            )?;
            if check.rows_written() as usize != ids.len() {
                return Response::error(
                    "A gallery file is missing. Remove it and upload it again.",
                    400,
                );
            }
            Response::empty().map(|r| r.with_status(204))
        }
        "/gallery/changed" => {
            schedule(state, now() + 1_000).await?;
            Response::empty().map(|r| r.with_status(204))
        }
        _ => missing(),
    }
}

/// Run after a listing drops files, including when an approval retires its
/// previous public gallery. Never wait on an account inside a directory edit.
pub(crate) fn changed(state: &State, env: &Env, owner: &str) {
    if let Ok(stub) = auth::account(env, owner) {
        state.wait_until(async move {
            if auth::post(&stub, "/gallery/changed", &()).await.is_err() {
                console_error!("Could not schedule gallery cleanup");
            }
        });
    }
}

#[derive(Deserialize)]
struct Reference {
    id: String,
}

pub(crate) fn references(sql: &SqlStorage, actor: &str) -> Result<Response> {
    let refs = sql
        .exec(
            "SELECT json_extract(item.value,'$.id') AS id
         FROM market_listings m, json_each(m.product,'$.gallery') item WHERE m.owner=?1
         UNION SELECT json_extract(item.value,'$.id') AS id
         FROM market_listings m, json_each(m.live,'$.product.gallery') item WHERE m.owner=?1",
            vec![actor.into()],
        )?
        .to_array::<Reference>()?;
    Response::from_json(&refs.into_iter().map(|r| r.id).collect::<Vec<_>>())
}

#[derive(Deserialize)]
struct Pending {
    next: Option<i64>,
}

pub(crate) async fn sweep(sql: &SqlStorage, state: &State, env: &Env) -> Result<Response> {
    let name = state.id().name().ok_or("Missing gallery account")?;
    let actor = name
        .strip_prefix("account:")
        .ok_or("Invalid gallery account")?;
    let cutoff = now();
    let mut refs = market::send(env, "gallery-refs", json!({"actor":actor})).await?;
    if refs.status_code() != 200 {
        return Err("Gallery lookup failed".into());
    }
    let keep = serde_json::to_string(&refs.json::<Vec<String>>().await?)?;
    sql.exec(
        "DELETE FROM market_gallery
         WHERE hold_until<=? AND id NOT IN (SELECT value FROM json_each(?))",
        vec![cutoff.into(), keep.as_str().into()],
    )?;
    let pending = sql
        .exec(
            "SELECT MIN(hold_until) AS next FROM market_gallery
         WHERE id NOT IN (SELECT value FROM json_each(?))",
            vec![keep.into()],
        )?
        .to_array::<Pending>()?
        .remove(0);
    if let Some(at) = pending.next {
        schedule(state, at).await?;
    }
    Response::empty().map(|r| r.with_status(204))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_are_private_and_revision_pinned() {
        let mut row = Visibility {
            owner: "alice".into(),
            revision: 4,
            status: "draft".into(),
            approved: Some(3),
            price: Some(0),
            draft_file: 1,
            live_file: 0,
        };
        let mut access = Access {
            revision: 4,
            ..Default::default()
        };
        assert!(!row.allows(&access, false));
        access.actor = Some("alice".into());
        assert!(row.allows(&access, false));
        access.actor = Some("eve".into());
        assert!(!row.allows(&access, false));
        access.operator = true;
        assert!(!row.allows(&access, false));
        row.status = "pending".into();
        assert!(row.allows(&access, false));
        access.actor = None;
        access.revision = 3;
        assert!(!row.allows(&access, false));
        row.live_file = 1;
        assert!(row.allows(&access, false));
        row.price = Some(1900);
        assert!(!row.allows(&access, false));
        assert!(row.allows(&access, true));
        row.approved = None;
        assert!(!row.allows(&access, true));
    }
}
