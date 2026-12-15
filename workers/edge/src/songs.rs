//! Song requests in the channel's Durable Object (the rules are in
//! `moomu_core::songs`).
//!
//! `!sr` finds the song on Spotify and adds it straight to the streamer's
//! Spotify queue, then keeps a row here saying who asked for it, because
//! Spotify's queue doesn't. Spotify can't take a song back out of its queue,
//! so removing a request marks it, and Moomu skips it when it comes up.
//!
//! While requests are waiting or one is playing, the alarm reads what
//! Spotify plays every few seconds ([`ChannelDo::run_songs`]) and lines the
//! requests up with it (`core::reconcile`). It reads less often while
//! Moomu Control or the dashboard is open with nothing requested, so they
//! can show what plays, and not at all otherwise.
//!
//! The lists are kept in `config` as JSON: a couple of hundred short rows
//! at most. A YouTube link in `!sr` becomes a Spotify search for its title,
//! read from YouTube's official oEmbed endpoint.

use moomu_core::bot::UserLevel;
use moomu_core::protocol::{Role, ServerFrame};
use moomu_core::songs::{
    self as core, clock, BannedSong, Found, NowPlaying, Song, SongSettings, SongWho, SongsView,
    MAX_BANS,
};
use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

use crate::builtins::Chatter;
use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::spotify::{premium_refusal, spotify_words};
use crate::twitch_api::App;

const LOOKUP_TIMEOUT_MS: u32 = 6_000;
/// Read Spotify this often while a request waits or plays.
const POLL_MS: i64 = 5_000;
/// And this often while Control or the dashboard watches with none.
const WATCH_MS: i64 = 15_000;
/// A page load reads Spotify again only if the last read is older than this.
const FRESH_MS: i64 = 3_000;
/// After Spotify fails to answer, wait this long before asking again.
const BACKOFF_MS: i64 = 30_000;
/// `!voteskip` votes for a song count this long.
const VOTE_WINDOW_MS: i64 = 15 * 60_000;

#[derive(Deserialize)]
struct SkipBody {
    /// The request the caller saw playing; a stale id skips nothing.
    #[serde(default)]
    id: Option<u64>,
}
#[derive(Deserialize)]
struct AddBody {
    query: String,
}
#[derive(Deserialize)]
struct UnbanBody {
    track: String,
}
#[derive(Deserialize)]
struct NumRow {
    n: f64,
}

fn now() -> i64 {
    Date::now().as_millis() as i64
}

fn uri(track: &str) -> String {
    format!("spotify%3Atrack%3A{track}")
}

