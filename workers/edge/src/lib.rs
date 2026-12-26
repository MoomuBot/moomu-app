//! Moomu's edge Worker.
//!
//! Routes (any other GET is the dashboard, embedded from `web/dist`):
//! * `GET  /auth/twitch/start`, `/auth/twitch/callback`, `POST /auth/sign-out`:
//!   sign in with Twitch (see `auth`).
//! * `GET  /v1/me`: who is signed in and which channels they manage.
//! * `POST /twitch/eventsub` receives EventSub webhooks (a conduit's webhook
//!   shards point here), checks the signature and hands each event to its
//!   channel's Durable Object.
//! * `/v1/channels/{key}/...`: the channel API, for the channel's owner and
//!   team (each role's limits are `moomu_core::team::allows`):
//!   * `GET ws` is the realtime socket (see `moomu_core::protocol`). An
//!     overlay link's `?token=` also opens it, as an overlay only.
//!   * `GET state`, `GET events?after=&limit=` (oldest first),
//!     `GET history?before=&limit=&filter=alerts|chat|all` (newest first),
//!     `GET summary?since=` (counts by kind).
//!   * `POST alerts/{pause|resume|mute|unmute|skip}`, `alerts/replay/{seq}`,
//!     `alerts/play-next/{alertId}` control alerts.
//!   * `POST test-event` makes a fake event ("Try it").
//!   * `GET overlay` gives the overlay link, `POST overlay/rotate` replaces it.
//!   * `GET twitch` says which Twitch events are on, `POST twitch/subscribe`
//!     turns them on again.
//!   * `GET team`, `POST team/preview`, `POST team` (`{teamId, role}`) and
//!     `POST team/{id}/{role|remove}` manage the team (see `team`).
//!   * `GET platforms` lists Kick and YouTube with what each can do
//!     and the linked account; `POST platforms/{p}/link` starts linking one
//!     (gives the platform's page), `POST platforms/{p}/unlink` and
//!     `POST platforms/{p}/refresh` (see `platforms`).
//! * `GET  /auth/{kick|youtube}/callback`: the platform sends the
//!   streamer back here after linking.
//! * `POST /kick/webhook` receives Kick's webhooks, checks Kick's signature
//!   and hands each event to the channel the Kick account is linked to.
//! * `GET  /overlay/{key}?token=` serves the alert overlay for OBS.
//! * `/admin/twitch/*` sets up the Twitch conduit (see `twitch_admin`).
//! * `GET /v1/operator/stats` counts current accounts for site operators.
//! * `GET  /v1/status/twitch` says whether Twitch is delivering events (the
//!   cron keeps it so, see `twitch_admin::keep_conduit`).
//!
//! `{key}` is the channel's Durable Object name, such as `twitch:12826`.
//!
//! Who may call the channel API: the signed in owner or a teammate (session
//! cookie or an app's API token), as far as their role allows, or anyone with `Authorization: Bearer <MOOMU_ADMIN_TOKEN>` (tests and setup).
//! Requests that change something with a cookie must come from Moomu's own
//! pages (`Origin` check).

mod account;
mod apps;
mod ask;
mod auth;
mod badges;
mod bot;
mod builtins;
mod channel;
mod chat_alerts;
mod chat_assets;
mod chat_stats;
mod community;
mod deck;
mod delete;
mod diagnostics;
mod discord;
mod games;
mod giveaway;
mod grants;
mod import;
mod live;
mod login;
mod login_store;
mod loyalty;
mod market;
mod market_billing;
mod market_gallery;
mod market_store;
mod media;
mod migrate;
mod moderation;
mod nuke;
mod overlays;
mod page_games;
mod platforms;
mod polly;
mod profiles;
mod redeems;
mod schedule;
mod shoutout;
mod site;
mod songs;
mod speech;
mod spotify;
mod stats;
mod store;
mod stream_info;
mod streams;
mod team;
mod timers;
mod tips;
mod translate;
mod twitch_admin;
mod twitch_api;
mod util;
mod viewer_media;
mod viewer_points;
mod wallets;
mod weather;
mod web;
mod youtube_feed;

pub use account::{AccountDo, DirectoryDo};
pub use channel::ChannelDo;
use channel::{ACCESS_HEADER, CHANNEL_HEADER, TOKEN_HEADER};
use moomu_core::team::{self as roles, Role};
use moomu_core::twitch::{self, WebhookHeaders, WebhookMessage};
use moomu_core::{Actor, Event, EventKind, Platform};
use serde_json::json;
use worker::js_sys;
use worker::*;

const OVERLAY_HTML: &str = include_str!("../overlay/index.html");
const OVERLAY_FRAME_HTML: &str = include_str!("../overlay/frame.html");

/// The built-in alert (Spotlight) and chat widgets, the same code the editor adds. `alerts`,
/// the older Pill design, is gone: the overlay page shows Spotlight for it. The
/// overlay shows them for its alert box and chat box, and for a channel that
/// has not published a layout yet. The redeems widget is the redeems
/// overlay (`&widget=redeems`).
fn overlay_html() -> &'static str {
    static PAGE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    PAGE.get_or_init(|| {
        macro_rules! widget {
            ($name:literal, $title:literal, $alerts:literal) => {
                serde_json::json!({
                    "name": $title,
                    "html": include_str!(concat!("../../../widgets/", $name, ".html")),
                    "css": include_str!(concat!("../../../widgets/", $name, ".css")),
                    "js": include_str!(concat!("../../../widgets/", $name, ".js")),
                    "fields": include_str!(concat!("../../../widgets/", $name, ".json")),
                    "values": {},
                    "alerts": $alerts,
                })
            };
        }
        let defaults = serde_json::json!({
            "chat": widget!("twitch-chat", "Chat", false),
            "spotlight": widget!("moomu-spotlight", "Spotlight", true),
            "redeems": widget!("moomu-redeems", "Point redeems", true),
        });
        // Inside a script tag, "</" could end the script early.
        let json = defaults.to_string().replace("</", "<\\/");
        OVERLAY_HTML.replacen("/*MOOMU_DEFAULTS*/null", &json, 1)
    })
}

/// Who is calling the channel API.
#[derive(PartialEq)]
enum Caller {
    Admin,
    /// The owner or a teammate. `via_token` is an app such as Moomu Control with an
    /// API token, rather than a browser with the session cookie.
    Member {
        role: Role,
        via_token: bool,
    },
    /// Not allowed, or only with an overlay link's token.
    Anonymous,
}

/// The Worker's cron (see wrangler.toml): keeps Twitch's event delivery
/// pointed at this Worker, so chat and Twitch alerts never go quiet for long.
#[event(scheduled)]
async fn scheduled(_event: ScheduledEvent, env: Env, _ctx: ScheduleContext) {
    match twitch_admin::keep_conduit(&env).await {
        Ok(status) if status != "enabled" => console_warn!("Twitch conduit shard: {status}"),
        Ok(_) => {}
        Err(e) => console_error!("Twitch conduit check failed: {e}"),
    }
}

