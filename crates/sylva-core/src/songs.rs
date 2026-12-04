//! Song requests: viewers ask for a song with `!sr`, and Sylva puts it
//! straight into the streamer's own Spotify queue.
//!
//! Who owns what:
//! * Spotify owns the playback queue. Its Web API can add to the queue but
//!   has no way to take a song out of it, so a removed request stays in
//!   Spotify's queue and Sylva skips it when it comes up.
//! * Sylva keeps the list of requests (who asked for what) in the channel's
//!   Durable Object, because Spotify's queue does not say who added a song.
//!   [`reconcile`] lines that list up with what Spotify is playing.
//!
//! Nothing here touches the network. The Worker looks songs up on Spotify
//! (with the streamer's own Spotify sign in) and hands the answers to
//! [`parse_spotify_track`] and [`parse_now`]. YouTube links still work in
//! `!sr`: their title is searched on Spotify.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::alerts::Invalid;

pub const MAX_QUEUE: u32 = 200;
pub const MAX_PER_USER: u32 = 20;
/// The longest song a streamer may allow, in seconds (one hour).
pub const MAX_DURATION_S: u32 = 3600;
/// How many finished songs the dashboard can show.
pub const HISTORY: usize = 20;
/// A request that has not come up in this long is forgotten: the streamer
/// most likely cleared their Spotify queue.
pub const PENDING_TTL_MS: i64 = 6 * 3600 * 1000;

/// Who may request songs. Unlike other commands this has a followers step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SongWho {
    Everyone,
    Followers,
    Subscriber,
    Vip,
    Moderator,
}

/// Where requested songs go. Only Spotify works so far; the others are
/// listed so the page can show them as coming.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SongService {
    #[default]
    Spotify,
    Youtube,
    Soundcloud,
}

impl SongService {
    pub fn ready(self) -> bool {
        self == SongService::Spotify
    }

    pub fn name(self) -> &'static str {
        match self {
            SongService::Spotify => "Spotify",
            SongService::Youtube => "YouTube",
            SongService::Soundcloud => "SoundCloud",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSettings {
    /// Off until the streamer turns song requests on.
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub service: SongService,
    #[serde(default = "everyone")]
    pub who: SongWho,
    /// Songs waiting at most.
    #[serde(default = "d_queue")]
    pub max_queue: u32,
    /// Songs one viewer may have waiting at once. Moderators have no limit.
    #[serde(default = "d_per_user")]
    pub max_per_user: u32,
    /// The longest song accepted, in seconds.
    #[serde(default = "d_duration")]
    pub max_duration_s: u32,
    /// Take requests only while the stream is live.
    #[serde(default)]
    pub live_only: bool,
    /// Votes `!voteskip` needs to skip the song playing.
    #[serde(default = "d_votes")]
    pub voteskip_votes: u32,
}

/// The most votes `!voteskip` can be set to need.
pub const MAX_VOTESKIP: u32 = 50;

fn d_votes() -> u32 {
    3
}

fn everyone() -> SongWho {
    SongWho::Everyone
}
fn d_queue() -> u32 {
    50
}
fn d_per_user() -> u32 {
    3
}
fn d_duration() -> u32 {
    600
}

impl Default for SongSettings {
    fn default() -> Self {
        SongSettings {
            enabled: false,
            service: SongService::Spotify,
            who: SongWho::Everyone,
            max_queue: d_queue(),
            max_per_user: d_per_user(),
            max_duration_s: d_duration(),
            live_only: false,
            voteskip_votes: d_votes(),
        }
    }
}

impl SongSettings {
    pub fn validated(self) -> Result<SongSettings, Invalid> {
        if !self.service.ready() {
            return Err(Invalid(format!(
                "{} song requests are not ready yet. Use Spotify for now.",
                self.service.name()
            )));
        }
        if self.max_queue == 0 || self.max_queue > MAX_QUEUE {
            return Err(Invalid(format!(
                "The queue can hold 1 to {MAX_QUEUE} songs"
            )));
        }
        if self.max_per_user == 0 || self.max_per_user > MAX_PER_USER {
            return Err(Invalid(format!(
                "Each viewer can have 1 to {MAX_PER_USER} songs waiting"
            )));
        }
        if self.voteskip_votes == 0 || self.voteskip_votes > MAX_VOTESKIP {
            return Err(Invalid(format!(
                "!voteskip can need 1 to {MAX_VOTESKIP} votes"
            )));
        }
        if self.max_duration_s < 30 || self.max_duration_s > MAX_DURATION_S {
            return Err(Invalid(
                "The longest song can be 30 seconds to 1 hour".into(),
            ));
        }
        Ok(self)
    }
}

/// One requested song.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    /// Given by the server, never reused in a channel.
    pub id: u64,
    /// The Spotify track id (22 characters).
    #[serde(default)]
    pub track: String,
    /// The YouTube video id, only on songs queued before Spotify.
    #[serde(default)]
    pub video_id: String,
    pub title: String,
    /// The artists.
    #[serde(default)]
    pub author: String,
    pub duration_s: u32,
    /// Display name of the viewer who asked, or the streamer's.
    pub by: String,
    /// Their Twitch user id, for per-viewer limits and `!wrongsong`.
    #[serde(default)]
    pub by_id: String,
    pub at: i64,
    /// Taken out by the streamer or a moderator. It is still in Spotify's
    /// queue (Spotify can't take songs out), so Sylva skips it there.
    #[serde(default)]
    pub removed: bool,
}

/// What the streamer's Spotify is playing, as Sylva last read it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    /// The Spotify track id. Empty for an episode or an ad.
    #[serde(default)]
    pub track: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    pub duration_ms: u64,
    pub position_ms: u64,
    pub playing: bool,
    /// The request this is, when it is one.
    #[serde(default)]
    pub request_id: Option<u64>,
    /// Server time of the reading, for moving the position on between reads.
    pub at: i64,
}

