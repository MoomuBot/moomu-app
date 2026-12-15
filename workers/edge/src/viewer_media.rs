//! Viewer media: YouTube videos and the streamer's own sound or video clips,
//! played on the media overlay when viewers ask in chat, spend points or tip
//! (see `moomu_core::viewer_media` for the rules).
//!
//! Everything lives in the channel's config: the settings, and one
//! [`MediaState`] with what waits, what plays and what played. The overlay
//! says when an item ends; the alarm gives up on one it never finished.

use moomu_core::bot::UserLevel;
use moomu_core::event::Actor;
use moomu_core::media::{is_sound, is_video};
use moomu_core::protocol::{Role, ServerFrame};
use moomu_core::songs::{video_id, SongWho};
use moomu_core::viewer_media::{
    self as core, clip_wait, video_refusal, Lane, MediaItem, MediaSettings, MediaState, Paid,
    Playing, TipMedia, MAX_CLIPS_WAITING,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use worker::*;

use crate::builtins::Chatter;
use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::util::random_hex;

const SETTINGS: &str = "viewer_media_settings";
const STATE: &str = "viewer_media_state";
const LOOKUP_TIMEOUT_MS: u32 = 6_000;

fn now() -> i64 {
    Date::now().as_millis() as i64
}

/// The Viewer media page.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaView {
    settings: MediaSettings,
    queue: Vec<MediaItem>,
    playing: Vec<Playing>,
    paused: bool,
    history: Vec<MediaItem>,
    /// Media overlays open in OBS now.
    overlays: usize,
    points_on: bool,
    points_name: String,
    /// The streamer's tip currency, for tip prices.
    currency: String,
}

#[derive(Deserialize)]
struct AddBody {
    link: String,
}

/// Who asked, and how they paid.
struct Asker<'a> {
    by: &'a str,
    actor: Option<&'a Actor>,
    paid: Paid,
    held: bool,
}