impl ChannelDo {
    fn json_config<T: serde::de::DeserializeOwned + Default>(&self, key: &str) -> Result<T> {
        Ok(self
            .config(key)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    fn set_json<T: serde::Serialize>(&self, key: &str, v: &T) -> Result<()> {
        self.set_config(key, &serde_json::to_string(v)?)
    }

    pub(crate) fn song_settings(&self) -> Result<SongSettings> {
        self.json_config("song_settings")
    }

    /// Requests still to come up in Spotify, oldest first, removed ones too.
    fn song_requests(&self) -> Result<Vec<Song>> {
        self.json_config("song_requests")
    }

    /// The request Spotify is playing, if what it plays is one.
    fn song_playing(&self) -> Result<Option<Song>> {
        self.json_config("song_playing")
    }

    fn song_now(&self) -> Result<Option<NowPlaying>> {
        self.json_config("song_now")
    }

    fn song_bans(&self) -> Result<Vec<BannedSong>> {
        self.json_config("song_bans")
    }

    fn num_config(&self, key: &str) -> Result<i64> {
        Ok(self.config(key)?.and_then(|v| v.parse().ok()).unwrap_or(0))
    }

    pub(crate) fn songs_view(&self) -> Result<SongsView> {
        let requests = self.song_requests()?;
        let skipping = requests.iter().filter(|s| s.removed).count() as u32;
        Ok(SongsView {
            settings: self.song_settings()?,
            now: self.song_now()?,
            playing: self.song_playing()?.filter(|p| !p.removed),
            requests: requests.into_iter().filter(|s| !s.removed).collect(),
            skipping,
            history: self.json_config("song_history")?,
            spotify: self.spotify_link()?,
            banned: self.song_bans()?,
        })
    }

    /// Tell the dashboard and Moomu Control what changed.
    pub(crate) fn songs_changed(&self) -> Result<SongsView> {
        let view = self.songs_view()?;
        let text = serde_json::to_string(&ServerFrame::Songs(Box::new(view.clone())))?;
        for ws in self.sockets(Role::Feed) {
            let _ = ws.send_with_str(&text);
        }
        Ok(view)
    }

    /// Read what Spotify plays and line the requests up with it. Unless
    /// `force`, a read from the last few seconds is used as it is. Skips a
    /// removed request that came up. Returns whether anything shown changed.
    async fn read_spotify(&self, force: bool) -> Result<bool> {
        let at = now();
        if !force && at - self.num_config("song_read_at")? < FRESH_MS {
            return Ok(false);
        }
        self.set_config("song_read_at", &at.to_string())?;
        let old = self.song_now()?;
        if !self.spotify_connected()? {
            self.set_json("song_now", &None::<NowPlaying>)?;
            return Ok(old.is_some());
        }
        let mut np = match self.spotify_api(Method::Get, "/me/player").await? {
            Ok((200, v)) => core::parse_now(&v, at),
            // Nothing plays, on any device.
            Ok((204, _)) => None,
            _ => {
                self.set_config("song_backoff", &(at + BACKOFF_MS).to_string())?;
                return Ok(false);
            }
        };
        let mut requests = self.song_requests()?;
        let mut playing = self.song_playing()?;
        let mut history: Vec<Song> = self.json_config("song_history")?;
        let r = core::reconcile(
            &mut requests,
            &mut playing,
            &mut history,
            np.as_ref().map(|n| n.track.as_str()),
            at,
        );
        if r.changed {
            self.set_json("song_requests", &requests)?;
            self.set_json("song_playing", &playing)?;
            self.set_json("song_history", &history)?;
        }
        if let Some(n) = np.as_mut() {
            n.request_id = playing
                .as_ref()
                .filter(|p| p.track == n.track)
                .map(|p| p.id);
        }
        if r.skip {
            let _ = self.spotify_api(Method::Post, "/me/player/next").await?;
            // What was read is on its way out, so nothing else skips it
            // twice. Look again soon to see what Spotify moved on to.
            np = None;
            self.set_config("song_read_at", &(at - POLL_MS + 1_500).to_string())?;
        }
        let moved = match (&old, &np) {
            (None, None) => false,
            (Some(a), Some(b)) => {
                let expected = if a.playing {
                    a.position_ms as i64 + (b.at - a.at)
                } else {
                    a.position_ms as i64
                };
                a.track != b.track
                    || a.title != b.title
                    || a.playing != b.playing
                    || a.request_id != b.request_id
                    || (b.position_ms as i64 - expected).abs() > 3_000
            }
            _ => true,
        };
        self.set_json("song_now", &np)?;
        Ok(r.changed || moved)
    }

    /// When the alarm should next read Spotify for song requests.
    pub(crate) fn next_songs_at(&self) -> Result<Option<i64>> {
        if !self.spotify_connected()? {
            return Ok(None);
        }
        let busy = !self.song_requests()?.is_empty() || self.song_playing()?.is_some();
        let watched = self.song_settings()?.enabled && !self.sockets(Role::Feed).is_empty();
        let every = if busy {
            POLL_MS
        } else if watched {
            WATCH_MS
        } else {
            return Ok(None);
        };
        let at = self.num_config("song_read_at")? + every;
        Ok(Some(at.max(self.num_config("song_backoff")?)))
    }

    /// From the alarm: read Spotify if it is due.
    pub(crate) async fn run_songs(&self, at: i64) -> Result<()> {
        if self.next_songs_at()?.is_some_and(|due| due <= at) && self.read_spotify(true).await? {
            self.songs_changed()?;
        }
        Ok(())
    }

    fn next_song_id(&self) -> Result<u64> {
        let id = self
            .config("song_next_id")?
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(1);
        self.set_config("song_next_id", &(id + 1).to_string())?;
        Ok(id)
    }

    /// Mark a track banned on a found song.
    fn with_ban(&self, mut found: Found) -> Result<Found> {
        found.banned = self.song_bans()?.iter().any(|b| b.track == found.track);
        Ok(found)
    }

    /// Put a found song in the streamer's Spotify queue and keep the row
    /// saying who asked. Returns its place among the waiting requests, or
    /// words for chat.
    async fn queue_song(
        &self,
        found: Found,
        by: &str,
        by_id: &str,
    ) -> Result<std::result::Result<usize, String>> {
        match self
            .spotify_api(
                Method::Post,
                &format!("/me/player/queue?uri={}", uri(&found.track)),
            )
            .await?
        {
            Ok((200..=299, _)) => self.set_needs_premium(false)?,
            Ok((status, v)) => {
                if premium_refusal(status, &v) {
                    self.set_needs_premium(true)?;
                    self.songs_changed()?;
                    return Ok(Err(
                        "Song requests need Spotify Premium, which this channel's Spotify doesn't have."
                            .into(),
                    ));
                }
                return Ok(Err(spotify_words(status, &v)));
            }
            Err(m) => return Ok(Err(m)),
        }
        let song = Song {
            id: self.next_song_id()?,
            track: found.track,
            video_id: found.video_id,
            title: found.title,
            author: found.author,
            duration_s: found.duration_s,
            by: by.into(),
            by_id: by_id.into(),
            at: now(),
            removed: false,
        };
        let mut requests = self.song_requests()?;
        requests.push(song);
        self.set_json("song_requests", &requests)?;
        // Read Spotify on the next tick, so the request shows up as playing
        // straight away when nothing else was queued.
        self.set_config("song_read_at", &(now() - POLL_MS + 1_000).to_string())?;
        Ok(Ok(requests.iter().filter(|s| !s.removed).count()))
    }

    /// Take a request out: it is marked, and skipped when Spotify reaches it.
    /// Returns its title. The request playing now is skipped at once.
    async fn remove_request(&self, id: u64) -> Result<Option<String>> {
        let mut requests = self.song_requests()?;
        if let Some(s) = requests.iter_mut().find(|s| s.id == id && !s.removed) {
            s.removed = true;
            let title = s.title.clone();
            self.set_json("song_requests", &requests)?;
            return Ok(Some(title));
        }
        let mut playing = self.song_playing()?;
        if let Some(p) = playing.as_mut().filter(|p| p.id == id && !p.removed) {
            p.removed = true;
            let title = p.title.clone();
            self.set_json("song_playing", &playing)?;
            let _ = self.spotify_api(Method::Post, "/me/player/next").await?;
            self.set_config("song_read_at", &(now() - POLL_MS + 1_500).to_string())?;
            return Ok(Some(title));
        }
        Ok(None)
    }

    /// Skip what Spotify plays now. Words for chat either way.
    async fn skip_now(&self) -> Result<std::result::Result<String, String>> {
        self.read_spotify(false).await?;
        let Some(np) = self.song_now()? else {
            return Ok(Err("Nothing is playing on Spotify.".into()));
        };
        Ok(
            match self.spotify_do(Method::Post, "/me/player/next").await? {
                Ok(_) => {
                    self.set_config("song_read_at", &(now() - POLL_MS + 1_500).to_string())?;
                    Ok(np.title)
                }
                Err(m) => Err(m),
            },
        )
    }

    /// Ban a track from requests: waiting requests for it are taken out,
    /// and it is skipped if it plays now.
    async fn ban_song(&self, ban: BannedSong) -> Result<()> {
        let mut bans = self.song_bans()?;
        if !bans.iter().any(|b| b.track == ban.track) {
            bans.insert(0, ban.clone());
            bans.truncate(MAX_BANS);
            self.set_json("song_bans", &bans)?;
        }
        let mut requests = self.song_requests()?;
        for s in requests.iter_mut().filter(|s| s.track == ban.track) {
            s.removed = true;
        }
        self.set_json("song_requests", &requests)?;
        self.read_spotify(false).await?;
        if self.song_now()?.is_some_and(|n| n.track == ban.track) {
            let _ = self.spotify_api(Method::Post, "/me/player/next").await?;
            self.set_config("song_read_at", &(now() - POLL_MS + 1_500).to_string())?;
        }
        Ok(())
    }

    /// `/songs/...` from the dashboard, team and Moomu Control.
    pub(crate) async fn songs_route(&self, mut req: Request, rest: &[&str]) -> Result<Response> {
        let post = req.method() == Method::Post;
        if let ["spotify", tail @ ..] = rest {
            if let Some(res) = self.spotify_route(&req, post, tail).await? {
                return Ok(res);
            }
            let view = self.songs_changed()?;
            self.schedule().await?;
            return Response::from_json(&view);
        }
        match (post, rest) {
            (false, []) => {
                if self.read_spotify(false).await? {
                    self.songs_changed()?;
                }
                self.schedule().await?;
                return Response::from_json(&self.songs_view()?);
            }
            (true, ["settings"] | ["enabled"] | ["changes"]) => {
                let Ok(mut body) = req.json::<Value>().await else {
                    return Response::error("Those settings could not be read", 400);
                };
                if rest != ["settings"] {
                    let Some(patch) = body.as_object() else {
                        return Response::error("Choose a song request setting to change", 400);
                    };
                    if patch.is_empty()
                        || (rest == ["enabled"]
                            && (patch.len() != 1 || !body["enabled"].is_boolean()))
                    {
                        return Response::error("Choose a song request setting to change", 400);
                    }
                    // Read after the last await. Simultaneous edits in Control and
                    // the browser must only affect the fields that were changed.
                    let mut current = serde_json::to_value(self.song_settings()?)?;
                    for (key, value) in patch {
                        if current.get(key).is_none() {
                            return Response::error("Unknown song request setting", 400);
                        }
                        current[key] = value.clone();
                    }
                    body = current;
                }
                let Ok(s) = serde_json::from_value::<SongSettings>(body) else {
                    return Response::error("Those settings could not be read", 400);
                };
                match s.validated() {
                    Ok(s) => self.set_json("song_settings", &s)?,
                    Err(e) => return Response::error(e.0, 400),
                }
                // songs_changed below broadcasts the complete merged view.
            }
            (true, ["add"]) => {
                let Ok(b) = req.json::<AddBody>().await else {
                    return Response::error("Type a song name or a Spotify link", 400);
                };
                let found = match self.find_song(&b.query).await? {
                    Ok(f) => self.with_ban(f)?,
                    Err(m) => return Response::error(m, 400),
                };
                let (requests, playing) = (self.song_requests()?, self.song_playing()?);
                let settings = SongSettings {
                    max_duration_s: core::MAX_DURATION_S,
                    ..self.song_settings()?
                };
                if let Some(m) =
                    core::refusal(&settings, &requests, playing.as_ref(), &found, "", true)
                {
                    return Response::error(m, 400);
                }
                let id = self.broadcaster_id().unwrap_or_default();
                if let Err(m) = self.queue_song(found, &self.channel_name()?, &id).await? {
                    return Response::error(m, 409);
                }
            }
            (true, ["skip"]) => {
                let b: SkipBody = req.json().await.unwrap_or(SkipBody { id: None });
                let stale = b.id.is_some() && self.song_now()?.and_then(|n| n.request_id) != b.id;
                if !stale {
                    if let Err(m) = self.skip_now().await? {
                        return Response::error(m, 409);
                    }
                }
            }
            (true, ["clear"]) => {
                let mut requests = self.song_requests()?;
                for s in requests.iter_mut() {
                    s.removed = true;
                }
                self.set_json("song_requests", &requests)?;
            }
            (true, ["unban"]) => {
                let Ok(b) = req.json::<UnbanBody>().await else {
                    return Response::error("That could not be read", 400);
                };
                let mut bans = self.song_bans()?;
                bans.retain(|x| x.track != b.track);
                self.set_json("song_bans", &bans)?;
            }
            (true, [id, "remove"]) => {
                let Ok(id) = id.parse::<u64>() else {
                    return Response::error("There is no such song", 404);
                };
                if self.remove_request(id).await?.is_none() {
                    return Response::error("That song already left the queue", 404);
                }
            }
            _ => return Response::error("Not found", 404),
        }
        let view = self.songs_changed()?;
        self.schedule().await?;
        Response::from_json(&view)
    }

    /// What `/{login}/songs` shows: requests only, no viewer ids, and not
    /// what the streamer plays for themselves.
    pub(crate) fn songs_public(&self) -> Result<Value> {
        let v = self.songs_view()?;
        let strip = |s: &Song| json!({ "title": s.title, "author": s.author, "videoId": s.video_id, "track": s.track, "durationS": s.duration_s, "by": s.by });
        let playing = self.song_playing()?;
        let current = v
            .now
            .as_ref()
            .filter(|n| n.request_id.is_some())
            .and(playing.as_ref());
        Ok(json!({
            "enabled": v.settings.enabled,
            "who": v.settings.who,
            "current": current.map(strip),
            "queue": v.requests.iter().map(strip).collect::<Vec<_>>(),
            "playing": current.is_some() && v.now.as_ref().is_some_and(|n| n.playing),
            "positionMs": v.now.as_ref().map_or(0, |n| n.position_ms),
            "at": v.now.as_ref().map_or(0, |n| n.at),
        }))
    }

    /// A YouTube video's title, from YouTube's official oEmbed endpoint.
    async fn youtube_title(&self, id: &str) -> Option<String> {
        let base = self
            .var("MOOMU_LOOKUP_URL")
            .filter(|b| !b.is_empty())
            .map(|b| format!("{b}/youtube"))
            .unwrap_or_else(|| "https://www.youtube.com".into());
        let url = format!(
            "{base}/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D{id}"
        );
        let req = Request::new(&url, Method::Get).ok()?;
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(LOOKUP_TIMEOUT_MS));
        let mut res = Fetch::Request(req).send_with_signal(&signal).await.ok()?;
        if res.status_code() != 200 {
            return None;
        }
        let v: Value = res.json().await.ok()?;
        v["title"].as_str().map(core::search_words)
    }

    /// A link or a search, as one Spotify track. `Err` is worded for chat.
    pub(crate) async fn find_song(
        &self,
        query: &str,
    ) -> Result<std::result::Result<Found, String>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Err(
                "Add a song name or a Spotify link, such as !sr never gonna give you up".into(),
            ));
        }
        if let Some(id) = core::spotify_track(query) {
            return Ok(
                match self
                    .spotify_get(&format!("/tracks/{id}?market=from_token"))
                    .await?
                {
                    Ok(v) if v["is_playable"].as_bool() == Some(false) => {
                        Err("That song can't play on Spotify here.".into())
                    }
                    Ok(v) => core::parse_spotify_track(&v)
                        .ok_or_else(|| "Spotify has no such song.".to_string()),
                    Err(m) => Err(m),
                },
            );
        }
        let words = match core::video_id(query).filter(|_| query.contains("youtu")) {
            Some(id) => match self.youtube_title(&id).await {
                Some(t) => t,
                None => {
                    return Ok(Err(
                        "That YouTube video could not be found. Try the song name.".into(),
                    ))
                }
            },
            None if query.starts_with("http") || query.contains("://") => {
                return Ok(Err(
                    "Use a song name, a Spotify link or a YouTube link.".into()
                ))
            }
            None => query.to_string(),
        };
        let mut q = Url::parse("https://x/").expect("a valid address");
        q.query_pairs_mut()
            .append_pair("q", &words)
            .append_pair("type", "track")
            .append_pair("limit", "1")
            .append_pair("market", "from_token");
        Ok(
            match self
                .spotify_get(&format!("/search?{}", q.query().unwrap_or("")))
                .await?
            {
                Ok(v) => v["tracks"]["items"]
                    .get(0)
                    .and_then(core::parse_spotify_track)
                    .ok_or_else(|| format!("No song on Spotify matches {words}.")),
                Err(m) => Err(m),
            },
        )
    }

    /// Whether a viewer follows the channel. `None` when Twitch can't say.
    pub(crate) async fn follows(&self, user_id: &str) -> Result<Option<bool>> {
        if moomu_core::Platform::of_user_id(user_id) != moomu_core::Platform::Twitch {
            return Ok(None);
        }
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok(None);
        };
        let Ok(token) = self.commands_token().await? else {
            return Ok(None);
        };
        let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Get,
                &format!("/channels/followers?broadcaster_id={broadcaster}&user_id={user_id}"),
                None,
            )
            .await?;
        if status == 401 {
            self.forget_token("commands");
        }
        Ok((status == 200).then(|| v["data"].as_array().is_some_and(|d| !d.is_empty())))
    }

    /// The song request commands in chat.
    pub(crate) async fn song_command(
        &self,
        name: &str,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        let settings = self.song_settings()?;
        let at = format!("@{}", who.name);
        let by_id = who.actor.map(|a| a.id.as_str()).unwrap_or("");
        let text = match name {
            "sr" => return self.sr(args, ask, who).await,
            "song" => {
                self.read_spotify(false).await?;
                match self.song_now()? {
                    Some(n) => {
                        let by = n
                            .request_id
                            .and(self.song_playing()?)
                            .map(|s| format!(", asked for by {}", s.by))
                            .unwrap_or_default();
                        let link = if n.track.is_empty() {
                            String::new()
                        } else {
                            format!(" https://open.spotify.com/track/{}", n.track)
                        };
                        let author = if n.author.is_empty() {
                            String::new()
                        } else {
                            format!(" by {}", n.author)
                        };
                        format!("Now playing: {}{author}{by}.{link}", n.title)
                    }
                    None => "Nothing is playing on Spotify right now.".into(),
                }
            }
            "songlist" => {
                let requests = self.songs_view()?.requests;
                let link = match (self.site()?, self.page_address()?) {
                    (Some(site), Some(login)) => format!(" Full list: {site}/{login}/songs"),
                    _ => String::new(),
                };
                if requests.is_empty() {
                    return Ok(format!("No song requests are waiting.{link}"));
                }
                let next: Vec<String> = requests
                    .iter()
                    .take(3)
                    .enumerate()
                    .map(|(i, s)| format!("{}. {}", i + 1, s.title))
                    .collect();
                let more = if requests.len() > 3 {
                    format!(" and {} more.", requests.len() - 3)
                } else {
                    String::new()
                };
                format!("Next up: {}{more}{link}", next.join(" | "))
            }
            "next" => match self.songs_view()?.requests.first() {
                Some(s) => format!(
                    "Next request: {} by {}, asked for by {}.",
                    s.title, s.author, s.by
                ),
                None => "No song requests are waiting.".into(),
            },
            "pos" => {
                if self
                    .song_playing()?
                    .is_some_and(|p| !p.removed && !by_id.is_empty() && p.by_id == by_id)
                {
                    return Ok(format!("{at} Your song is playing now."));
                }
                let requests = self.songs_view()?.requests;
                match requests
                    .iter()
                    .position(|s| !by_id.is_empty() && s.by_id == by_id)
                {
                    Some(i) => format!(
                        "{at} {} is number {} in the queue.",
                        requests[i].title,
                        i + 1
                    ),
                    None => format!("{at} You have no song waiting."),
                }
            }
            "wrongsong" => {
                let Some(s) = self
                    .songs_view()?
                    .requests
                    .into_iter()
                    .rev()
                    .find(|s| !by_id.is_empty() && s.by_id == by_id)
                else {
                    return Ok(format!("{at} You have no song waiting."));
                };
                if !ask.dry {
                    self.remove_request(s.id).await?;
                    self.songs_changed()?;
                }
                format!("{at} Removed {}.", s.title)
            }
            "voteskip" => return self.voteskip(&settings, ask, who).await,
            "skipsong" => {
                if ask.dry {
                    return Ok(
                        "Skipped the song playing. (Test chat: nothing was skipped.)".into(),
                    );
                }
                match self.skip_now().await? {
                    Ok(title) => format!("Skipped {title}."),
                    Err(m) => m,
                }
            }
            "play" | "pause" => {
                if ask.dry {
                    return Ok(format!(
                        "Spotify would {name}. (Test chat: nothing changed.)"
                    ));
                }
                match self
                    .spotify_do(Method::Put, &format!("/me/player/{name}"))
                    .await?
                {
                    Ok(_) => {
                        self.set_config("song_read_at", "0")?;
                        if name == "play" {
                            "Spotify is playing."
                        } else {
                            "Spotify is paused."
                        }
                        .into()
                    }
                    Err(m) => m,
                }
            }
            "vol" => return self.vol(args, ask).await,
            "songlike" => {
                if self.spotify_link()?.needs_reconnect {
                    return Ok(
                        "Connect Spotify again on the Song requests page so !songlike can save songs."
                            .into(),
                    );
                }
                self.read_spotify(false).await?;
                let Some(n) = self.song_now()?.filter(|n| !n.track.is_empty()) else {
                    return Ok("Nothing is playing on Spotify right now.".into());
                };
                if ask.dry {
                    return Ok(format!(
                        "Saved {} to Liked Songs. (Test chat: nothing was saved.)",
                        n.title
                    ));
                }
                match self
                    .spotify_do(Method::Put, &format!("/me/library?uris={}", uri(&n.track)))
                    .await?
                {
                    Ok(_) => format!("Saved {} to Liked Songs.", n.title),
                    Err(m) => m,
                }
            }
            "bansong" => {
                let ban = if args.is_empty() {
                    self.read_spotify(false).await?;
                    match self.song_now()?.filter(|n| !n.track.is_empty()) {
                        Some(n) => BannedSong {
                            track: n.track,
                            title: n.title,
                            author: n.author,
                        },
                        None => return Ok("Nothing is playing on Spotify right now.".into()),
                    }
                } else {
                    match self.find_song(&args.join(" ")).await? {
                        Ok(f) => BannedSong {
                            track: f.track,
                            title: f.title,
                            author: f.author,
                        },
                        Err(m) => return Ok(format!("{at} {m}")),
                    }
                };
                let title = ban.title.clone();
                if !ask.dry {
                    self.ban_song(ban).await?;
                    self.songs_changed()?;
                }
                format!("{title} can't be requested any more.")
            }
            "togglesr" => {
                let on = !settings.enabled;
                if !ask.dry {
                    self.set_json(
                        "song_settings",
                        &SongSettings {
                            enabled: on,
                            ..settings
                        },
                    )?;
                    self.songs_changed()?;
                }
                if on {
                    "Song requests are on."
                } else {
                    "Song requests are off."
                }
                .into()
            }
            _ => String::new(),
        };
        if !ask.dry {
            self.schedule().await?;
        }
        Ok(text)
    }

    async fn sr(&self, args: &[String], ask: &Ask<'_>, who: &Chatter<'_>) -> Result<String> {
        let settings = self.song_settings()?;
        let at = format!("@{}", who.name);
        let by_id = who.actor.map(|a| a.id.as_str()).unwrap_or("");
        let is_mod = ask.level >= UserLevel::Moderator;
        if !settings.enabled {
            return Ok(format!("{at} Song requests are off right now."));
        }
        if !settings.service.ready() {
            return Ok(format!(
                "{at} Song requests through {} aren't ready yet.",
                settings.service.name()
            ));
        }
        if settings.live_only
            && !is_mod
            && !self.live_session()?.is_some_and(|s| s.has(who.platform))
        {
            return Ok(format!("{at} Song requests open when the stream is live."));
        }
        let need = match settings.who {
            SongWho::Everyone | SongWho::Followers => UserLevel::Everyone,
            SongWho::Subscriber => UserLevel::Subscriber,
            SongWho::Vip => UserLevel::Vip,
            SongWho::Moderator => UserLevel::Moderator,
        };
        if ask.level < need {
            let who = match settings.who {
                SongWho::Subscriber => "subscribers, members, VIPs and moderators",
                SongWho::Vip => "VIPs and moderators",
                _ => "moderators",
            };
            return Ok(format!("{at} Song requests are for {who} right now."));
        }
        if settings.who == SongWho::Followers
            && ask.level < UserLevel::Subscriber
            && !by_id.is_empty()
        {
            if who.platform != moomu_core::Platform::Twitch {
                return Ok(format!("{at} Song requests here are limited to subscribers, members, VIPs and moderators."));
            }
            match self.follows(by_id).await? {
                Some(true) => {}
                Some(false) => return Ok(format!("{at} Follow the channel to request songs.")),
                None => {
                    return Ok(format!(
                        "{at} Twitch could not say if you follow. Try again in a minute."
                    ))
                }
            }
        }
        let found = match self.find_song(&args.join(" ")).await? {
            Ok(f) => self.with_ban(f)?,
            Err(m) => return Ok(format!("{at} {m}")),
        };
        let (requests, playing) = (self.song_requests()?, self.song_playing()?);
        if let Some(m) = core::refusal(
            &settings,
            &requests,
            playing.as_ref(),
            &found,
            by_id,
            is_mod,
        ) {
            return Ok(format!("{at} {m}"));
        }
        let length = if found.duration_s > 0 {
            format!(" ({})", clock(found.duration_s))
        } else {
            String::new()
        };
        let title = found.title.clone();
        if ask.dry {
            return Ok(format!(
                "{at} Added {title}{length}. (Test chat: nothing was queued.)"
            ));
        }
        let place = match self.queue_song(found, who.name, by_id).await? {
            Ok(n) => n,
            Err(m) => return Ok(format!("{at} {m}")),
        };
        self.songs_changed()?;
        self.schedule().await?;
        Ok(if place <= 1 {
            format!("{at} Added {title}{length}. It's next in Spotify's queue.")
        } else {
            format!("{at} Added {title}{length}, number {place} in the queue.")
        })
    }

    async fn vol(&self, args: &[String], ask: &Ask<'_>) -> Result<String> {
        let Some(arg) = args.first() else {
            return Ok(match self.spotify_api(Method::Get, "/me/player").await? {
                Ok((200, v)) => match v["device"]["volume_percent"].as_u64() {
                    Some(n) => format!("Spotify's volume is {n}%."),
                    None => "The Spotify device playing now has no volume Moomu can read.".into(),
                },
                Ok((204, _)) => "Spotify isn't playing on any device right now.".into(),
                Ok((status, v)) => spotify_words(status, &v),
                Err(m) => m,
            });
        };
        let Some(n) = arg
            .trim_end_matches('%')
            .parse::<u32>()
            .ok()
            .filter(|n| *n <= 100)
        else {
            return Ok("Set the volume with a number from 0 to 100, such as !vol 40.".into());
        };
        if ask.dry {
            return Ok(format!(
                "Spotify's volume would be {n}%. (Test chat: nothing changed.)"
            ));
        }
        Ok(
            match self
                .spotify_do(
                    Method::Put,
                    &format!("/me/player/volume?volume_percent={n}"),
                )
                .await?
            {
                Ok(_) => format!("Spotify's volume is now {n}%."),
                Err(m) => m,
            },
        )
    }

    /// Chat votes to skip what plays. Votes are for one track, so they
    /// reset when the song changes.
    async fn voteskip(
        &self,
        settings: &SongSettings,
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        self.read_spotify(false).await?;
        let Some(np) = self.song_now()?.filter(|n| !n.track.is_empty()) else {
            return Ok("Nothing is playing on Spotify right now.".into());
        };
        let need = settings.voteskip_votes.max(1) as usize;
        if ask.dry {
            return Ok(format!("Vote to skip {}: 1 of {need}.", np.title));
        }
        let voter = who.actor.map_or("test".to_string(), |a| a.id.clone());
        let prefix = format!("vs:{}:", np.track);
        self.sql.exec(
            "DELETE FROM bot_cooldowns WHERE key LIKE 'vs:%' AND (at < ? OR substr(key, 1, ?) <> ?)",
            vec![
                (ask.now - VOTE_WINDOW_MS).into(),
                (prefix.len() as i64).into(),
                prefix.as_str().into(),
            ],
        )?;
        self.mark_used(&format!("{prefix}{voter}"), ask.now)?;
        let votes = self
            .sql
            .exec(
                "SELECT COUNT(*) AS n FROM bot_cooldowns WHERE substr(key, 1, ?) = ?",
                vec![(prefix.len() as i64).into(), prefix.as_str().into()],
            )?
            .to_array::<NumRow>()?
            .first()
            .map_or(0, |r| r.n as usize);
        if votes < need {
            return Ok(format!("Vote to skip {}: {votes} of {need}.", np.title));
        }
        self.sql.exec(
            "DELETE FROM bot_cooldowns WHERE substr(key, 1, ?) = ?",
            vec![(prefix.len() as i64).into(), prefix.as_str().into()],
        )?;
        let out = match self.skip_now().await? {
            Ok(title) => format!("Chat voted to skip {title}."),
            Err(m) => m,
        };
        self.schedule().await?;
        Ok(out)
    }
}
