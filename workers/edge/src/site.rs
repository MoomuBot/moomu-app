//! Moomu's public address. The Worker answers on its workers.dev address and
//! on the custom domain named by the Worker var `MOOMU_SITE` (moomu.live).
//! People's page visits on the old workers.dev address move to the custom
//! domain. Overlays, webhooks, apps and sign-in callbacks keep working on both,
//! so links already pasted into OBS, Twitch, Stripe or Moomu Control go on
//! working.

use worker::*;

/// The public address, such as `https://moomu.live`, or None while
/// `MOOMU_SITE` is empty (local runs and tests).
pub(crate) fn public(env: &Env) -> Option<String> {
    let v = env.var("MOOMU_SITE").ok()?.to_string();
    let v = v.trim().trim_end_matches('/');
    v.starts_with("https://").then(|| v.to_string())
}

/// Where a page visit on the old workers.dev address belongs, with the same
/// path and query. None on any other host, so the custom domain, local runs
/// and tests are never sent anywhere.
pub(crate) fn moved(req: &Request, env: &Env) -> Option<Url> {
    let site = public(env)?;
    let url = req.url().ok()?;
    let host = url.host_str()?;
    if !host.ends_with(".workers.dev") {
        return None;
    }
    let mut to = Url::parse(&site).ok()?;
    if to.host_str() == Some(host) {
        return None;
    }
    to.set_path(url.path());
    to.set_query(url.query());
    Some(to)
}

/// A page of the site, as opposed to a script, style, font or picture that a
/// page or overlay loads from the same host.
pub(crate) fn is_page(path: &str) -> bool {
    let last = path.rsplit('/').next().unwrap_or_default();
    !path.starts_with("/assets/") && !path.starts_with("/fonts/") && !last.contains('.')
}
