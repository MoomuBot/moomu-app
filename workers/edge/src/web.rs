//! The website's and dashboard's files, embedded at build time (see `build.rs`).

use worker::*;
mod preview;

/// Use the same release channel as installed clients. Only a numeric release
/// version travels to the website. The client builds URLs from fixed filenames.
pub(crate) async fn desktop_release(req: &Request, app: &str) -> Result<Response> {
    let key = format!(
        "{}/v1/desktop/{app}",
        req.url()?.origin().ascii_serialization()
    );
    let cache = Cache::default();
    if let Ok(Some(hit)) = cache.get(key.as_str(), false).await {
        return Ok(hit);
    }
    let url =
        format!("https://github.com/MoomuBot/moomu-{app}/releases/latest/download/latest.json");
    let mut remote = match Fetch::Url(Url::parse(&url)?).send().await {
        Ok(res) if res.status_code() == 200 => res,
        _ => return Response::error("Open GitHub to see the latest installers.", 503),
    };
    let manifest = remote.json::<serde_json::Value>().await.unwrap_or_default();
    let Some(version) = manifest["version"].as_str().filter(|v| {
        v.len() <= 32
            && v.split('.').count() == 3
            && v.split('.')
                .all(|part| !part.is_empty() && part.bytes().all(|n| n.is_ascii_digit()))
    }) else {
        return Response::error("No installer version available.", 503);
    };
    let response = || -> Result<Response> {
        let mut out = Response::from_json(&serde_json::json!({"version":version}))?;
        out.headers_mut()
            .set("Cache-Control", "public, max-age=120")?;
        Ok(out)
    };
    let _ = cache.put(key.as_str(), response()?).await;
    response()
}

macro_rules! web_file {
    ($path:literal) => {
        include_bytes!(concat!(env!("OUT_DIR"), "/web/", $path))
    };
}

fn page_chunk(path: &str) -> Option<&'static [u8]> {
    include!(concat!(env!("OUT_DIR"), "/web/chunks.rs"))
}

/// Hashes of the page's inline scripts, for its Content-Security-Policy.
const SCRIPT_HASHES: &str = include_str!(concat!(env!("OUT_DIR"), "/web/script-hashes.txt"));

/// Pictures of linked Kick, YouTube and TikTok accounts.
const PLATFORM_IMAGES: &str =
    "https://files.kick.com https://yt3.ggpht.com https://yt3.googleusercontent.com \
     https://*.tiktokcdn.com https://*.tiktokcdn-us.com";

