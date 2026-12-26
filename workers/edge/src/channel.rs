//! `ChannelDo`: one Durable Object per channel.
//!
//! It owns three things:
//! 1. The event log, in the object's SQLite storage. Every event gets the next
//!    sequence number (1, 2, 3, ... with no gaps) and is written before it is
//!    sent anywhere. The runtime's output gate holds outgoing frames and the HTTP
//!    response until that write is durable, so a client can never see an event
//!    the log does not have.
//! 2. The alert queue, also in SQLite, so pause, mute, the alert on screen and
//!    the queue length are readable state that survives restarts.
//! 3. The realtime sockets (overlays, dashboard, Moomu Control), accepted with the
//!    hibernation API so idle overlays cost nothing.
//!
//! An alarm guards the alert on screen: if no overlay acknowledges it within
//! [`ALERT_TIMEOUT_MS`], it is put back in the queue when no overlay is
//! connected, or marked timed out when one is (a broken widget should not block
//! every alert after it).

use std::cell::{Cell, RefCell};
use std::time::Duration;

use crate::diagnostics::Status as DiagnosticStatus;
use moomu_core::alerts::{AlertSettings, Invalid};
use moomu_core::protocol::{
    AlertAction, AlertState, ClientFrame, Role, ServerFrame, PING, PONG, REPLAY_LIMIT,
};
use moomu_core::scene::{Published, Scene, SceneState, TopEntry, VersionInfo, KEPT_VERSIONS};
use moomu_core::widgets::{
    GoalKind, GoalView, WidgetData, WidgetSettings, CHAT_LIMIT, LATEST_KINDS, LIST_KINDS,
    RECENT_LIMIT,
};
use moomu_core::{Event, Platform, StoredEvent};
use serde::{Deserialize, Serialize};
use worker::*;

/// Test events from the "Try it" buttons leave activity lists after this
/// long. They stay in the log, so a queued test alert still plays.
pub const TEST_EVENT_TTL_MS: i64 = 30_000;

/// Leaves out test events older than [`TEST_EVENT_TTL_MS`]. Takes one
/// argument: the cutoff time.
const NOT_OLD_TEST: &str = "AND NOT (event_id LIKE '%:test:%' AND received_at < ?)";

/// Every stored event except the "Try it" tests, for use as `FROM {REAL_EVENTS}`.
/// Stats, stream summaries, goals and top labels read from this, so a test
/// alert never counts toward a real number.
pub(crate) const REAL_EVENTS: &str =
    "(SELECT * FROM events WHERE event_id NOT LIKE '%:test:%') AS events";

// Older tip events need the amount recorded in the channel's base currency.
pub(crate) const EVENT_SUM: &str = "SUM(COALESCE(
    json_extract(body, '$.raw.baseAmount'),
    CASE WHEN kind = 'tip' THEN
        (SELECT base FROM tips WHERE id = json_extract(events.body, '$.raw.tip'))
    END,
    json_extract(body, '$.amount')
))";

/// Test events this old leave the log for good, unless an alert still needs them.
const TEST_EVENT_KEEP_MS: i64 = 10 * 60_000;

fn test_cutoff() -> i64 {
    Date::now().as_millis() as i64 - TEST_EVENT_TTL_MS
}

/// How long an overlay may take to acknowledge an alert before the queue moves on.
/// Overlays answer when an alert has fully left the screen, and an alert can
/// stay open for 30 seconds plus its animation, so leave room for that.
/// A dead overlay is noticed by its own heartbeat well before this.
pub const ALERT_TIMEOUT_MS: i64 = 40_000;

/// The alert queue has two lanes. Alerts play on the alerts overlay;
/// channel point redemptions, text to speech included, play on the redeems
/// overlay, so a long message never holds up a follow or a raid.
pub(crate) const LANE_ALERT: &str = "alert";
pub(crate) const LANE_REDEEM: &str = "redeem";
/// Redemptions still waiting this long after they came in are dropped when
/// the redeems overlay next takes one, so a source added later does not
/// play an old backlog.
const REDEEM_STALE_MS: i64 = 15 * 60_000;

/// The overlay sockets that play a lane.
fn lane_role(lane: &str) -> Role {
    if lane == LANE_REDEEM {
        Role::Redeems
    } else {
        Role::Overlay
    }
}