#[event(fetch)]
async fn fetch(req: Request, env: Env, ctx: Context) -> Result<Response> {
    // Clients may percent-encode the `:` in channel keys.
    let path = req.path().replace("%3A", ":").replace("%3a", ":");
    let segs: Vec<&str> = path.trim_matches('/').split('/').collect();
    match (req.method(), segs.as_slice()) {
        (Method::Get, ["health"]) => Response::ok("Moomu edge is running."),
        (Method::Get, ["v1", "desktop", app @ ("chat" | "control")]) => {
            web::desktop_release(&req, app).await
        }
        // Signing in starts on the public address, so the session cookie is
        // set there. Callbacks of sign ins already under way stay where they
        // started.
        (Method::Get, ["auth", "twitch", "start" | "bot"]) if site::moved(&req, &env).is_some() => {
            Response::redirect_with_status(site::moved(&req, &env).unwrap(), 302)
        }
        (Method::Post, ["auth", "viewer", p @ ("twitch" | "kick" | "youtube"), "unlink"]) => {
            auth::viewer::unlink(req, &env, p).await
        }
        (Method::Get, ["v1", "viewer", "points"]) => viewer_points::overview(&req, &env).await,
        (Method::Get, ["auth", "viewer", p @ ("twitch" | "kick" | "youtube"), "start"]) => {
            if let Some(to) = site::moved(&req, &env) {
                return Response::redirect_with_status(to, 302);
            }
            auth::viewer::start(req, &env, Platform::parse(p).unwrap(), "start").await
        }
        (
            Method::Post,
            ["auth", "viewer", p @ ("twitch" | "kick" | "youtube"), intent @ ("link" | "create")],
        ) => auth::viewer::start(req, &env, Platform::parse(p).unwrap(), intent).await,
        (Method::Get, ["auth", p @ ("twitch" | "kick" | "youtube"), "callback"])
            if req
                .url()?
                .query_pairs()
                .any(|(k, v)| k == "state" && v.starts_with("viewer.")) =>
        {
            auth::viewer::callback(&req, &env, Platform::parse(p).unwrap()).await
        }
        (Method::Get, ["auth", "twitch", "start"]) => auth::start(&req, &env).await,
        (Method::Get, ["app", "reconnect"]) => {
            // The session cookie lives on the public address.
            if let Some(to) = site::moved(&req, &env) {
                return Response::redirect_with_status(to, 302);
            }
            reconnect(&req, &env).await
        }
        (Method::Get, ["auth", "twitch", "callback"]) => auth::callback(&req, &env).await,
        (Method::Get, ["auth", "twitch", "bot"]) => auth::bot_start(&req, &env).await,
        (Method::Get, ["auth", "spotify", "callback"]) => spotify_callback(&req, &env).await,
        (Method::Get, ["auth", "discord", "callback"]) => discord_callback(&req, &env).await,
        (Method::Get, ["auth", p @ ("kick" | "youtube"), "start"]) => match Platform::parse(p) {
            Some(p) => auth::platform_start(&req, &env, p).await,
            None => Response::error("Not found", 404),
        },
        (Method::Get, ["auth", p, "callback"]) if linkable(p).is_some() => {
            let signing_in = req
                .url()?
                .query_pairs()
                .any(|(k, v)| k == "state" && v.starts_with("signin."));
            match linkable(p) {
                Some(p) if signing_in => auth::platform_signin(&req, &env, p).await,
                _ => platform_callback(&req, &env).await,
            }
        }
        (Method::Post, ["kick", "webhook"]) => kick_webhook(req, &env).await,
        (Method::Post, ["auth", "sign-out"]) => auth::sign_out(&req, &env).await,
        (_, ["v1", "marketplace", op]) => no_store(market::handle(req, &env, op).await?),
        (_, ["v1", "login", rest @ ..]) => {
            let rest: Vec<&str> = rest.to_vec();
            login::public(req, &env, &rest).await
        }
        (_, ["v1", "account", "sign-in", rest @ ..]) => {
            let rest: Vec<&str> = rest.to_vec();
            login::settings(req, &env, &rest).await
        }
        (Method::Post, ["v1", "account", "profile"]) => no_store(profiles::edit(req, &env).await?),
        (_, ["v1", "operator", "stats"]) => no_store(match operator_stats(&req, &env).await {
            Ok(res) if res.status_code() < 500 => res,
            _ => Response::error("Account statistics are unavailable.", 503)?,
        }),
        (Method::Get, ["v1", "me"]) => match auth::caller(&req, &env).await? {
            Some(s) => {
                let mut view = profiles::session_view(&env, &s.me)
                    .await
                    .unwrap_or_else(|_| json!(s.me));
                if login::can_view_stats(&env, &s) {
                    view["operator"] = true.into();
                }
                no_store(Response::from_json(&view)?)
            }
            None => no_store(Response::error("Not signed in", 401)?),
        },
        (Method::Post, ["v1", "device", "code"]) => apps::device_code(req, &env).await,
        (Method::Post, ["v1", "device", "token"]) => apps::device_token(req, &env).await,
        (method, ["v1", "device"]) | (method, ["v1", "apps", ..]) => {
            // Approving apps and managing them needs the browser session:
            // an app cannot approve or list other apps.
            let Some(s) = auth::session(&req, &env).await? else {
                return Response::error("Sign in to Moomu first", 401);
            };
            if method != Method::Get && !auth::same_origin(&req) {
                return Response::error("Forbidden", 403);
            }
            match (method, segs.as_slice()) {
                (Method::Get, ["v1", "device"]) => no_store(apps::device_lookup(&req, &env).await?),
                (Method::Post, ["v1", "device"]) => apps::device_decide(req, &env, s).await,
                (Method::Get, ["v1", "apps"]) => no_store(apps::list(&env, &s).await?),
                (Method::Post, ["v1", "apps", id, "revoke"]) => apps::revoke(&env, &s, id).await,
                _ => Response::error("Not found", 404),
            }
        }
        (Method::Post, ["v1", "account", "delete"]) => {
            // The browser session only: an app cannot delete the account.
            if !auth::same_origin(&req) {
                return Response::error("Forbidden", 403);
            }
            match auth::session(&req, &env).await? {
                Some(s) => delete::delete_account(req, &env, s).await,
                None => Response::error("Sign in to Moomu first", 401),
            }
        }
        (Method::Post, ["twitch", "eventsub"]) => eventsub(req, &env).await,
        (method, ["admin", "twitch", action]) => {
            if !authorized(&req, &env) {
                return Response::error("Unauthorized", 401);
            }
            match (method, *action) {
                (Method::Post, "conduit") => twitch_admin::setup_conduit(&req, &env).await,
                (Method::Post, "subscribe") => twitch_admin::subscribe(req, &env).await,
                (Method::Get, "status") => twitch_admin::status(&env).await,
                _ => Response::error("Not found", 404),
            }
        }
        (Method::Get, ["v1", "status", "twitch"]) => twitch_admin::public_status(&env).await,
        (Method::Get, ["v1", "public", login]) => public_store(&req, &env, login).await,
        (Method::Get, ["v1", "public", login, "tip"]) => match public_channel(&env, login).await? {
            Ok(ch) => tips::public_config(&req, &env, ch).await,
            Err(res) => Ok(res),
        },
        (Method::Post, ["v1", "public", login, "tip"]) => {
            match public_channel(&env, login).await? {
                Ok(ch) => tips::public_create(req, &env, &ch.key).await,
                Err(res) => Ok(res),
            }
        }
        (Method::Get, ["v1", "public", login, "tip", id]) => {
            match public_channel(&env, login).await? {
                Ok(ch) if id.starts_with("tip_") && id.len() <= 40 => {
                    let mut res = stub(&env, &ch.key)?
                        .fetch_with_str(&format!("https://channel/public/tips/{id}"))
                        .await?;
                    let body = res.text().await?;
                    let mut out = Response::ok(body)?.with_status(res.status_code());
                    out.headers_mut().set("Content-Type", "application/json")?;
                    out.headers_mut().set("Cache-Control", "no-store")?;
                    Ok(out)
                }
                Ok(_) => Response::error("No such tip", 404),
                Err(res) => Ok(res),
            }
        }
        (Method::Post, ["stripe", "webhook"]) => tips::webhook(req, &env).await,
        (Method::Get, [".well-known", "apple-developer-merchantid-domain-association"]) => {
            tips::apple_pay_file().await
        }
        (Method::Get, ["tts", key, id]) => {
            if !valid_key(key) {
                return Response::error("Not found", 404);
            }
            stub(&env, key)?
                .fetch_with_str(&format!("https://channel/public/tts/{id}"))
                .await
        }
        (Method::Get, ["v1", "public", login, "commands"]) => public_commands(&env, login).await,
        (Method::Get, ["v1", "chatstats", "top"]) => chat_top(&env).await,
        (Method::Get, ["v1", "public", login, "chatstats"]) => public_chat_stats(&env, login).await,
        (Method::Get, ["v1", "public", login, "profile"]) => public_profile(&env, login).await,
        (Method::Get, ["v1", "public", login, "songs"]) => public_songs(&env, login).await,
        (Method::Get, ["v1", "public", login, "games"]) => match public_key(&env, login).await? {
            Ok(key) => {
                let mut res = page_games::view(&req, &env, &key).await?;
                if res.status_code() == 200 {
                    // The page plays by key, which spares a Twitch lookup per spin.
                    let mut v: serde_json::Value = res.json().await?;
                    v["key"] = json!(key);
                    return no_store(Response::from_json(&v)?);
                }
                Ok(res)
            }
            Err(res) => Ok(res),
        },
        (Method::Post, ["v1", "games", key, game]) => {
            if !valid_key(key) {
                return Response::error("Unknown channel", 404);
            }
            page_games::play(req, &env, key, game).await
        }
        (Method::Get, ["v1", "chat-assets", key]) => {
            if !valid_key(key) {
                return Response::error("Unknown channel", 404);
            }
            chat_assets::chat_assets(&env, key).await
        }
        (Method::Get, ["media", key, id]) => {
            if !valid_key(key) || !moomu_core::media::valid_id(id) {
                return Response::error("Not found", 404);
            }
            stub(&env, key)?
                .fetch_with_str(&format!("https://channel/public/media/{id}"))
                .await
        }
        (Method::Get, ["badges", "kick", file]) => match badges::kick(file) {
            Some(svg) => {
                let mut res = Response::ok(svg)?;
                let h = res.headers_mut();
                h.set("Content-Type", "image/svg+xml")?;
                h.set("Cache-Control", "public, max-age=86400")?;
                h.set(
                    "Content-Security-Policy",
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                )?;
                // Overlays draw these from widget frames of their own origin.
                h.set("Access-Control-Allow-Origin", "*")?;
                Ok(res)
            }
            None => Response::error("Not found", 404),
        },
        (Method::Get, ["overlay-frame"]) => {
            // A custom widget's frame. The sandbox keeps its code in an
            // origin of its own even when the page is opened directly.
            let market = req
                .url()?
                .query_pairs()
                .any(|(k, v)| k == "market" && v == "1");
            let mut res = Response::from_html(OVERLAY_FRAME_HTML)?;
            let h = res.headers_mut();
            if market {
                // Seller code is self-contained. The host handles alert audio.
                // The runtime creates inline script nodes, never eval or imports.
                h.set("Content-Security-Policy", concat!(
                    "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; ",
                    "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; ",
                    "connect-src 'none'; media-src 'none'; frame-src 'none'; child-src 'none'; ",
                    "worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
                ))?;
                h.set(
                    "Permissions-Policy",
                    "camera=(), microphone=(), geolocation=(), payment=(), display-capture=(), \
                     fullscreen=(), clipboard-read=(), clipboard-write=(), autoplay=()",
                )?;
                h.set("X-DNS-Prefetch-Control", "off")?;
                h.set("Cache-Control", "no-store")?;
            } else {
                h.set(
                    "Content-Security-Policy",
                    "sandbox allow-scripts; frame-ancestors 'self'",
                )?;
                h.set("Cache-Control", "public, max-age=300")?;
            }
            h.set("Referrer-Policy", "no-referrer")?;
            Ok(res)
        }
        (Method::Get, ["overlay", key]) => {
            if !valid_key(key) {
                return Response::error("Not found", 404);
            }
            let mut res = Response::from_html(overlay_html())?;
            res.headers_mut().set("Cache-Control", "no-store")?;
            // Overlay links carry a token in the query: never send it on.
            res.headers_mut().set("Referrer-Policy", "no-referrer")?;
            Ok(res)
        }
        (method, ["v1", "channels", key, rest @ ..]) => {
            if !valid_key(key) {
                return Response::error("Unknown channel", 404);
            }
            let mut socket_owner = None;
            let caller = if authorized(&req, &env) {
                Caller::Admin
            } else {
                match auth::caller(&req, &env).await? {
                    Some(s) => match s.me.role(key) {
                        Some(role) => {
                            if method == Method::Get && rest == ["ws"] {
                                socket_owner = Some(account::SocketOwner {
                                    account_id: s.token.account_id,
                                    app_id: s.app_id,
                                });
                            }
                            Caller::Member {
                                role,
                                via_token: s.via_token,
                            }
                        }
                        None => return Response::error("This is not your channel", 403),
                    },
                    None => Caller::Anonymous,
                }
            };
            if let Caller::Member { role, via_token } = caller {
                // API tokens carry no cookie, so they need no Origin check.
                if !via_token && method != Method::Get && !auth::same_origin(&req) {
                    return Response::error("Forbidden", 403);
                }
                if !roles::allows(role, method != Method::Get, rest) {
                    let who = match role {
                        Role::Editor => "An editor",
                        Role::Moderator => "A moderator",
                        _ => "A viewer",
                    };
                    return Response::error(format!("{who} cannot do that on this channel"), 403);
                }
            }
            // Both tokens and raw chat (including private broadcasts and
            // owner poll totals) are exclusively for the owner's own apps.
            if caller == Caller::Anonymous
                && method == Method::Get
                && rest == ["platforms", "youtube", "chat"]
            {
                return Response::error("Sign in to Moomu first", 401);
            }
            if let (Method::Get, ["platforms", _, "token"] | ["platforms", "youtube", "chat"]) =
                (&method, rest)
            {
                if !matches!(
                    caller,
                    Caller::Member {
                        role: Role::Owner,
                        via_token: true
                    }
                ) {
                    return Response::error("Only the channel owner's apps can do that", 403);
                }
            }
            if caller == Caller::Anonymous {
                // Only an overlay link may open the socket without signing in.
                let token = req
                    .url()?
                    .query_pairs()
                    .find(|(k, _)| k == "token")
                    .map(|(_, v)| v.into_owned());
                return match (method, rest, token) {
                    (Method::Get, ["ws"], Some(token)) => {
                        forward(req, &env, key, rest, Some(&token), None).await
                    }
                    _ => Response::error("Sign in to Moomu first", 401),
                };
            }
            // Only an authenticated owner's same-origin browser may bootstrap
            // embedded Stripe UI. Desktop tokens and admin access are excluded.
            if matches!(
                rest,
                ["tips", "stripe-session"] | ["tips", _, "review-warning" | "remove-ranking"]
            ) && !matches!(
                caller,
                Caller::Member {
                    role: Role::Owner,
                    via_token: false
                }
            ) {
                return Response::error("Open Tips in the channel owner’s browser session.", 403);
            }
            // Reject stale dashboard and Control commands before forwarding.
            // During a rollout an active channel might still run older code.
            if method == Method::Post && matches!(rest, ["tips", _, "reject" | "refund"]) {
                if !matches!(
                    caller,
                    Caller::Member {
                        role: Role::Owner,
                        ..
                    }
                ) {
                    return Response::error("Forbidden", 403);
                }
                return tips::refunds_closed();
            }
            match (method, rest) {
                (Method::Get, ["platforms", "youtube", "chat"]) => {
                    let response = forward(req, &env, key, rest, None, None).await?;
                    if response.headers().get("X-Moomu-Read")?.is_some() {
                        // Keep the short YouTube stream separate from both the
                        // HTTP snapshot and the channel's alert/timer alarm.
                        let key = (*key).to_owned();
                        ctx.wait_until(async move {
                            if let Err(e) =
                                owner_call(&env, &key, Method::Post, "/youtube-read").await
                            {
                                console_error!("YouTube reader unavailable: {e}");
                            }
                        });
                    }
                    Ok(response)
                }
                (Method::Post, ["test-event"]) => test_event(req, &env, key).await,
                (Method::Get, ["overlay"]) => overlay_link(&req, &env, key, false).await,
                (Method::Post, ["overlay", "rotate"]) => overlay_link(&req, &env, key, true).await,
                (Method::Get, ["twitch"]) => twitch_status(&env, key).await,
                (Method::Post, ["twitch", "subscribe"]) => twitch_subscribe(&env, key).await,
                (Method::Post, ["platforms", "twitch", "link"]) => twitch_link(&req, key),
                (Method::Post, ["platforms", p, "link"]) => match linkable(p) {
                    Some(p) => platform_link(&req, &env, key, p).await,
                    None => Response::error("Not found", 404),
                },
                (Method::Get, ["team"]) => team::list(&env, key).await,
                (Method::Post, ["team", "preview"]) => team::preview(req, &env, key).await,
                (Method::Post, ["team", id, "role"]) => team::role(req, &env, key, id).await,
                (Method::Post, ["team"]) => {
                    let own = auth::caller(&req, &env).await?.and_then(|s| {
                        s.me.channels
                            .iter()
                            .find(|c| c.key == *key)
                            .map(|c| account::Person {
                                id: key.split_once(':').map_or("", |(_, i)| i).into(),
                                login: c.login.clone(),
                                name: c.name.clone(),
                                avatar: c.avatar.clone(),
                            })
                    });
                    team::add(req, &env, key, own).await
                }
                (Method::Post, ["team", id, "remove"]) => team::remove(&env, key, id).await,
                (Method::Get, ["ws"])
                | (Method::Get, ["state"] | ["checks"] | ["diagnostics"] | ["commands"])
                | (Method::Get, ["events"])
                | (Method::Get, ["history"])
                | (Method::Get, ["summary"])
                | (Method::Get | Method::Post, ["channel-cover"])
                | (Method::Get | Method::Post, ["schedule"])
                | (Method::Get, ["alert-settings"])
                | (Method::Get, ["widget-settings"])
                | (Method::Post, ["widget-settings"])
                | (Method::Post, ["alert-settings"])
                | (Method::Get, ["bot"])
                | (Method::Get, ["permissions"])
                | (Method::Get, ["bot", "quotes"])
                | (Method::Post, ["bot", ..])
                | (Method::Get, ["chat-alerts"])
                | (Method::Post, ["chat-alerts"])
                | (Method::Get, ["moderation", ..])
                | (Method::Post, ["moderation", ..])
                | (Method::Get, ["giveaways"])
                | (Method::Post, ["giveaways", ..])
                | (Method::Get, ["redeems"])
                | (Method::Post, ["redeems", ..])
                | (Method::Get, ["speech"])
                | (Method::Post, ["speech", ..])
                | (Method::Get, ["loyalty", ..])
                | (Method::Post, ["loyalty", ..])
                | (Method::Get, ["media"])
                | (Method::Get, ["streams"])
                | (Method::Get, ["stats"])
                | (Method::Post, ["media", ..])
                | (Method::Get, ["scene"])
                | (Method::Get, ["overlays"])
                | (Method::Post, ["overlays"])
                | (Method::Post, ["scene", ..])
                | (Method::Post, ["import", "streamelements"])
                | (Method::Post, ["import", "streamelements", "preview"])
                | (Method::Post, ["import", "other"])
                | (Method::Get, ["tips"])
                | (Method::Get, ["tips", "held"])
                | (Method::Get, ["songs"])
                | (Method::Post, ["songs", ..])
                | (Method::Get, ["viewer-media"])
                | (Method::Post, ["viewer-media", ..])
                | (Method::Get, ["platforms"])
                | (Method::Get, ["platforms", _, "token"])
                | (Method::Post, ["platforms", _, _])
                | (Method::Post, ["tips", ..])
                | (Method::Post, ["alerts", ..])
                | (Method::Post, ["deck", _])
                | (Method::Get, ["discord"])
                | (Method::Post, ["discord", _])
                | (Method::Post, ["discord", "videos" | "recap", _]) => {
                    forward(req, &env, key, rest, None, socket_owner).await
                }
                _ => Response::error("Not found", 404),
            }
        }
        (Method::Get | Method::Head, [first, ..])
            if !matches!(
                *first,
                "v1" | "auth"
                    | "twitch"
                    | "kick"
                    | "admin"
                    | "overlay"
                    | "media"
                    | "tts"
                    | "stripe"
            ) =>
        {
            // Page visits on the old workers.dev address move to moomu.live.
            if site::is_page(&path) {
                if let Some(to) = site::moved(&req, &env) {
                    return Response::redirect_with_status(to, 302);
                }
            }
            let versioned = req.url()?.query_pairs().any(|(k, _)| k == "v");
            web::serve(&path, versioned)
        }
        _ => Response::error("Not found", 404),
    }
}

