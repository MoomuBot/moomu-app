//! A single Google reader per linked broadcast. The bot owns the cursor.
//! Signed-in owner apps get a bounded, memory-only replay and their own
//! opaque cursor. Neither raw private pages nor poll tallies go to team feeds.
use crate::channel::ChannelDo;
use crate::platforms::{retry_after_ms, YoutubeState};
use futures_util::StreamExt;
use moomu_core::{platforms::LinkedAccount, youtube, Platform};
use serde_json::{json, Value};
use std::collections::VecDeque;
use worker::*;

const HISTORY: usize = 500;
const HISTORY_BYTES: usize = 1_500_000;
const WAKE_GRACE: i64 = 5_000;
const STREAM_INTERVAL: i64 = 20_000;

fn now() -> i64 {
    Date::now().as_millis() as i64
}

#[derive(Default)]
pub(crate) struct Feed {
    owner: String,
    linked: i64,
    chat: String,
    generation: i64,
    next: u64,
    items: VecDeque<(Value, usize)>,
    bytes: usize,
    poll: Option<Value>,
    watching: i64,
    requested: i64,
    polling_until: i64,
    unavailable: bool,
}

impl Feed {
    pub(crate) fn alarm_at(&self, at: i64, time: i64) -> i64 {
        if time < self.watching && !self.chat.is_empty() {
            at.saturating_add(WAKE_GRACE)
        } else {
            at
        }
    }

    pub(crate) fn stream_allowed(&self, time: i64) -> bool {
        time >= self.polling_until && time < self.watching
    }

    fn bind(&mut self, owner: &LinkedAccount, chat: &str, time: i64, reset: bool) {
        if !reset && self.owner == owner.id && self.linked == owner.linked_at && self.chat == chat {
            return;
        }
        let same_owner = self.owner == owner.id && self.linked == owner.linked_at;
        *self = Self {
            owner: owner.id.clone(),
            linked: owner.linked_at,
            chat: chat.into(),
            generation: time.max(self.generation.saturating_add(1)),
            watching: if same_owner { self.watching } else { 0 },
            polling_until: if same_owner && self.chat == chat {
                self.polling_until
            } else {
                0
            },
            ..Self::default()
        };
    }

    fn append(&mut self, page: &Value, complete: bool) {
        self.unavailable = false;
        for item in page["items"].as_array().into_iter().flatten() {
            if item["snippet"]["type"] == "pollEvent" {
                if item["snippet"]["pollDetails"]["status"] == "active" {
                    self.poll = Some(item.clone());
                } else if self.poll.as_ref().is_some_and(|p| p["id"] == item["id"]) {
                    self.poll = None;
                }
                continue;
            }
            let bytes = item.to_string().len();
            if bytes > HISTORY_BYTES {
                continue;
            }
            self.items.push_back((item.clone(), bytes));
            self.next += 1;
            self.bytes += bytes;
            while self.items.len() > HISTORY || self.bytes > HISTORY_BYTES {
                if let Some((_, n)) = self.items.pop_front() {
                    self.bytes -= n;
                }
            }
        }
        if complete || page.get("activePollItem").is_some() {
            self.poll = page.get("activePollItem").filter(|v| !v.is_null()).cloned();
        }
    }

    fn snapshot(&self, after: &str, state: &str, wait: i64) -> Value {
        let first = self.next - self.items.len() as u64;
        let cursor = after.split_once('.').and_then(|(g, n)| {
            if g.parse::<i64>().ok() != Some(self.generation) {
                return None;
            }
            n.parse::<u64>()
                .ok()
                .filter(|n| (first..=self.next).contains(n))
        });
        let skip = cursor.map_or_else(
            || self.items.len().saturating_sub(100),
            |n| (n - first) as usize,
        );
        let live = state == "live";
        let items = self
            .items
            .iter()
            .skip(skip)
            .take(if live { HISTORY } else { 0 })
            .map(|(v, _)| v)
            .collect::<Vec<_>>();
        json!({
            "state":state, "ownerId":self.owner, "chatId": if live {self.chat.as_str()} else {""},
            "cursor":format!("{}.{}", self.generation, self.next), "snapshot":cursor.is_none(), "items":items,
            "activePollItem":if live {self.poll.as_ref()} else {None}, "retryAfterMs":wait.max(1000)
        })
    }
}