/// Everything a song requests page or Sylva Control needs.
///
/// The field names differ from the old queue Sylva Control played from
/// (`current`, `queue`, `playback`), so an older Control never starts a song.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongsView {
    pub settings: SongSettings,
    /// What Spotify plays now, request or not. `None` when nothing plays,
    /// Spotify is closed or not connected.
    pub now: Option<NowPlaying>,
    /// The request playing now, when what Spotify plays is one: who asked.
    #[serde(default)]
    pub playing: Option<Song>,
    /// Requests still to come up, oldest first. Removed ones are left out.
    pub requests: Vec<Song>,
    /// Removed requests still in Spotify's queue, to be skipped.
    #[serde(default)]
    pub skipping: u32,
    /// Recently played requests, newest first.
    #[serde(default)]
    pub history: Vec<Song>,
    #[serde(default)]
    pub spotify: SpotifyLink,
    /// Songs that can't be requested.
    #[serde(default)]
    pub banned: Vec<BannedSong>,
}

/// The streamer's Spotify connection, as pages show it. Tokens never leave
/// the server.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyLink {
    /// This Sylva server has a Spotify app set up.
    pub ready: bool,
    /// The Spotify account's display name, when connected.
    pub name: Option<String>,
    /// The last request failed because the account is not on Spotify
    /// Premium, which adding to the queue needs.
    #[serde(default)]
    pub needs_premium: bool,
    /// The sign in predates `!songlike`, so Spotify won't let Sylva save
    /// songs to Liked Songs until the streamer connects again.
    #[serde(default)]
    pub needs_reconnect: bool,
}

/// One song kept out of requests with `!bansong` or the dashboard.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BannedSong {
    pub track: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
}

/// The most songs a channel can ban.
pub const MAX_BANS: usize = 500;

/// Why a request was refused, worded for chat. `requests` is every request
/// still to come up, removed ones too: a removed song is still in Spotify's
/// queue, so asking for it again would be skipped with it.
pub fn refusal(
    settings: &SongSettings,
    requests: &[Song],
    current: Option<&Song>,
    found: &Found,
    by_id: &str,
    is_mod: bool,
) -> Option<String> {
    if found.banned {
        return Some("That song can't be requested here.".into());
    }
    if found.live {
        return Some("Live streams can't be requested.".into());
    }
    if found.duration_s > settings.max_duration_s {
        return Some(format!(
            "That song is {}, longer than the {} limit.",
            clock(found.duration_s),
            clock(settings.max_duration_s)
        ));
    }
    let waiting = || requests.iter().filter(|s| !s.removed);
    if waiting().count() as u32 >= settings.max_queue {
        return Some("The song queue is full. Try again later.".into());
    }
    let dup = requests.iter().chain(current).any(|s| {
        if found.track.is_empty() {
            s.video_id == found.video_id
        } else {
            s.track == found.track
        }
    });
    if dup {
        return Some("That song is already in the queue.".into());
    }
    if !is_mod && !by_id.is_empty() {
        let mine = waiting().filter(|s| s.by_id == by_id).count() as u32;
        if mine >= settings.max_per_user {
            return Some(format!(
                "You already have {mine} song{} waiting. Wait for one to play first.",
                if mine == 1 { "" } else { "s" }
            ));
        }
    }
    None
}