/// `GET /app/reconnect[?for=commands]`, the one-tap link chat replies give
/// when Twitch stopped accepting one of Moomu's permissions. Signed in, it
/// sends the streamer straight to Twitch for every permission of their own
/// channel that Twitch no longer accepts (and the one named in `for` when it
/// was never allowed), then back to the dashboard. Signed out, it signs in
/// first and comes back here. It changes nothing itself: Twitch asks the
/// person, and only their own channel's permissions are ever asked for.
async fn reconnect(req: &Request, env: &Env) -> Result<Response> {
    let url = req.url()?;
    let target = url
        .query_pairs()
        .find(|(key, _)| key == "channel")
        .map(|(_, v)| v.into_owned());
    if target.as_ref().is_some_and(|key| !valid_key(key)) {
        return Response::error("This channel address is invalid.", 400);
    }
    let wanted = url
        .query_pairs()
        .find(|(k, _)| k == "for")
        .map(|(_, v)| v.into_owned())
        .filter(|w| moomu_core::auth::GRANTS.iter().any(|(p, _)| p == w));
    let go = |to: &str| -> Result<Response> {
        let mut res = Response::empty()?.with_status(302);
        res.headers_mut().set("Location", to)?;
        res.headers_mut().set("Cache-Control", "no-store")?;
        Ok(res)
    };
    let Some(s) = auth::session(req, env).await? else {
        if let Some(key) = target.as_deref() {
            let mut back = format!("/app/reconnect?channel={key}");
            if let Some(purpose) = &wanted {
                back.push_str(&format!("&for={purpose}"));
            }
            return go(&format!("/signin?next={}", moomu_core::auth::encode(&back)));
        }
        let back = match &wanted {
            Some(w) => format!("%2Fapp%2Freconnect%3Ffor%3D{w}"),
            None => "%2Fapp%2Freconnect".into(),
        };
        return go(&format!("/auth/twitch/start?next={back}"));
    };
    let suffix = target
        .as_ref()
        .map(|key| format!("&channel={key}"))
        .unwrap_or_default();
    let Some(states) = own_grant_states(env, &s, target.as_deref()).await? else {
        return go(&format!("/app/platforms?connect=twitch{suffix}"));
    };
    let asked: Vec<&str> = moomu_core::auth::GRANTS
        .iter()
        .map(|(p, _)| *p)
        .filter(|p| match states[*p].as_str() {
            Some("expired") => true,
            Some("missing") => wanted.as_deref() == Some(*p),
            _ => false,
        })
        .collect();
    if asked.is_empty() {
        return go(&format!("/app?allowed=already{suffix}"));
    }
    go(&format!(
        "/auth/twitch/start?scopes={}&next={}",
        asked.join(","),
        moomu_core::auth::encode(&format!("/app?allowed=1{suffix}"))
    ))
}