impl ChannelDo {
    pub(crate) fn publish_youtube(
        &self,
        owner: &LinkedAccount,
        chat: &str,
        page: &Value,
        first: bool,
        complete: bool,
    ) {
        let mut feed = self.youtube_feed.borrow_mut();
        feed.bind(owner, chat, now(), first);
        feed.append(page, complete);
    }

    pub(crate) fn youtube_snapshot(&self, after: &str) -> Result<Response> {
        let Some(owner) = self.linked(Platform::Youtube)?.filter(|o| !o.needs_relink) else {
            return Response::error("Reconnect YouTube", 409);
        };
        let Some(auth_ready) = self.youtube_auth_ready_at()? else {
            return Response::error("YouTube is not enabled", 409);
        };
        let mut s = self.youtube_state()?;
        let time = now();
        // Let a creator waiting in Chat see a new broadcast promptly. Never
        // advance a live read, a disabled chat, a leased request or a pause.
        if s.live_chat_id.is_empty()
            && s.broadcast_id.is_empty()
            && !s.daily
            && auth_ready <= time
            && s.limited_until <= time
            && s.retry_chat_at <= time
            && s.next_at == s.check_broadcast_at
            && s.check_broadcast_at > time
            && s.check_broadcast_at <= time + youtube::OFFLINE_CHECK_MS - 120_000
        {
            s.next_at = time;
            self.save_youtube_state(&s)?;
        }
        let mut feed = self.youtube_feed.borrow_mut();
        feed.bind(&owner, &s.live_chat_id, time, false);
        feed.watching = time + 45_000;
        let wake = s.due().max(auth_ready) <= time && feed.requested <= time;
        if wake {
            feed.requested = time + 3000;
        }
        let until = s.due().saturating_sub(time);
        let (state, delay) = if auth_ready > time && auth_ready > s.limited_until {
            ("unavailable", auth_ready - time)
        } else if s.limited_until > time {
            (
                if s.daily { "daily" } else { "rate" },
                s.limited_until - time,
            )
        } else if s.daily || s.check_broadcast_at == 0 {
            ("waiting", 2500)
        } else if !s.live_chat_id.is_empty() {
            // While a stream is open, pages can arrive at any time. Once
            // it closes and this client is caught up, skip empty requests
            // until we can actually read again.
            let delay = if s.next_at == s.poll_after
                && after == format!("{}.{}", feed.generation, feed.next)
            {
                until.clamp(1800, 18_000)
            } else {
                1800
            };
            (
                if feed.unavailable {
                    "unavailable"
                } else {
                    "live"
                },
                delay,
            )
        } else if !s.broadcast_id.is_empty() {
            ("disabled", until.clamp(2000, 60_000))
        } else {
            ("offline", until.clamp(2000, 60_000))
        };
        let mut response = Response::from_json(&feed.snapshot(after, state, delay))?;
        response
            .headers_mut()
            .set("Cache-Control", "private, no-store")?;
        if wake {
            response.headers_mut().set("X-Moomu-Read", "1")?;
        }
        Ok(response)
    }
}

/// Google streams a JSON array. A network chunk may contain any number of
/// objects or end mid-codepoint. Release each complete page immediately.
#[derive(Default)]
struct Pages(Vec<u8>);

impl Pages {
    fn push(&mut self, data: &[u8]) -> Option<Vec<Value>> {
        if self.0.len().saturating_add(data.len()) > 4 * 1024 * 1024 {
            return None;
        }
        self.0.extend_from_slice(data);
        let mut offset = 0;
        let mut pages = Vec::new();
        while offset < self.0.len() {
            match self.0[offset] {
                b'[' | b',' | b']' | b' ' | b'\r' | b'\n' | b'\t' => offset += 1,
                b'{' => {
                    let mut input = serde_json::Deserializer::from_slice(&self.0[offset..])
                        .into_iter::<Value>();
                    match input.next()? {
                        Ok(page) => {
                            offset += input.byte_offset();
                            pages.push(page);
                        }
                        Err(e) if e.is_eof() => break,
                        Err(_) => return None,
                    }
                }
                _ => return None,
            }
        }
        self.0.drain(..offset);
        Some(pages)
    }
}