/// What [`reconcile`] found.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Reconciled {
    /// The request list, the request playing or the history changed.
    pub changed: bool,
    /// The request playing now was removed: tell Spotify to skip it.
    pub skip: bool,
}

/// Line Sylva's requests up with the track Spotify plays now (`None` when
/// nothing plays or Spotify can't be read, which changes nothing).
///
/// Requests go into Spotify's queue in the order they were asked for, so
/// when Spotify plays the track of a waiting request, that request is up
/// and every one before it has had its turn. When Spotify moves on to a
/// track that is no request, the request that was playing is done.
/// Finished requests go to `history` unless they were removed.
pub fn reconcile(
    pending: &mut Vec<Song>,
    current: &mut Option<Song>,
    history: &mut Vec<Song>,
    track: Option<&str>,
    now: i64,
) -> Reconciled {
    let mut out = Reconciled::default();
    let before = pending.len();
    pending.retain(|s| now - s.at < PENDING_TTL_MS);
    out.changed = pending.len() != before;
    let Some(track) = track.filter(|t| !t.is_empty()) else {
        return out;
    };
    if let Some(c) = current.as_ref() {
        if c.track == track {
            out.skip = c.removed;
            return out;
        }
    }
    let mut finish = |s: Song| {
        if !s.removed {
            history.insert(0, s);
            history.truncate(HISTORY);
        }
    };
    if let Some(done) = current.take() {
        finish(done);
        out.changed = true;
    }
    if let Some(i) = pending.iter().position(|s| s.track == track) {
        for s in pending.drain(..i) {
            finish(s);
        }
        let up = pending.remove(0);
        out.skip = up.removed;
        *current = Some(up);
        out.changed = true;
    }
    out
}

/// Read `GET /me/player` (an empty answer means nothing plays).
pub fn parse_now(v: &Value, at: i64) -> Option<NowPlaying> {
    let item = v.get("item").filter(|i| i.is_object())?;
    let episode = item["type"].as_str() == Some("episode");
    let author = if episode {
        item["show"]["name"].as_str().unwrap_or("").to_string()
    } else {
        item["artists"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x["name"].as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default()
    };
    Some(NowPlaying {
        track: if episode {
            String::new()
        } else {
            item["id"]
                .as_str()
                .filter(|s| is_track(s))
                .unwrap_or("")
                .to_string()
        },
        title: item["name"].as_str().unwrap_or("Untitled").to_string(),
        author,
        duration_ms: item["duration_ms"].as_u64().unwrap_or(0),
        position_ms: v["progress_ms"].as_u64().unwrap_or(0),
        playing: v["is_playing"].as_bool().unwrap_or(false),
        request_id: None,
        at,
    })
}

/// A track Spotify reports, playing now or waiting in its queue.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Heard {
    /// The track id Spotify gives.
    pub track: String,
    /// The id it was asked for by, when Spotify relinked it to another
    /// copy that plays in the streamer's country.
    pub linked: String,
    pub title: String,
    pub author: String,
}