impl ChannelDo {
    pub(crate) fn media_settings(&self) -> Result<MediaSettings> {
        Ok(self
            .config(SETTINGS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    fn media_state(&self) -> Result<MediaState> {
        Ok(self
            .config(STATE)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    fn set_media_state(&self, s: &MediaState) -> Result<()> {
        self.set_config(STATE, &serde_json::to_string(s)?)
    }

    pub(crate) fn viewer_media_view(&self) -> Result<MediaView> {
        let st = self.media_state()?;
        let points = self.loyalty_settings()?;
        Ok(MediaView {
            settings: self.media_settings()?,
            queue: st.queue,
            playing: st.playing,
            paused: st.paused.is_some(),
            history: st.history,
            overlays: self.sockets(Role::Media).len(),
            points_on: points.enabled,
            points_name: points.name,
            currency: self.tip_settings()?.currency,
        })
    }

    /// `POST viewer-media`: save the settings from the dashboard.
    pub(crate) async fn media_save(&self, body: Value) -> Result<Response> {
        let Ok(s) = serde_json::from_value::<MediaSettings>(body) else {
            return Response::error("Those settings could not be read", 400);
        };
        let s = match s.validated() {
            Ok(s) => s,
            Err(e) => return Response::error(e.0, 400),
        };
        for c in &s.clips.list {
            if !(is_sound(&c.file) || is_video(&c.file)) || !self.media_exists(&c.file)? {
                return Response::error(
                    format!("The file for {} was deleted. Pick another.", c.name),
                    400,
                );
            }
        }
        self.set_config(SETTINGS, &serde_json::to_string(&s)?)?;
        let st = self.media_state()?;
        self.media_control(&s, &st)?;
        Response::from_json(&self.viewer_media_view()?)
    }

    /// Stop offering a clip whose file was deleted.
    pub(crate) fn forget_media_in_clips(&self, id: &str) -> Result<()> {
        let mut s = self.media_settings()?;
        let before = s.clips.list.len();
        s.clips.list.retain(|c| c.file != id);
        if s.clips.list.len() != before {
            self.set_config(SETTINGS, &serde_json::to_string(&s)?)?;
        }
        Ok(())
    }

    /// `POST viewer-media/{action}` and `POST viewer-media/{id}/{action}`.
    pub(crate) async fn media_action(
        &self,
        id: Option<&str>,
        action: &str,
        req: &mut Request,
        by: &str,
    ) -> Result<Response> {
        let t = now();
        let mut st = self.media_state()?;
        let s = self.media_settings()?;
        match (id, action) {
            (None, "skip") => self.media_skip(&mut st, Lane::Video).await?,
            (None, "skip-clip") => self.media_skip(&mut st, Lane::Clip).await?,
            (None, "pause") => {
                st.pause(t);
                self.set_media_state(&st)?;
                self.media_control(&s, &st)?;
            }
            (None, "resume") => {
                st.resume(t);
                self.set_media_state(&st)?;
                self.media_control(&s, &st)?;
                self.media_pump().await?;
            }
            (None, "clear") => {
                let gone = std::mem::take(&mut st.queue);
                self.set_media_state(&st)?;
                for item in &gone {
                    self.media_refund(item, "Queue cleared")?;
                }
            }
            (None, "add") => {
                let Ok(body) = req.json::<AddBody>().await else {
                    return Response::error("Paste a YouTube link", 400);
                };
                let who = Asker {
                    by,
                    actor: None,
                    paid: Paid::Free,
                    held: false,
                };
                if let Err(m) = self.media_add_video(&body.link, who).await? {
                    return Response::error(m, 400);
                }
            }
            (Some(name), "test") => {
                let Some(clip) = s.clips.list.iter().find(|c| c.name == name).cloned() else {
                    return Response::error("That clip is gone", 404);
                };
                let who = Asker {
                    by,
                    actor: None,
                    paid: Paid::Free,
                    held: false,
                };
                self.media_add_clip(&clip, who).await?;
            }
            (Some(id), "approve") => {
                if let Some(item) = st.queue.iter_mut().find(|i| i.id == id) {
                    item.held = false;
                    self.set_media_state(&st)?;
                    self.media_pump().await?;
                }
            }
            (Some(id), "remove") => {
                if let Some(at) = st.queue.iter().position(|i| i.id == id) {
                    let item = st.queue.remove(at);
                    self.set_media_state(&st)?;
                    self.media_refund(&item, "Removed by a moderator")?;
                } else if st.playing.iter().any(|p| p.item.id == id) {
                    self.media_end(&mut st, id).await?;
                }
            }
            _ => return Response::error("Not found", 404),
        }
        Response::from_json(&self.viewer_media_view()?)
    }

    async fn media_skip(&self, st: &mut MediaState, lane: Lane) -> Result<()> {
        if let Some(id) = st.playing(lane).map(|p| p.item.id.clone()) {
            self.media_end(st, &id).await?;
        }
        Ok(())
    }

    /// Stop what plays with this id and start the next item.
    async fn media_end(&self, st: &mut MediaState, id: &str) -> Result<()> {
        st.finish(id);
        self.set_media_state(st)?;
        self.media_send(&ServerFrame::MediaStop { id: id.into() })?;
        self.media_pump().await
    }

    fn media_send(&self, frame: &ServerFrame) -> Result<()> {
        let text = serde_json::to_string(frame)?;
        for ws in self.sockets(Role::Media) {
            let _ = ws.send_with_str(&text);
        }
        Ok(())
    }

    fn media_control(&self, s: &MediaSettings, st: &MediaState) -> Result<()> {
        self.media_send(&ServerFrame::MediaControl {
            paused: st.paused.is_some(),
            volume: s.volume,
        })
    }

    /// Start whatever can start. Waits while no media overlay is open, so
    /// nothing plays to an empty room.
    pub(crate) async fn media_pump(&self) -> Result<()> {
        if self.sockets(Role::Media).is_empty() {
            return Ok(());
        }
        let s = self.media_settings()?;
        let mut st = self.media_state()?;
        let t = now();
        let mut started = Vec::new();
        while let Some(i) = st.next() {
            let seconds = st.queue[i].play_seconds(&s);
            let p = st.start(i, t, seconds);
            started.push(p.cue(&s, t));
        }
        if started.is_empty() {
            return Ok(());
        }
        self.set_media_state(&st)?;
        for cue in started {
            self.media_send(&ServerFrame::MediaPlay(cue))?;
        }
        self.schedule().await
    }

    /// A media overlay opened: tell it the volume, and what plays now.
    pub(crate) async fn media_hello(&self, ws: &WebSocket) -> Result<()> {
        let s = self.media_settings()?;
        let st = self.media_state()?;
        let t = now();
        let control = ServerFrame::MediaControl {
            paused: st.paused.is_some(),
            volume: s.volume,
        };
        ws.send_with_str(serde_json::to_string(&control)?)?;
        for p in &st.playing {
            ws.send_with_str(serde_json::to_string(&ServerFrame::MediaPlay(
                p.cue(&s, t),
            ))?)?;
        }
        self.media_pump().await
    }

    /// The overlay finished an item.
    pub(crate) async fn media_done(&self, id: &str, failed: bool) -> Result<()> {
        let mut st = self.media_state()?;
        let Some(item) = st.finish(id) else {
            return Ok(());
        };
        self.set_media_state(&st)?;
        if failed {
            self.media_refund(&item, "Could not play")?;
        }
        self.media_pump().await
    }

    /// The alarm: give up on items the overlay never finished.
    pub(crate) async fn run_viewer_media(&self, t: i64) -> Result<()> {
        let mut st = self.media_state()?;
        let late = st.overdue(t);
        if late.is_empty() {
            return Ok(());
        }
        let nobody = self.sockets(Role::Media).is_empty();
        for id in late {
            if nobody {
                // OBS closed mid-item: play it again when it comes back.
                if let Some(at) = st.playing.iter().position(|p| p.item.id == id) {
                    let p = st.playing.remove(at);
                    st.queue.insert(0, p.item);
                }
            } else {
                st.finish(&id);
                self.media_send(&ServerFrame::MediaStop { id })?;
            }
        }
        self.set_media_state(&st)?;
        self.media_pump().await
    }

    pub(crate) fn next_media_at(&self) -> Result<Option<i64>> {
        Ok(self.media_state()?.next_at())
    }

    fn media_refund(&self, item: &MediaItem, why: &str) -> Result<()> {
        let points = item.points();
        if points == 0 || item.by_id.is_empty() {
            return Ok(());
        }
        let who = Actor {
            id: item.by_id.clone(),
            login: item.by_login.clone(),
            display_name: item.by.clone(),
        };
        self.change_points(
            &who,
            i64::from(points),
            i64::from(points),
            &format!("{why}: {}", item.title),
            now(),
        )?;
        Ok(())
    }

    /// Look a video up and put it in the queue. `Err` is worded for chat.
    async fn media_add_video(
        &self,
        link: &str,
        who: Asker<'_>,
    ) -> Result<std::result::Result<MediaItem, String>> {
        let Some(video) = video_id(link) else {
            return Ok(Err(
                "Add a YouTube link, such as !vr https://youtu.be/dQw4w9WgXcQ".into(),
            ));
        };
        let (title, author) = match self.youtube_oembed(&video).await? {
            Ok(found) => found,
            Err(m) => return Ok(Err(m)),
        };
        Ok(Ok(self
            .media_queue_video(video, title, author, who)
            .await?))
    }

    async fn media_queue_video(
        &self,
        video: String,
        title: String,
        author: String,
        who: Asker<'_>,
    ) -> Result<MediaItem> {
        let item = MediaItem {
            id: random_hex(6)?,
            lane: Lane::Video,
            source: video,
            title,
            author,
            by: who.by.into(),
            by_id: who.actor.map(|a| a.id.clone()).unwrap_or_default(),
            by_login: who.actor.map(|a| a.login.clone()).unwrap_or_default(),
            paid: who.paid,
            held: who.held,
            at: now(),
        };
        let mut st = self.media_state()?;
        st.queue.push(item.clone());
        self.set_media_state(&st)?;
        self.media_pump().await?;
        Ok(item)
    }

    async fn media_add_clip(&self, clip: &core::Clip, who: Asker<'_>) -> Result<MediaItem> {
        let item = MediaItem {
            id: random_hex(6)?,
            lane: Lane::Clip,
            source: clip.file.clone(),
            title: clip.name.clone(),
            author: String::new(),
            by: who.by.into(),
            by_id: who.actor.map(|a| a.id.clone()).unwrap_or_default(),
            by_login: who.actor.map(|a| a.login.clone()).unwrap_or_default(),
            paid: who.paid,
            held: false,
            at: now(),
        };
        let mut st = self.media_state()?;
        st.queue.push(item.clone());
        self.set_media_state(&st)?;
        self.media_pump().await?;
        Ok(item)
    }

    /// A video's title and channel from YouTube's official oEmbed endpoint,
    /// which also says when a video is private, gone or can't be embedded.
    async fn youtube_oembed(
        &self,
        id: &str,
    ) -> Result<std::result::Result<(String, String), String>> {
        let base = self
            .var("MOOMU_LOOKUP_URL")
            .filter(|b| !b.is_empty())
            .map(|b| format!("{b}/youtube"))
            .unwrap_or_else(|| "https://www.youtube.com".into());
        let url = format!(
            "{base}/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D{id}"
        );
        let req = Request::new(&url, Method::Get)?;
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(LOOKUP_TIMEOUT_MS));
        let Ok(mut res) = Fetch::Request(req).send_with_signal(&signal).await else {
            return Ok(Err("YouTube didn't answer. Try again in a minute.".into()));
        };
        Ok(match res.status_code() {
            200 => match res.json::<Value>().await {
                Ok(v) => Ok((
                    v["title"]
                        .as_str()
                        .unwrap_or("A YouTube video")
                        .chars()
                        .take(120)
                        .collect(),
                    v["author_name"]
                        .as_str()
                        .unwrap_or("")
                        .chars()
                        .take(60)
                        .collect(),
                )),
                Err(_) => Err("YouTube didn't answer. Try again in a minute.".into()),
            },
            401 | 403 => Err("That video can't be played outside YouTube.".into()),
            400 | 404 => Err("YouTube has no such video, or it's private.".into()),
            _ => Err("YouTube didn't answer. Try again in a minute.".into()),
        })
    }

    /// Whether this chatter may use a rule, worded for chat when not.
    async fn media_who(
        &self,
        who_may: SongWho,
        ask: &Ask<'_>,
        by_id: &str,
        what: &str,
    ) -> Result<Option<String>> {
        let need = match who_may {
            SongWho::Everyone | SongWho::Followers => UserLevel::Everyone,
            SongWho::Subscriber => UserLevel::Subscriber,
            SongWho::Vip => UserLevel::Vip,
            SongWho::Moderator => UserLevel::Moderator,
        };
        if ask.level < need {
            let who = match who_may {
                SongWho::Subscriber => "subscribers, members, VIPs and moderators",
                SongWho::Vip => "VIPs and moderators",
                _ => "moderators",
            };
            return Ok(Some(format!("{what} are for {who} right now.")));
        }
        if who_may == SongWho::Followers && ask.level < UserLevel::Subscriber && !by_id.is_empty() {
            if moomu_core::Platform::of_user_id(by_id) != moomu_core::Platform::Twitch {
                return Ok(Some(format!(
                    "{what} here are limited to subscribers, members, VIPs and moderators."
                )));
            }
            match self.follows(by_id).await? {
                Some(true) => {}
                Some(false) => return Ok(Some(format!("Follow the channel to use {what}."))),
                None => {
                    return Ok(Some(
                        "Twitch could not say if you follow. Try again in a minute.".into(),
                    ))
                }
            }
        }
        Ok(None)
    }

    /// Check the shared queue cap without changing the stored attribution.
    fn media_video_refusal(
        &self,
        s: &MediaSettings,
        video: &str,
        by_id: &str,
        is_mod: bool,
    ) -> Result<Option<String>> {
        let mut state = self.media_state()?;
        if !is_mod && !by_id.is_empty() {
            let ids = self.point_ids(by_id)?;
            for item in &mut state.queue {
                if item.by_id != by_id && ids.contains(&item.by_id) {
                    by_id.clone_into(&mut item.by_id);
                }
            }
        }
        Ok(video_refusal(s, &state, video, by_id, is_mod))
    }

    /// Check funds before a lookup and again immediately before charging.
    fn media_price(
        &self,
        cost: u32,
        actor: Option<&Actor>,
        what: &str,
        free: bool,
    ) -> Result<std::result::Result<Paid, String>> {
        if cost == 0 || free {
            return Ok(Ok(Paid::Free));
        }
        let points = self.loyalty_settings()?;
        if !points.enabled {
            return Ok(Err(format!(
                "{what} cost {} {}, and points are off right now.",
                cost, points.name
            )));
        }
        let Some(actor) = actor else {
            return Ok(Ok(Paid::Free));
        };
        let have = self.viewer(&actor.id)?.map_or(0, |v| v.balance);
        if have < i64::from(cost) {
            return Ok(Err(format!(
                "{what} cost {cost} {}. You have {have}.",
                points.name
            )));
        }
        Ok(Ok(Paid::Points { points: cost }))
    }

    fn media_charge(
        &self,
        cost: u32,
        actor: Option<&Actor>,
        what: &str,
        free: bool,
    ) -> Result<std::result::Result<Paid, String>> {
        let price = self.media_price(cost, actor, what, free)?;
        if let (Ok(Paid::Points { points }), Some(actor)) = (&price, actor) {
            self.credit(actor, -i64::from(*points), what, now())?;
        }
        Ok(price)
    }

    /// `!vr`, `!wrongvideo`, `!sound` and `!skipvideo`.
    pub(crate) async fn media_command(
        &self,
        name: &str,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        let s = self.media_settings()?;
        let at = format!("@{}", who.name);
        let by_id = who.actor.map(|a| a.id.as_str()).unwrap_or("");
        let is_mod = ask.level >= UserLevel::Moderator;
        let live_ok = !s.live_only
            || is_mod
            || self
                .live_session()?
                .is_some_and(|session| session.has(who.platform));
        let text = match name {
            "vr" => {
                if !s.videos.enabled {
                    return Ok(format!("{at} Video requests are off right now."));
                }
                if !live_ok {
                    return Ok(format!("{at} Video requests open when the stream is live."));
                }
                if let Some(m) = self
                    .media_who(s.videos.who, ask, by_id, "Video requests")
                    .await?
                {
                    return Ok(format!("{at} {m}"));
                }
                let link = args.join(" ");
                let Some(video) = video_id(&link) else {
                    return Ok(format!(
                        "{at} Add a YouTube link, such as !vr https://youtu.be/dQw4w9WgXcQ"
                    ));
                };
                if let Some(m) = self.media_video_refusal(&s, &video, by_id, is_mod)? {
                    return Ok(format!("{at} {m}"));
                }
                if ask.dry {
                    return Ok(format!(
                        "{at} Your video would be added. (Test chat: nothing was queued.)"
                    ));
                }
                if let Err(m) = self.media_price(s.videos.points, who.actor, "Videos", is_mod)? {
                    return Ok(format!("{at} {m}"));
                }
                let (title, author) = match self.youtube_oembed(&video).await? {
                    Ok(found) => found,
                    Err(m) => return Ok(format!("{at} {m}")),
                };
                // Another linked chat can spend the balance or fill the queue
                // while YouTube answers. Recheck before taking any points.
                let current = self.media_settings()?;
                if current.videos != s.videos || current.live_only != s.live_only {
                    return Ok(format!("{at} Video request settings changed. Try again."));
                }
                if s.live_only
                    && !is_mod
                    && !self
                        .live_session()?
                        .is_some_and(|session| session.has(who.platform))
                {
                    return Ok(format!("{at} Video requests open when the stream is live."));
                }
                if let Some(m) = self.media_video_refusal(&s, &video, by_id, is_mod)? {
                    return Ok(format!("{at} {m}"));
                }
                let paid = match self.media_charge(s.videos.points, who.actor, "Videos", is_mod)? {
                    Ok(p) => p,
                    Err(m) => return Ok(format!("{at} {m}")),
                };
                let asker = Asker {
                    by: who.name,
                    actor: who.actor,
                    paid,
                    held: s.videos.approve && !is_mod,
                };
                let item = self.media_queue_video(video, title, author, asker).await?;
                let note = if item.held {
                    " It plays once a moderator OKs it."
                } else {
                    ""
                };
                format!("{at} Added {}.{note}", item.title)
            }
            "wrongvideo" => {
                let mut st = self.media_state()?;
                let Some(at_i) = st
                    .queue
                    .iter()
                    .rposition(|i| i.lane == Lane::Video && !by_id.is_empty() && i.by_id == by_id)
                else {
                    return Ok(format!("{at} You have no video waiting."));
                };
                if ask.dry {
                    return Ok(format!(
                        "{at} Your newest video would be taken out. (Test chat: nothing changed.)"
                    ));
                }
                let item = st.queue.remove(at_i);
                self.set_media_state(&st)?;
                self.media_refund(&item, "Taken out")?;
                format!("{at} Took out {}.", item.title)
            }
            "sound" => {
                if !s.clips.enabled {
                    return Ok(format!("{at} Clips are off right now."));
                }
                let names: Vec<String> = s
                    .clips
                    .list
                    .iter()
                    .filter(|c| c.enabled)
                    .map(|c| {
                        if c.points > 0 {
                            format!("{} ({})", c.name, c.points)
                        } else {
                            c.name.clone()
                        }
                    })
                    .collect();
                let Some(word) = args.first() else {
                    return Ok(if names.is_empty() {
                        "No clips are set up yet.".into()
                    } else {
                        format!("Play one with !sound name: {}", names.join(", "))
                    });
                };
                let Some(clip) = s.clip(word).cloned() else {
                    return Ok(format!("{at} There's no clip called {word}."));
                };
                if !live_ok {
                    return Ok(format!("{at} Clips can play when the stream is live."));
                }
                if let Some(m) = self.media_who(s.clips.who, ask, by_id, "Clips").await? {
                    return Ok(format!("{at} {m}"));
                }
                let st = self.media_state()?;
                let wait = clip_wait(&s, &st, ask.now, is_mod);
                if wait > 0 {
                    return Ok(format!("{at} The next clip can play in {wait}s."));
                }
                if st.waiting(Lane::Clip).count() >= MAX_CLIPS_WAITING {
                    return Ok(format!("{at} Too many clips are waiting. Try again soon."));
                }
                if ask.dry {
                    return Ok(format!(
                        "{at} {} would play. (Test chat: nothing played.)",
                        clip.name
                    ));
                }
                let paid = match self.media_charge(clip.points, who.actor, &clip.name, is_mod)? {
                    Ok(p) => p,
                    Err(m) => return Ok(format!("{at} {m}")),
                };
                let mut st = self.media_state()?;
                st.last_clip = ask.now;
                self.set_media_state(&st)?;
                let asker = Asker {
                    by: who.name,
                    actor: who.actor,
                    paid,
                    held: false,
                };
                self.media_add_clip(&clip, asker).await?;
                return Ok(String::new());
            }
            "skipvideo" => {
                if ask.dry {
                    return Ok(
                        "The video playing would be skipped. (Test chat: nothing changed.)".into(),
                    );
                }
                let mut st = self.media_state()?;
                match st.playing(Lane::Video).map(|p| p.item.title.clone()) {
                    Some(title) => {
                        self.media_skip(&mut st, Lane::Video).await?;
                        format!("Skipped {title}.")
                    }
                    None => "No video is playing.".into(),
                }
            }
            _ => String::new(),
        };
        Ok(text)
    }

    /// A released tip asked to play something. `media` is what the tip page
    /// sent, already checked against the price when the tip was made.
    pub(crate) async fn media_from_tip(&self, media: &str, name: &str, amount: &str) -> Result<()> {
        let Ok(m) = serde_json::from_str::<TipMedia>(media) else {
            return Ok(());
        };
        let s = self.media_settings()?;
        if !m.video.is_empty() && s.videos.enabled {
            let who = Asker {
                by: name,
                actor: None,
                paid: Paid::Tip {
                    amount: amount.into(),
                },
                held: s.videos.approve,
            };
            if let Err(e) = self.media_add_video(&m.video, who).await? {
                console_log!("A tip's video was not added: {e}");
            }
        }
        if let Some(clip) = s.clip(&m.clip).cloned() {
            if s.clips.enabled {
                let who = Asker {
                    by: name,
                    actor: None,
                    paid: Paid::Tip {
                        amount: amount.into(),
                    },
                    held: false,
                };
                self.media_add_clip(&clip, who).await?;
            }
        }
        Ok(())
    }
}
