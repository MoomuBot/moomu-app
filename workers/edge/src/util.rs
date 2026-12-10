//! Small helpers shared by the Worker and its Durable Objects.

use worker::js_sys::{Function, Reflect, Uint8Array};
use worker::wasm_bindgen::JsCast;
use worker::*;

/// `N` bytes from the runtime's cryptographic random source
/// (`crypto.getRandomValues`).
pub fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let global = js_sys::global();
    let crypto = Reflect::get(&global, &"crypto".into())?;
    let get: Function = Reflect::get(&crypto, &"getRandomValues".into())?
        .dyn_into()
        .map_err(|_| Error::RustError("crypto.getRandomValues is missing".into()))?;
    let buf = Uint8Array::new_with_length(N as u32);
    get.call1(&crypto, &buf)?;
    let mut out = [0u8; N];
    buf.copy_to(&mut out);
    Ok(out)
}

/// `len` random bytes as lowercase hex (so `2 * len` characters).
pub fn random_hex(len: usize) -> Result<String> {
    let mut out = String::with_capacity(len * 2);
    let mut left = len;
    while left > 0 {
        let chunk = random_bytes::<32>()?;
        let n = left.min(32);
        out.push_str(&hex_encode(&chunk[..n]));
        left -= n;
    }
    Ok(out)
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A Worker secret by its Moomu name, such as `MOOMU_TOKEN_KEY`. Until the
/// secret is added under that name, the one set before the rename
/// (`SYLVA_TOKEN_KEY`) is used, so deploys never wait on the dashboard.
pub fn secret(env: &Env, name: &str) -> Result<Secret> {
    env.secret(name)
        .or_else(|e| match name.strip_prefix("MOOMU_") {
            Some(rest) => env.secret(&format!("SYLVA_{rest}")),
            None => Err(e),
        })
}

/// The keys that seal tokens and AI keys at rest. `current` seals: it is
/// `MOOMU_TOKEN_KEY`, or `SYLVA_TOKEN_KEY` until that is added. When both are
/// set and differ, the old one still opens what was sealed before the rename,
/// so a new `MOOMU_TOKEN_KEY` doesn't lock out saved keys and sign ins.
pub struct SealKeys {
    pub current: [u8; 32],
    old: Option<[u8; 32]>,
}

impl SealKeys {
    pub fn from_env(env: &Env) -> Result<SealKeys> {
        let current = moomu_core::auth::parse_key(&secret(env, "MOOMU_TOKEN_KEY")?.to_string())
            .ok_or_else(|| Error::RustError("MOOMU_TOKEN_KEY must be 64 hex characters".into()))?;
        let old = env
            .secret("SYLVA_TOKEN_KEY")
            .ok()
            .and_then(|s| moomu_core::auth::parse_key(&s.to_string()))
            .filter(|k| *k != current);
        Ok(SealKeys { current, old })
    }

    fn all(&self) -> Vec<[u8; 32]> {
        std::iter::once(self.current).chain(self.old).collect()
    }

    /// Open `sealed` with whichever key sealed it.
    pub fn open(&self, sealed: &str) -> Option<String> {
        self.open_marked(sealed).map(|(v, _)| v)
    }

    /// Open `sealed`, and say whether it was sealed with the old key, so the
    /// caller can seal it again with the current one.
    pub fn open_marked(&self, sealed: &str) -> Option<(String, bool)> {
        moomu_core::auth::open_any(&self.all(), sealed).map(|(v, i)| (v, i > 0))
    }

    /// Seal `value` with the current key.
    pub fn seal(&self, value: &str) -> Result<String> {
        Ok(moomu_core::auth::seal(
            &self.current,
            random_bytes()?,
            value,
        ))
    }
}

/// Waits while another request renews the token named `key` (up to ten
/// seconds). True when it had to wait, so the caller can use the token that
/// request just saved instead of renewing it again.
pub(crate) async fn wait_turn(
    busy: &std::cell::RefCell<std::collections::HashSet<String>>,
    key: &str,
) -> bool {
    let mut waited = false;
    for _ in 0..100 {
        if !busy.borrow().contains(key) {
            break;
        }
        waited = true;
        worker::Delay::from(std::time::Duration::from_millis(100)).await;
    }
    waited
}

/// Marks the token named `key` as being renewed until dropped.
pub(crate) struct Turn<'a> {
    busy: &'a std::cell::RefCell<std::collections::HashSet<String>>,
    key: String,
}

impl<'a> Turn<'a> {
    pub(crate) fn take(
        busy: &'a std::cell::RefCell<std::collections::HashSet<String>>,
        key: &str,
    ) -> Self {
        busy.borrow_mut().insert(key.to_string());
        Self {
            busy,
            key: key.to_string(),
        }
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.busy.borrow_mut().remove(&self.key);
    }
}