/// Every extra permission's state on the signed in person's own channel
/// (see `grants::grant_states`), or `None` when they own no channel.
pub(crate) async fn own_grant_states(
    env: &Env,
    s: &auth::Session,
    target: Option<&str>,
) -> Result<Option<serde_json::Value>> {
    // Only Twitch has these permissions: the channel made with Twitch, or
    // the one Twitch is linked to.
    if !s.me.identities.iter().any(|i| i.platform == "twitch") {
        return Ok(None);
    }
    let mut owned =
        s.me.channels
            .iter()
            .filter(|c| c.role == "owner" && target.is_none_or(|k| k == c.key));
    let Some(own) = owned.next().map(|c| c.key.clone()) else {
        return Ok(None);
    };
    // An ambiguous account-level request should never pick somebody's channel.
    if owned.next().is_some() {
        return Ok(None);
    }
    let headers = Headers::new();
    headers.set(ACCESS_HEADER, "owner")?;
    headers.set(CHANNEL_HEADER, &own)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Get).with_headers(headers);
    let mut res = stub(env, &own)?
        .fetch_with_request(Request::new_with_init(
            "https://channel/permissions?active=1",
            &init,
        )?)
        .await?;
    if res.status_code() != 200 {
        return Ok(None);
    }
    Ok(Some(res.json().await?))
}

async fn operator_stats(req: &Request, env: &Env) -> Result<Response> {
    if req.method() != Method::Get {
        return Response::error("Not found", 404);
    }
    if req.headers().get("Authorization")?.is_some() {
        return Response::error("Sign in to Moomu first", 401);
    }
    let Some(session) = auth::session(req, env).await? else {
        return Response::error("Sign in to Moomu first", 401);
    };
    if !login::can_view_stats(env, &session) {
        return Response::error("Forbidden", 403);
    }
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    auth::post(&dir, "/operator/stats", &()).await
}

fn no_store(res: Response) -> Result<Response> {
    // Responses forwarded from a Durable Object can have immutable headers.
    let headers = res.headers().clone();
    headers.set("Cache-Control", "no-store")?;
    Ok(res.with_headers(headers))
}

/// Channel keys are the platform a channel was made with and its id there:
/// `twitch:123`, `kick:456` or `youtube:UC...`. Reject anything else so a stray
/// request cannot create Durable Objects with arbitrary names.
pub(crate) fn valid_key(key: &str) -> bool {
    match key.split_once(':') {
        Some(("twitch" | "kick", id)) => {
            !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit())
        }
        // A YouTube channel id: `UC` and 22 more of letters, digits, `-`, `_`.
        Some(("youtube", id)) => {
            id.len() >= 3
                && id.len() <= 40
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        }
        _ => false,
    }
}