/// Stripe Checkout and Connect have distinct document boundaries. Neither
/// script origin is available to other dashboard pages or marketplace code.
fn content_security_policy(path: &str) -> String {
    if path.starts_with("/tip/") {
        return format!(
            "default-src 'self'; script-src 'self' {SCRIPT_HASHES} https://js.stripe.com https://*.js.stripe.com; \
             style-src 'self' 'unsafe-inline'; \
             img-src 'self' data: https://static-cdn.jtvnw.net {PLATFORM_IMAGES} https://*.stripe.com https://*.link.com; font-src 'self'; \
             connect-src 'self' https://api.stripe.com https://merchant-ui-api.stripe.com https://*.stripe.com https://link.com https://*.link.com; \
             frame-src https://js.stripe.com https://hooks.stripe.com https://*.stripe.com https://link.com https://*.link.com; \
             object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        );
    }
    if path.trim_end_matches('/') == "/app/tips" {
        return format!(
            "default-src 'self'; script-src 'self' {SCRIPT_HASHES} https://connect-js.stripe.com https://js.stripe.com; \
             style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https://static-cdn.jtvnw.net {PLATFORM_IMAGES} https://*.stripe.com; \
             media-src 'self' blob:; font-src 'self'; connect-src 'self'; \
             frame-src 'self' https://connect-js.stripe.com https://js.stripe.com; \
             object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        );
    }
    format!(
        "default-src 'self'; script-src 'self' {SCRIPT_HASHES}; style-src 'self' 'unsafe-inline'; \
         img-src 'self' blob: data: https://static-cdn.jtvnw.net https://cdn.7tv.app https://cdn.betterttv.net https://cdn.frankerfacez.com {PLATFORM_IMAGES}; \
         media-src 'self' blob:; font-src 'self'; connect-src 'self'; \
         object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    )
}

/// A dashboard file for a path, with its content type. Unknown paths get
/// `index.html`, so the dashboard can route them itself. `versioned` is true
/// when the link carries `?v=`, which changes with every build, so the file
/// can be kept for a year.
pub async fn serve(env: &Env, path: &str, url: &Url) -> Result<Response> {
    let versioned = url.query_pairs().any(|(key, _)| key == "v");
    let asset_cache = if versioned {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=60"
    };
    let (body, kind, cache): (&[u8], &str, &str) = match path {
        path if path.starts_with("/assets/chunks/") => match page_chunk(path) {
            Some(bytes) => (
                bytes,
                "text/javascript; charset=utf-8",
                "public, max-age=31536000, immutable",
            ),
            None => return Response::error("Asset not found", 404),
        },
        "/assets/index.css" => (
            web_file!("assets/index.css"),
            "text/css; charset=utf-8",
            asset_cache,
        ),
        "/assets/broadcast.webp" => (
            web_file!("assets/broadcast.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/tour-overview.webp" => (
            web_file!("assets/tour-overview.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/tour-alerts.webp" => (
            web_file!("assets/tour-alerts.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/tour-commands.webp" => (
            web_file!("assets/tour-commands.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/tour-analytics.webp" => (
            web_file!("assets/tour-analytics.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/dusk.webp" => (web_file!("assets/dusk.webp"), "image/webp", asset_cache),
        "/assets/moomu-glass.webp" => (
            web_file!("assets/moomu-glass.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/moomu-share.jpg" => (
            web_file!("assets/moomu-share.jpg"),
            "image/jpeg",
            "public, max-age=86400",
        ),
        "/assets/chat.webp" => (web_file!("assets/chat.webp"), "image/webp", asset_cache),
        "/assets/control.webp" => (web_file!("assets/control.webp"), "image/webp", asset_cache),
        "/assets/chat-icon.webp" => (
            web_file!("assets/chat-icon.webp"),
            "image/webp",
            asset_cache,
        ),
        "/assets/control-icon.webp" => (
            web_file!("assets/control-icon.webp"),
            "image/webp",
            asset_cache,
        ),
        "/favicon.svg" => (
            web_file!("favicon.svg"),
            "image/svg+xml",
            "public, max-age=86400",
        ),
        "/favicon.ico" => (
            web_file!("favicon.ico"),
            "image/x-icon",
            "public, max-age=86400",
        ),
        "/apple-touch-icon.png" => (
            web_file!("apple-touch-icon.png"),
            "image/png",
            "public, max-age=86400",
        ),
        "/moomubot.png" => (
            web_file!("moomubot.png"),
            "image/png",
            "public, max-age=86400",
        ),
        "/mod-badge.png" => (
            web_file!("mod-badge.png"),
            "image/png",
            "public, max-age=86400",
        ),
        "/fonts/plus-jakarta-sans-latin-wght.woff2" => (
            web_file!("fonts/plus-jakarta-sans-latin-wght.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/plus-jakarta-sans-latin-ext-wght.woff2" => (
            web_file!("fonts/plus-jakarta-sans-latin-ext-wght.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/LICENSE-PlusJakartaSans.txt" => (
            web_file!("fonts/LICENSE-PlusJakartaSans.txt"),
            "text/plain; charset=utf-8",
            "public, max-age=86400",
        ),
        "/fonts/jetbrains-mono-wght.woff2" => (
            web_file!("fonts/jetbrains-mono-wght.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/LICENSE-JetBrainsMono.txt" => (
            web_file!("fonts/LICENSE-JetBrainsMono.txt"),
            "text/plain; charset=utf-8",
            "public, max-age=86400",
        ),
        "/fonts/inter-latin-wght.woff2" => (
            web_file!("fonts/inter-latin-wght.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/LICENSE-Inter.txt" => (
            web_file!("fonts/LICENSE-Inter.txt"),
            "text/plain; charset=utf-8",
            "public, max-age=86400",
        ),
        "/fonts/geist-mono-wght.woff2" => (
            web_file!("fonts/geist-mono-wght.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/LICENSE-Geist.txt" => (
            web_file!("fonts/LICENSE-Geist.txt"),
            "text/plain; charset=utf-8",
            "public, max-age=86400",
        ),
        "/fonts/stack-sans-text-400.woff2" => (
            web_file!("fonts/stack-sans-text-400.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/stack-sans-text-500.woff2" => (
            web_file!("fonts/stack-sans-text-500.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/stack-sans-headline-600.woff2" => (
            web_file!("fonts/stack-sans-headline-600.woff2"),
            "font/woff2",
            "public, max-age=31536000, immutable",
        ),
        "/fonts/LICENSE-StackSans.txt" => (
            web_file!("fonts/LICENSE-StackSans.txt"),
            "text/plain; charset=utf-8",
            "public, max-age=86400",
        ),
        _ => (
            web_file!("index.html"),
            "text/html; charset=utf-8",
            "no-cache",
        ),
    };
    let bytes = if kind.starts_with("text/html") {
        // Only the public path reaches the card. A tip receipt is private.
        let receipt = path.starts_with("/tip/") && url.query_pairs().any(|(k, _)| k == "tip");
        preview::render(
            env,
            path,
            receipt,
            std::str::from_utf8(body).expect("UTF-8 index"),
        )
        .await
        .into_bytes()
    } else {
        body.to_vec()
    };
    let mut res = Response::from_bytes(bytes)?;
    let h = res.headers_mut();
    h.set("Content-Type", kind)?;
    h.set("Cache-Control", cache)?;
    h.set("X-Content-Type-Options", "nosniff")?;
    if kind == "font/woff2" {
        // Overlay widgets run in sandboxed frames with no origin of their
        // own, and load Moomu's fonts from here.
        h.set("Access-Control-Allow-Origin", "*")?;
    }
    if kind.starts_with("text/html") {
        h.set("Content-Security-Policy", &content_security_policy(path))?;
        h.set("X-Frame-Options", "DENY")?;
        h.set("Referrer-Policy", "same-origin")?;
        h.set(
            "Permissions-Policy",
            if path.starts_with("/tip/") {
                "camera=(), microphone=(), geolocation=(), payment=(self \"https://js.stripe.com\")"
            } else {
                "camera=(), microphone=(), geolocation=()"
            },
        )?;
    }
    Ok(res)
}
