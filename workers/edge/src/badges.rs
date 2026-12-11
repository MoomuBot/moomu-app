//! Kick's own chat badge icons, served at `/badges/kick/<file>.svg` for
//! overlays (see `badges/kick/README.md`). Kick has no badge images in its
//! API; `moomu_core::kick::badges` names the file for each badge.

macro_rules! icons {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_str!(concat!("../badges/kick/", $name, ".svg")))),*]
    };
}

#[rustfmt::skip]
const KICK: &[(&str, &str)] = icons![
    "broadcaster", "moderator", "vip", "og", "founder", "subscriber", "verified", "staff",
    "bot", "sidekick", "sub_gifter-1", "sub_gifter-5", "sub_gifter-10", "sub_gifter-25",
    "sub_gifter-50", "sub_gifter-100", "sub_gifter-150", "sub_gifter-200", "sub_gifter-250",
    "sub_gifter-300", "sub_gifter-350", "sub_gifter-400", "sub_gifter-450", "sub_gifter-500",
    "sub_gifter-550", "sub_gifter-600", "sub_gifter-650", "sub_gifter-700", "sub_gifter-750",
    "sub_gifter-800", "sub_gifter-850", "sub_gifter-900", "sub_gifter-950", "sub_gifter-1000",
    "sub_gifter-2000", "sub_gifter-3000", "sub_gifter-4000", "sub_gifter-5000",
];

/// The SVG for `/badges/kick/<file>`, when it is one of Kick's badges.
pub fn kick(file: &str) -> Option<&'static str> {
    let name = file.strip_suffix(".svg")?;
    KICK.iter().find(|(n, _)| *n == name).map(|(_, s)| *s)
}