fn authorized(req: &Request, env: &Env) -> bool {
    let Ok(token) = crate::util::secret(env, "MOOMU_ADMIN_TOKEN") else {
        return false;
    };
    let expected = format!("Bearer {token}");
    req.headers()
        .get("Authorization")
        .ok()
        .flatten()
        .is_some_and(|got| constant_time_eq(got.as_bytes(), expected.as_bytes()))
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub(crate) fn stub(env: &Env, key: &str) -> Result<Stub> {
    env.durable_object("CHANNEL")?.get_by_name(key)
}

/// Pass a request on to the channel object, keeping method, headers and body
/// (the websocket upgrade travels this way too). The access header is always
/// set here, never taken from the client: `owner` when the caller was checked
/// above, otherwise `token` with the overlay token for the object to check.
async fn forward(
    mut req: Request,
    env: &Env,
    key: &str,
    rest: &[&str],
    overlay_token: Option<&str>,
    socket_owner: Option<account::SocketOwner>,
) -> Result<Response> {
    let mut url = req.url()?;
    url.set_path(&format!("/{}", rest.join("/")));
    let method = req.method();
    let headers = req.headers().clone();
    headers.delete(ACCESS_HEADER)?;
    headers.delete(TOKEN_HEADER)?;
    // The owner attachment is minted by the Worker after verification.
    // Nothing supplied in the upgrade request can nominate a different app.
    headers.delete(channel::SOCKET_OWNER_HEADER)?;
    if rest == ["ws"] {
        headers.delete("Cookie")?;
        headers.delete("Authorization")?;
        if let Some(owner) = socket_owner {
            headers.set(
                channel::SOCKET_OWNER_HEADER,
                &serde_json::to_string(&owner)?,
            )?;
        }
    }
    match overlay_token {
        Some(t) => {
            headers.set(ACCESS_HEADER, "token")?;
            headers.set(TOKEN_HEADER, t)?;
        }
        None => headers.set(ACCESS_HEADER, "owner")?,
    }
    headers.set(CHANNEL_HEADER, key)?;
    let mut init = RequestInit::new();
    init.with_method(method.clone()).with_headers(headers);
    if method == Method::Post {
        let body = req.bytes().await?;
        init.with_body(Some(js_sys::Uint8Array::from(body.as_slice()).into()));
    }
    stub(env, key)?
        .fetch_with_request(Request::new_with_init(url.as_str(), &init)?)
        .await
}

/// Ask the channel object for something as its owner.
async fn owner_call(env: &Env, key: &str, method: Method, path: &str) -> Result<Response> {
    let headers = Headers::new();
    headers.set(ACCESS_HEADER, "owner")?;
    let mut init = RequestInit::new();
    init.with_method(method).with_headers(headers);
    stub(env, key)?
        .fetch_with_request(Request::new_with_init(
            &format!("https://channel{path}"),
            &init,
        )?)
        .await
}

/// The overlay link for OBS. `rotate` replaces it, which disconnects every
/// overlay using the old one.
async fn overlay_link(req: &Request, env: &Env, key: &str, rotate: bool) -> Result<Response> {
    let mut res = if rotate {
        owner_call(env, key, Method::Post, "/overlay-token/rotate").await?
    } else {
        owner_call(env, key, Method::Get, "/overlay-token").await?
    };
    let v: serde_json::Value = res.json().await?;
    let token = v["token"].as_str().unwrap_or_default();
    no_store(Response::from_json(&json!({
        "url": format!("{}/overlay/{key}?token={token}", auth::origin(req)?),
    }))?)
}

/// The channel key of a Moomu channel from its Twitch login, or the
/// response to send when there is none. Only channels with a Moomu account
/// count, so a lookup never makes a new object.
async fn public_key(env: &Env, login: &str) -> Result<std::result::Result<String, Response>> {
    Ok(public_channel(env, login).await?.map(|c| c.key))
}

/// A public page's name, lowercase: letters, digits, `_`, `-` and `.` (Kick
/// and YouTube names may have the last two), up to 30.
pub(crate) fn public_login(login: &str) -> Option<String> {
    let l = login.trim().trim_start_matches('@').to_ascii_lowercase();
    (!l.is_empty()
        && l.len() <= 30
        && l.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')))
    .then_some(l)
}

/// Like [`public_key`], with the streamer's name and picture.
async fn public_channel(
    env: &Env,
    login: &str,
) -> Result<std::result::Result<tips::PublicChannel, Response>> {
    if let Some(handle) = login
        .strip_prefix('@')
        .or_else(|| login.strip_prefix("%40"))
    {
        return Ok(match profiles::resolve(env, handle).await? {
            Some(ch) => Ok(ch),
            None => Err(Response::error("No such channel", 404)?),
        });
    }
    let Some(login) = public_login(login) else {
        return Ok(Err(Response::error("No such channel", 404)?));
    };
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    // A channel made with Twitch goes by its Twitch name; one made with Kick
    // or YouTube by its name there.
    let twitch_name = login
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    let mut found = None;
    if twitch_name {
        let app = twitch_api::App::new(env).await?;
        let (status, v) = app
            .helix(Method::Get, &format!("/users?login={login}"), None)
            .await?;
        if let Some(id) = v["data"][0]["id"].as_str().filter(|_| status == 200) {
            let known = auth::post(
                &dir,
                "/lookup",
                &account::Lookup {
                    platform: "twitch".into(),
                    platform_user_id: id.into(),
                },
            )
            .await?;
            let key = format!("twitch:{id}");
            if known.status_code() == 200 && valid_key(&key) {
                found = Some((key, v["data"][0].clone()));
            }
        }
    }
    let Some((key, user)) = found else {
        let mut res = auth::post(
            &dir,
            "/handle/get",
            &account::Handle {
                login: login.clone(),
                channel: String::new(),
                name: String::new(),
                avatar: String::new(),
                url: String::new(),
            },
        )
        .await?;
        if res.status_code() != 200 {
            return Ok(Err(Response::error(
                "This channel does not use Moomu",
                404,
            )?));
        }
        let h: account::Handle = res.json().await?;
        if !valid_key(&h.channel) {
            return Ok(Err(Response::error("No such channel", 404)?));
        }
        return Ok(Ok(profiles::canonical(
            env,
            tips::PublicChannel {
                key: h.channel,
                login: h.login,
                name: h.name,
                avatar: if h.avatar.starts_with("https://") {
                    h.avatar
                } else {
                    String::new()
                },
                banner: String::new(),
                description: String::new(),
            },
        )
        .await?));
    };
    let user = &user;
    let text = |k: &str| user[k].as_str().unwrap_or_default().to_string();
    Ok(Ok(profiles::canonical(
        env,
        tips::PublicChannel {
            key,
            login: text("login"),
            name: text("display_name"),
            avatar: text("profile_image_url"),
            banner: text("offline_image_url"),
            description: text("description"),
        },
    )
    .await?))
}

/// The public commands page's data, for anyone: what `!commands` links to.
async fn public_commands(env: &Env, login: &str) -> Result<Response> {
    let key = match public_key(env, login).await? {
        Ok(k) => k,
        Err(res) => return Ok(res),
    };
    let mut res = stub(env, &key)?
        .fetch_with_str("https://channel/public/commands")
        .await?;
    if res.status_code() != 200 {
        return Response::error("This channel's chat bot is off", 404);
    }
    let body = res.text().await?;
    let mut out = Response::ok(body)?;
    out.headers_mut().set("Content-Type", "application/json")?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=15")?;
    Ok(out)
}

/// `GET /auth/spotify/callback`: Spotify sends the streamer back here after
/// they connect it on the Song requests page. The state names the channel.
async fn spotify_callback(req: &Request, env: &Env) -> Result<Response> {
    let q: std::collections::HashMap<String, String> =
        req.url()?.query_pairs().into_owned().collect();
    let state = q.get("state").cloned().unwrap_or_default();
    let key = state.rsplit_once('.').map(|(k, _)| k).unwrap_or("");
    let go = |to: &str| -> Result<Response> {
        let mut res = Response::empty()?.with_status(302);
        res.headers_mut().set("Location", to)?;
        res.headers_mut().set("Cache-Control", "no-store")?;
        Ok(res)
    };
    let code = match q.get("code") {
        Some(c) if valid_key(key) => c,
        _ => return go("/app/songs?spotify=failed"),
    };
    let mut url = Url::parse("https://channel/spotify-callback")?;
    url.query_pairs_mut()
        .append_pair("code", code)
        .append_pair("state", &state);
    let mut res = stub(env, key)?.fetch_with_str(url.as_str()).await?;
    let v: serde_json::Value = res.json().await.unwrap_or_default();
    go(v["location"]
        .as_str()
        .unwrap_or("/app/songs?spotify=failed"))
}

/// `GET /auth/discord/callback`: Discord sends the streamer back here after
/// they pick a server and channel for Moomu's posts. The state names the
/// channel, which checks the whole state.
async fn discord_callback(req: &Request, env: &Env) -> Result<Response> {
    let q: std::collections::HashMap<String, String> =
        req.url()?.query_pairs().into_owned().collect();
    let state = q.get("state").cloned().unwrap_or_default();
    let key = state.rsplit_once('.').map(|(k, _)| k).unwrap_or("");
    let go = |to: &str| -> Result<Response> {
        let mut res = Response::empty()?.with_status(302);
        res.headers_mut().set("Location", to)?;
        res.headers_mut().set("Cache-Control", "no-store")?;
        Ok(res)
    };
    let code = match q.get("code") {
        Some(c) if valid_key(key) => c,
        // The streamer pressed Cancel on Discord's page.
        _ if q.contains_key("error") => return go("/app/discord?discord=cancelled"),
        _ => return go("/app/discord?discord=failed"),
    };
    let mut url = Url::parse("https://channel/discord-callback")?;
    url.query_pairs_mut()
        .append_pair("code", code)
        .append_pair("state", &state);
    let mut res = stub(env, key)?.fetch_with_str(url.as_str()).await?;
    let v: serde_json::Value = res.json().await.unwrap_or_default();
    go(v["location"]
        .as_str()
        .filter(|l| l.starts_with("/app/discord"))
        .unwrap_or("/app/discord?discord=failed"))
}

/// A platform the streamer can link (Kick, YouTube, TikTok), from a path.
fn linkable(p: &str) -> Option<Platform> {
    Platform::parse(p).filter(|p| Platform::LINKABLE.contains(p))
}

/// `POST /v1/channels/{key}/platforms/{p}/link[?edits=1][&rewards=1]` (owner
/// only): the platform's page to send the streamer to. `edits=1` also asks
/// Kick to let the streamer's apps change the title, and `rewards=1` to let
/// Moomu make channel rewards. A cookie ties the link to this browser, so
/// a link page sent to someone else cannot link their account to this
/// channel.
async fn platform_link(req: &Request, env: &Env, key: &str, p: Platform) -> Result<Response> {
    let origin = auth::origin(req)?;
    let headers = Headers::new();
    headers.set(ACCESS_HEADER, "owner")?;
    headers.set(CHANNEL_HEADER, key)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post).with_headers(headers);
    let asked = |name: &str| {
        req.url()
            .is_ok_and(|u| u.query_pairs().any(|(k, v)| k == name && v == "1"))
    };
    let (edits, rewards) = (asked("edits"), asked("rewards"));
    let mut url = Url::parse("https://channel/platforms-link")?;
    url.query_pairs_mut()
        .append_pair("platform", p.as_str())
        .append_pair("origin", &origin)
        .append_pair("edits", if edits { "1" } else { "0" })
        .append_pair("rewards", if rewards { "1" } else { "0" });
    let mut res = stub(env, key)?
        .fetch_with_request(Request::new_with_init(url.as_str(), &init)?)
        .await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    let v: serde_json::Value = res.json().await?;
    let mut out = no_store(Response::from_json(&json!({ "url": v["url"] }))?)?;
    out.headers_mut().append(
        "Set-Cookie",
        &moomu_core::auth::set_cookie(
            platforms::LINK_COOKIE,
            v["nonce"].as_str().unwrap_or_default(),
            "/auth",
            15 * 60,
            auth::is_https(req),
        ),
    )?;
    Ok(out)
}

/// `POST /v1/channels/{key}/platforms/twitch/link` (owner only): link
/// Twitch to a channel made with Kick or YouTube. Twitch's own sign in page
/// does it; a cookie ties it to this browser and this channel.
fn twitch_link(req: &Request, key: &str) -> Result<Response> {
    if key.starts_with("twitch:") {
        return Response::error("This channel was made with Twitch", 409);
    }
    let mut out = no_store(Response::from_json(
        &json!({ "url": "/auth/twitch/start?link=1&scopes=apps" }),
    )?)?;
    out.headers_mut().append(
        "Set-Cookie",
        &moomu_core::auth::set_cookie(
            auth::TWITCH_LINK_COOKIE,
            &moomu_core::hex::encode(key),
            "/auth",
            15 * 60,
            auth::is_https(req),
        ),
    )?;
    Ok(out)
}

/// `GET /auth/{kick|youtube|tiktok}/callback`: the platform sends the
/// streamer back here after they link it. The state names the channel.
async fn platform_callback(req: &Request, env: &Env) -> Result<Response> {
    let q: std::collections::HashMap<String, String> =
        req.url()?.query_pairs().into_owned().collect();
    let state = q.get("state").cloned().unwrap_or_default();
    let nonce = moomu_core::auth::cookie(
        &req.headers().get("Cookie")?.unwrap_or_default(),
        platforms::LINK_COOKIE,
    )
    .unwrap_or_default()
    .to_string();
    let go = |to: &str| -> Result<Response> {
        let mut res = Response::empty()?.with_status(302);
        res.headers_mut().set("Location", to)?;
        res.headers_mut().set("Cache-Control", "no-store")?;
        res.headers_mut().append(
            "Set-Cookie",
            &moomu_core::auth::set_cookie(
                platforms::LINK_COOKIE,
                "",
                "/auth",
                0,
                auth::is_https(req),
            ),
        )?;
        Ok(res)
    };
    let key = moomu_core::platforms::parse_link_state(&state).map(|(k, _)| k);
    let (Some(code), Some(key)) = (q.get("code"), key.filter(|k| valid_key(k))) else {
        // The streamer said no on the platform's page, or the link is broken.
        let why = if q.contains_key("error") {
            "denied"
        } else {
            "failed"
        };
        return go(&format!("/app/platforms?link={why}"));
    };
    // The browser may have switched accounts since the authorization started.
    if !auth::session(req, env)
        .await?
        .is_some_and(|s| s.me.role(key) == Some(moomu_core::team::Role::Owner))
    {
        return go("/app/platforms?link=expired");
    }
    let mut url = Url::parse("https://channel/link-callback")?;
    url.query_pairs_mut()
        .append_pair("code", code)
        .append_pair("state", &state)
        .append_pair("nonce", &nonce);
    let mut res = stub(env, key)?.fetch_with_str(url.as_str()).await?;
    let v: serde_json::Value = res.json().await.unwrap_or_default();
    go(v["location"]
        .as_str()
        .unwrap_or("/app/platforms?link=failed"))
}

/// Ask the directory to map (or stop mapping) a linked platform account to
/// a channel: `put`, `remove`.
pub(crate) async fn directory_platform(
    env: &Env,
    action: &str,
    p: Platform,
    platform_user_id: &str,
    channel: &str,
) -> Result<()> {
    if !try_directory_platform(env, action, p, platform_user_id, channel).await? {
        return Err(Error::RustError(
            "This platform is already linked to another channel".into(),
        ));
    }
    Ok(())
}

pub(crate) async fn try_directory_platform(
    env: &Env,
    action: &str,
    p: Platform,
    platform_user_id: &str,
    channel: &str,
) -> Result<bool> {
    let mut init = RequestInit::new();
    init.with_method(Method::Post).with_body(Some(
        json!({ "platform": p, "platformUserId": platform_user_id, "channel": channel })
            .to_string()
            .into(),
    ));
    let mut res = env
        .durable_object("DIRECTORY")?
        .get_by_name("directory")?
        .fetch_with_request(Request::new_with_init(
            &format!("https://directory/platform/{action}"),
            &init,
        )?)
        .await?;
    if res.status_code() == 409 {
        return Ok(false);
    }
    if res.status_code() != 200 {
        return Err(Error::RustError(format!(
            "the directory refused to {action} a {} link: {}",
            p.label(),
            res.text().await.unwrap_or_default()
        )));
    }
    Ok(true)
}

/// The channel a linked platform account feeds.
pub(crate) async fn platform_channel(
    env: &Env,
    p: Platform,
    platform_user_id: &str,
) -> Result<Option<String>> {
    let mut init = RequestInit::new();
    init.with_method(Method::Post).with_body(Some(
        json!({ "platform": p, "platformUserId": platform_user_id, "channel": "" })
            .to_string()
            .into(),
    ));
    let mut res = env
        .durable_object("DIRECTORY")?
        .get_by_name("directory")?
        .fetch_with_request(Request::new_with_init(
            "https://directory/platform/channel",
            &init,
        )?)
        .await?;
    if res.status_code() != 200 {
        return Ok(None);
    }
    let v: serde_json::Value = res.json().await?;
    Ok(v["channel"]
        .as_str()
        .filter(|c| valid_key(c))
        .map(String::from))
}

/// `POST /kick/webhook`: Kick's webhooks for every linked Kick channel.
async fn kick_webhook(mut req: Request, env: &Env) -> Result<Response> {
    if env
        .var("KICK_CLIENT_ID")
        .map(|v| v.to_string().trim().is_empty())
        .unwrap_or(true)
    {
        return Response::error("Not found", 404);
    }
    let header =
        |name: &str| -> String { req.headers().get(name).ok().flatten().unwrap_or_default() };
    let headers = moomu_core::kick::WebhookHeaders {
        message_id: header("Kick-Event-Message-Id"),
        subscription_id: header("Kick-Event-Subscription-Id"),
        signature: header("Kick-Event-Signature"),
        timestamp: header("Kick-Event-Message-Timestamp"),
        event_type: header("Kick-Event-Type"),
        version: header("Kick-Event-Version"),
    };
    let body = req.bytes().await?;
    let now = Date::now().as_millis() as i64;
    let (message, signature) = match moomu_core::kick::signed_message(&headers, &body, now) {
        Ok(m) => m,
        Err(e) => {
            console_warn!("Kick webhook refused: {e}");
            return Response::error("Bad signature", 401);
        }
    };
    if !kick_verify::verify(env, &message, &signature).await? {
        console_warn!("Kick webhook refused: the signature does not match");
        return Response::error("Bad signature", 401);
    }
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    // A channel that is no longer linked: say yes so Kick keeps the
    // webhook on for everyone else.
    let Some(broadcaster) = moomu_core::kick::broadcaster_id(&v) else {
        return Response::ok("ok");
    };
    let Some(channel) = platform_channel(env, Platform::Kick, &broadcaster).await? else {
        return Response::ok("ok");
    };
    let received_at: String = js_sys::Date::new_0().to_iso_string().into();
    if let Some(event) = moomu_core::kick::parse(
        &headers.event_type,
        &v,
        &channel,
        &headers.message_id,
        &received_at,
    ) {
        let res = ingest(env, &event).await?;
        if res.status_code() != 200 {
            return Response::error("Could not keep the event", 500);
        }
    }
    Response::ok("ok")
}

/// Kick signs webhooks with RSA (PKCS#1 v1.5, SHA-256). Its public key is
/// read from Kick once and kept while the Worker runs, and read again once
/// when a signature does not match, in case Kick changed it.
mod kick_verify {
    use std::cell::RefCell;
    use worker::js_sys::{self, Array, Function, Object, Promise, Reflect, Uint8Array};
    use worker::wasm_bindgen::{JsCast, JsValue};
    use worker::wasm_bindgen_futures::JsFuture;
    use worker::*;

    thread_local! {
        static KEY: RefCell<Option<JsValue>> = const { RefCell::new(None) };
    }

    fn js_err(e: JsValue) -> Error {
        Error::RustError(format!("WebCrypto: {e:?}"))
    }

    fn subtle() -> Result<JsValue> {
        let crypto = Reflect::get(&js_sys::global(), &"crypto".into()).map_err(js_err)?;
        Reflect::get(&crypto, &"subtle".into()).map_err(js_err)
    }

    fn algorithm() -> Result<Object> {
        let a = Object::new();
        Reflect::set(&a, &"name".into(), &"RSASSA-PKCS1-v1_5".into()).map_err(js_err)?;
        Reflect::set(&a, &"hash".into(), &"SHA-256".into()).map_err(js_err)?;
        Ok(a)
    }

    async fn call(method: &str, args: &Array) -> Result<JsValue> {
        let subtle = subtle()?;
        let f: Function = Reflect::get(&subtle, &method.into())
            .map_err(js_err)?
            .dyn_into()
            .map_err(js_err)?;
        let p: Promise = f
            .apply(&subtle, args)
            .map_err(js_err)?
            .dyn_into()
            .map_err(js_err)?;
        JsFuture::from(p).await.map_err(js_err)
    }

    async fn fetch_key(env: &Env) -> Result<Option<JsValue>> {
        let api = env
            .var("KICK_API_URL")
            .map(|v| v.to_string().trim().trim_end_matches('/').to_string())
            .ok()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "https://api.kick.com/public/v1".into());
        let mut res = Fetch::Url(Url::parse(&format!("{api}/public-key"))?)
            .send()
            .await?;
        if res.status_code() != 200 {
            console_error!(
                "Kick's public key could not be read ({})",
                res.status_code()
            );
            return Ok(None);
        }
        let Some(der) = moomu_core::kick::public_key_der(&res.text().await?) else {
            console_error!("Kick's public key could not be read: not a PEM key");
            return Ok(None);
        };
        let args = Array::new();
        args.push(&"spki".into());
        args.push(&Uint8Array::from(der.as_slice()).into());
        args.push(&algorithm()?.into());
        args.push(&false.into());
        args.push(&Array::of1(&"verify".into()).into());
        let key = call("importKey", &args).await?;
        KEY.with(|k| *k.borrow_mut() = Some(key.clone()));
        Ok(Some(key))
    }

    async fn check(key: &JsValue, message: &[u8], signature: &[u8]) -> Result<bool> {
        let args = Array::new();
        args.push(&algorithm()?.into());
        args.push(key);
        args.push(&Uint8Array::from(signature).into());
        args.push(&Uint8Array::from(message).into());
        Ok(call("verify", &args).await?.as_bool().unwrap_or(false))
    }

    pub async fn verify(env: &Env, message: &[u8], signature: &[u8]) -> Result<bool> {
        let cached = KEY.with(|k| k.borrow().clone());
        if let Some(key) = &cached {
            if check(key, message, signature).await? {
                return Ok(true);
            }
        }
        match fetch_key(env).await? {
            Some(key) => check(&key, message, signature).await,
            None => Ok(false),
        }
    }
}

