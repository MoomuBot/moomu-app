//! Link previews are part of the initial HTML, before React runs. Only a
//! public path and optionally a published profile contribute to the card.

use crate::{profiles, site, tips::PublicChannel};
use worker::{Env, Url};

const ORIGIN: &str = "https://moomu.live";
const START: &str = "<!-- page-preview -->";
const END: &str = "<!-- /page-preview -->";

enum Page<'a> {
    Home,
    Private,
    Public(&'a str, &'static str, &'static str),
    Channel { login: String, section: &'a str },
}

// Mirror the public routes in site/src/app/App.tsx. Never use the host,
// query string, private path or a viewer's session in a canonical URL.
fn page(path: &str, receipt: bool) -> Page<'_> {
    if receipt {
        return Page::Private;
    }
    if path == "/" {
        return Page::Home;
    }
    let path = path.strip_suffix('/').unwrap_or(path);
    let (title, summary) = match path {
        "/marketplace" => (
            "Overlay marketplace",
            "Find alerts and overlays for your stream in the Moomu marketplace.",
        ),
        "/marketplace/sell" => (
            "Sell on Moomu",
            "Share your designs and sell alerts and overlays to streamers on Moomu.",
        ),
        "/privacy" => (
            "Privacy policy",
            "Learn what Moomu collects, how it uses your information and how to manage your data.",
        ),
        "/terms" => (
            "Terms of service",
            "Read the terms for using Moomu and its streaming tools.",
        ),
        "/c" => (
            "Busiest chats",
            "Explore the most active streaming communities on Moomu by message count.",
        ),
        _ => return channel(path).unwrap_or(Page::Private),
    };
    Page::Public(path, title, summary)
}

fn channel(path: &str) -> Option<Page<'_>> {
    let path = path.strip_prefix('/')?;
    let (raw, section) = match path.split_once('/') {
        Some((section @ ("s" | "c" | "tip"), login)) => (login, section),
        Some((login, section @ ("leaderboard" | "commands" | "songs" | "games" | "schedule"))) => {
            (login, section)
        }
        None => (path, ""),
        _ => return None,
    };
    let login = if let Some(handle) = raw.strip_prefix('@').or_else(|| raw.strip_prefix("%40")) {
        let handle = handle.to_ascii_lowercase();
        if !profiles::valid(&handle) {
            return None;
        }
        format!("@{handle}")
    } else {
        let login = crate::public_login(raw)?;
        if !raw.eq_ignore_ascii_case(&login)
            || matches!(
                login.as_str(),
                "app"
                    | "viewer"
                    | "signin"
                    | "device"
                    | "privacy"
                    | "terms"
                    | "marketplace"
                    | "s"
                    | "c"
                    | "tip"
                    | "overlay"
                    | "overlay-frame"
                    | "media"
                    | "tts"
                    | "auth"
                    | "v1"
                    | "assets"
                    | "kokoro"
                    | "health"
                    | "fonts"
                    | "brand"
                    | "admin"
                    | "stripe"
                    | "twitch"
                    | "kick"
                    | "robots.txt"
                    | "sitemap.xml"
                    | "index.html"
                    | "."
                    | ".."
            )
        {
            return None;
        }
        login
    };
    Some(Page::Channel { login, section })
}

pub(super) async fn render(env: &Env, path: &str, receipt: bool, index: &str) -> String {
    let page = page(path, receipt);
    // Only @handles belong to Moomu. A bare platform login is a separate
    // namespace and should never trigger a provider lookup for a preview.
    let profile = match &page {
        Page::Channel { login, .. } if login.starts_with('@') => {
            profiles::resolve(env, &login[1..]).await.ok().flatten()
        }
        _ => None,
    };
    let origin = site::public(env)
        .and_then(|base| Url::parse(&base).ok())
        .map(|url| url.origin().ascii_serialization());
    html(
        index,
        origin.as_deref().unwrap_or(ORIGIN),
        page,
        profile.as_ref(),
    )
}

fn html(index: &str, origin: &str, page: Page<'_>, profile: Option<&PublicChannel>) -> String {
    // Preserve the shared artwork, font bootstrap and CSP-hashed scripts.
    let mut out = if origin == ORIGIN {
        index.to_owned()
    } else {
        index.replace("https://moomu.live/", &format!("{origin}/"))
    };
    let (path, title, description) = match page {
        Page::Home => return out,
        Page::Private => {
            if let Some(pos) = out.find("</head>") {
                out.insert_str(
                    pos,
                    "<meta name=\"robots\" content=\"noindex, nofollow\" />\n",
                );
            }
            return out;
        }
        Page::Public(path, title, summary) => (
            path.to_owned(),
            format!("{title} · Moomu"),
            summary.to_owned(),
        ),
        Page::Channel { login, section } => channel_card(&login, section, profile),
    };
    let title = escape(&title);
    let description = escape(&description);
    let url = escape(&format!("{origin}{path}"));
    if let (Some(start), Some(end)) = (out.find(START), out.find(END)) {
        out.replace_range(
            start..end + END.len(),
            &format!(
                r#"<title>{title}</title>
  <meta name="description" content="{description}" />
  <link rel="canonical" href="{url}" />
  <meta property="og:url" content="{url}" />
  <meta property="og:title" content="{title}" />
  <meta property="og:description" content="{description}" />
  <meta name="twitter:title" content="{title}" />
  <meta name="twitter:description" content="{description}" />"#
            ),
        );
    }
    out
}