// Migrate each old timer clock to three independent rows. Old counts were
// pooled and have no trustworthy platform attribution, so start them at zero.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS events (
    seq         INTEGER PRIMARY KEY,
    event_id    TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    body        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS alerts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    event_seq  INTEGER NOT NULL,
    status     TEXT NOT NULL DEFAULT 'queued',
    priority   INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    ended_at   INTEGER
);
CREATE INDEX IF NOT EXISTS alerts_status ON alerts(status, priority DESC, id);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS config (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS secrets (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scene_versions (
    version      INTEGER PRIMARY KEY,
    published_at INTEGER NOT NULL,
    body         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS raffle_entries (
    user_id TEXT PRIMARY KEY,
    login   TEXT NOT NULL,
    name    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS page_crash (
    user_id TEXT PRIMARY KEY,
    due     INTEGER,
    body    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_crash_due ON page_crash(due) WHERE due IS NOT NULL;
CREATE TABLE IF NOT EXISTS bot_cooldowns (
    key TEXT PRIMARY KEY,
    at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mod_strikes (
    user_id TEXT PRIMARY KEY,
    count   INTEGER NOT NULL,
    last_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mod_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    at        INTEGER NOT NULL,
    user_id   TEXT NOT NULL,
    user      TEXT NOT NULL,
    rule      TEXT NOT NULL,
    message   TEXT NOT NULL,
    action    TEXT NOT NULL,
    seconds   INTEGER NOT NULL,
    result    TEXT NOT NULL,
    detail    TEXT,
    target    TEXT,
    undone_at INTEGER
);
CREATE TABLE IF NOT EXISTS quotes (
    id      INTEGER PRIMARY KEY,
    text    TEXT NOT NULL,
    said_by TEXT NOT NULL,
    game    TEXT NOT NULL,
    at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS timer_state (
    id    TEXT PRIMARY KEY,
    last  INTEGER NOT NULL,
    lines INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS timer_platform_state (
    id       TEXT NOT NULL,
    platform TEXT NOT NULL,
    last     INTEGER NOT NULL,
    lines    INTEGER NOT NULL DEFAULT 0,
    active   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (id, platform)
);
INSERT OR IGNORE INTO timer_platform_state (id, platform, last)
    SELECT id, platform, last FROM timer_state
    CROSS JOIN (SELECT 'twitch' AS platform UNION ALL SELECT 'kick' UNION ALL SELECT 'youtube');
DELETE FROM timer_state;
CREATE TABLE IF NOT EXISTS chat_alert_seen (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_sent (
    at   INTEGER NOT NULL,
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS points (
    user_id    TEXT PRIMARY KEY,
    login      TEXT NOT NULL,
    name       TEXT NOT NULL,
    balance    INTEGER NOT NULL DEFAULT 0,
    earned     INTEGER NOT NULL DEFAULT 0,
    followed   INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS points_balance ON points(balance DESC);
CREATE INDEX IF NOT EXISTS points_login ON points(login);
CREATE INDEX IF NOT EXISTS points_name ON points(name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS points_imports (
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    highest INTEGER NOT NULL DEFAULT 0,
    applied_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, source)
);
CREATE TABLE IF NOT EXISTS points_links (
    user_id    TEXT PRIMARY KEY,
    wallet     TEXT NOT NULL,
    checked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS points_by_wallet ON points_links(wallet);
CREATE TABLE IF NOT EXISTS points_ledger (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    delta   INTEGER NOT NULL,
    reason  TEXT NOT NULL,
    at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS points_ledger_user ON points_ledger(user_id, id);
CREATE INDEX IF NOT EXISTS events_received ON events(received_at);
CREATE TABLE IF NOT EXISTS viewer_samples (
    at      INTEGER PRIMARY KEY,
    viewers INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stream_recaps (
    started_at INTEGER PRIMARY KEY,
    body       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS history_events (
    id     TEXT PRIMARY KEY,
    kind   TEXT NOT NULL,
    at     INTEGER NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    name   TEXT
);
CREATE INDEX IF NOT EXISTS history_events_at ON history_events(at);
CREATE TABLE IF NOT EXISTS media (
    id   TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media_pieces (
    id   TEXT NOT NULL,
    n    INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (id, n)
);
CREATE TABLE IF NOT EXISTS watch_time (
    user_id TEXT PRIMARY KEY,
    login   TEXT NOT NULL,
    name    TEXT NOT NULL,
    minutes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS watch_time_login ON watch_time(login);
CREATE TABLE IF NOT EXISTS points_active (
    user_id TEXT PRIMARY KEY,
    login   TEXT NOT NULL,
    name    TEXT NOT NULL,
    at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS redemptions (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id   TEXT NOT NULL,
    item_name TEXT NOT NULL,
    cost      INTEGER NOT NULL,
    user_id   TEXT NOT NULL,
    login     TEXT NOT NULL,
    name      TEXT NOT NULL,
    input     TEXT NOT NULL,
    at        INTEGER NOT NULL,
    status    TEXT NOT NULL,
    done_at   INTEGER
);
CREATE INDEX IF NOT EXISTS redemptions_status ON redemptions(status, id);
CREATE INDEX IF NOT EXISTS redemptions_user ON redemptions(item_id, user_id, id);
CREATE TABLE IF NOT EXISTS giveaways (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    prize     TEXT NOT NULL,
    keyword   TEXT NOT NULL,
    level     TEXT NOT NULL,
    cost      INTEGER NOT NULL,
    sub_luck  INTEGER NOT NULL,
    seed      TEXT NOT NULL,
    seed_hash TEXT NOT NULL,
    status    TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER,
    ended_at  INTEGER,
    winners   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS giveaway_entries (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT,
    giveaway_id INTEGER NOT NULL,
    user_id     TEXT NOT NULL,
    login       TEXT NOT NULL,
    name        TEXT NOT NULL,
    tickets     INTEGER NOT NULL,
    at          INTEGER NOT NULL,
    UNIQUE (giveaway_id, user_id)
);
CREATE INDEX IF NOT EXISTS events_kind ON events(kind, seq);
CREATE INDEX IF NOT EXISTS events_received ON events(received_at);
";

/// Set by the Worker on every request it forwards (it strips any copy a
/// client sent). `owner` means the channel's signed in owner or the admin
/// token; `token` means the client only showed `X-Moomu-Token`, which must be
/// the channel's overlay token.
pub const ACCESS_HEADER: &str = "X-Moomu-Access";
pub const TOKEN_HEADER: &str = "X-Moomu-Token";
/// Set by the Worker to the channel key, so the object knows whose it is.
pub const CHANNEL_HEADER: &str = "X-Moomu-Channel";
pub const SOCKET_OWNER_HEADER: &str = "X-Moomu-Socket-Owner";

/// What a request or socket may do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Access {
    /// Everything: read the log, control alerts, connect as feed or overlay.
    Owner,
    /// Only connect as an overlay. Overlay links live in OBS and get shared by
    /// accident, so they cannot read the event log or chat.
    Overlay,
}

/// Close code sent to overlays when their link is replaced.
const CLOSE_LINK_REPLACED: u16 = 4001;
/// Close code for a socket that asked for more than its link allows.
const CLOSE_NOT_ALLOWED: u16 = 4003;

/// What we keep on each socket. It survives hibernation. `role` is set by
/// the client's `hello`; sockets without one yet get no broadcasts.
#[derive(Serialize, Deserialize)]
struct SocketInfo {
    access: Access,
    role: Option<Role>,
    #[serde(default)]
    owner: Option<crate::account::SocketOwner>,
    #[serde(default)]
    speech_cues: bool,
    /// Only this socket may report playback of this clip. A reconnect gets
    /// a fresh attachment, never a second copy of a clip in progress.
    #[serde(default)]
    speaker: Option<u64>,
}

fn socket_info(ws: &WebSocket) -> Option<SocketInfo> {
    ws.deserialize_attachment::<SocketInfo>().ok().flatten()
}

#[derive(Deserialize)]
struct EventRow {
    seq: f64,
    received_at: f64,
    body: String,
}

#[derive(Deserialize)]
struct AlertRow {
    id: f64,
    event_seq: f64,
    started_at: Option<f64>,
    lane: String,
    voice: Option<String>,
}

/// A voice is part of its original alert, never a second queued alert. Keep the
/// two completion signals across hibernation and claim the clip before sending.
#[derive(Default, Serialize, Deserialize)]
struct VoiceRoute {
    legacy: bool,
    sent: bool,
    ended: bool,
    failed: bool,
    visual_done: bool,
    timeout_ms: i64,
}

impl AlertRow {
    fn route(&self) -> Result<Option<VoiceRoute>> {
        Ok(self
            .voice
            .as_deref()
            .map(serde_json::from_str)
            .transpose()?)
    }

    fn deadline(&self) -> i64 {
        let timeout = self
            .route()
            .ok()
            .flatten()
            .map_or(ALERT_TIMEOUT_MS, |r| r.timeout_ms);
        self.started_at.unwrap_or(0.0) as i64 + timeout
    }
}

#[derive(Deserialize)]
struct CountRow {
    n: f64,
}

#[derive(Deserialize)]
struct ValueRow {
    value: f64,
}

#[derive(Deserialize)]
struct TextRow {
    value: String,
}

#[derive(Deserialize)]
struct TopRow {
    name: String,
    amount: f64,
}

#[derive(Deserialize)]
struct VersionRow {
    version: f64,
    published_at: f64,
    body: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftRecord {
    scene: Scene,
    saved_at: i64,
}

#[derive(Deserialize)]
struct SummaryRow {
    kind: String,
    n: f64,
    amount: f64,
}

/// The reply to `GET /history`: newest first.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct History {
    head_seq: u64,
    events: Vec<StoredEvent>,
}

/// The reply to `GET /summary`: what happened since a time, by kind.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    since: i64,
    counts: std::collections::BTreeMap<String, u64>,
    bits: u64,
}

/// The reply to `POST /ingest`.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestResult {
    pub seq: u64,
    pub duplicate: bool,
    /// Whether it went into the alert queue, after the channel's alert settings.
    #[serde(default)]
    pub alert: bool,
}

#[durable_object]
pub struct ChannelDo {
    pub(crate) state: State,
    pub(crate) sql: SqlStorage,
    pub(crate) env: Env,
    /// The bot settings, read once and kept while the object is awake.
    pub(crate) bot: RefCell<Option<moomu_core::bot::BotSettings>>,
    pub(crate) point_activity: crate::viewer_points::Pending,
    pub(crate) recent_diagnostics: RefCell<crate::diagnostics::Recent>,
    /// The streamer's tokens per grant and when to stop using each. Memory only.
    pub(crate) tokens: RefCell<std::collections::HashMap<String, (String, i64)>>,
    /// Tokens being renewed right now, by grant or platform, so two requests
    /// never renew the same one at once. Memory only.
    pub(crate) refreshing: RefCell<std::collections::HashSet<String>>,
    /// Highest seq in the log. Kept in memory so assigning the next one needs no read.
    head: Cell<u64>,
    pub(crate) discord_sending: Cell<bool>,
    /// The alert settings, read once and kept while the object is awake.
    alert_settings: RefCell<Option<AlertSettings>>,
    /// Whether old test events were cleared since the object woke.
    tests_cleared: Cell<bool>,
    /// Whether older tips were checked with Stripe for test payments since
    /// the object woke.
    tip_modes_checked: Cell<bool>,
    /// The channel's third party emote names, for chat stats.
    pub(crate) emote_map: crate::chat_stats::EmoteMap,
    /// Hydrate public platform counts from existing user rows on first view.
    pub(crate) chat_sources: Cell<Option<crate::chat_stats::SourceTotals>>,
    /// When the chat total last went to the directory.
    pub(crate) chat_reported: Cell<f64>,
    pub(crate) youtube_feed: RefCell<crate::youtube_feed::Feed>,
}

impl DurableObject for ChannelDo {
    fn new(state: State, env: Env) -> Self {
        let sql = state.storage().sql();
        for stmt in SCHEMA
            .split(';')
            .chain(crate::tips::SCHEMA.split(';'))
            .chain(crate::diagnostics::SCHEMA.split(';'))
            .chain(crate::chat_stats::SCHEMA.split(';'))
            .chain(crate::weather::SCHEMA.split(';'))
            .chain(crate::redeems::SCHEMA.split(';'))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            sql.exec(stmt, None).expect("schema");
        }
        crate::loyalty::seed_previous_credits(&sql).expect("migrate point receipts");
        crate::tips::migrate(&sql);
        crate::games::refund_legacy_hands(&sql, Date::now().as_millis() as i64)
            .expect("settle old hands");
        // The linked account and provider-specific ban id are private to the undo route.
        let _ = sql.exec("ALTER TABLE mod_log ADD COLUMN target TEXT", None);
        // Older channels have no lanes yet: everything there is an alert.
        let _ = sql.exec(
            "ALTER TABLE alerts ADD COLUMN lane TEXT NOT NULL DEFAULT 'alert'",
            None,
        );
        let _ = sql.exec("ALTER TABLE alerts ADD COLUMN voice TEXT", None);
        let _ = sql.exec(
            "CREATE INDEX IF NOT EXISTS alerts_lane ON alerts(lane, status, priority DESC, id)",
            None,
        );
        // Viewer counts used to be Twitch's alone: each platform's own count
        // sits beside the total.
        for p in ["twitch", "kick", "youtube"] {
            let _ = sql.exec(
                &format!("ALTER TABLE viewer_samples ADD COLUMN {p} INTEGER"),
                None,
            );
        }
        let head = sql
            .exec("SELECT COALESCE(MAX(seq), 0) AS value FROM events", None)
            .and_then(|c| c.one::<ValueRow>())
            .map(|r| r.value as u64)
            .unwrap_or(0);
        // Keepalive pings are answered by the runtime without waking us.
        if let Ok(pair) = WebSocketRequestResponsePair::new(PING, PONG) {
            state.set_websocket_auto_response(&pair);
        }
        Self {
            state,
            sql,
            head: Cell::new(head),
            discord_sending: Cell::new(false),
            alert_settings: RefCell::new(None),
            tests_cleared: Cell::new(false),
            tip_modes_checked: Cell::new(false),
            emote_map: RefCell::new(None),
            chat_sources: Cell::new(None),
            chat_reported: Cell::new(0.0),
            youtube_feed: RefCell::default(),
            env,
            bot: RefCell::new(None),
            point_activity: Default::default(),
            recent_diagnostics: RefCell::default(),
            tokens: RefCell::new(std::collections::HashMap::new()),
            refreshing: RefCell::new(std::collections::HashSet::new()),
        }
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        crate::bot::load_bot(&self.env).await;
        let url = req.url()?;
        let path = url.path().to_string();
        let segs: Vec<&str> = path.trim_matches('/').split('/').collect();
        let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();
        // Ingest comes from the Worker's webhook route only; clients never
        // reach it because the Worker forwards a fixed list of routes.
        let internal = matches!(
            segs.as_slice(),
            ["ingest"]
                | ["revoke-sockets"]
                | ["ingest-batch"]
                | ["public-address"]
                | ["public"]
                | ["public", "commands"]
                | ["public", "chatstats"]
                | ["public", "profile"]
                | ["public", "songs"]
                | ["viewer-points"]
                | ["play"]
                | ["spotify-callback"]
                | ["discord-callback"]
                | ["link-callback"]
                | ["adopt-link"]
                | ["twitch-link"]
                | ["twitch-id"]
                | ["forward"]
                | ["public", "media", _]
                | ["public", "tips"]
                | ["public", "tips", _]
                | ["public", "tts", _]
                | ["stripe-event"]
        );
        if !self.tests_cleared.replace(true) {
            if let Err(e) = self.clear_tests() {
                console_error!("Old test events could not be cleared: {e}");
            }
        }
        let access = self.access(&req)?;
        if let Some(k) = req.headers().get(CHANNEL_HEADER)? {
            self.remember_key(&k)?;
        }
        let is_ws = segs.as_slice() == ["ws"];
        if !internal {
            match (access, segs.as_slice()) {
                (Some(Access::Owner), _) | (Some(Access::Overlay), ["ws"]) => {}
                _ => return Response::error("Unauthorized", 401),
            }
            // Reconcile historical test tips before a read that includes
            // payment data. Chat settings and unrelated pages need no Stripe I/O.
            let needs_tips = matches!(
                segs.first(),
                Some(&"tips" | &"history" | &"streams" | &"events" | &"summary")
            ) || (segs.as_slice() == ["stats"]
                && q.get("view").is_none_or(|v| v != "overview"));
            if !is_ws && needs_tips && !self.tip_modes_checked.replace(true) {
                self.check_tip_modes().await;
            }
        }
        match (req.method(), segs.as_slice()) {
            (Method::Post, ["ingest"]) => {
                let mut event: Event = req.json().await?;
                if let Some(to) = self.forward_to()? {
                    event.channel = to.clone();
                    return crate::ingest_to(&self.env, &to, &event).await;
                }
                Response::from_json(&self.ingest(event).await?)
            }
            (Method::Post, ["ingest-batch"]) => {
                let mut events: Vec<Event> = req.json().await?;
                if let Some(to) = self.forward_to()? {
                    let mut results = Vec::with_capacity(events.len());
                    for mut e in events.drain(..) {
                        e.channel = to.clone();
                        let mut res = crate::ingest_to(&self.env, &to, &e).await?;
                        results.push(res.json::<serde_json::Value>().await.unwrap_or_default());
                    }
                    return Response::from_json(&results);
                }
                let mut results = Vec::with_capacity(events.len());
                for e in events {
                    results.push(self.ingest(e).await?);
                }
                Response::from_json(&results)
            }
            (Method::Post, ["revoke-sockets"]) => {
                let target: crate::account::SocketOwner = req.json().await?;
                let reason = if target.app_id.is_some() {
                    "app revoked"
                } else {
                    "access changed"
                };
                for ws in self.state.get_websockets() {
                    let Some(owner) = socket_info(&ws).and_then(|info| info.owner) else {
                        continue;
                    };
                    if owner.account_id == target.account_id
                        && (target.app_id.is_none() || target.app_id == owner.app_id)
                    {
                        let _ = ws.close(Some(CLOSE_NOT_ALLOWED), Some(reason));
                    }
                }
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Get, ["ws"]) => {
                let is_upgrade = req
                    .headers()
                    .get("Upgrade")?
                    .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
                if !is_upgrade {
                    return Response::error("Expected a websocket upgrade", 426);
                }
                let owner = req
                    .headers()
                    .get(SOCKET_OWNER_HEADER)?
                    .map(|raw| serde_json::from_str::<crate::account::SocketOwner>(&raw))
                    .transpose()?;
                let pair = WebSocketPair::new()?;
                self.state.accept_web_socket(&pair.server);
                pair.server.serialize_attachment(SocketInfo {
                    access: access.unwrap_or(Access::Overlay),
                    role: None,
                    owner: owner.clone(),
                    speech_cues: false,
                    speaker: None,
                })?;
                if let Some(owner) = owner {
                    // Register before rechecking. If a concurrent revocation
                    // runs next, it can already find this pending socket.
                    let account = crate::auth::account(&self.env, &owner.account_id)?;
                    let verification = crate::auth::post(
                        &account,
                        "/socket/check",
                        &(self.key().unwrap_or_default(), owner.app_id),
                    )
                    .await;
                    if !matches!(&verification, Ok(r) if r.status_code()==204) {
                        let _ = pair
                            .server
                            .close(Some(CLOSE_NOT_ALLOWED), Some("access changed"));
                        let status = match verification?.status_code() {
                            401 => 401,
                            403 => 403,
                            _ => 503,
                        };
                        return Response::error("Could not verify channel access", status);
                    }
                }
                Response::from_websocket(pair.client)
            }
            (Method::Post, ["public-address"]) => {
                let (handle, revision): (String, u32) = req.json().await?;
                self.save_public_address(&handle, revision)?;
                Response::ok("ok")
            }
            (Method::Get, ["checks"]) => {
                let at = Date::now().as_millis() as i64;
                let bot = self.bot_settings()?;
                let alerts = self.alert_settings()?;
                let state = self.alert_state()?;
                let active=self.count("SELECT EXISTS (SELECT 1 FROM events WHERE kind <> 'other' AND instr(event_id, ':test:')=0) AS n",vec![])? >0;
                let timer_platforms = if bot.enabled && bot.timers.iter().any(|t| t.enabled) {
                    self.timer_platforms(&bot, self.live_session()?.as_ref(), at, None)?
                } else {
                    Vec::new()
                };
                Response::from_json(
                    &serde_json::json!({"at":at,"connections":self.connection_checks()?,
                    "bot":{"enabled":bot.enabled,"commands":bot.commands.iter().filter(|c|c.enabled).count(),
                        "timers":bot.timers.iter().filter(|t|t.enabled).count(),"timerPlatforms":timer_platforms},
                    "alerts":{"enabled":alerts.kinds.iter().filter(|k|k.enabled).count(),"queued":state.queued,
                        "paused":state.paused,"connected":state.overlays_connected,"muted":state.muted},"hasActivity":active}),
                )
            }
            (Method::Get, ["diagnostics"]) => {
                Response::from_json(&serde_json::json!({"entries":self.diagnostic_history()?}))
            }
            (Method::Get, ["state"]) => Response::from_json(&self.alert_state()?),
            (Method::Get, ["history"]) => {
                let before = q
                    .get("before")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(u64::MAX / 2);
                let limit = q
                    .get("limit")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(100u64)
                    .clamp(1, 500);
                let filter = q.get("filter").map(String::as_str).unwrap_or("all");
                let search = q.get("q").map(|s| s.trim()).filter(|s| !s.is_empty());
                Response::from_json(&History {
                    head_seq: self.head.get(),
                    events: self.history(before, limit, filter, search)?,
                })
            }
            (Method::Get, ["summary"]) => {
                let since = q
                    .get("since")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or_else(|| Date::now().as_millis() as i64 - 86_400_000);
                Response::from_json(&self.summary(since)?)
            }
            (Method::Post, ["viewer-points"]) => {
                crate::viewer_points::channel(self, req.json().await?).await
            }
            (Method::Post, ["play"]) => {
                let Ok(ask) = req.json::<crate::page_games::PlayAsk>().await else {
                    return Response::error("That play could not be read", 400);
                };
                if !ask.verify_links(self).await? {
                    return crate::page_games::changed_links();
                }
                let schedule = ask.starts_flight();
                let response = self.play_page(ask, Date::now().as_millis() as i64)?;
                // Complete settlement before yielding to the alarm scheduler.
                if schedule && response.status_code() == 200 {
                    self.schedule().await?;
                }
                Ok(response)
            }
            (Method::Get, ["public", "media", id]) => self.media_file(id),
            (Method::Get, ["public", "tts", id]) => self.tts_file(id),
            (Method::Get, ["public", "tips", "leaderboard"]) => self.public_tip_leaderboard(),
            (Method::Get, ["public", "tips"]) => {
                let country = q.get("country").cloned().unwrap_or_default();
                Response::from_json(&self.tips_public(&country).await?)
            }
            (Method::Post, ["public", "tips", "final-v1"]) => self.tips_create(req).await,
            (Method::Get, ["public", "tips", id]) => self.tips_status(id).await,
            (Method::Post, ["stripe-event"]) => {
                let ev: serde_json::Value = req.json().await?;
                self.stripe_event(ev).await?;
                Response::ok("ok")
            }
            (Method::Get, ["tips"]) => {
                let origin = url.origin().ascii_serialization();
                let host = url.host_str().unwrap_or_default().to_string();
                Response::from_json(&self.tips_view(&origin, &host).await?)
            }
            (Method::Get, ["tips", "held"]) => Response::from_json(&self.tips_held()?),
            (Method::Post, ["tips", "speech-check"]) => {
                let Ok(sample) = req.json::<crate::tips::SpeechCheck>().await else {
                    return Response::error("Check the sample fields.", 400);
                };
                match sample.check() {
                    Ok(v) => Response::from_json(&v),
                    Err(m) => Response::error(m, 400),
                }
            }
            (Method::Post, ["tips", "settings"]) => {
                let s: crate::tips::TipChanges = match req.json().await {
                    Ok(s) => s,
                    Err(_) => return Response::error("Those settings could not be read.", 400),
                };
                match self.tips_save_settings(s) {
                    Ok(s) => Response::from_json(&s),
                    Err(m) => Response::error(m, 400),
                }
            }
            (Method::Post, ["tips", "connect"]) => {
                let origin = url.origin().ascii_serialization();
                self.tips_connect(req, &origin).await
            }
            (Method::Post, ["tips", "disconnect"]) => self.tips_disconnect().await,
            (Method::Post, ["tips", "stripe-session"]) => self.tips_stripe_session(req).await,
            (Method::Post, ["tips", id, action]) => self.tips_action(id, action).await,
            (Method::Get, ["media"]) => Response::from_json(&self.media_list()?),
            (Method::Get, ["streams"]) => Response::from_json(&self.streams_view()?),
            (Method::Get, ["stats"]) => {
                let days = q.get("days").and_then(|v| v.parse().ok()).unwrap_or(30);
                let tz = q.get("tz").and_then(|v| v.parse().ok()).unwrap_or(0);
                let end = q.get("end").and_then(|v| v.parse().ok()).unwrap_or(0);
                let overview = q.get("view").is_some_and(|v| v == "overview");
                Response::from_json(&self.stats(days, tz, end, overview)?)
            }
            (Method::Post, ["media"]) => {
                let name = q.get("name").cloned().unwrap_or_default();
                let bytes = req.bytes().await?;
                match self.media_add(&name, &bytes)? {
                    Ok(file) => Response::from_json(&file),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["media", id, "delete"]) => {
                self.media_delete(id)?;
                Response::from_json(&self.media_list()?)
            }
            (Method::Get, ["schedule"]) => self.schedule_view(),
            (Method::Post, ["schedule"]) => self.save_schedule(req).await,
            (Method::Get, ["channel-cover"]) => Response::from_json(&serde_json::json!({
                "cover": self.channel_cover()?, "picture": self.channel_picture()?,
            })),
            (Method::Post, ["channel-cover"]) => {
                #[derive(Deserialize)]
                struct Cover {
                    cover: Option<String>,
                    picture: Option<String>,
                }
                let Ok(update) = req.json::<Cover>().await else {
                    return Response::error("Choose a channel picture or cover.", 400);
                };
                let image = |id: &str| -> Result<bool> {
                    Ok(moomu_core::media::valid_id(id)
                        && moomu_core::media::type_of(id).starts_with("image/")
                        && self.media_exists(id)?)
                };
                // Save one field at a time so a stale profile form cannot
                // replace a cover selected on another device, or vice versa.
                match (update.cover, update.picture) {
                    (Some(id), None)
                        if matches!(id.as_str(), "auto" | "dusk" | "plain") || image(&id)? =>
                    {
                        self.set_config("channel_cover", &id)?;
                    }
                    (None, Some(id)) if id.is_empty() || image(&id)? => {
                        self.set_config("channel_picture", &id)?;
                    }
                    _ => return Response::error("Choose an image from this channel.", 400),
                }
                Response::from_json(&serde_json::json!({
                    "cover": self.channel_cover()?, "picture": self.channel_picture()?,
                }))
            }
            (Method::Get, ["alert-settings"]) => Response::from_json(&self.alert_settings()?),
            (Method::Post, ["alert-settings"]) => {
                let Ok(body) = req.json::<AlertSettings>().await else {
                    return Response::error("Those settings could not be read", 400);
                };
                for k in &body.kinds {
                    for id in [&k.sound, &k.image].into_iter().flatten() {
                        if !id.is_empty() && !self.media_exists(id)? {
                            return Response::error("That file was deleted. Pick another.", 400);
                        }
                    }
                }
                match body.validated() {
                    Ok(settings) => {
                        self.sql.exec(
                            "INSERT INTO config (key, value) VALUES ('alert_settings', ?)
                             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            vec![serde_json::to_string(&settings)?.into()],
                        )?;
                        self.alert_settings.replace(Some(settings.clone()));
                        Response::from_json(&settings)
                    }
                    Err(Invalid(message)) => Response::error(message, 400),
                }
            }
            (Method::Get, ["widget-settings"]) => Response::from_json(&self.widget_settings()?),
            (Method::Post, ["widget-settings"]) => {
                let Ok(body) = req.json::<WidgetSettings>().await else {
                    return Response::error("Those settings could not be read", 400);
                };
                match body.validated() {
                    Ok(settings) => {
                        self.sql.exec(
                            "INSERT INTO config (key, value) VALUES ('widget_settings', ?)
                             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            vec![serde_json::to_string(&settings)?.into()],
                        )?;
                        // Widgets on screen pick up the new goal at once.
                        self.send_widget_data()?;
                        Response::from_json(&settings)
                    }
                    Err(Invalid(message)) => Response::error(message, 400),
                }
            }
            (Method::Get, ["permissions"]) => {
                if q.contains_key("active") {
                    if !self.platform_on(Platform::Twitch)?
                        || self.linked(Platform::Twitch)?.is_none()
                    {
                        return Response::error("Twitch is not active for this channel", 409);
                    }
                } else {
                    self.remember_site(&url)?;
                }
                Response::from_json(&self.grant_states().await?)
            }
            (Method::Get, ["bot"]) => {
                // `!commands` links to the commands page on this site.
                self.remember_site(&url)?;
                Response::from_json(&self.bot_view().await?)
            }
            (
                Method::Post,
                ["import", "streamelements"] | ["import", "streamelements", "preview"],
            ) => {
                let Ok(body) = req.json::<crate::import::ImportRequest>().await else {
                    return Response::error("Paste your StreamElements JWT token", 400);
                };
                let result = if segs.last() == Some(&"preview") {
                    self.preview_streamelements(body).await?
                } else {
                    self.import_streamelements(body).await?
                };
                match result {
                    Ok(r) => Response::from_json(&r),
                    Err(m) => Response::error(m, 400),
                }
            }
            (Method::Post, ["import", "other"]) => {
                let Ok(body) = req.json::<crate::migrate::MigrateRequest>().await else {
                    return Response::error("That import could not be read", 400);
                };
                match self.import_other(body).await? {
                    Ok(r) => Response::from_json(&r),
                    Err(m) => Response::error(m, 400),
                }
            }
            (Method::Get, ["public", "songs"]) => Response::from_json(&self.songs_public()?),
            (Method::Get, ["spotify-callback"]) => {
                let code = q.get("code").cloned().unwrap_or_default();
                let state = q.get("state").cloned().unwrap_or_default();
                let location = self.spotify_callback(&code, &state).await?;
                // The dashboard and Moomu Control show the new connection at once.
                self.songs_changed()?;
                Response::from_json(&serde_json::json!({ "location": location }))
            }
            (_, ["songs", rest @ ..]) => self.songs_route(req, rest).await,
            (Method::Get, ["discord-callback"]) => {
                let code = q.get("code").cloned().unwrap_or_default();
                let state = q.get("state").cloned().unwrap_or_default();
                let location = self.discord_callback(&code, &state).await?;
                Response::from_json(&serde_json::json!({ "location": location }))
            }
            (_, ["discord", rest @ ..]) => {
                let rest: Vec<&str> = rest.to_vec();
                self.discord_route(req, &rest).await
            }
            (Method::Get, ["viewer-media"]) => Response::from_json(&self.viewer_media_view()?),
            (Method::Post, ["viewer-media"]) => {
                let body = req.json().await.unwrap_or(serde_json::Value::Null);
                self.media_save(body).await
            }
            (Method::Post, ["viewer-media", action]) => {
                self.media_action(None, action, &mut req, "Dashboard").await
            }
            (Method::Post, ["viewer-media", id, action]) => {
                self.media_action(Some(id), action, &mut req, "Dashboard")
                    .await
            }
            (Method::Post, ["deck", action]) => self.deck(req, action).await,
            (Method::Get, ["link-callback"]) => {
                let get = |k: &str| q.get(k).cloned().unwrap_or_default();
                let location = self
                    .link_callback(&get("code"), &get("state"), &get("nonce"))
                    .await?;
                Response::from_json(&serde_json::json!({ "location": location }))
            }
            (Method::Post, ["adopt-link"]) => {
                let a: crate::platforms::Adopt = req.json().await?;
                self.adopt_link(a).await?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, ["twitch-link"]) => {
                let a: moomu_core::platforms::LinkedAccount = req.json().await?;
                self.twitch_link(a).await?;
                // A sign in may have just allowed channel points: make what waited.
                self.sync_unsettled().await;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Get, ["twitch-id"]) => {
                Response::from_json(&serde_json::json!({ "id": self.broadcaster_id() }))
            }
            (Method::Post, ["forward"]) => {
                let v: serde_json::Value = req.json().await?;
                let to = v["to"].as_str().unwrap_or_default();
                self.set_config("forward_to", to)?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, ["platforms-link"]) => {
                let p = q
                    .get("platform")
                    .and_then(|p| moomu_core::Platform::parse(p))
                    .filter(|p| moomu_core::Platform::LINKABLE.contains(p));
                let origin = q.get("origin").cloned().unwrap_or_default();
                let edits = q.get("edits").is_some_and(|v| v == "1");
                let rewards = q.get("rewards").is_some_and(|v| v == "1");
                match p {
                    Some(p) => match self.link_start(p, &origin, edits, rewards)? {
                        Ok((url, nonce)) => {
                            Response::from_json(&serde_json::json!({ "url": url, "nonce": nonce }))
                        }
                        Err(m) => Response::error(m, 400),
                    },
                    None => Response::error("Not found", 404),
                }
            }
            (Method::Get, ["platforms"]) => self.platforms_route(false, &[]).await,
            (Method::Get, ["platforms", "youtube", "chat"]) => {
                self.youtube_snapshot(q.get("after").map(String::as_str).unwrap_or_default())
            }
            // Internal only. The outer router never accepts this path.
            (Method::Post, ["youtube-read"]) => {
                self.read_youtube_due(Date::now().as_millis() as i64, true)
                    .await?;
                self.schedule().await?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Get, ["platforms", p, "token"]) => {
                let fresh = q.get("fresh").is_some_and(|v| v == "1");
                self.app_platform_token(p, fresh).await
            }
            // Moomu Control changed the YouTube title or category: YouTube
            // sends no event for it, so the app says so for the activity feed.
            (Method::Post, ["platforms", "youtube", "info"]) => {
                let Ok(body) = req.json::<serde_json::Value>().await else {
                    return Response::error("Send the title and category", 400);
                };
                let text = |k: &str| {
                    body[k]
                        .as_str()
                        .map(|s| s.trim().chars().take(200).collect::<String>())
                        .filter(|s| !s.is_empty())
                };
                if self.linked(moomu_core::Platform::Youtube)?.is_some() {
                    self.note_youtube_info(text("title").as_deref(), text("category").as_deref())
                        .await?;
                }
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, ["platforms", rest @ ..]) => self.platforms_route(true, rest).await,
            (Method::Get, ["public", "chatstats"]) => {
                let mut stats = self.chat_stats()?;
                stats["channel"] = self.public_profile().await?;
                Response::from_json(&stats)
            }
            (Method::Get, ["public", "profile"]) => {
                Response::from_json(&self.public_profile().await?)
            }
            (Method::Get, ["public", "commands"] | ["commands"]) => match self.public_commands()? {
                Some(p) => Response::from_json(&p),
                None => Response::error("This channel's bot is off", 404),
            },
            (Method::Post, ["bot"]) => {
                let Ok(body) = req.json::<moomu_core::bot::BotSettings>().await else {
                    return Response::error("Those bot settings could not be read", 400);
                };
                match body.validated(&self.bot_settings()?) {
                    Ok(s) => {
                        self.save_bot_settings(&s)?;
                        self.schedule().await?;
                        Response::from_json(&self.bot_view().await?)
                    }
                    Err(Invalid(message)) => Response::error(message, 400),
                }
            }
            (Method::Post, ["bot", "ask"]) => {
                let Ok(body) = req.json::<moomu_core::ask::AskUpdate>().await else {
                    return Response::error("Those !ask settings could not be read", 400);
                };
                match self.save_ask(body)? {
                    Ok(_) => Response::from_json(&self.bot_view().await?),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["bot", "shoutout"]) => {
                let Ok(body) = req.json::<moomu_core::shoutout::ShoutoutSettings>().await else {
                    return Response::error("Those shoutout settings could not be read", 400);
                };
                match self.save_shoutout(body)? {
                    Ok(()) => Response::from_json(&self.bot_view().await?),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["bot", "chatbot"]) => {
                let Ok(body) = req.json::<moomu_core::ask::ChatbotSettings>().await else {
                    return Response::error("Those AI chatbot settings could not be read", 400);
                };
                match self.save_chatbot(body)? {
                    Ok(()) => Response::from_json(&self.bot_view().await?),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["bot", "translate"]) => {
                let Ok(body) = req.json::<moomu_core::translate::TranslateSettings>().await else {
                    return Response::error("Those translate settings could not be read", 400);
                };
                match self.save_translate(body)? {
                    Ok(()) => Response::from_json(&self.bot_view().await?),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["bot", "timers", id, "send"]) => match self
                .send_timer_now(id, q.get("platform").map(String::as_str))
                .await?
            {
                Ok(()) => Response::from_json(&self.bot_view().await?),
                Err((status, message)) => Response::error(message, status),
            },
            (Method::Get, ["bot", "quotes"]) => Response::from_json(&crate::community::QuoteList {
                quotes: self.quotes()?,
            }),
            (Method::Post, ["bot", "quotes"]) => {
                let Ok(body) = req.json::<crate::community::QuoteInput>().await else {
                    return Response::error("That quote could not be read", 400);
                };
                match self.add_quote(body)? {
                    Ok(q) => Response::from_json(&q),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["bot", "quotes", id]) => {
                let Ok(id) = id.parse::<i64>() else {
                    return Response::error("There is no such quote", 404);
                };
                let Ok(body) = req.json::<crate::community::QuoteInput>().await else {
                    return Response::error("That quote could not be read", 400);
                };
                match self.edit_quote(id, body)? {
                    Ok(q) => Response::from_json(&q),
                    Err((status, message)) => Response::error(message, status),
                }
            }
            (Method::Post, ["bot", "quotes", id, "delete"]) => {
                let id = id.parse::<i64>().unwrap_or(0);
                match self.delete_quote(id)? {
                    Some(q) => Response::from_json(&q),
                    None => Response::error(format!("There is no quote #{id}"), 404),
                }
            }
            (Method::Post, ["bot", "counters", name, "set"]) => {
                #[derive(serde::Deserialize)]
                struct SetValue {
                    value: i64,
                }
                let Ok(body) = req.json::<SetValue>().await else {
                    return Response::error("That number could not be read", 400);
                };
                if self.set_counter(name, body.value)? {
                    Response::from_json(&self.bot_view().await?)
                } else {
                    Response::error("That counter no longer exists", 404)
                }
            }
            (Method::Post, ["bot", "try"]) => {
                let Ok(body) = req.json::<crate::bot::TryRequest>().await else {
                    return Response::error("That test could not be read", 400);
                };
                match self.try_bot(body).await? {
                    Ok(r) => Response::from_json(&r),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Get, ["chat-alerts"]) => Response::from_json(&self.chat_alerts_view().await?),
            (Method::Post, ["chat-alerts"]) => {
                let Ok(body) = req
                    .json::<moomu_core::chat_alerts::ChatAlertSettings>()
                    .await
                else {
                    return Response::error("Those chat alert settings could not be read", 400);
                };
                match body.validated() {
                    Ok(s) => {
                        self.save_chat_alerts(&s).await?;
                        Response::from_json(&self.chat_alerts_view().await?)
                    }
                    Err(Invalid(message)) => Response::error(message, 400),
                }
            }
            (Method::Get, ["moderation"]) => Response::from_json(&self.mod_view().await?),
            (Method::Post, ["moderation"]) => {
                let Ok(body) = req.json::<moomu_core::moderation::ModSettings>().await else {
                    return Response::error("Those moderation settings could not be read", 400);
                };
                match body.validated() {
                    Ok(s) => {
                        self.save_mod_settings(&s)?;
                        Response::from_json(&self.mod_view().await?)
                    }
                    Err(Invalid(message)) => Response::error(message, 400),
                }
            }
            (Method::Post, ["moderation", "try"]) => {
                let Ok(body) = req.json::<crate::moderation::TryRequest>().await else {
                    return Response::error("That test could not be read", 400);
                };
                match self.try_moderation(body)? {
                    Ok(r) => Response::from_json(&r),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Get, ["moderation", "log"]) => {
                let before = q
                    .get("before")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(i64::MAX);
                let limit = q
                    .get("limit")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(50i64)
                    .clamp(1, 200);
                Response::from_json(&serde_json::json!({ "entries": self.mod_log(before, limit)? }))
            }
            (Method::Post, ["moderation", "log", id, "undo"]) => {
                let Ok(id) = id.parse::<i64>() else {
                    return Response::error("That entry is no longer in the log", 404);
                };
                match self.undo_mod_action(id).await? {
                    Ok(entry) => Response::from_json(&entry),
                    Err((status, message)) => Response::error(message, status),
                }
            }
            (Method::Get, ["loyalty"]) => Response::from_json(&self.loyalty_view().await?),
            (Method::Post, ["loyalty"]) => {
                let Ok(body) = req.json::<serde_json::Value>().await else {
                    return Response::error("Those points settings could not be read", 400);
                };
                match crate::loyalty::parse_settings(body) {
                    Ok(s) => {
                        self.save_loyalty_settings(&s).await?;
                        Response::from_json(&self.loyalty_view().await?)
                    }
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Get, ["public"]) => {
                if self.loyalty_settings()?.enabled {
                    if let Err(e) = self.refresh_rankings().await {
                        console_error!("Could not refresh point rankings: {e}");
                    }
                }
                match self.public_store(q.get("viewer").map(String::as_str))? {
                    Some(p) if q.get("profile").is_some_and(|v| v == "1") => {
                        let mut store = serde_json::to_value(p)?;
                        store["profile"] = self.public_profile().await?;
                        Response::from_json(&store)
                    }
                    Some(p) => Response::from_json(&p),
                    None => Response::error("This channel has no points", 404),
                }
            }
            (Method::Get, ["loyalty", "store"]) => {
                self.remember_site(&url)?;
                Response::from_json(&self.store_view()?)
            }
            (Method::Post, ["loyalty", "store"]) => {
                self.remember_site(&url)?;
                let Ok(body) = req.json::<moomu_core::store::StoreSettings>().await else {
                    return Response::error("Those store settings could not be read", 400);
                };
                match self.save_store_settings(body)? {
                    Ok(()) => Response::from_json(&self.store_view()?),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Get, ["loyalty", "redemptions"]) => {
                let num =
                    |k: &str, d: i64| q.get(k).and_then(|v| v.parse::<i64>().ok()).unwrap_or(d);
                Response::from_json(&serde_json::json!({ "redemptions": self.redemptions(
                    q.get("status").map_or("pending", String::as_str),
                    num("before", i64::MAX),
                    num("limit", 50).clamp(1, 200),
                )? }))
            }
            (Method::Post, ["loyalty", "redemptions", id, action]) => {
                let Ok(id) = id.parse::<i64>() else {
                    return Response::error("That redemption is no longer kept", 404);
                };
                match self.settle(id, action)? {
                    Ok(r) => Response::from_json(&r),
                    Err((status, message)) => Response::error(message, status),
                }
            }
            (Method::Get, ["speech"]) => Response::from_json(&self.speech_view().await?),
            (Method::Post, ["speech"]) => self.save_speech(req).await,
            (Method::Post, ["speech", "preview"]) => self.preview_speech(req).await,
            (Method::Post, ["speech", "guard"]) => self.save_speech_guard(req).await,
            (Method::Get, ["redeems"]) => Response::from_json(&self.redeems_view().await?),
            (Method::Post, ["redeems"]) => {
                let Ok(body) = req.json::<moomu_core::redeems::RedeemSettings>().await else {
                    return Response::error("Those redeems could not be read", 400);
                };
                match self.save_redeems(body).await? {
                    Ok(v) => Response::from_json(&v),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Post, ["redeems", "test"]) => {
                #[derive(Deserialize)]
                struct TryTts {
                    #[serde(default)]
                    message: String,
                    /// A redeem's id, to show that redeem; none for text to speech.
                    #[serde(default)]
                    redeem: Option<String>,
                }
                let Ok(body) = req.json::<TryTts>().await else {
                    return Response::error("That message could not be read", 400);
                };
                match self
                    .test_redeem(&body.message, body.redeem.as_deref())
                    .await?
                {
                    Ok(view) => Response::from_json(&view),
                    Err(message) => Response::error(message, 400),
                }
            }
            (Method::Get, ["giveaways"]) => Response::from_json(&self.giveaways_view()?),
            (Method::Post, ["giveaways"]) => {
                let Ok(body) = req.json::<crate::giveaway::StartGiveaway>().await else {
                    return Response::error("That giveaway could not be read", 400);
                };
                match self.start_giveaway(body).await? {
                    Ok(()) => Response::from_json(&self.giveaways_view()?),
                    Err((status, message)) => Response::error(message, status),
                }
            }
            (Method::Post, ["giveaways", id, action]) => {
                let Ok(id) = id.parse::<i64>() else {
                    return Response::error("That giveaway is over", 409);
                };
                match self.giveaway_action(id, action).await? {
                    Ok(()) => Response::from_json(&self.giveaways_view()?),
                    Err((status, message)) => Response::error(message, status),
                }
            }
            (Method::Get, ["loyalty", "viewers"]) => {
                self.refresh_rankings().await?;
                let num =
                    |k: &str, d: i64| q.get(k).and_then(|v| v.parse::<i64>().ok()).unwrap_or(d);
                Response::from_json(
                    &self.loyalty_viewers(
                        q.get("q").map_or("", String::as_str),
                        q.get("platform")
                            .and_then(|p| moomu_core::Platform::parse(p)),
                        num("limit", 50).clamp(1, 200),
                        num("offset", 0).max(0),
                    )?,
                )
            }
            (Method::Get, ["loyalty", "viewers", id, "ledger"]) => {
                let id = crate::loyalty::viewer_id(id);
                self.sync_wallets(std::slice::from_ref(&id)).await?;
                Response::from_json(&serde_json::json!({ "entries": self.ledger(&id)? }))
            }
            (Method::Post, ["loyalty", "viewers", id, "adjust"]) => {
                let Ok(body) = req.json::<crate::loyalty::Adjust>().await else {
                    return Response::error("That change could not be read", 400);
                };
                let id = crate::loyalty::viewer_id(id);
                self.sync_wallets(std::slice::from_ref(&id)).await?;
                match self.adjust_points(&id, body)? {
                    Ok(v) => Response::from_json(&v),
                    Err((status, message)) => Response::error(message, status),
                }
            }
            (Method::Get, ["scene"]) => Response::from_json(&self.scene_state()?),
            (Method::Get, ["overlays"]) => Response::from_json(&self.overlays()?),
            (Method::Post, ["overlays"]) => {
                let Ok(list) = req.json::<Vec<crate::overlays::Overlay>>().await else {
                    return Response::error("Those overlays could not be read", 400);
                };
                match self.save_overlays(list) {
                    Ok(saved) => Response::from_json(&saved),
                    Err(e) => Response::error(e, 400),
                }
            }
            (Method::Post, ["scene"]) => {
                let Ok(body) = req.json::<Scene>().await else {
                    return Response::error("That layout could not be read", 400);
                };
                match body.validated() {
                    Ok(scene) => {
                        self.save_draft(&scene)?;
                        Response::from_json(&self.scene_state()?)
                    }
                    Err(Invalid(message)) => Response::error(message, 400),
                }
            }
            (Method::Post, ["scene", "publish"]) => {
                let (draft, _) = self.draft()?;
                let version = self.published()?.map_or(0, |p| p.version) + 1;
                self.sql.exec(
                    "INSERT INTO scene_versions (version, published_at, body) VALUES (?, ?, ?)",
                    vec![
                        (version as i64).into(),
                        (Date::now().as_millis() as i64).into(),
                        serde_json::to_string(&draft)?.into(),
                    ],
                )?;
                self.sql.exec(
                    "DELETE FROM scene_versions WHERE version <= ?",
                    vec![(version as i64 - KEPT_VERSIONS as i64).into()],
                )?;
                // Every overlay on screen switches to the new layout at once.
                self.send_widget_data()?;
                Response::from_json(&self.scene_state()?)
            }
            (Method::Post, ["scene", "restore", version]) => {
                let Ok(v) = version.parse::<i64>() else {
                    return Response::error("Unknown version", 404);
                };
                let rows = self
                    .sql
                    .exec(
                        "SELECT body AS value FROM scene_versions WHERE version = ?",
                        vec![v.into()],
                    )?
                    .to_array::<TextRow>()?;
                let Some(row) = rows.first() else {
                    return Response::error("That version is no longer kept", 404);
                };
                // Back into the draft, so it can be checked before publishing.
                self.save_draft(&serde_json::from_str(&row.value)?)?;
                Response::from_json(&self.scene_state()?)
            }
            (Method::Post, ["erase"]) => {
                // The owner deleted their account. Only the Worker sends this
                // (it is not in the list it forwards for clients).
                // Linked platforms stop sending events first (best effort).
                for p in moomu_core::Platform::LINKABLE {
                    if self.linked(p).ok().flatten().is_some() {
                        if let Err(e) = self.unlink(p).await {
                            console_error!("Unlinking {} on delete failed: {e}", p.label());
                        }
                    }
                }
                if let (Some(key), Some(tw)) = (
                    self.key().filter(|k| !k.starts_with("twitch:")),
                    self.linked(moomu_core::Platform::Twitch).ok().flatten(),
                ) {
                    let _ = crate::directory_platform(
                        &self.env,
                        "remove",
                        moomu_core::Platform::Twitch,
                        &tw.id,
                        &key,
                    )
                    .await;
                    let _ = crate::set_forward(&self.env, &tw.id, "").await;
                }
                for ws in self.state.get_websockets() {
                    let _ = ws.close(Some(CLOSE_LINK_REPLACED), Some("channel deleted"));
                }
                self.recent_diagnostics
                    .replace(crate::diagnostics::Recent::default());
                for table in [
                    "diagnostics",
                    "alerts",
                    "events",
                    "settings",
                    "config",
                    "secrets",
                    "scene_versions",
                    "bot_cooldowns",
                    "bot_sent",
                    "timer_state",
                    "timer_platform_state",
                    "mod_strikes",
                    "mod_log",
                    "quotes",
                    "points",
                    "points_links",
                    "points_ledger",
                    "points_imports",
                    "points_active",
                    "watch_time",
                    "raffle_entries",
                    "page_crash",
                    "media",
                    "media_pieces",
                    "stream_recaps",
                    "history_events",
                    "redemptions",
                    "giveaways",
                    "giveaway_entries",
                    "tips",
                    "tts",
                    "redeem_speech",
                    "chat_meta",
                    "chat_users",
                    "chat_emotes",
                    "chat_commands",
                    "chat_hashtags",
                    "chat_se",
                    "weather_cache",
                    "weather_calls",
                ] {
                    self.sql.exec(&format!("DELETE FROM {table}"), None)?;
                }
                self.state.storage().delete_alarm().await?;
                self.head.set(0);
                self.chat_sources.set(None);
                self.chat_reported.set(0.0);
                *self.emote_map.borrow_mut() = None;
                *self.alert_settings.borrow_mut() = None;
                *self.bot.borrow_mut() = None;
                self.tokens.borrow_mut().clear();
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Get, ["overlay-token"]) => {
                Response::from_json(&serde_json::json!({ "token": self.overlay_token()? }))
            }
            (Method::Post, ["overlay-token", "rotate"]) => {
                let token = crate::util::random_hex(24)?;
                self.sql.exec(
                    "INSERT INTO secrets (key, value) VALUES ('overlay_token', ?)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    vec![token.as_str().into()],
                )?;
                // The old link stops working right away, even for open overlays.
                for ws in self.state.get_websockets() {
                    if socket_info(&ws).is_some_and(|i| i.access == Access::Overlay) {
                        let _ = ws.close(Some(CLOSE_LINK_REPLACED), Some("link replaced"));
                    }
                }
                Response::from_json(&serde_json::json!({ "token": token }))
            }
            (Method::Get, ["events"]) => {
                let after = q.get("after").and_then(|v| v.parse().ok()).unwrap_or(0u64);
                let limit = q
                    .get("limit")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(100u64)
                    .min(REPLAY_LIMIT);
                Response::from_json(&self.events_after(after, limit)?)
            }
            (Method::Post, ["alerts", "replay", seq]) => {
                let seq: u64 = seq
                    .parse()
                    .map_err(|_| Error::RustError("bad seq".into()))?;
                self.replay(seq).await?;
                Response::from_json(&self.alert_state()?)
            }
            (Method::Post, ["alerts", "play-next", id]) => {
                let id: u64 = id.parse().map_err(|_| Error::RustError("bad id".into()))?;
                self.sql.exec(
                    "UPDATE alerts SET priority = 1 WHERE id = ? AND status = 'queued'",
                    vec![(id as i64).into()],
                )?;
                self.broadcast_state()?;
                Response::from_json(&self.alert_state()?)
            }
            (Method::Post, ["alerts", "reload"]) => {
                // Every OBS source of this channel loads its page again.
                for ws in self.state.get_websockets() {
                    if socket_info(&ws).is_some_and(|i| {
                        matches!(
                            i.role,
                            Some(
                                Role::Overlay
                                    | Role::Widget
                                    | Role::Redeems
                                    | Role::Media
                                    | Role::Speech
                            )
                        )
                    }) {
                        let _ = ws.send_with_str(r#"{"type":"reload"}"#);
                    }
                }
                Response::from_json(&self.alert_state()?)
            }
            (Method::Post, ["alerts", action]) => {
                let action: AlertAction =
                    serde_json::from_value(serde_json::Value::String(action.to_string()))
                        .map_err(|_| Error::RustError("unknown action".into()))?;
                let expected = if matches!(action, AlertAction::Skip | AlertAction::SkipRedeem) {
                    let bytes = req.bytes().await?;
                    if bytes.is_empty() {
                        None
                    } else {
                        // Older clients send no payload or an empty object.
                        match serde_json::from_slice::<serde_json::Value>(&bytes) {
                            Ok(serde_json::Value::Object(body)) if body.is_empty() => None,
                            Ok(body) if body["expectedSeq"].is_u64() => {
                                body["expectedSeq"].as_u64()
                            }
                            _ => return Response::error("Invalid alert ID", 400),
                        }
                    }
                } else {
                    None
                };
                self.control(action, expected).await
            }
            _ => Response::error("Not found", 404),
        }
    }

    async fn alarm(&self) -> Result<Response> {
        self.settle_flights(Date::now().as_millis() as i64)?;
        crate::bot::load_bot(&self.env).await;
        let now = Date::now().as_millis() as i64;
        for lane in [LANE_ALERT, LANE_REDEEM] {
            let Some(p) = self.playing_in(lane)? else {
                continue;
            };
            if now >= p.deadline() {
                if p.voice.is_none() && self.sockets(lane_role(lane)).is_empty() {
                    // Nobody is watching: keep it for when OBS comes back.
                    self.sql.exec(
                        "UPDATE alerts SET status = 'queued', started_at = NULL WHERE id = ?",
                        vec![(p.id as i64).into()],
                    )?;
                    if let Ok(ev) = self.event(p.event_seq as u64) {
                        self.diagnose_alert(
                            &ev.event,
                            DiagnosticStatus::Queued,
                            "The overlay disconnected. Playback will retry when it reconnects.",
                        );
                    }
                } else {
                    self.finish(&p, "timeout")?;
                }
                if self.dispatch().await?.is_none() {
                    self.broadcast_state()?;
                }
            }
        }
        if let Err(e) = self.run_timers(now, None).await {
            console_error!("A timer could not post: {e}");
        }
        if let Err(e) = self.run_loyalty(now).await {
            console_error!("Points could not be paid: {e}");
        }
        if let Err(e) = self.run_filesay(now).await {
            console_error!("A !filesay line could not post: {e}");
        }
        if let Err(e) = self.run_raffle(now).await {
            console_error!("The raffle could not post: {e}");
        }
        if let Err(e) = self.run_viewers(now).await {
            console_error!("The viewer count could not be read: {e}");
        }
        if let Err(e) = self.run_tip_releases(now).await {
            console_error!("A held tip could not be released: {e}");
        }
        if let Err(e) = self.run_songs(now).await {
            console_error!("Spotify could not be read for song requests: {e}");
        }
        if let Err(e) = self.run_youtube(now).await {
            console_error!("YouTube chat could not be read: {e}");
        }
        if let Err(e) = self.run_discord(now).await {
            console_error!("The stream's end could not be posted to Discord: {e}");
        }
        if let Err(e) = self.run_viewer_media(now).await {
            console_error!("Viewer media could not move on: {e}");
        }
        self.schedule().await?;
        Response::ok("ok")
    }

    async fn websocket_message(
        &self,
        ws: WebSocket,
        message: WebSocketIncomingMessage,
    ) -> Result<()> {
        crate::bot::load_bot(&self.env).await;
        let WebSocketIncomingMessage::String(text) = message else {
            return Ok(());
        };
        let frame: ClientFrame = match serde_json::from_str(&text) {
            Ok(f) => f,
            Err(e) => {
                let _ = send(
                    &ws,
                    &ServerFrame::Error {
                        message: e.to_string(),
                    },
                );
                return Ok(());
            }
        };
        match frame {
            ClientFrame::Hello {
                role,
                last_seq,
                speech_cues,
            } => {
                let info = socket_info(&ws);
                if let Some(current) = info.as_ref().and_then(|i| i.role) {
                    // Chat and Control resync a feed with a fresh cursor on the
                    // same socket. A player must keep its existing clip claim.
                    if role != current
                        || matches!(role, Role::Speech | Role::Overlay | Role::Redeems)
                    {
                        return Ok(());
                    }
                }
                let access = info.as_ref().map_or(Access::Overlay, |i| i.access);
                if access == Access::Overlay && role == Role::Feed {
                    let _ = send(
                        &ws,
                        &ServerFrame::Error {
                            message: "This link only works as an overlay or a widget.".into(),
                        },
                    );
                    let _ = ws.close(Some(CLOSE_NOT_ALLOWED), Some("overlay link"));
                    return Ok(());
                }
                ws.serialize_attachment(SocketInfo {
                    access,
                    role: Some(role),
                    owner: info.and_then(|i| i.owner),
                    speech_cues,
                    speaker: None,
                })?;
                if role == Role::Speech {
                    send(
                        &ws,
                        &ServerFrame::SpeechState {
                            muted: self.setting("muted")?,
                            paused: self.setting("paused")?,
                        },
                    )?;
                    self.dispatch().await?;
                    return Ok(());
                }
                // Overlay links do not get to read the log.
                let last_seq = if access == Access::Owner {
                    last_seq
                } else {
                    None
                };
                let mut truncated = false;
                if let Some(after) = last_seq {
                    let missed = self.head.get().saturating_sub(after);
                    truncated = missed > REPLAY_LIMIT;
                    for ev in self.events_after(after, REPLAY_LIMIT)? {
                        let ev = if role == Role::Feed {
                            Some(ev)
                        } else {
                            stream_copy(&ev)
                        };
                        if let Some(ev) = ev {
                            send(&ws, &ServerFrame::Event(ev))?;
                        }
                    }
                }
                send(
                    &ws,
                    &ServerFrame::Ready {
                        head_seq: self.head.get(),
                        replay_truncated: truncated,
                        state: self.alert_state()?,
                    },
                )?;
                if role == Role::Widget {
                    send(&ws, &ServerFrame::Widgets(self.widget_data()?))?;
                }
                if role == Role::Media {
                    self.media_hello(&ws).await?;
                }
                if role == Role::Overlay || role == Role::Redeems {
                    let lane = if role == Role::Redeems {
                        LANE_REDEEM
                    } else {
                        LANE_ALERT
                    };
                    // An OBS reload lands here: show the alert it was in the middle of.
                    if let Some(p) = self.playing_in(lane)? {
                        let route = p.route()?;
                        if !route.as_ref().is_some_and(|r| r.visual_done)
                            && (lane != LANE_REDEEM || self.redeem_settings()?.overlay.enabled)
                        {
                            self.send_lane(&ws, &p, route.as_ref(), false)?;
                        }
                    } else if self.dispatch().await?.is_some() {
                        return Ok(());
                    }
                    self.broadcast_state()?;
                }
            }
            ClientFrame::Ack { alert_id } => {
                // Only an overlay of the lane may end what plays there.
                let lane = match socket_info(&ws).and_then(|i| i.role) {
                    Some(Role::Overlay) => LANE_ALERT,
                    Some(Role::Redeems) => LANE_REDEEM,
                    _ => return Ok(()),
                };
                if let Some(p) = self.playing_in(lane)?.filter(|p| p.id as u64 == alert_id) {
                    let route = p.route()?;
                    // A tip was shown only when its visual source confirmed it.
                    // Audio-only rows already have visual_done set on dispatch.
                    if lane == LANE_ALERT && !route.as_ref().is_some_and(|r| r.visual_done) {
                        self.tip_alert_done(alert_id)?;
                    }
                    if let Some(mut route) = route {
                        route.visual_done = true;
                        if route.legacy
                            && socket_info(&ws).is_some_and(|i| i.speaker == Some(alert_id))
                        {
                            route.ended = true;
                        }
                        if !route.sent && !route.ended {
                            // Custom alerts can finish without ever emitting "shown".
                            self.cue_voice(&p, route).await?;
                        } else {
                            self.advance_voice(&p, route).await?;
                        }
                    } else {
                        self.complete_alert(&p, "done").await?;
                    }
                }
            }
            ClientFrame::SpeechCue { alert_id } => {
                if let Some((p, route)) = self.active_voice(alert_id)? {
                    if socket_info(&ws).is_some_and(|i| i.role == Some(lane_role(&p.lane))) {
                        self.cue_voice(&p, route).await?;
                    }
                }
            }
            ClientFrame::SpeechStarted { alert_id } => {
                if socket_info(&ws).is_some_and(|i| i.speaker == Some(alert_id)) {
                    if let Some((p, route)) = self.active_voice(alert_id)? {
                        if route.sent && !route.ended {
                            self.tell_visuals(&p, &ServerFrame::SpeechStarted { alert_id });
                        }
                    }
                }
            }
            ClientFrame::SpeechDone { alert_id, failed } => {
                if socket_info(&ws).is_some_and(|i| i.speaker == Some(alert_id)) {
                    if let Some((p, route)) = self.active_voice(alert_id)? {
                        if route.sent && !route.ended {
                            self.end_voice(&p, route, failed).await?;
                        }
                    }
                }
            }
            ClientFrame::MediaDone { id, failed } => {
                // Only a media overlay may end what plays there.
                if socket_info(&ws).and_then(|i| i.role) == Some(Role::Media) {
                    self.media_done(&id, failed).await?;
                }
            }
            ClientFrame::Ping => {
                ws.send_with_str(PONG)?;
            }
        }
        Ok(())
    }

    async fn websocket_close(
        &self,
        ws: WebSocket,
        code: usize,
        _reason: String,
        _was_clean: bool,
    ) -> Result<()> {
        // Complete the close handshake. 1005 and 1006 are reserved and cannot be sent.
        let code = if code == 1005 || code == 1006 {
            1000
        } else {
            code as u16
        };
        let _ = ws.close(Some(code), Some("bye"));
        self.speaker_left(&ws).await
    }

    async fn websocket_error(&self, ws: WebSocket, _error: Error) -> Result<()> {
        self.speaker_left(&ws).await
    }
}

fn send(ws: &WebSocket, frame: &ServerFrame) -> Result<()> {
    ws.send_with_str(serde_json::to_string(frame)?)
}

impl ChannelDo {
    /// Store an event, then fan it out. Everything here is synchronous, so no
    /// other request can run in between and sequence numbers stay in order.
    /// The newest event's sequence number.
    pub(crate) fn head_seq(&self) -> u64 {
        self.head.get()
    }

    pub(crate) async fn ingest(&self, mut event: Event) -> Result<IngestResult> {
        // A platform switched off on the Platforms page: Moomu ignores it.
        if moomu_core::Platform::SWITCHABLE.contains(&event.platform)
            && !self.platform_on(event.platform)?
        {
            return Ok(IngestResult {
                seq: self.head.get(),
                duplicate: true,
                alert: false,
            });
        }
        if event.raw_type == "channel.chat.notification" {
            let duplicate = self.chat_notification(&event).await?;
            return Ok(IngestResult {
                seq: self.head.get(),
                duplicate,
                alert: false,
            });
        }
        // Twitch retries a delivery with the same message id: keep the first.
        let existing = self
            .sql
            .exec(
                "SELECT seq AS value FROM events WHERE event_id = ?",
                vec![event.id.as_str().into()],
            )?
            .to_array::<ValueRow>()?;
        if let Some(row) = existing.first() {
            return Ok(IngestResult {
                seq: row.value as u64,
                duplicate: true,
                alert: false,
            });
        }

        // A title or category change: say what changed, and fold the same
        // change from several platforms into one entry.
        if moomu_core::stream_info::is_update(&event.raw_type) {
            if let crate::stream_info::Outcome::Joined(seq) =
                self.stream_info_update(&mut event).await?
            {
                if !event.id.starts_with("moomu:test:") {
                    if let Err(e) = self.discord_refresh(event.platform, &event.raw).await {
                        console_error!("Discord metadata refresh failed: {e}");
                    }
                }
                return Ok(IngestResult {
                    seq,
                    duplicate: true,
                    alert: false,
                });
            }
        }

        let seq = self.head.get() + 1;
        let received_at = Date::now().as_millis() as i64;
        let body = serde_json::to_string(&event)?;
        let kind = serde_json::to_value(event.kind)?
            .as_str()
            .unwrap_or("other")
            .to_string();
        self.sql.exec(
            "INSERT INTO events (seq, event_id, kind, received_at, body) VALUES (?, ?, ?, ?, ?)",
            vec![
                (seq as i64).into(),
                event.id.as_str().into(),
                kind.into(),
                received_at.into(),
                body.into(),
            ],
        )?;
        self.head.set(seq);
        // Redemptions play on the redeems overlay. A text to speech one
        // joins that queue once its message is read and made into speech,
        // below.
        let redemption = event.kind == moomu_core::EventKind::Redemption;
        let tts_redeem = redemption && self.is_tts_redemption(&event);
        let is_alert = if !redemption && event.kind.is_alert() {
            let settings = self.alert_settings()?;
            let plays = settings.plays(&event);
            if !plays {
                self.diagnose_alert(
                    &event,
                    DiagnosticStatus::Skipped,
                    if settings.get(event.kind).enabled {
                        "The amount was below the minimum for this alert."
                    } else {
                        "This alert is switched off."
                    },
                );
            }
            plays
        } else {
            false
        };
        let is_redeem = if redemption && !tts_redeem {
            let s = self.redeem_settings()?;
            s.overlay.enabled || (s.tts.separate && event.raw_type == "moomu.store.speech")
        } else {
            false
        };
        // Deduplication and alert eligibility precede any paid synthesis. Defer
        // queue insertion until audio is ready so another dispatch cannot race it.
        let narration = if is_alert
            && !event.id.starts_with("moomu:test:")
            && event.platform != moomu_core::Platform::Stripe
        {
            self.redeem_settings().ok().and_then(|settings| {
                let banned = self.mod_settings().ok()?.words;
                settings.tts.alert_line(&event, &banned)
            })
        } else {
            None
        };
        if (is_alert && narration.is_none()) || is_redeem {
            let lane = if is_alert { LANE_ALERT } else { LANE_REDEEM };
            self.sql.exec(
                "INSERT INTO alerts (event_seq, lane) VALUES (?, ?)",
                vec![(seq as i64).into(), lane.into()],
            )?;
            self.diagnose_queued(&event, lane);
        } else if redemption && !tts_redeem {
            self.diagnose_alert(
                &event,
                DiagnosticStatus::Skipped,
                "The redemptions overlay is switched off.",
            );
        }

        self.remember_key(&event.channel)?;
        self.remember_channel_name(&event)?;
        let stored_kind = event.kind;
        let stored_raw = event.raw_type.clone();
        let stored_platform = event.platform;
        let is_chat = stored_kind == moomu_core::EventKind::Chat
            && matches!(
                stored_platform,
                moomu_core::Platform::Twitch
                    | moomu_core::Platform::Kick
                    | moomu_core::Platform::Youtube
            );
        if let Err(e) = self.note_platform_live(&event) {
            console_error!("Live status could not be noted: {e}");
        }
        // Each destination starts a new wait on its own stream boundary,
        // even as another platform continues streaming. Do it before yielding.
        let timer_boundary = moomu_core::live::lifecycle(&stored_raw)
            .filter(|(p, _)| *p == stored_platform && !event.id.contains(":test:"));
        if let Some((platform, _)) = timer_boundary {
            self.restart_timers(platform, received_at)?;
        }
        let stored = StoredEvent {
            seq,
            received_at,
            event,
        };
        let text = serde_json::to_string(&ServerFrame::Event(stored.clone()))?;
        // What goes on stream skips the always-on block list's words: the
        // dashboard sees everything, overlays and widgets get a cleaned copy.
        let on_stream = stream_copy(&stored)
            .map(|ev| serde_json::to_string(&ServerFrame::Event(ev)))
            .transpose()?;
        for ws in self.state.get_websockets() {
            match socket_info(&ws).and_then(|i| i.role) {
                Some(Role::Feed) => {
                    let _ = ws.send_with_str(&text);
                }
                Some(Role::Speech) => {}
                Some(_) => {
                    if let Some(t) = &on_stream {
                        let _ = ws.send_with_str(t);
                    }
                }
                None => {}
            }
        }
        // A stream starts when the first platform goes live and ends when
        // the last one goes offline (see `moomu_core::live`).
        let (went_live, ended) = if moomu_core::live::lifecycle(&stored_raw).is_some()
            && !stored.event.id.starts_with("moomu:test:")
        {
            let before = self.session_upto(Some(seq as i64 - 1))?;
            let after = self.session_upto(Some(seq as i64))?;
            let started = after.as_ref().map(|s| s.started_at);
            let went_live = started.is_some() && before.as_ref().map(|s| s.started_at) != started;
            // A stream that ended, or that a new one replaced.
            let ended = before.filter(|b| Some(b.started_at) != started);
            (went_live, ended)
        } else {
            (false, None)
        };
        // Top labels move with cheers and gifts, and start over when the
        // stream goes live.
        let tops_changed = matches!(
            stored_kind,
            moomu_core::EventKind::Cheer | moomu_core::EventKind::CommunityGift
        ) || went_live;
        if tops_changed {
            let sockets = self.sockets(Role::Widget);
            if !sockets.is_empty() {
                let text = serde_json::to_string(&ServerFrame::Top { top: self.top()? })?;
                for ws in sockets {
                    let _ = ws.send_with_str(&text);
                }
            }
        }
        if let Some(line) = narration {
            if let Ok(audio) = crate::polly::render(&self.env, &line).await {
                if let Err(e) = self.attach_speech(&stored.event.id, &line, &audio) {
                    console_warn!("Could not attach paid alert speech: {e}");
                }
            }
            self.sql.exec(
                "INSERT INTO alerts (event_seq, lane) VALUES (?, ?)",
                vec![(seq as i64).into(), LANE_ALERT.into()],
            )?;
            self.diagnose_queued(&stored.event, LANE_ALERT);
        }
        if (is_alert || is_redeem) && self.dispatch().await?.is_none() {
            // Feeds show the queue length, so tell them it grew.
            self.broadcast_state()?;
        }
        if tts_redeem {
            self.run_tts_redeem(&stored).await;
        }
        // Ordinary chat never needs a directory round trip. Watchers are
        // checked in batches, spending commands just before they execute.
        if !is_chat
            && matches!(
                stored.event.kind,
                moomu_core::EventKind::Follow
                    | moomu_core::EventKind::Subscriber
                    | moomu_core::EventKind::CommunityGift
                    | moomu_core::EventKind::Cheer
            )
            && self.loyalty_settings()?.enabled
        {
            if let Some(actor) = &stored.event.actor {
                if let Err(e) = self.sync_wallets(std::slice::from_ref(&actor.id)).await {
                    // Keep the native credit. The next sync can group it later.
                    console_error!("Could not group loyalty earnings: {e}");
                }
            }
        }
        if let Err(e) = self.loyalty_event(&stored.event) {
            console_error!("Points could not be added: {e}");
        }
        if !is_chat {
            self.run_chat_alerts(&stored.event).await;
            if stored_raw == "channel.raid" {
                self.run_shoutouts(&stored.event).await;
            }
        }
        if let Some(old) = &ended {
            if let Err(e) = self.chat_stream("stream.offline", received_at) {
                console_error!("Chat stats could not note the stream: {e}");
            }
            if let Err(e) = self.save_recap(old.started_at, received_at) {
                console_error!("The stream summary could not be saved: {e}");
            }
        }
        if !is_chat {
            if let Err(e) = self.discord_stream(&stored.event, received_at).await {
                console_error!("Discord could not hear about the stream: {e}");
            }
        }
        if went_live {
            if let Err(e) = self.chat_stream("stream.online", received_at) {
                console_error!("Chat stats could not note the stream: {e}");
            }
            self.restart_loyalty(received_at)?;
            self.restart_viewers(received_at)?;
        }
        if went_live || timer_boundary.is_some() {
            self.schedule().await?;
        }
        if is_chat {
            // A line that breaks the chat rules gets no answer from the bot
            // and earns nothing.
            if !self.run_moderation(&stored).await {
                if let Err(e) = self.mark_active(&stored.event) {
                    console_error!("Could not note the chatter: {e}");
                }
                self.run_bot(&stored).await;
                // Shoutouts are Twitch's own feature.
                if stored_platform == moomu_core::Platform::Twitch {
                    self.run_shoutouts(&stored.event).await;
                }
                let command = self.chat_command(stored.event.message.as_deref());
                self.count_chat(&stored, command).await;
            }
            // Chat can make a timer due; only then does the alarm need moving.
            let bot = self.bot_settings()?;
            if bot.enabled && !bot.timers.is_empty() {
                self.schedule().await?;
            }
        }
        Ok(IngestResult {
            seq,
            duplicate: false,
            alert: is_alert || is_redeem,
        })
    }

    fn access(&self, req: &Request) -> Result<Option<Access>> {
        let h = req.headers();
        match h.get(ACCESS_HEADER)?.as_deref() {
            Some("owner") => Ok(Some(Access::Owner)),
            Some("token") => {
                let got = h.get(TOKEN_HEADER)?.unwrap_or_default();
                let want = self.stored_overlay_token()?;
                Ok(want
                    .filter(|w| {
                        !got.is_empty() && crate::constant_time_eq(w.as_bytes(), got.as_bytes())
                    })
                    .map(|_| Access::Overlay))
            }
            _ => Ok(None),
        }
    }

    fn stored_overlay_token(&self) -> Result<Option<String>> {
        Ok(self
            .sql
            .exec(
                "SELECT value FROM secrets WHERE key = 'overlay_token'",
                None,
            )?
            .to_array::<TextRow>()?
            .into_iter()
            .next()
            .map(|r| r.value))
    }

    /// The token in this channel's overlay link, made on first use.
    fn overlay_token(&self) -> Result<String> {
        if let Some(t) = self.stored_overlay_token()? {
            return Ok(t);
        }
        let token = crate::util::random_hex(24)?;
        self.sql.exec(
            "INSERT INTO secrets (key, value) VALUES ('overlay_token', ?)",
            vec![token.as_str().into()],
        )?;
        Ok(token)
    }

    /// Events before `before`, newest first. `filter` is `alerts` (everything
    /// but chat), `chat`, or `all`. `search` matches the name of who did it or
    /// the message, ignoring case.
    fn history(
        &self,
        before: u64,
        limit: u64,
        filter: &str,
        search: Option<&str>,
    ) -> Result<Vec<StoredEvent>> {
        let kind_clause = match filter {
            "chat" => "AND kind = 'chat'",
            "alerts" => "AND kind != 'chat'",
            _ => "",
        };
        let mut args: Vec<SqlStorageValue> = vec![(before as i64).into(), test_cutoff().into()];
        let search_clause = match search {
            Some(text) => {
                // Treat the text literally: escape LIKE's wildcards.
                let escaped = text
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_");
                let pattern = format!("%{escaped}%");
                args.push(pattern.clone().into());
                args.push(pattern.clone().into());
                args.push(pattern.into());
                "AND (json_extract(body, '$.actor.displayName') LIKE ? ESCAPE '\\'
                      OR json_extract(body, '$.actor.login') LIKE ? ESCAPE '\\'
                      OR json_extract(body, '$.message') LIKE ? ESCAPE '\\')"
            }
            None => "",
        };
        args.push((limit as i64).into());
        let rows = self
            .sql
            .exec(
                &format!(
                    "SELECT seq, received_at, body FROM events WHERE seq < ? {NOT_OLD_TEST} {kind_clause} {search_clause}
                     ORDER BY seq DESC LIMIT ?"
                ),
                args,
            )?
            .to_array::<EventRow>()?;
        rows.into_iter()
            .map(|r| {
                Ok(StoredEvent {
                    seq: r.seq as u64,
                    received_at: r.received_at as i64,
                    event: serde_json::from_str(&r.body)?,
                })
            })
            .collect()
    }

    /// Counts by kind since `since` (Unix ms, by when Moomu received them),
    /// plus the bits cheered.
    fn summary(&self, since: i64) -> Result<Summary> {
        let rows = self
            .sql
            .exec(
                &format!(
                    "SELECT kind, COUNT(*) AS n,
                        COALESCE(SUM(CASE WHEN kind = 'cheer'
                                     THEN json_extract(body, '$.amount') END), 0) AS amount
                 FROM {REAL_EVENTS} WHERE received_at >= ? GROUP BY kind"
                ),
                vec![since.into()],
            )?
            .to_array::<SummaryRow>()?;
        let mut counts = std::collections::BTreeMap::new();
        let mut bits = 0;
        for r in rows {
            if r.kind == "cheer" {
                bits = r.amount as u64;
            }
            counts.insert(r.kind, r.n as u64);
        }
        Ok(Summary {
            since,
            counts,
            bits,
        })
    }

    fn events_after(&self, after: u64, limit: u64) -> Result<Vec<StoredEvent>> {
        let rows = self
            .sql
            .exec(
                "SELECT seq, received_at, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
                vec![(after as i64).into(), (limit as i64).into()],
            )?
            .to_array::<EventRow>()?;
        rows.into_iter()
            .map(|r| {
                Ok(StoredEvent {
                    seq: r.seq as u64,
                    received_at: r.received_at as i64,
                    event: serde_json::from_str(&r.body)?,
                })
            })
            .collect()
    }

    fn event(&self, seq: u64) -> Result<StoredEvent> {
        self.events_after(seq - 1, 1)?
            .into_iter()
            .next()
            .filter(|e| e.seq == seq)
            .ok_or_else(|| Error::RustError(format!("no event {seq}")))
    }

    /// A small invalidation event for dashboard and desktop clients. Changes
    /// carry no private settings or credentials and never go to overlay sockets.
    pub(crate) fn notify_feed(&self, frame: serde_json::Value) {
        let text = frame.to_string();
        for ws in self.sockets(Role::Feed) {
            let _ = ws.send_with_str(&text);
        }
    }

    pub(crate) fn sockets(&self, role: Role) -> Vec<WebSocket> {
        self.state
            .get_websockets()
            .into_iter()
            .filter(|ws| {
                ws.as_ref().ready_state() == 1
                    && socket_info(ws).is_some_and(|i| i.role == Some(role))
            })
            .collect()
    }

    fn widget_settings(&self) -> Result<WidgetSettings> {
        let rows = self
            .sql
            .exec(
                "SELECT value FROM config WHERE key = 'widget_settings'",
                None,
            )?
            .to_array::<TextRow>()?;
        Ok(rows
            .first()
            .and_then(|r| serde_json::from_str(&r.value).ok())
            .unwrap_or_default())
    }

    fn kind_list(kinds: &[moomu_core::EventKind]) -> Result<String> {
        let names: Vec<String> = kinds
            .iter()
            .map(|k| {
                Ok(format!(
                    "'{}'",
                    serde_json::to_value(k)?.as_str().unwrap_or("other")
                ))
            })
            .collect::<Result<_>>()?;
        Ok(names.join(", "))
    }

    fn rows_to_events(rows: Vec<EventRow>) -> Result<Vec<StoredEvent>> {
        rows.into_iter()
            .map(|r| {
                Ok(StoredEvent {
                    seq: r.seq as u64,
                    received_at: r.received_at as i64,
                    event: serde_json::from_str(&r.body)?,
                })
            })
            .collect()
    }

    /// What a widget shows when it connects.
    fn widget_data(&self) -> Result<WidgetData> {
        let recent = self
            .sql
            .exec(
                &format!(
                    "SELECT seq, received_at, body FROM events WHERE kind IN ({}) {NOT_OLD_TEST}
                     ORDER BY seq DESC LIMIT ?",
                    Self::kind_list(&LIST_KINDS)?
                ),
                vec![test_cutoff().into(), (RECENT_LIMIT as i64).into()],
            )?
            .to_array::<EventRow>()?;
        let mut latest = Vec::new();
        for kind in LATEST_KINDS {
            let name = serde_json::to_value(kind)?;
            let rows = self
                .sql
                .exec(
                    &format!(
                        "SELECT seq, received_at, body FROM events WHERE kind = ? {NOT_OLD_TEST}
                         ORDER BY seq DESC LIMIT 1"
                    ),
                    vec![
                        name.as_str().unwrap_or("other").into(),
                        test_cutoff().into(),
                    ],
                )?
                .to_array::<EventRow>()?;
            latest.extend(Self::rows_to_events(rows)?);
        }
        let mut chat = Self::rows_to_events(
            self.sql
                .exec(
                    "SELECT seq, received_at, body FROM events WHERE kind = 'chat'
                     ORDER BY seq DESC LIMIT ?",
                    vec![(CHAT_LIMIT as i64).into()],
                )?
                .to_array::<EventRow>()?,
        )?;
        chat.reverse();
        let chat = chat.iter().filter_map(stream_copy).collect();
        let latest = latest.iter().filter_map(stream_copy).collect();
        let goal = match self.widget_settings()?.goal {
            Some(g) => {
                let sum = self.summary(g.since)?;
                let n = |k: &str| sum.counts.get(k).copied().unwrap_or(0) as f64;
                let current = match g.kind {
                    GoalKind::Follows => n("follow"),
                    GoalKind::Subs => n("subscriber") + n("giftedSub"),
                    GoalKind::Bits => sum.bits as f64,
                };
                Some(GoalView {
                    title: g.title,
                    kind: g.kind,
                    target: g.target,
                    current,
                    since: g.since,
                })
            }
            None => None,
        };
        Ok(WidgetData {
            recent: Self::rows_to_events(recent)?
                .iter()
                .filter_map(stream_copy)
                .collect(),
            latest,
            chat,
            goal,
            top: self.top()?,
            scene: self.published()?,
            overlays: self.overlays_for_widgets()?,
        })
    }

    /// Send every widget socket what it shows, after a change to it.
    pub(crate) fn send_widget_data(&self) -> Result<()> {
        let sockets = self.sockets(Role::Widget);
        if !sockets.is_empty() {
            let text = serde_json::to_string(&ServerFrame::Widgets(self.widget_data()?))?;
            for ws in sockets {
                let _ = ws.send_with_str(&text);
            }
        }
        Ok(())
    }

    /// The top cheerer and top gifter since the stream went live on any
    /// platform (or the latest stream began), or in the last 24 hours when
    /// Moomu has not seen one.
    fn top(&self) -> Result<Vec<TopEntry>> {
        let online = match self.live_session()? {
            Some(s) => s.started_at,
            None => {
                self.sql
                    .exec(
                        "SELECT COALESCE(MAX(received_at), 0) AS value FROM events
                         WHERE kind = 'other' AND json_extract(body, '$.rawType')
                           IN ('stream.online', 'kick.stream.online', 'youtube.stream.online')",
                        None,
                    )?
                    .one::<ValueRow>()?
                    .value as i64
            }
        };
        let since = if online > 0 {
            online
        } else {
            Date::now().as_millis() as i64 - 24 * 3600 * 1000
        };
        let mut out = Vec::new();
        for kind in moomu_core::scene::TOP_LABEL_KINDS {
            let rows = self
                .sql
                .exec(
                    &format!("SELECT json_extract(body, '$.actor.displayName') AS name,
                            SUM(COALESCE(json_extract(body, '$.amount'), 0)) AS amount
                     FROM {REAL_EVENTS}
                     WHERE kind = ? AND received_at >= ? AND json_extract(body, '$.actor') IS NOT NULL
                     GROUP BY json_extract(body, '$.actor.login')
                     ORDER BY amount DESC, MIN(seq) ASC LIMIT 1"),
                    vec![kind.into(), since.into()],
                )?
                .to_array::<TopRow>()?;
            if let Some(r) = rows.into_iter().next().filter(|r| r.amount > 0.0) {
                out.push(TopEntry {
                    kind: kind.into(),
                    name: moomu_core::blocklist::stream_name(&r.name),
                    amount: r.amount,
                });
            }
        }
        Ok(out)
    }

    fn draft(&self) -> Result<(Scene, i64)> {
        let rows = self
            .sql
            .exec("SELECT value FROM config WHERE key = 'scene_draft'", None)?
            .to_array::<TextRow>()?;
        let saved: Option<DraftRecord> = rows
            .first()
            .and_then(|r| serde_json::from_str(&r.value).ok());
        Ok(saved.map_or((Scene::default(), 0), |d| (d.scene, d.saved_at)))
    }

    fn save_draft(&self, scene: &Scene) -> Result<()> {
        let record = DraftRecord {
            scene: scene.clone(),
            saved_at: Date::now().as_millis() as i64,
        };
        self.sql.exec(
            "INSERT INTO config (key, value) VALUES ('scene_draft', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            vec![serde_json::to_string(&record)?.into()],
        )?;
        Ok(())
    }

    fn published(&self) -> Result<Option<Published>> {
        let rows = self
            .sql
            .exec(
                "SELECT version, published_at, body FROM scene_versions ORDER BY version DESC LIMIT 1",
                None,
            )?
            .to_array::<VersionRow>()?;
        rows.into_iter()
            .next()
            .map(|r| {
                Ok(Published {
                    version: r.version as u64,
                    published_at: r.published_at as i64,
                    scene: serde_json::from_str(&r.body)?,
                })
            })
            .transpose()
    }

    fn scene_state(&self) -> Result<SceneState> {
        let (draft, draft_saved_at) = self.draft()?;
        let versions = self
            .sql
            .exec(
                "SELECT version, published_at, body FROM scene_versions ORDER BY version DESC",
                None,
            )?
            .to_array::<VersionRow>()?
            .into_iter()
            .map(|r| VersionInfo {
                version: r.version as u64,
                published_at: r.published_at as i64,
                items: serde_json::from_str::<Scene>(&r.body)
                    .map(|s| s.items.len())
                    .unwrap_or(0),
            })
            .collect();
        Ok(SceneState {
            draft,
            draft_saved_at,
            published: self.published()?,
            versions,
        })
    }

    pub(crate) fn config(&self, key: &str) -> Result<Option<String>> {
        let rows = self
            .sql
            .exec("SELECT value FROM config WHERE key = ?", vec![key.into()])?
            .to_array::<TextRow>()?;
        Ok(rows.into_iter().next().map(|r| r.value))
    }

    pub(crate) fn set_config(&self, key: &str, value: &str) -> Result<()> {
        self.sql.exec(
            "INSERT INTO config (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            vec![key.into(), value.into()],
        )?;
        Ok(())
    }

    /// This object's channel key, such as `twitch:12826`, once it has seen it.
    pub(crate) fn key(&self) -> Option<String> {
        self.config("channel_key").ok().flatten()
    }

    /// Set on a Twitch channel's own object when that Twitch account is
    /// linked to a channel made with another platform: its events go there.
    fn forward_to(&self) -> Result<Option<String>> {
        Ok(self
            .config("forward_to")?
            .filter(|k| !k.is_empty() && self.key().as_deref() != Some(k.as_str())))
    }

    fn remember_key(&self, key: &str) -> Result<()> {
        if self.key().is_none() && !key.is_empty() {
            self.set_config("channel_key", key)?;
        }
        Ok(())
    }

    /// Take a deleted file out of every alert that used it.
    pub(crate) fn forget_media_in_alerts(&self, id: &str) -> Result<()> {
        let mut s = self.alert_settings()?;
        let mut changed = false;
        for k in &mut s.kinds {
            if k.sound.as_deref() == Some(id) {
                k.sound = None;
                changed = true;
            }
            if k.image.as_deref() == Some(id) {
                k.image = None;
                changed = true;
            }
        }
        if changed {
            self.sql.exec(
                "INSERT INTO config (key, value) VALUES ('alert_settings', ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                vec![serde_json::to_string(&s)?.into()],
            )?;
            self.alert_settings.replace(Some(s));
        }
        Ok(())
    }

    fn alert_settings(&self) -> Result<AlertSettings> {
        if let Some(s) = self.alert_settings.borrow().as_ref() {
            return Ok(s.clone());
        }
        self.merge_alerts_once()?;
        let settings = self.stored_alert_settings()?;
        self.alert_settings.replace(Some(settings.clone()));
        Ok(settings)
    }

    /// Save alert settings that are already checked.
    pub(crate) fn store_alert_settings(&self, settings: &AlertSettings) -> Result<()> {
        self.sql.exec(
            "INSERT INTO config (key, value) VALUES ('alert_settings', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            vec![serde_json::to_string(settings)?.into()],
        )?;
        self.alert_settings.replace(Some(settings.clone()));
        Ok(())
    }

    /// The saved alert settings, or the defaults.
    pub(crate) fn stored_alert_settings(&self) -> Result<AlertSettings> {
        let rows = self
            .sql
            .exec(
                "SELECT value FROM config WHERE key = 'alert_settings'",
                None,
            )?
            .to_array::<TextRow>()?;
        // Settings saved by an older version fill in their missing kinds.
        let settings = rows
            .first()
            .and_then(|r| serde_json::from_str::<AlertSettings>(&r.value).ok())
            .and_then(|s| s.validated().ok())
            .unwrap_or_default();
        Ok(settings)
    }

    /// Removes test events from the log once they have left the activity
    /// feed and no queued or playing alert still needs them. The newest event
    /// always stays so a sequence number is never handed out twice. Once per
    /// channel, stream summaries saved while tests still counted are redone.
    fn clear_tests(&self) -> Result<()> {
        let cutoff = Date::now().as_millis() as i64 - TEST_EVENT_KEEP_MS;
        let head = self.head.get() as i64;
        let old = "SELECT seq FROM events
                   WHERE event_id LIKE '%:test:%' AND received_at < ? AND seq < ?
                     AND seq NOT IN (SELECT event_seq FROM alerts WHERE status IN ('queued', 'playing'))";
        self.sql.exec(
            &format!("DELETE FROM alerts WHERE event_seq IN ({old})"),
            vec![cutoff.into(), head.into()],
        )?;
        self.sql.exec(
            &format!("DELETE FROM events WHERE seq IN ({old})"),
            vec![cutoff.into(), head.into()],
        )?;
        if !self.setting("recaps_without_tests")? {
            self.redo_recaps()?;
            self.set_setting("recaps_without_tests", true)?;
        }
        Ok(())
    }

    pub(crate) fn setting(&self, key: &str) -> Result<bool> {
        let rows = self
            .sql
            .exec("SELECT value FROM settings WHERE key = ?", vec![key.into()])?
            .to_array::<ValueRow>()?;
        Ok(rows.first().is_some_and(|r| r.value != 0.0))
    }

    fn set_setting(&self, key: &str, on: bool) -> Result<()> {
        self.sql.exec(
            "INSERT INTO settings (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            vec![key.into(), (on as i64).into()],
        )?;
        Ok(())
    }

    /// The alert on the alerts overlay now.
    fn playing(&self) -> Result<Option<AlertRow>> {
        self.playing_in(LANE_ALERT)
    }

    /// What plays in a lane now.
    fn playing_in(&self, lane: &str) -> Result<Option<AlertRow>> {
        Ok(self
            .sql
            .exec(
                "SELECT id, event_seq, started_at, lane, voice FROM alerts
                 WHERE lane = ? AND status = 'playing' LIMIT 1",
                vec![lane.into()],
            )?
            .to_array::<AlertRow>()?
            .into_iter()
            .next())
    }

    fn queued_in(&self, lane: &str) -> Result<u64> {
        Ok(self
            .sql
            .exec(
                "SELECT COUNT(*) AS n FROM alerts WHERE lane = ? AND status = 'queued'",
                vec![lane.into()],
            )?
            .one::<CountRow>()?
            .n as u64)
    }

    fn alert_state(&self) -> Result<AlertState> {
        Ok(AlertState {
            paused: self.setting("paused")?,
            muted: self.setting("muted")?,
            playing: self.playing()?.map(|p| p.id as u64),
            queued: self.queued_in(LANE_ALERT)?,
            overlays_connected: self.sockets(Role::Overlay).len() as u64,
            redeem_playing: self.playing_in(LANE_REDEEM)?.map(|p| p.id as u64),
            redeems_queued: self.queued_in(LANE_REDEEM)?,
            redeem_overlays_connected: self.sockets(Role::Redeems).len() as u64,
        })
    }

    pub(crate) fn broadcast_state(&self) -> Result<()> {
        let state = self.alert_state()?;
        let audio = serde_json::to_string(&ServerFrame::SpeechState {
            muted: state.muted,
            paused: state.paused,
        })?;
        let text = serde_json::to_string(&ServerFrame::State(state))?;
        for ws in self.state.get_websockets() {
            if let Some(role) = socket_info(&ws).and_then(|i| i.role) {
                let _ = ws.send_with_str(if role == Role::Speech { &audio } else { &text });
            }
        }
        Ok(())
    }

    pub(crate) fn diagnose_queued(&self, event: &Event, lane: &str) {
        let detail = if self.setting("paused").unwrap_or(false) {
            "Playback is paused. Resume alerts to play the queue."
        } else if self.sockets(lane_role(lane)).is_empty()
            && !(self.redeem_settings().is_ok_and(|s| s.tts.separate)
                && !self.sockets(Role::Speech).is_empty()
                && (self.redeem_speech(event).is_some() || self.tip_speech(event).is_some()))
        {
            "Waiting for the overlay to connect. Check its browser source."
        } else {
            "Added to the overlay queue."
        };
        self.diagnose_alert(event, DiagnosticStatus::Queued, detail);
    }

    fn finish(&self, alert: &AlertRow, status: &str) -> Result<()> {
        let stored_status = if status == "muted" { "skipped" } else { status };
        self.sql.exec(
            "UPDATE alerts SET status = ?, ended_at = ?, voice = NULL WHERE id = ?",
            vec![
                stored_status.into(),
                (Date::now().as_millis() as i64).into(),
                (alert.id as i64).into(),
            ],
        )?;
        if matches!(status, "timeout" | "skipped") {
            let stop = ServerFrame::Stop {
                alert_id: alert.id as u64,
            };
            self.tell_visuals(alert, &stop);
            if alert.voice.is_some() {
                self.tell_speaker(alert.id as u64, &stop);
            }
        }
        if let Ok(ev) = self.event(alert.event_seq as u64) {
            let (outcome, detail) = match status {
                "done" => (DiagnosticStatus::Played, "The overlay confirmed playback."),
                "muted" => (DiagnosticStatus::Skipped, "The TTS source was muted."),
                "failed" => (
                    DiagnosticStatus::Failed,
                    "The TTS source disconnected or could not play the message.",
                ),
                "timeout" => (
                    DiagnosticStatus::Failed,
                    "The overlay timed out before confirming playback. Check its browser source.",
                ),
                _ => (DiagnosticStatus::Skipped, "Playback was skipped manually."),
            };
            self.diagnose_alert(&ev.event, outcome, detail);
        }
        Ok(())
    }

    /// Only older integrated sources need a clip in the visual's frame. New
    /// sources ask for a cue when the effect ends, including after a reload.
    fn send_lane(
        &self,
        ws: &WebSocket,
        p: &AlertRow,
        route: Option<&VoiceRoute>,
        first: bool,
    ) -> Result<()> {
        let alert_id = p.id as u64;
        let seq = p.event_seq as u64;
        let mut frame = if p.lane == LANE_REDEEM {
            self.redeem_frame(alert_id, seq)?
        } else {
            self.play_frame(alert_id, seq)?
        };
        let direct = first
            && route.is_some_and(|r| r.legacy)
            && socket_info(ws).is_some_and(|i| i.speaker == Some(alert_id));
        let linked = route.is_some_and(|r| !r.legacy && !r.ended);
        match &mut frame {
            ServerFrame::Play {
                view,
                speech_linked,
                ..
            } => {
                *speech_linked = linked;
                if !direct {
                    view.tts = None;
                }
            }
            ServerFrame::Redeem {
                view,
                speech_linked,
                ..
            } => {
                *speech_linked = linked;
                if !direct {
                    view.tts = None;
                }
            }
            _ => unreachable!(),
        }
        send(ws, &frame)
    }

    /// A redemption for the redeems overlay.
    fn redeem_frame(&self, alert_id: u64, event_seq: u64) -> Result<ServerFrame> {
        let stored = self.event(event_seq)?;
        // Speech was made from the original; what is shown is the stream copy.
        let speech = self.redeem_speech(&stored.event);
        let settings = self.redeem_settings().unwrap_or_default();
        let redeem = self.redeem_of(&stored.event, &settings).cloned();
        let mut event = StoredEvent {
            event: moomu_core::blocklist::for_stream(&stored.event)
                .unwrap_or_else(|| stored.event.clone()),
            ..stored
        };
        let speech = speech.map(|sp| moomu_core::redeems::Speech {
            id: sp.id,
            ms: sp.ms,
            text: sp.text,
        });
        if let Some(sp) = &speech {
            // The overlay shows the words that are read, never what was typed.
            event.event.message = Some(sp.text.clone());
        }
        let view = settings.view(&event.event, redeem.as_ref(), speech.as_ref());
        Ok(ServerFrame::Redeem {
            alert_id,
            muted: self.setting("muted")?,
            speech_linked: false,
            view,
            event,
        })
    }

    fn play_frame(&self, alert_id: u64, event_seq: u64) -> Result<ServerFrame> {
        let stored = self.event(event_seq)?;
        // Speech was made from the original; what is shown is the stream copy.
        let speech = self.redeem_speech(&stored.event);
        let tip_speech = self.tip_speech(&stored.event);
        let mut event = StoredEvent {
            event: moomu_core::blocklist::for_stream(&stored.event)
                .unwrap_or_else(|| stored.event.clone()),
            ..stored
        };
        if let Some(sp) = speech
            .as_ref()
            .filter(|_| event.event.kind == moomu_core::EventKind::Redemption)
        {
            // The overlay shows the words that are read, never what was typed.
            event.event.message = Some(sp.text.clone());
            let mut view = self.alert_settings()?.view(&event.event);
            let rules = self.redeem_settings().unwrap_or_default().tts;
            view.message = event.event.message.clone();
            view.tts = Some(sp.id.clone());
            if rules.alert_sound {
                view.tts_delay_ms = rules.delay_ms;
            } else {
                // Read straight away, with no alert sound before it.
                view.sound = None;
                view.tts_delay_ms = 0;
            }
            view.tts_volume = Some(rules.volume);
            view.duration_ms = view.duration_ms.max(sp.ms + view.tts_delay_ms + 1500);
            return Ok(ServerFrame::Play {
                alert_id,
                muted: self.setting("muted")?,
                speech_linked: false,
                view,
                event,
            });
        }
        let mut view = self.alert_settings()?.view(&event.event);
        if let Some(sp) = speech {
            let rules = self.redeem_settings()?.tts;
            view.tts = Some(sp.id);
            view.tts_volume = Some(rules.volume);
            view.tts_delay_ms = if view.sound.is_some() {
                rules.delay_ms
            } else {
                0
            };
            view.duration_ms = view.duration_ms.max(sp.ms + view.tts_delay_ms + 1500);
        }
        if let Some((id, ms)) = tip_speech {
            let s = self.tip_settings().unwrap_or_default();
            view.tts = Some(id);
            view.tts_delay_ms = s.tts_delay_ms;
            view.tts_volume = Some(s.tts_volume);
            // Keep the alert up while its message is read.
            view.duration_ms = view.duration_ms.max(ms + s.tts_delay_ms + 1500);
        }
        Ok(ServerFrame::Play {
            alert_id,
            muted: self.setting("muted")?,
            speech_linked: false,
            view,
            event,
        })
    }

    /// Start the next alert if nothing is playing, the queue is not paused and
    /// an overlay is there to show it. Returns the alert started, if any.
    /// [`Self::start_next`], then arm the timeout alarm for the alert it started.
    /// All state changes happen before the first await.
    pub(crate) async fn dispatch(&self) -> Result<Option<u64>> {
        let alert = self.start_next(LANE_ALERT)?;
        let redeem = self.start_next(LANE_REDEEM)?;
        let started = alert.or(redeem);
        if started.is_some() {
            self.schedule().await?;
        }
        Ok(started)
    }

    /// Set the one alarm a Durable Object has to the earliest thing waiting:
    /// the timeout of the alert on screen, the next timer message, points or
    /// `!filesay` line, or the next read of Spotify for song requests.
    pub(crate) async fn schedule(&self) -> Result<()> {
        let now = Date::now().as_millis() as i64;
        let alert = [self.playing_in(LANE_ALERT)?, self.playing_in(LANE_REDEEM)?]
            .into_iter()
            .flatten()
            .map(|p| p.deadline())
            .min();
        let timer = self.next_timer_at(now)?;
        let points = self.next_loyalty_at()?;
        let filesay = self.next_filesay_at()?;
        let raffle = self.next_raffle_at()?;
        let crash = self.next_flight_at()?;
        let viewers = self.next_viewers_at()?;
        let tips = self.next_tip_at()?;
        let songs = self.next_songs_at()?;
        let youtube = self
            .next_youtube_at()?
            .map(|at| self.youtube_feed.borrow().alarm_at(at, now));
        let discord = self.next_discord_at()?;
        let media = self.next_media_at()?;
        let storage = self.state.storage();
        match alert
            .into_iter()
            .chain(timer)
            .chain(points)
            .chain(filesay)
            .chain(raffle)
            .chain(crash)
            .chain(viewers)
            .chain(tips)
            .chain(songs)
            .chain(youtube)
            .chain(discord)
            .chain(media)
            .min()
        {
            // Careful: a Duration here is an offset from now, not a timestamp.
            Some(at) => {
                storage
                    .set_alarm(Duration::from_millis((at - now).max(1) as u64))
                    .await?
            }
            None => storage.delete_alarm().await?,
        }
        Ok(())
    }

    fn voice_clip(&self, seq: u64) -> Result<Option<(String, u32, u8)>> {
        let event = self.event(seq)?.event;
        if let Some((id, ms)) = self.tip_speech(&event) {
            return Ok(Some((id, ms, self.tip_settings()?.tts_volume)));
        }
        if let Some(sp) = self.redeem_speech(&event) {
            return Ok(Some((sp.id, sp.ms, self.redeem_settings()?.tts.volume)));
        }
        Ok(None)
    }

    fn active_voice(&self, alert_id: u64) -> Result<Option<(AlertRow, VoiceRoute)>> {
        let Some(p) = self
            .sql
            .exec(
                "SELECT id, event_seq, started_at, lane, voice FROM alerts
             WHERE id = ? AND status = 'playing' AND voice IS NOT NULL",
                vec![(alert_id as i64).into()],
            )?
            .to_array::<AlertRow>()?
            .into_iter()
            .next()
        else {
            return Ok(None);
        };
        Ok(p.route()?.map(|r| (p, r)))
    }

    fn save_route(&self, p: &AlertRow, route: &VoiceRoute) -> Result<()> {
        self.sql.exec(
            "UPDATE alerts SET voice = ? WHERE id = ? AND status = 'playing'",
            vec![serde_json::to_string(route)?.into(), (p.id as i64).into()],
        )?;
        Ok(())
    }

    fn tell_visuals(&self, p: &AlertRow, frame: &ServerFrame) {
        for ws in self.sockets(lane_role(&p.lane)) {
            let _ = send(&ws, frame);
        }
    }

    fn tell_speaker(&self, id: u64, frame: &ServerFrame) -> bool {
        self.state
            .get_websockets()
            .into_iter()
            .find(|ws| socket_info(ws).is_some_and(|i| i.speaker == Some(id)))
            .is_some_and(|ws| send(&ws, frame).is_ok())
    }

    // Never accept an audio URL or text from an overlay. Resolve the clip from
    // the active row again at the cue, in case the filter changed during the effect.
    fn send_voice(&self, p: &AlertRow, route: &mut VoiceRoute) -> Result<bool> {
        let Some((tts, _, volume)) = self.voice_clip(p.event_seq as u64)? else {
            return Ok(false);
        };
        let timeout = p.deadline() - Date::now().as_millis() as i64 - 500;
        if timeout <= 0 || volume == 0 || self.setting("muted")? {
            return Ok(false);
        }
        route.sent = true;
        self.save_route(p, route)?;
        Ok(self.tell_speaker(
            p.id as u64,
            &ServerFrame::SpeechPlay {
                alert_id: p.id as u64,
                tts,
                volume,
                timeout_ms: timeout as u32,
            },
        ))
    }

    async fn cue_voice(&self, p: &AlertRow, mut route: VoiceRoute) -> Result<()> {
        if !route.sent && !route.ended && !self.send_voice(p, &mut route)? {
            self.end_voice(p, route, true).await?;
        }
        Ok(())
    }

    async fn end_voice(&self, p: &AlertRow, mut route: VoiceRoute, failed: bool) -> Result<()> {
        route.ended = true;
        route.failed = failed;
        self.tell_visuals(
            p,
            &ServerFrame::SpeechDone {
                alert_id: p.id as u64,
            },
        );
        self.advance_voice(p, route).await
    }

    async fn advance_voice(&self, p: &AlertRow, route: VoiceRoute) -> Result<()> {
        if route.visual_done && route.ended {
            self.complete_alert(p, if route.failed { "failed" } else { "done" })
                .await
        } else {
            self.save_route(p, &route)
        }
    }

    async fn complete_alert(&self, p: &AlertRow, status: &str) -> Result<()> {
        self.finish(p, status)?;
        if self.dispatch().await?.is_none() {
            self.broadcast_state()?;
        }
        Ok(())
    }

    async fn speaker_left(&self, ws: &WebSocket) -> Result<()> {
        let Some(mut info) = socket_info(ws) else {
            return Ok(());
        };
        let role = info.role.take();
        let speaker = info.speaker.take();
        let _ = ws.serialize_attachment(info);
        if !matches!(role, Some(Role::Speech | Role::Overlay | Role::Redeems)) {
            return Ok(());
        }
        for lane in [LANE_ALERT, LANE_REDEEM] {
            let Some(p) = self.playing_in(lane)? else {
                continue;
            };
            let Some(mut route) = p.route()? else {
                continue;
            };
            let lost_visuals =
                role == Some(lane_role(lane)) && self.sockets(lane_role(lane)).is_empty();
            if lost_visuals {
                route.visual_done = true;
            }
            if speaker == Some(p.id as u64) && !route.ended {
                // A disconnect is never a reason to play this message again.
                self.end_voice(&p, route, true).await?;
            } else if lost_visuals {
                if !route.sent && !route.ended {
                    self.cue_voice(&p, route).await?;
                } else {
                    self.advance_voice(&p, route).await?;
                }
            }
        }
        Ok(())
    }

    /// Audio-only OBS setups can have thousands of unvoiced visual alerts
    /// waiting. Skip over them without moving, completing or replaying them.
    fn next_spoken(&self, lane: &str, now: i64, muted: bool) -> Result<Option<AlertRow>> {
        let rows = self.sql.exec(
            "SELECT a.id, a.event_seq, a.started_at, a.lane, a.voice
             FROM alerts a JOIN events e ON e.seq = a.event_seq
             LEFT JOIN redeem_speech r ON r.event_id = e.event_id
             JOIN tts t ON t.id = COALESCE(r.tts, CASE
                 WHEN e.event_id LIKE 'stripe:%' THEN substr(e.event_id, length('stripe:') + 1)
                 WHEN e.event_id LIKE 'moomu:test:stripe:%' THEN substr(e.event_id, length('moomu:test:stripe:') + 1)
             END)
             WHERE a.lane = ? AND a.status = 'queued' AND t.safety >= ? AND t.created_at >= ?
             AND (a.lane != 'redeem' OR a.priority > 0 OR e.received_at >= ?)
             ORDER BY a.priority DESC, a.id",
            vec![lane.into(), self.required_speech_safety()?.into(),
                (now - 2 * 86_400_000).into(), (now - REDEEM_STALE_MS).into()],
        )?.to_array::<AlertRow>()?;
        for row in rows {
            if self
                .voice_clip(row.event_seq as u64)?
                .is_some_and(|(_, _, volume)| volume > 0)
            {
                // Mute silences incoming clips. Only pause retains them for later.
                if muted {
                    self.finish(&row, "muted")?;
                } else {
                    return Ok(Some(row));
                }
            }
        }
        Ok(None)
    }

    fn start_next(&self, lane: &str) -> Result<Option<u64>> {
        if self.setting("paused")? || self.playing_in(lane)?.is_some() {
            return Ok(None);
        }
        let settings = self.redeem_settings()?;
        let overlays = if lane == LANE_REDEEM && !settings.overlay.enabled {
            Vec::new()
        } else {
            self.sockets(lane_role(lane))
        };
        let separate = settings.tts.separate;
        let speakers = if separate {
            self.sockets(Role::Speech)
        } else {
            Vec::new()
        };
        let muted = self.setting("muted")?;
        if overlays.is_empty() && speakers.is_empty() {
            return Ok(None);
        }
        let now = Date::now().as_millis() as i64;
        if lane == LANE_REDEEM && !overlays.is_empty() {
            // A backlog from while no redeems overlay was open is let go;
            // ones played again from Activity stay.
            let expired = self.sql.exec(
                "UPDATE alerts SET status = 'skipped', ended_at = ?
                 WHERE lane = 'redeem' AND status = 'queued' AND priority = 0
                   AND event_seq IN (SELECT seq FROM events WHERE received_at < ?)",
                vec![now.into(), (now - REDEEM_STALE_MS).into()],
            )?;
            if expired.rows_written() > 0 {
                self.diagnose_expired_redeems(now);
            }
        }
        let next = if overlays.is_empty() {
            self.next_spoken(lane, now, muted)?
        } else {
            self.sql.exec(
                "SELECT id, event_seq, started_at, lane, voice FROM alerts WHERE lane = ? AND status = 'queued'
                 ORDER BY priority DESC, id LIMIT 1",
                vec![lane.into()],
            )?.to_array::<AlertRow>()?.into_iter().next()
        };
        let Some(mut next) = next else {
            return Ok(None);
        };
        // Separate overlays can animate together, but only one should speak.
        // A completion, skip or timeout dispatches both lanes again.
        let other = if lane == LANE_ALERT {
            LANE_REDEEM
        } else {
            LANE_ALERT
        };
        let outputs = if separate { &speakers } else { &overlays };
        let clip = if muted || outputs.is_empty() {
            None
        } else {
            self.voice_clip(next.event_seq as u64)?
                .filter(|(_, _, volume)| *volume > 0)
        };
        let id = next.id as u64;
        let can_cue = |ws: &&WebSocket| socket_info(ws).is_some_and(|i| i.speech_cues);
        let route = if let Some((_, ms, _)) = clip {
            if self.playing_in(other)?.is_some_and(|p| p.voice.is_some()) {
                return Ok(None);
            }
            let Some(ws) = outputs.iter().find(can_cue).or_else(|| outputs.first()) else {
                return Ok(None);
            };
            let Some(mut info) = socket_info(ws) else {
                return Ok(None);
            };
            let legacy = !separate && !info.speech_cues;
            info.speaker = Some(id);
            ws.serialize_attachment(info)?;
            Some(VoiceRoute {
                legacy,
                sent: legacy,
                visual_done: overlays.is_empty(),
                timeout_ms: (i64::from(ms) + 25_000).clamp(ALERT_TIMEOUT_MS, 85_000),
                ..VoiceRoute::default()
            })
        } else if overlays.is_empty() {
            return Ok(None);
        } else {
            None
        };
        next.started_at = Some(now as f64);
        next.voice = route.as_ref().map(serde_json::to_string).transpose()?;
        self.sql.exec(
            "UPDATE alerts SET status = 'playing', started_at = ?, voice = NULLIF(?, '') WHERE id = ?",
            vec![now.into(), next.voice.as_deref().unwrap_or_default().into(), (next.id as i64).into()],
        )?;
        for ws in &overlays {
            let _ = self.send_lane(ws, &next, route.as_ref(), true);
        }
        // No visuals (or a browser source from before cues were supported).
        // There is no effect completion callback to wait for in that case.
        if let Some(mut r) = route.filter(|r| !r.legacy && overlays.iter().find(can_cue).is_none())
        {
            if !self.send_voice(&next, &mut r)? {
                if r.visual_done {
                    self.finish(&next, "failed")?;
                } else {
                    r.ended = true;
                    r.failed = true;
                    self.save_route(&next, &r)?;
                }
            }
        }
        self.broadcast_state()?;
        Ok(Some(id))
    }

    async fn replay(&self, seq: u64) -> Result<()> {
        // Check the event exists, then queue it to play next, on the
        // redeems overlay for a redemption.
        let ev = self.event(seq)?;
        let lane = if ev.event.kind == moomu_core::EventKind::Redemption {
            LANE_REDEEM
        } else {
            LANE_ALERT
        };
        self.sql.exec(
            "INSERT INTO alerts (event_seq, priority, lane) VALUES (?, 1, ?)",
            vec![(seq as i64).into(), lane.into()],
        )?;
        self.diagnose_queued(&ev.event, lane);
        if self.dispatch().await?.is_none() {
            self.broadcast_state()?;
        }
        Ok(())
    }

    async fn control(&self, action: AlertAction, expected: Option<u64>) -> Result<Response> {
        match action {
            AlertAction::Pause => self.set_setting("paused", true)?,
            AlertAction::Resume => self.set_setting("paused", false)?,
            AlertAction::Mute => {
                self.set_setting("muted", true)?;
                for lane in [LANE_ALERT, LANE_REDEEM] {
                    let Some(p) = self.playing_in(lane)? else {
                        continue;
                    };
                    if let Some(route) = p.route()?.filter(|r| !r.ended) {
                        self.tell_speaker(
                            p.id as u64,
                            &ServerFrame::SpeechDone {
                                alert_id: p.id as u64,
                            },
                        );
                        if route.visual_done {
                            self.finish(&p, "muted")?;
                        } else {
                            self.end_voice(&p, route, false).await?;
                        }
                    }
                }
            }
            AlertAction::Unmute => {
                self.set_setting("muted", false)?;
                // A pending audio-only item can start during dispatch below.
                self.broadcast_state()?;
            }
            AlertAction::Skip | AlertAction::SkipRedeem => {
                let lane = if action == AlertAction::SkipRedeem {
                    LANE_REDEEM
                } else {
                    LANE_ALERT
                };
                // No await between checking the observed playback and stopping it.
                // A replay of the same event has a different playback ID.
                let current = self.playing_in(lane)?;
                if expected.is_some() && current.as_ref().map(|p| p.id as u64) != expected {
                    return Response::error("The alert changed. Nothing was skipped.", 409);
                }
                if let Some(p) = current {
                    self.finish(&p, "skipped")?;
                }
            }
        }
        if self.dispatch().await?.is_none() {
            self.broadcast_state()?;
        }
        Response::from_json(&self.alert_state()?)
    }
}

/// A stored event as overlays and widgets may show it on stream, or None
/// when it is not shown (see [`moomu_core::blocklist::for_stream`]).
fn stream_copy(ev: &StoredEvent) -> Option<StoredEvent> {
    moomu_core::blocklist::for_stream(&ev.event).map(|event| StoredEvent {
        event,
        ..ev.clone()
    })
}