/// `GET /v1/public/{login}/songs`: the song queue on the channel page.
async fn public_songs(env: &Env, login: &str) -> Result<Response> {
    let key = match public_key(env, login).await? {
        Ok(k) => k,
        Err(res) => return Ok(res),
    };
    let mut res = stub(env, &key)?
        .fetch_with_str("https://channel/public/songs")
        .await?;
    let body = res.text().await?;
    let mut out = Response::ok(body)?;
    out.headers_mut().set("Content-Type", "application/json")?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=5")?;
    Ok(out)
}

/// `GET /v1/public/{login}/chatstats`: the chat stats page at /c/{login}.
async fn public_chat_stats(env: &Env, login: &str) -> Result<Response> {
    let ch = match public_channel(env, login).await? {
        Ok(c) => c,
        Err(res) => return Ok(res),
    };
    let mut res = stub(env, &ch.key)?
        .fetch_with_str("https://channel/public/chatstats")
        .await?;
    let mut v: serde_json::Value = res.json().await?;
    complete_public_profile(&mut v["channel"], ch);
    let mut out = Response::from_json(&v)?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=15")?;
    Ok(out)
}

/// `GET /v1/chatstats/top`: the streamers on Moomu with the most chat
/// messages, for /c.
async fn chat_top(env: &Env) -> Result<Response> {
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut res = dir
        .fetch_with_request(Request::new_with_init(
            "https://directory/chat/top",
            RequestInit::new().with_method(Method::Post),
        )?)
        .await?;
    let rows: Vec<serde_json::Value> = res.json().await?;
    let mut out = Response::from_json(&rows)?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=60")?;
    Ok(out)
}