impl Heard {
    /// Read a track object from `/me/player` or `/me/player/queue`. An
    /// episode or a local file is `None`.
    pub fn parse(item: &Value) -> Option<Heard> {
        let track = item["id"].as_str().filter(|s| is_track(s))?;
        Some(Heard {
            track: track.to_string(),
            linked: item["linked_from"]["id"]
                .as_str()
                .filter(|s| is_track(s))
                .unwrap_or("")
                .to_string(),
            title: item["name"].as_str().unwrap_or("").to_string(),
            author: item["artists"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x["name"].as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default(),
        })
    }

    /// Whether this is the song a request asked for: the same track id,
    /// the id Spotify relinked it from, or the same title by the same
    /// artists (another copy of the song, such as one from a re-release).
    pub fn is(&self, s: &Song) -> bool {
        if s.track.is_empty() {
            return false;
        }
        let fold = |t: &str| t.trim().to_lowercase();
        s.track == self.track
            || (!self.linked.is_empty() && s.track == self.linked)
            || (!self.title.is_empty()
                && fold(&s.title) == fold(&self.title)
                && fold(&s.author) == fold(&self.author))
    }
}

/// The track id [`reconcile`] should look for: the request's own id when
/// what Spotify plays is a request under another id, else Spotify's.
pub fn request_track(pending: &[Song], current: Option<&Song>, heard: &Heard) -> String {
    current
        .into_iter()
        .chain(pending.iter())
        .find(|s| heard.is(s))
        .map_or_else(|| heard.track.clone(), |s| s.track.clone())
}

/// How long after a request is asked for Spotify's queue may still leave
/// it out, while Spotify catches up with the add.
pub const QUEUE_GRACE_MS: i64 = 20_000;

/// How many upcoming tracks `/me/player/queue` lists at most.
pub const QUEUE_LIST: usize = 20;

/// Take out the requests Spotify's queue no longer holds: they played or
/// were skipped between two reads, so [`reconcile`] never saw them come up.
///
/// `queue` is Spotify's upcoming list, without what plays now. Every
/// request still to play is in it, ahead of the album or playlist that
/// plays after, so it is cut short only when it ends on a request. Removed
/// requests are still in Spotify's queue too, and count like the others.
/// Requests that played go to `history`; removed ones are dropped.
pub fn drop_gone(
    pending: &mut Vec<Song>,
    history: &mut Vec<Song>,
    queue: &[Heard],
    now: i64,
) -> bool {
    let mut used = vec![false; queue.len()];
    let mut queued = vec![false; pending.len()];
    // Match from the end: of two asks for one song, the later is the one
    // still waiting.
    for (i, s) in pending.iter().enumerate().rev() {
        if let Some(j) = (0..queue.len()).rev().find(|&j| !used[j] && queue[j].is(s)) {
            used[j] = true;
            queued[i] = true;
        }
    }
    let last_queued = queued.iter().rposition(|&q| q);
    // A full list that ends on a request may hold back later requests.
    let cut = queue.len() >= QUEUE_LIST && used.last() == Some(&true);
    let gone: Vec<bool> = pending
        .iter()
        .enumerate()
        .map(|(i, s)| {
            !queued[i]
                && now - s.at >= QUEUE_GRACE_MS
                && !(cut && last_queued.is_some_and(|l| i > l))
        })
        .collect();
    if !gone.contains(&true) {
        return false;
    }
    let mut keep = Vec::with_capacity(pending.len());
    for (s, g) in pending.drain(..).zip(gone) {
        if !g {
            keep.push(s);
        } else if !s.removed {
            history.insert(0, s);
        }
    }
    history.truncate(HISTORY);
    *pending = keep;
    true
}

/// "3:07", "1:02:03".
pub fn clock(secs: u32) -> String {
    let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

/// "3:07" or "1:02:03" to seconds.
pub fn parse_clock(text: &str) -> Option<u32> {
    let mut total = 0u32;
    for part in text.trim().split(':') {
        let n: u32 = part.parse().ok()?;
        total = total.checked_mul(60)?.checked_add(n)?;
    }
    Some(total)
}

fn is_id(s: &str) -> bool {
    s.len() == 11
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The video id in a YouTube link or a bare id: youtube.com/watch?v=,
/// youtu.be/, /shorts/, /embed/, /live/, music.youtube.com and m.youtube.com.
pub fn video_id(input: &str) -> Option<String> {
    let t = input.trim().trim_start_matches('<').trim_end_matches('>');
    if is_id(t) {
        return Some(t.to_string());
    }
    let rest = t
        .strip_prefix("https://")
        .or_else(|| t.strip_prefix("http://"))
        .unwrap_or(t);
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    let host = host.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let path = path.split('#').next().unwrap_or("");
    let candidate = match host {
        "youtu.be" => path.split('/').next().map(str::to_string),
        "youtube.com" | "m.youtube.com" | "music.youtube.com" => {
            let mut segs = path.split('/');
            match segs.next() {
                Some("watch") => query
                    .split('&')
                    .find_map(|kv| kv.strip_prefix("v="))
                    .map(str::to_string),
                Some("shorts" | "embed" | "live" | "v") => segs.next().map(str::to_string),
                _ => None,
            }
        }
        _ => None,
    }?;
    is_id(&candidate).then_some(candidate)
}

/// A song found on Spotify (or, before Spotify, YouTube), before it joins the queue.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    #[serde(default)]
    pub track: String,
    #[serde(default)]
    pub video_id: String,
    pub title: String,
    pub author: String,
    pub duration_s: u32,
    pub live: bool,
    /// On the channel's ban list (filled in by the Worker).
    #[serde(default)]
    pub banned: bool,
}

/// Read a YouTube `youtubei/v1/player` answer. `Err` carries words for chat.
pub fn parse_player(v: &Value) -> Result<Found, String> {
    let status = v["playabilityStatus"]["status"].as_str().unwrap_or("");
    let d = &v["videoDetails"];
    let id = d["videoId"].as_str().unwrap_or("");
    if !is_id(id) {
        return Err(match status {
            "LOGIN_REQUIRED" => {
                "YouTube says that video needs a sign in, so it can't be played.".into()
            }
            _ => "That video could not be found.".into(),
        });
    }
    if status != "OK" && status != "LOGIN_REQUIRED" {
        return Err("YouTube won't play that video outside its site.".into());
    }
    if v["playabilityStatus"]["playableInEmbed"].as_bool() == Some(false) {
        return Err("That video's owner does not let it play outside YouTube.".into());
    }
    Ok(Found {
        track: String::new(),
        video_id: id.into(),
        title: d["title"].as_str().unwrap_or("Untitled").into(),
        author: d["author"].as_str().unwrap_or("").into(),
        duration_s: d["lengthSeconds"]
            .as_str()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0),
        live: d["isLive"].as_bool().unwrap_or(false)
            || (d["isLiveContent"].as_bool() == Some(true)
                && d["lengthSeconds"].as_str() == Some("0")),
        banned: false,
    })
}

/// The first video in a YouTube `youtubei/v1/search` answer.
pub fn parse_search(v: &Value) -> Option<Found> {
    let mut stack = vec![v];
    while let Some(n) = stack.pop() {
        match n {
            Value::Object(m) => {
                if let Some(r) = m.get("videoRenderer") {
                    if let Some(f) = renderer(r) {
                        return Some(f);
                    }
                }
                // Keep YouTube's order: push in reverse so the first child pops first.
                let kids: Vec<&Value> = m.values().collect();
                stack.extend(kids.into_iter().rev());
            }
            Value::Array(a) => stack.extend(a.iter().rev()),
            _ => {}
        }
    }
    None
}

fn text(v: &Value) -> String {
    if let Some(s) = v["simpleText"].as_str() {
        return s.into();
    }
    v["runs"]
        .as_array()
        .map(|r| r.iter().filter_map(|x| x["text"].as_str()).collect())
        .unwrap_or_default()
}

fn renderer(r: &Value) -> Option<Found> {
    let id = r["videoId"].as_str().filter(|s| is_id(s))?;
    // Live streams and premieres have no length.
    let length = text(&r["lengthText"]);
    let duration_s = parse_clock(&length).unwrap_or(0);
    Some(Found {
        track: String::new(),
        video_id: id.into(),
        title: text(&r["title"]),
        author: text(&r["ownerText"]),
        duration_s,
        live: length.is_empty(),
        banned: false,
    })
}

fn is_track(s: &str) -> bool {
    s.len() == 22 && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// The track id in a Spotify link (open.spotify.com/track/..., with or
/// without an `intl-xx` part) or a `spotify:track:` address.
pub fn spotify_track(input: &str) -> Option<String> {
    let t = input.trim().trim_start_matches('<').trim_end_matches('>');
    if let Some(id) = t.strip_prefix("spotify:track:") {
        return is_track(id).then(|| id.to_string());
    }
    let rest = t
        .strip_prefix("https://")
        .or_else(|| t.strip_prefix("http://"))
        .unwrap_or(t);
    let (host, path) = rest.split_once('/')?;
    if !host.eq_ignore_ascii_case("open.spotify.com") {
        return None;
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    let mut segs = path.split('/').filter(|s| !s.starts_with("intl-"));
    match (segs.next(), segs.next()) {
        (Some("track"), Some(id)) if is_track(id) => Some(id.to_string()),
        _ => None,
    }
}

/// Read a Spotify track object (`/v1/tracks/{id}`, or one search result).
pub fn parse_spotify_track(v: &Value) -> Option<Found> {
    let id = v["id"].as_str().filter(|s| is_track(s))?;
    let author = v["artists"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| x["name"].as_str())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    Some(Found {
        track: id.into(),
        video_id: String::new(),
        title: v["name"].as_str().unwrap_or("Untitled").into(),
        author,
        duration_s: (v["duration_ms"].as_u64().unwrap_or(0) / 1000) as u32,
        live: false,
        banned: false,
    })
}

/// A YouTube title as Spotify search words: drops the bits in brackets
/// that YouTube adds ("(Official Video)", "[Lyrics]", "| 4K").
pub fn search_words(title: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for c in title.split('|').next().unwrap_or(title).chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    let words: Vec<&str> = out
        .split_whitespace()
        .filter(|w| *w != "-" && !w.eq_ignore_ascii_case("ft.") && !w.eq_ignore_ascii_case("feat."))
        .collect();
    if words.is_empty() {
        title.trim().to_string()
    } else {
        words.join(" ")
    }
}

/// The link chat and pages show for a song.
pub fn song_link(s: &Song) -> String {
    if s.track.is_empty() {
        format!("https://youtu.be/{}", s.video_id)
    } else {
        format!("https://open.spotify.com/track/{}", s.track)
    }
}

/// The PKCE challenge for a verifier: base64url (no padding) of its SHA-256.
pub fn pkce_challenge(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    crate::media::b64_encode(&Sha256::digest(verifier.as_bytes()))
        .replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_ids_in_links() {
        let id = Some("dQw4w9WgXcQ".to_string());
        for link in [
            "dQw4w9WgXcQ",
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=10",
            "youtu.be/dQw4w9WgXcQ?si=abc",
            "https://m.youtube.com/shorts/dQw4w9WgXcQ",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=x",
            "<https://www.youtube.com/embed/dQw4w9WgXcQ>",
        ] {
            assert_eq!(video_id(link), id, "{link}");
        }
        assert_eq!(video_id("never gonna give you up"), None);
        assert_eq!(video_id("https://example.com/watch?v=dQw4w9WgXcQ"), None);
        assert_eq!(video_id("https://youtube.com/watch?v=short"), None);
    }

    #[test]
    fn clocks() {
        assert_eq!(clock(187), "3:07");
        assert_eq!(clock(3723), "1:02:03");
        assert_eq!(parse_clock("3:07"), Some(187));
        assert_eq!(parse_clock("1:02:03"), Some(3723));
        assert_eq!(parse_clock(""), None);
    }

    fn song(id: u64, by: &str) -> Song {
        Song {
            id,
            track: String::new(),
            video_id: format!("vid{id:08}"),
            title: format!("Song {id}"),
            author: String::new(),
            duration_s: 200,
            by: by.into(),
            by_id: by.into(),
            at: 0,
            removed: false,
        }
    }

    fn found(id: &str, secs: u32) -> Found {
        Found {
            track: String::new(),
            video_id: id.into(),
            title: "T".into(),
            author: "A".into(),
            duration_s: secs,
            live: false,
            banned: false,
        }
    }

    #[test]
    fn refuses_by_the_rules() {
        let s = SongSettings {
            max_per_user: 2,
            max_queue: 3,
            ..Default::default()
        };
        let q = vec![song(1, "a"), song(2, "a")];
        assert!(refusal(&s, &q, None, &found("x", 200), "b", false).is_none());
        assert!(refusal(&s, &q, None, &found("x", 200), "a", false)
            .unwrap()
            .contains("2 songs"));
        assert!(refusal(&s, &q, None, &found("x", 200), "a", true).is_none());
        assert!(refusal(&s, &q, None, &found("x", 9999), "b", false)
            .unwrap()
            .contains("longer"));
        assert!(
            refusal(&s, &q, None, &found("vid00000001", 200), "b", false)
                .unwrap()
                .contains("already")
        );
        let full = vec![song(1, "a"), song(2, "b"), song(3, "c")];
        assert!(refusal(&s, &full, None, &found("x", 200), "d", false)
            .unwrap()
            .contains("full"));
    }

    fn req(id: u64, track: &str) -> Song {
        Song {
            track: track.into(),
            ..song(id, "a")
        }
    }

    fn ids(list: &[Song]) -> Vec<u64> {
        list.iter().map(|s| s.id).collect()
    }

    #[test]
    fn removed_songs_still_count_as_queued() {
        let s = SongSettings::default();
        let mut gone = song(1, "a");
        gone.removed = true;
        // Asking again for a removed song would be skipped with it.
        assert!(refusal(
            &s,
            &[gone.clone()],
            None,
            &found("vid00000001", 200),
            "b",
            false
        )
        .unwrap()
        .contains("already"));
        // It no longer takes up the viewer's turns.
        let s = SongSettings {
            max_per_user: 1,
            ..s
        };
        assert!(refusal(&s, &[gone], None, &found("x", 200), "a", false).is_none());
    }

    #[test]
    fn follows_spotify() {
        let mut pending = vec![req(1, "t1"), req(2, "t2"), req(3, "t3")];
        let (mut current, mut history) = (None, vec![]);
        // The streamer's own music plays: nothing moves.
        let r = reconcile(&mut pending, &mut current, &mut history, Some("mine"), 0);
        assert_eq!(r, Reconciled::default());
        // The first request comes up.
        let r = reconcile(&mut pending, &mut current, &mut history, Some("t1"), 0);
        assert!(r.changed && !r.skip);
        assert_eq!(
            (current.as_ref().map(|s| s.id), ids(&pending)),
            (Some(1), vec![2, 3])
        );
        // Still playing, or paused with nothing to read: no change.
        assert!(!reconcile(&mut pending, &mut current, &mut history, Some("t1"), 0).changed);
        assert!(!reconcile(&mut pending, &mut current, &mut history, None, 0).changed);
        // The streamer skipped ahead to the third: the first two had their turn.
        let r = reconcile(&mut pending, &mut current, &mut history, Some("t3"), 0);
        assert!(r.changed);
        assert_eq!(current.as_ref().map(|s| s.id), Some(3));
        assert_eq!((ids(&pending), ids(&history)), (vec![], vec![2, 1]));
        // Back to their own music: the request is done.
        reconcile(&mut pending, &mut current, &mut history, Some("mine"), 0);
        assert_eq!((current, ids(&history)), (None, vec![3, 2, 1]));
    }

    #[test]
    fn skips_removed_requests() {
        let mut pending = vec![req(1, "t1"), req(2, "t2")];
        pending[0].removed = true;
        let (mut current, mut history) = (None, vec![]);
        let r = reconcile(&mut pending, &mut current, &mut history, Some("t1"), 0);
        assert!(r.skip, "a removed song that comes up is skipped");
        // Until Spotify has moved on, every read asks again.
        assert!(reconcile(&mut pending, &mut current, &mut history, Some("t1"), 0).skip);
        let r = reconcile(&mut pending, &mut current, &mut history, Some("t2"), 0);
        assert!(!r.skip);
        assert_eq!(
            ids(&history),
            Vec::<u64>::new(),
            "removed songs never count as played"
        );
        assert_eq!(current.map(|s| s.id), Some(2));
    }

    fn heard(track: &str) -> Heard {
        Heard {
            track: track.into(),
            ..Default::default()
        }
    }

    #[test]
    fn knows_a_request_by_another_copy() {
        let s = Song {
            title: "Dreams".into(),
            author: "Fleetwood Mac".into(),
            ..req(1, "aaaaaaaaaaaaaaaaaaaaaa")
        };
        assert!(heard("aaaaaaaaaaaaaaaaaaaaaa").is(&s));
        let relinked = Heard {
            linked: "aaaaaaaaaaaaaaaaaaaaaa".into(),
            ..heard("bbbbbbbbbbbbbbbbbbbbbb")
        };
        assert!(relinked.is(&s));
        let copy = Heard {
            title: "dreams ".into(),
            author: "Fleetwood Mac".into(),
            ..heard("cccccccccccccccccccccc")
        };
        assert!(copy.is(&s));
        assert_eq!(
            request_track(std::slice::from_ref(&s), None, &copy),
            s.track
        );
        assert!(!heard("dddddddddddddddddddddd").is(&s));
        let v = serde_json::json!({
            "id": "bbbbbbbbbbbbbbbbbbbbbb",
            "linked_from": { "id": "aaaaaaaaaaaaaaaaaaaaaa" },
            "name": "Dreams",
            "artists": [{ "name": "Fleetwood Mac" }]
        });
        assert_eq!(
            Heard::parse(&v),
            Some(Heard {
                title: "Dreams".into(),
                author: "Fleetwood Mac".into(),
                ..relinked
            })
        );
    }

    #[test]
    fn drops_requests_spotify_already_played() {
        let at = QUEUE_GRACE_MS;
        let mut pending = vec![req(1, "t1"), req(2, "t2"), req(3, "t3")];
        pending[1].removed = true;
        let mut history = vec![];
        // Spotify still holds the third: the first two went by unseen.
        let queue = vec![heard("t3"), heard("ctx")];
        assert!(drop_gone(&mut pending, &mut history, &queue, at));
        assert_eq!(ids(&pending), vec![3]);
        assert_eq!(
            ids(&history),
            vec![1],
            "a removed song never counts as played"
        );
        // Nothing changes while it is still queued.
        assert!(!drop_gone(&mut pending, &mut history, &queue, at));
        // Played or skipped too, and only the album plays on.
        assert!(drop_gone(&mut pending, &mut history, &[heard("ctx")], at));
        assert_eq!((ids(&pending), ids(&history)), (vec![], vec![3, 1]));
    }

    #[test]
    fn keeps_requests_spotify_may_not_list_yet() {
        let mut pending = vec![req(1, "t1")];
        pending[0].at = 5_000;
        let mut history = vec![];
        // Just asked for: Spotify's queue can lag behind the add.
        assert!(!drop_gone(
            &mut pending,
            &mut history,
            &[],
            5_000 + QUEUE_GRACE_MS - 1
        ));
        // A list cut short on requests holds back the ones after it.
        let mut pending: Vec<Song> = (0..25).map(|i| req(i, &format!("t{i}"))).collect();
        let queue: Vec<Heard> = (1..21).map(|i| heard(&format!("t{i}"))).collect();
        assert!(drop_gone(
            &mut pending,
            &mut history,
            &queue,
            QUEUE_GRACE_MS
        ));
        assert_eq!(pending.len(), 24, "only the first one went by");
        // The same song asked for twice and queued once: the first one played.
        let mut pending = vec![req(1, "t1"), req(2, "t1")];
        assert!(drop_gone(
            &mut pending,
            &mut vec![],
            &[heard("t1")],
            QUEUE_GRACE_MS
        ));
        assert_eq!(ids(&pending), vec![2]);
    }

    #[test]
    fn forgets_old_requests() {
        let mut pending = vec![req(1, "t1"), req(2, "t2")];
        pending[1].at = PENDING_TTL_MS;
        let (mut current, mut history) = (None, vec![]);
        let r = reconcile(
            &mut pending,
            &mut current,
            &mut history,
            None,
            PENDING_TTL_MS + 1,
        );
        assert!(r.changed);
        assert_eq!(ids(&pending), vec![2]);
    }

    #[test]
    fn reads_the_player() {
        let v = json!({
            "is_playing": true, "progress_ms": 1200,
            "item": { "id": "4uLU6hMCjMI75M1A2tKUQC", "type": "track", "name": "Never Gonna Give You Up",
                "duration_ms": 213573, "artists": [{ "name": "Rick Astley" }] }
        });
        let n = parse_now(&v, 7).unwrap();
        assert_eq!(n.track, "4uLU6hMCjMI75M1A2tKUQC");
        assert_eq!(
            (n.playing, n.position_ms, n.duration_ms, n.at),
            (true, 1200, 213573, 7)
        );
        assert_eq!(n.author, "Rick Astley");
        assert_eq!(parse_now(&Value::Null, 0), None);
        assert_eq!(
            parse_now(&json!({ "item": null, "currently_playing_type": "ad" }), 0),
            None
        );
        let e = parse_now(&json!({ "item": { "type": "episode", "id": "x", "name": "Ep", "show": { "name": "Pod" } } }), 0).unwrap();
        assert_eq!((e.track.as_str(), e.author.as_str()), ("", "Pod"));
    }

    #[test]
    fn only_spotify_saves() {
        assert!(SongSettings::default().validated().is_ok());
        let yt = SongSettings {
            service: SongService::Youtube,
            ..Default::default()
        };
        assert!(yt.validated().unwrap_err().0.contains("YouTube"));
        // Settings saved before the picker read as Spotify.
        let old: SongSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert_eq!(old.service, SongService::Spotify);
    }

    #[test]
    fn reads_youtube_answers() {
        let p = json!({
            "playabilityStatus": { "status": "OK", "playableInEmbed": true },
            "videoDetails": { "videoId": "dQw4w9WgXcQ", "title": "Never Gonna Give You Up", "author": "Rick Astley", "lengthSeconds": "213", "isLiveContent": false }
        });
        let f = parse_player(&p).unwrap();
        assert_eq!(
            (f.duration_s, f.live, f.author.as_str()),
            (213, false, "Rick Astley")
        );
        assert!(parse_player(&json!({ "playabilityStatus": { "status": "ERROR" } })).is_err());

        let s = json!({ "contents": { "a": [
            { "shelfRenderer": {} },
            { "videoRenderer": { "videoId": "dQw4w9WgXcQ", "title": { "runs": [{ "text": "Never Gonna" }] },
              "ownerText": { "runs": [{ "text": "Rick Astley" }] }, "lengthText": { "simpleText": "3:33" } } },
            { "videoRenderer": { "videoId": "zzzzzzzzzzz", "title": { "runs": [{ "text": "Other" }] } } }
        ] } });
        let f = parse_search(&s).unwrap();
        assert_eq!(
            (f.video_id.as_str(), f.duration_s, f.title.as_str()),
            ("dQw4w9WgXcQ", 213, "Never Gonna")
        );
    }

    #[test]
    fn reads_spotify() {
        let id = Some("4uLU6hMCjMI75M1A2tKUQC".to_string());
        for link in [
            "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
            "https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC?si=abc",
            "open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
            "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
        ] {
            assert_eq!(spotify_track(link), id, "{link}");
        }
        assert_eq!(
            spotify_track("https://open.spotify.com/album/4uLU6hMCjMI75M1A2tKUQC"),
            None
        );
        let f = parse_spotify_track(&json!({
            "id": "4uLU6hMCjMI75M1A2tKUQC", "name": "Never Gonna Give You Up",
            "duration_ms": 213573, "artists": [{ "name": "Rick Astley" }]
        }))
        .unwrap();
        assert_eq!((f.duration_s, f.author.as_str()), (213, "Rick Astley"));
        assert_eq!(
            search_words("Rick Astley - Never Gonna Give You Up (Official Video) [4K]"),
            "Rick Astley Never Gonna Give You Up"
        );
        // RFC 7636 appendix B.
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }
}