fn channel_card(
    login: &str,
    section: &str,
    profile: Option<&PublicChannel>,
) -> (String, String, String) {
    let address = profile.map_or(login, |p| p.login.as_str());
    let name = profile
        .map(|p| p.name.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(address);
    let path = match section {
        "" => format!("/{address}"),
        "c" | "s" | "tip" => format!("/{section}/{address}"),
        _ => format!("/{address}/{section}"),
    };
    let (label, description) = match section {
        "c" => (
            "Chat stats",
            format!("See top chatters, commands and emotes in {name}’s chat."),
        ),
        "s" => (
            "Rewards",
            format!("Browse rewards you can redeem with {name}’s channel points."),
        ),
        "tip" => ("Tips", format!("Support {name} with a tip on Moomu.")),
        "leaderboard" => (
            "Points leaderboard",
            format!("See who has the most points in {name}’s channel."),
        ),
        "commands" => (
            "Chat commands",
            format!("Find the commands you can use in {name}’s chat."),
        ),
        "songs" => (
            "Song requests",
            format!("See the song queue for {name}’s stream."),
        ),
        "games" => (
            "Games",
            format!("Play channel games with {name}’s community."),
        ),
        "schedule" => (
            "Stream schedule",
            format!("See when {name} plans to go live."),
        ),
        _ => {
            let about = profile
                .map(|p| p.description.trim())
                .filter(|s| !s.is_empty());
            return (
                path,
                format!("{name} · Moomu"),
                about
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("Explore {name}’s stream and community on Moomu.")),
            );
        }
    };
    (path, format!("{label} · {name} · Moomu"), description)
}

fn escape(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod tests {
    use super::*;
    const INDEX: &str = include_str!("../../../../site/index.html");

    #[test]
    fn public_urls_and_previews_include_only_the_clean_address() {
        for (request, canonical) in [
            ("/", "/"),
            ("/marketplace/sell", "/marketplace/sell"),
            ("/c/", "/c"),
            ("/%40MaPle/commands/", "/@maple/commands"),
            ("/s/@a.b", "/s/@a.b"),
            ("/c/Some_User", "/c/some_user"),
            ("/tip/@maple", "/tip/@maple"),
            ("/Old-Slug/schedule", "/old-slug/schedule"),
        ] {
            let result = html(INDEX, "https://example.org", page(request, false), None);
            let url = format!("https://example.org{canonical}");
            assert!(
                result.contains(&format!(r#"rel="canonical" href="{url}""#)),
                "{request}"
            );
            assert!(result.contains(&format!(r#"property="og:url" content="{url}""#)));
            assert!(result.contains("https://example.org/assets/moomu-share.jpg"));
            assert!(!result.contains("noindex"));
            assert_eq!(result.matches("og:title").count(), 1);
            assert_eq!(
                result.split_once("<script>").unwrap().1,
                INDEX.split_once("<script>").unwrap().1
            );
        }
    }

    #[test]
    fn private_unknown_and_receipt_pages_never_include_a_handle() {
        for path in [
            "/app/commands",
            "/viewer",
            "/signin",
            "/device",
            "/@staff",
            "/@x..y",
            "/@creator/unknown",
            "/@a%22b",
            "//evil.org",
            "/tip/@creator",
        ] {
            let result = html(INDEX, ORIGIN, page(path, path.starts_with("/tip/")), None);
            assert!(result.contains("noindex"), "{path}");
            assert!(!result.contains("@creator"));
            assert!(result.contains(r#"rel="canonical" href="https://moomu.live/""#));
        }
    }

    #[test]
    fn published_profiles_use_the_current_handle_and_escape_untrusted_text() {
        let profile = PublicChannel {
            login: "@new".into(),
            name: "A & B </title><script>".into(),
            description: "Line one\n\"quoted\" <tag>".into(),
            key: "secret".into(),
            avatar: "secret".into(),
            banner: "secret".into(),
        };
        let result = html(INDEX, ORIGIN, page("/@old", false), Some(&profile));
        assert!(result.contains("https://moomu.live/@new"));
        assert!(result.contains("A &amp; B &lt;/title&gt;&lt;script&gt;"));
        assert!(result.contains("Line one &quot;quoted&quot; &lt;tag&gt;"));
        assert!(!result.contains("secret"));
        assert_eq!(
            result.matches("<script>").count(),
            INDEX.matches("<script>").count()
        );
    }
}