/// `GET /v1/public/{login}/profile`: the channel page at /{login}. Says
/// which tabs and links have something behind them.
async fn public_profile(env: &Env, login: &str) -> Result<Response> {
    let ch = match public_channel(env, login).await? {
        Ok(c) => c,
        Err(res) => return Ok(res),
    };
    let mut res = stub(env, &ch.key)?
        .fetch_with_str("https://channel/public/profile")
        .await?;
    let mut v: serde_json::Value = res.json().await?;
    complete_public_profile(&mut v, ch);
    let mut out = Response::from_json(&v)?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=30")?;
    Ok(out)
}

fn complete_public_profile(v: &mut serde_json::Value, ch: tips::PublicChannel) {
    v["login"] = json!(ch.login);
    v["name"] = json!(ch.name);
    v["avatar"] = json!(ch.avatar_url(&v["avatar"]));
    v["banner"] = json!(ch.banner);
    if let Some(id) = v["cover"]
        .as_str()
        .filter(|id| moomu_core::media::valid_id(id))
    {
        v["cover"] = json!(format!("/media/{}/{id}", ch.key));
    }
    v["description"] = json!(ch.description);
}

/// The channel's public rewards and leaderboard.
async fn public_store(req: &Request, env: &Env, login: &str) -> Result<Response> {
    let ch = match public_channel(env, login).await? {
        Ok(ch) => ch,
        Err(res) => return Ok(res),
    };
    let url = req.url()?;
    let include_profile = url.query_pairs().any(|(k, v)| k == "profile" && v == "1");
    let viewer: String = url
        .query_pairs()
        .find(|(k, _)| k == "viewer")
        .filter(|(_, v)| v.chars().count() <= 100)
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    let mut res = stub(env, &ch.key)?
        .fetch_with_str(&format!(
            "https://channel/public?viewer={}&profile={}",
            moomu_core::auth::encode(&viewer),
            u8::from(include_profile),
        ))
        .await?;
    if res.status_code() != 200 {
        return Response::error("This channel has no points", 404);
    }
    let mut out = if include_profile {
        let mut body: serde_json::Value = res.json().await?;
        complete_public_profile(&mut body["profile"], ch);
        Response::from_json(&body)?
    } else {
        Response::ok(res.text().await?)?
    };
    out.headers_mut().set("Content-Type", "application/json")?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=15")?;
    Ok(out)
}

