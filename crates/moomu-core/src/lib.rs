//! Platform independent core of Moomu.
//!
//! Nothing in here knows about Cloudflare, HTTP frameworks or UI. That keeps it
//! fast to test with plain `cargo test` and lets Moomu Control depend on the same model.

pub mod alerts;
pub mod apps;
pub mod ask;
pub mod auth;
pub mod blocklist;
pub mod bot;
pub mod builtins;
pub mod chat_alerts;
pub mod community;
pub mod discord;
pub mod event;
pub mod games;
pub mod giveaway;
pub mod import;
pub mod kick;
pub mod live;
pub mod login;
pub mod loyalty;
pub mod marketplace;
pub mod media;
pub mod migrate;
pub mod moderation;
pub mod platforms;
pub mod protocol;
pub mod redeems;
pub mod scene;
pub mod shoutout;
pub mod songs;
pub mod speech;
pub mod store;
pub mod stream_info;
pub mod team;
pub mod tiktok;
pub mod tips;
pub mod translate;
pub mod twitch;
pub mod viewer_media;
pub mod weather;
pub mod widgets;
pub mod youtube;

pub use event::{Actor, ChatMeta, Event, EventKind, Platform, StoredEvent};

/// Re-exported so the Worker uses the same hex code.
pub use hex;