impl ChannelDo {
    pub(crate) fn same_read(&self, owner: &LinkedAccount, request: &YoutubeState) -> Result<bool> {
        let current = self.youtube_state()?;
        Ok(current.next_at == request.next_at
            && current.live_chat_id == request.live_chat_id
            && current.broadcast_id == request.broadcast_id
            && current.page_token == request.page_token
            && current.limited_until <= now()
            && self.platform_on(Platform::Youtube)?
            && self.linked(Platform::Youtube)?.is_some_and(|a| {
                !a.needs_relink && a.linked_at == owner.linked_at && a.id == owner.id
            }))
    }

    /// A desktop client is present. Use the same lease, cursor, ingestion and
    /// shutdown rules as the alarm reader while delivering new batches live.
    pub(crate) async fn stream_youtube(
        &self,
        owner: &LinkedAccount,
        mut state: YoutubeState,
        start: i64,
    ) -> Result<()> {
        let Some(token) = self.platform_access(Platform::Youtube, false).await? else {
            return Ok(());
        };
        if !self.same_read(owner, &state)? {
            return Ok(());
        }
        let mut url = format!("{}/liveChat/messages/stream?part=id,snippet,authorDetails&maxResults=500&liveChatId={}", self.youtube_api(), moomu_core::auth::encode(&state.live_chat_id));
        if !state.page_token.is_empty() {
            url.push_str(&format!(
                "&pageToken={}",
                moomu_core::auth::encode(&state.page_token)
            ));
        }
        let mut request = Request::new(&url, Method::Get)?;
        request
            .headers_mut()?
            .set("Authorization", &format!("Bearer {token}"))?;
        request.headers_mut()?.set("Accept", "application/json")?;
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(20_000));
        let Ok(mut response) = Fetch::Request(request).send_with_signal(&signal).await else {
            if self.same_read(owner, &state)? {
                self.youtube_feed.borrow_mut().unavailable = true;
            }
            return Ok(());
        };
        let retry = retry_after_ms(&response);
        if response.status_code() != 200 {
            let status = response.status_code();
            let body: Value = response.json().await.unwrap_or(Value::Null);
            let body = body.as_array().and_then(|v| v.first()).unwrap_or(&body);
            return self
                .stream_failure(owner, &state, status, body, retry)
                .await;
        }
        let mut stream = response.stream()?;
        let mut pages = Pages::default();
        let mut got = false;
        let mut earliest = start.saturating_add(STREAM_INTERVAL);
        while let Some(chunk) = stream.next().await {
            // A normal stream can outlast our request budget. Resume from
            // the last complete page, never from a partial JSON object.
            if chunk.is_err() && signal.aborted() && got && !state.page_token.is_empty() {
                pages.0.clear();
                break;
            }
            let Some(batch) = chunk.ok().and_then(|bytes| pages.push(&bytes)) else {
                if self.same_read(owner, &state)? {
                    let mut feed = self.youtube_feed.borrow_mut();
                    feed.unavailable = true;
                    feed.polling_until = now() + 5 * 60_000;
                }
                return Ok(());
            };
            for page in batch {
                if !self.same_read(owner, &state)? {
                    return Ok(());
                }
                if let Some(error) = page.get("error") {
                    let status = error["code"]
                        .as_u64()
                        .and_then(|c| u16::try_from(c).ok())
                        .unwrap_or_else(|| match error["status"].as_str() {
                            Some("RESOURCE_EXHAUSTED") => 429,
                            Some("UNAUTHENTICATED") => 401,
                            Some("PERMISSION_DENIED") => 403,
                            Some("INVALID_ARGUMENT") => 400,
                            Some("NOT_FOUND") => 404,
                            Some("UNIMPLEMENTED") => 501,
                            _ => 502,
                        });
                    return self
                        .stream_failure(owner, &state, status, &page, retry)
                        .await;
                }
                if !page["items"].is_array()
                    && !page["nextPageToken"].is_string()
                    && !page["offlineAt"].is_string()
                    && page.get("activePollItem").is_none()
                {
                    continue;
                }
                let first = state.page_token.is_empty();
                self.publish_youtube(owner, &state.live_chat_id, &page, first, false);
                let lease = state.next_at;
                let received = now();
                state.read_chat(received, &page);
                if let Some(ms) = page["pollingIntervalMillis"].as_i64() {
                    earliest = earliest.max(received.saturating_add(ms));
                }
                if !state.live_chat_id.is_empty() {
                    state.next_at = lease;
                    state.poll_after = earliest;
                }
                self.save_youtube_state(&state)?;
                if state.live_chat_id.is_empty() {
                    return Ok(());
                }
                got = true;
                if !first {
                    if let Some(key) = self.key() {
                        for item in page["items"].as_array().into_iter().flatten() {
                            if let Some(ev) = state.public_event(item, &key) {
                                if !self.same_read(owner, &state)? {
                                    return Ok(());
                                }
                                if let Err(e) = self.ingest(ev).await {
                                    console_error!("YouTube event failed: {e}");
                                }
                            }
                        }
                    }
                }
            }
        }
        if self.same_read(owner, &state)? {
            let mut feed = self.youtube_feed.borrow_mut();
            let timed_out_with_cursor = signal.aborted() && !state.page_token.is_empty();
            if !got || (!pages.0.is_empty() && !timed_out_with_cursor) {
                // No usable streaming data. Retain the cursor and fall back to
                // the regular reader only after the outstanding lease expires.
                feed.polling_until = now() + 5 * 60_000;
                feed.unavailable = true;
                return Ok(());
            }
            state.poll_after = earliest.max(now().saturating_add(retry));
            state.next_at = state.poll_after.min(state.check_broadcast_at);
            self.save_youtube_state(&state)?;
        }
        Ok(())
    }

    async fn stream_failure(
        &self,
        owner: &LinkedAccount,
        state: &YoutubeState,
        status: u16,
        body: &Value,
        retry: i64,
    ) -> Result<()> {
        if !self.same_read(owner, state)? {
            return Ok(());
        }
        self.record_youtube_reply(status, body, retry, Some(&state.live_chat_id))?;
        if !self.same_read(owner, state)? {
            return Ok(());
        }
        let mut current = self.youtube_state()?;
        if current.reset_invalid_cursor(now(), status, body) {
            return self.save_youtube_state(&current);
        }
        if status == 401 {
            let _ = self.platform_access(Platform::Youtube, true).await?;
        } else {
            let mut feed = self.youtube_feed.borrow_mut();
            feed.unavailable = true;
            if matches!(status, 400 | 403 | 404 | 405 | 501) {
                feed.polling_until = now() + 30 * 60_000;
            }
            if retry > 0 {
                current.next_at = current.next_at.max(now().saturating_add(retry));
                self.save_youtube_state(&current)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner(linked: i64) -> LinkedAccount {
        serde_json::from_value(json!({"platform":"youtube","id":"UC1","linkedAt":linked})).unwrap()
    }

    #[test]
    fn delivers_complete_objects_as_they_arrive_even_mid_utf8_or_before_an_error() {
        let mut pages = Pages::default();
        let message = json!({"items":[{"id":"1","text":"🎧 😃 }\"],{ きょう"}]});
        let error = json!({"error":{"code":403,"errors":[{"reason":"quotaExceeded"}]}});
        let encoded = format!("[{message},\r\n{error}]");
        let mut seen = vec![];
        for (i, byte) in encoded.bytes().enumerate() {
            seen.extend(pages.push(&[byte]).unwrap());
            if i == message.to_string().len() {
                assert_eq!(seen, [message.clone()]);
            }
        }
        assert_eq!(seen, [message, error]);
        assert!(pages.0.is_empty());
        assert_eq!(pages.push(br#"[{},{"items":[]}] "#).unwrap().len(), 2);
        assert!(pages.push(b"{bad}").is_none());
        assert!(Pages::default()
            .push(&vec![0; 4 * 1024 * 1024 + 1])
            .is_none());
    }

    #[test]
    fn live_cursors_survive_polls_but_not_other_rooms_or_grants() {
        let mut feed = Feed::default();
        feed.bind(&owner(7), "A", 5, false);
        feed.append(&json!({"items":[{"id":"a"}]}), true);
        let page = feed.snapshot("", "live", 1800);
        assert_eq!(page["items"], json!([{"id":"a"}]));
        let after = page["cursor"].as_str().unwrap();
        feed.append(&json!({"items":[{"id":"b"},{"id":"p","snippet":{"type":"pollEvent","pollDetails":{"status":"active"}}}]}), false);
        let changes = feed.snapshot(after, "live", 1800);
        assert_eq!(changes["items"], json!([{"id":"b"}]));
        assert_eq!(changes["snapshot"], false);
        assert_eq!(changes["activePollItem"]["id"], "p");
        let latest = changes["cursor"].as_str().unwrap();
        assert_eq!(feed.snapshot(latest, "live", 1800)["items"], json!([]));
        for state in [
            "rate",
            "daily",
            "offline",
            "unavailable",
            "waiting",
            "disabled",
        ] {
            let pause = feed.snapshot("", state, 1);
            assert_eq!(pause["items"], json!([]));
            assert_eq!(pause["chatId"], "");
            assert!(pause["activePollItem"].is_null());
            assert_eq!(pause["retryAfterMs"], 1000);
        }
        feed.append(&json!({"activePollItem":null}), false);
        assert!(feed.poll.is_none());
        feed.bind(&owner(7), "B", 5, false);
        let next = feed.snapshot(latest, "live", 1800);
        assert_eq!(next["snapshot"], true);
        assert_eq!(next["items"], json!([]));
        feed.append(
            &json!({"items":[{"id":"new"}],"activePollItem":{"id":"newPoll"}}),
            true,
        );
        feed.watching = 1000;
        feed.bind(&owner(8), "B", 5, false);
        assert!(!feed.stream_allowed(10));
        assert!(feed.poll.is_none() && feed.items.is_empty());
        assert_ne!(next["cursor"], feed.snapshot("", "live", 1800)["cursor"]);
    }

    #[test]
    fn bounded_replay_falls_back_to_a_fresh_snapshot_on_gaps() {
        let mut feed = Feed::default();
        feed.bind(&owner(1), "A", 5, false);
        for n in 0..=HISTORY {
            feed.append(&json!({"items":[{"id":n}]}), true);
        }
        assert_eq!(feed.items.len(), HISTORY);
        for cursor in ["", "5.0", "5.502", "bad", "6.1"] {
            let page = feed.snapshot(cursor, "live", 1800);
            assert_eq!(page["snapshot"], true);
            assert_eq!(page["items"].as_array().unwrap().len(), 100);
            assert_eq!(page["items"][0]["id"], HISTORY - 99);
        }
        assert_eq!(
            feed.snapshot("5.500", "live", 1800)["items"],
            json!([{"id":500}])
        );
        let large = json!({"items":[{"text":"a".repeat(HISTORY_BYTES/2)}]});
        feed.append(&large, false);
        feed.append(&large, false);
        assert_eq!(feed.items.len(), 1);
        assert!(feed.bytes <= HISTORY_BYTES);
    }

    #[test]
    fn private_rooms_different_chats_and_owner_poll_tallies_never_enter_the_shared_feed() {
        let mut state = YoutubeState::default();
        state.live_chat_id = "A".into();
        let item = json!({"id":"id","snippet":{"type":"textMessageEvent","liveChatId":"A","displayMessage":"hello"},
            "authorDetails":{"channelId":"UCviewer","displayName":"Viewer"}});
        assert!(state.public_event(&item, "youtube:UC1").is_none());
        state.broadcast_id = "public".into();
        assert!(state.public_event(&item, "youtube:UC1").is_some());
        let poll = json!({"id":"p","snippet":{"type":"pollEvent","pollDetails":{"votes":"1"}}});
        assert!(state.public_event(&poll, "youtube:UC1").is_none());
        state.live_chat_id = "B".into();
        assert!(state.public_event(&item, "youtube:UC1").is_none());
    }
}