async fn twitch_status(env: &Env, key: &str) -> Result<Response> {
    let Some(id) = channel_twitch_id(env, key).await? else {
        return no_store(Response::from_json(
            &json!({ "features": [], "linked": false }),
        )?);
    };
    let app = twitch_api::App::new(env).await?;
    match twitch_api::channel_status(&app, &id).await {
        Ok(features) => no_store(Response::from_json(&json!({ "features": features }))?),
        Err(e) => {
            console_error!("Twitch status for {key} failed: {e}");
            Response::error("Twitch did not answer. Try again in a minute.", 502)
        }
    }
}

async fn twitch_subscribe(env: &Env, key: &str) -> Result<Response> {
    let Some(id) = channel_twitch_id(env, key).await? else {
        return Response::error("Link Twitch on the Platforms page first", 409);
    };
    let app = twitch_api::App::new(env).await?;
    let results = match twitch_api::subscribe_channel(&app, &id, true).await {
        Ok(r) => r,
        Err(e) => {
            console_error!("Subscribing {key} failed: {e}");
            return Response::error("Twitch did not answer. Try again in a minute.", 502);
        }
    };
    let failed: Vec<_> = results.iter().filter(|r| !r.ok).collect();
    if !failed.is_empty() {
        // 403 from Twitch means the permission is gone: sign in again.
        let needs_sign_in = failed.iter().any(|r| r.status == 403);
        return Response::from_json(&json!({ "ok": false, "needsSignIn": needs_sign_in }))
            .map(|r| r.with_status(409));
    }
    twitch_status(env, key).await
}

async fn ingest(env: &Env, event: &Event) -> Result<Response> {
    ingest_to(env, &event.channel, event).await
}

/// Send an event to a channel's object.
pub(crate) async fn ingest_to(env: &Env, key: &str, event: &Event) -> Result<Response> {
    if !valid_key(key) {
        return Response::error("Unknown channel", 404);
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(serde_json::to_string(event)?.into()));
    let req = Request::new_with_init("https://channel/ingest", &init)?;
    stub(env, key)?.fetch_with_request(req).await
}

/// Send a Twitch account's events to `to` (a channel made with another
/// platform it is linked to), or back to its own channel when `to` is empty.
pub(crate) async fn set_forward(env: &Env, twitch_id: &str, to: &str) -> Result<()> {
    let own = twitch::channel_key(twitch_id);
    if !valid_key(&own) {
        return Ok(());
    }
    let headers = Headers::new();
    headers.set(CHANNEL_HEADER, &own)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(json!({ "to": to }).to_string().into()));
    let res = stub(env, &own)?
        .fetch_with_request(Request::new_with_init("https://channel/forward", &init)?)
        .await?;
    if res.status_code() >= 300 {
        return Err(Error::RustError(
            "could not set where Twitch events go".into(),
        ));
    }
    Ok(())
}

/// Post to an internal route of a channel's object.
pub(crate) async fn channel_post<T: serde::Serialize>(
    env: &Env,
    key: &str,
    path: &str,
    body: &T,
) -> Result<Response> {
    let headers = Headers::new();
    headers.set(CHANNEL_HEADER, key)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(serde_json::to_string(body)?.into()));
    stub(env, key)?
        .fetch_with_request(Request::new_with_init(
            &format!("https://channel/{path}"),
            &init,
        )?)
        .await
}

/// The Twitch user id behind a channel, if it has Twitch.
pub(crate) async fn channel_twitch_id(env: &Env, key: &str) -> Result<Option<String>> {
    if let Some(id) = key.strip_prefix("twitch:") {
        return Ok(Some(id.into()));
    }
    let headers = Headers::new();
    headers.set(CHANNEL_HEADER, key)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Get).with_headers(headers);
    let mut res = stub(env, key)?
        .fetch_with_request(Request::new_with_init("https://channel/twitch-id", &init)?)
        .await?;
    let v: serde_json::Value = res.json().await.unwrap_or_default();
    Ok(v["id"].as_str().map(String::from))
}

async fn eventsub(mut req: Request, env: &Env) -> Result<Response> {
    let header =
        |name: &str| -> String { req.headers().get(name).ok().flatten().unwrap_or_default() };
    let headers = WebhookHeaders {
        message_id: header("Twitch-Eventsub-Message-Id"),
        timestamp: header("Twitch-Eventsub-Message-Timestamp"),
        signature: header("Twitch-Eventsub-Message-Signature"),
        message_type: header("Twitch-Eventsub-Message-Type"),
    };
    let body = req.bytes().await?;
    let secret = env.secret("TWITCH_EVENTSUB_SECRET")?.to_string();
    let now = Date::now().as_millis() as i64;

    match twitch::handle_webhook(secret.as_bytes(), &headers, &body, now) {
        Ok(WebhookMessage::Verification { challenge }) => {
            let mut res = Response::ok(challenge)?;
            res.headers_mut().set("Content-Type", "text/plain")?;
            Ok(res)
        }
        Ok(WebhookMessage::Revocation {
            subscription_type,
            status,
        }) => {
            console_warn!("EventSub revoked {subscription_type}: {status}");
            Response::empty().map(|r| r.with_status(204))
        }
        Ok(WebhookMessage::Notification(event)) => {
            let res = ingest(env, &event).await?;
            if res.status_code() >= 300 {
                // A non 2xx makes Twitch retry, which is what we want here.
                return Response::error("Could not store event", 500);
            }
            Response::empty().map(|r| r.with_status(204))
        }
        Err(e) => {
            console_warn!("Rejected EventSub message: {e}");
            Response::error("Forbidden", 403)
        }
    }
}

/// A fake alert for the "Try it" button and for local testing.
async fn test_event(mut req: Request, env: &Env, key: &str) -> Result<Response> {
    #[derive(serde::Deserialize, Default)]
    struct TestEvent {
        kind: Option<EventKind>,
        name: Option<String>,
        amount: Option<f64>,
        message: Option<String>,
    }
    let t: TestEvent = req.json().await.unwrap_or_default();
    let now = Date::now();
    let created_at = js_sys::Date::from(now.clone()).to_iso_string().into();
    let name = t.name.unwrap_or_else(|| "Moomu".into());
    let event = Event {
        id: format!("moomu:test:{}:{}", now.as_millis(), js_random()),
        channel: key.to_string(),
        platform: Platform::Moomu,
        kind: t.kind.unwrap_or(EventKind::Follow),
        raw_type: "moomu.test".into(),
        created_at,
        actor: Some(Actor {
            id: "0".into(),
            login: name.to_lowercase(),
            display_name: name,
        }),
        amount: t.amount,
        currency: None,
        message: t.message,
        tier: None,
        gifted: false,
        sender: None,
        redemption: None,
        chat: None,
        raw: serde_json::Value::Null,
    };
    ingest(env, &event).await
}

fn js_random() -> u64 {
    (js_sys::Math::random() * 1e15) as u64
}
