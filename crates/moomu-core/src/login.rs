//! The pure parts of signing in to Moomu without a streaming platform:
//! email addresses, passwords, two-factor codes, recovery codes and passkeys.
//!
//! Nothing here touches the network or storage, so all of it is tested with
//! plain `cargo test`. The Worker (`workers/edge/src/login.rs`) supplies
//! randomness, time and the WebCrypto signature checks.

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha1::Sha1;
use sha2::{Digest, Sha256};

/* ------------------------------------------------------------ email */

/// The longest address Moomu accepts (RFC 5321's path limit).
pub const EMAIL_MAX: usize = 254;

/// Longest username, in characters.
pub const USERNAME_MAX: usize = 30;

/// A username as Moomu keys it: trimmed and lower-cased, or `None` when it
/// breaks the rules. 3 to 30 of a-z, 0-9, `_`, `.` and `-`, starting and
/// ending with a letter or digit. It never holds `@`, so a sign-in field can
/// take a username or an email address and tell them apart.
pub fn normalize_username(raw: &str) -> Option<String> {
    let name = raw.trim().to_lowercase();
    let len = name.chars().count();
    let edge_ok = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    let ok = (3..=USERNAME_MAX).contains(&len)
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        && edge_ok(name.chars().next())
        && edge_ok(name.chars().last())
        && !name.contains("..");
    ok.then_some(name)
}

/// An email address as Moomu keys it: trimmed and lower-cased, or `None`
/// when it cannot be an address. This is a sanity check, not RFC 5322: the
/// address is proved by the link sent to it.
pub fn normalize_email(raw: &str) -> Option<String> {
    let email = raw.trim().to_lowercase();
    if email.len() > EMAIL_MAX || email.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let (local, domain) = email.rsplit_once('@')?;
    let ok_local = !local.is_empty()
        && local.len() <= 64
        && !local.contains('@')
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && !local.contains(['<', '>', '"', '(', ')', ',', ';', ':', '\\', '[', ']']);
    let labels: Vec<&str> = domain.split('.').collect();
    let ok_domain = labels.len() >= 2
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_alphanumeric() || c == '-')
        })
        && labels
            .last()
            .is_some_and(|tld| tld.len() >= 2 && !tld.chars().all(|c| c.is_ascii_digit()));
    (ok_local && ok_domain).then_some(email)
}

/// An address shown back with most of it hidden, such as `j•••@moomu.live`.
pub fn mask_email(email: &str) -> String {
    match email.split_once('@') {
        Some((local, domain)) => {
            let first: String = local.chars().take(1).collect();
            format!("{first}•••@{domain}")
        }
        None => "•••".into(),
    }
}

/* --------------------------------------------------------- passwords */

/// The shortest password Moomu accepts.
pub const PASSWORD_MIN: usize = 10;
/// The longest, so hashing stays bounded.
pub const PASSWORD_MAX: usize = 200;

/// Why a new password is not accepted, in words for the person, or `None`.
/// `name` is the email address or username the password signs in with.
pub fn password_problem(password: &str, name: Option<&str>) -> Option<&'static str> {
    let chars = password.chars().count();
    if chars < PASSWORD_MIN {
        return Some("Use at least 10 characters.");
    }
    if password.len() > PASSWORD_MAX {
        return Some("Use at most 200 characters.");
    }
    let lower = password.to_lowercase();
    if let Some(name) = name {
        let local = name.split('@').next().unwrap_or_default();
        if lower == name || (!local.is_empty() && lower == local) {
            return Some("Use something other than your email address or username.");
        }
    }
    let distinct = {
        let mut c: Vec<char> = lower.chars().collect();
        c.sort_unstable();
        c.dedup();
        c.len()
    };
    if distinct < 4 {
        return Some("Use more than a few different characters.");
    }
    const COMMON: &[&str] = &[
        "password",
        "password1",
        "password123",
        "1234567890",
        "0123456789",
        "qwertyuiop",
        "iloveyou123",
        "letmein123",
        "moomu12345",
        "moomumoomu",
        "twitch1234",
        "streamer123",
        "1q2w3e4r5t",
        "qwerty1234",
        "asdfghjkl1",
        "abcdefghij",
        "passw0rd123",
    ];
    if COMMON.contains(&lower.as_str()) {
        return Some("That password is too common. Pick another.");
    }
    None
}

/// Argon2id with OWASP's first recommended setting (19 MiB, 2 passes,
/// 1 lane). The Worker runs on the paid plan, whose CPU limit allows it.
fn argon() -> Argon2<'static> {
    let params = Params::new(19_456, 2, 1, Some(32)).expect("valid Argon2 parameters");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

/// A PHC string such as `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`.
/// `salt` must be 16 fresh random bytes.
pub fn hash_password(password: &str, salt: &[u8; 16]) -> String {
    let salt = SaltString::encode_b64(salt).expect("16 bytes is a valid salt");
    argon()
        .hash_password(password.as_bytes(), &salt)
        .expect("Argon2 does not fail for bounded input")
        .to_string()
}

/// True when `password` matches `phc`. Reads the parameters from `phc`, so
/// hashes made with older settings still check.
pub fn verify_password(password: &str, phc: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(phc) else {
        return false;
    };
    // Parameters come from the stored hash; only Argon2id is accepted.
    if parsed.algorithm.as_str() != "argon2id" || password.len() > PASSWORD_MAX {
        return false;
    }
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

/// True when a stored hash was made with weaker settings than today's, so
/// it should be made again the next time the password is typed.
pub fn password_needs_rehash(phc: &str) -> bool {
    PasswordHash::new(phc)
        .ok()
        .and_then(|h| Params::try_from(&h).ok())
        .is_none_or(|p| p.m_cost() < 19_456 || p.t_cost() < 2)
}

/// The first five and the rest of the password's SHA-1, upper-case hex, for
/// the Have I Been Pwned range check (k-anonymity: only the five go out).
pub fn pwned_prefix(password: &str) -> (String, String) {
    let full = hex::encode_upper(Sha1::digest(password.as_bytes()));
    (full[..5].to_string(), full[5..].to_string())
}

/// True when the range answer lists `suffix` with a count above zero.
pub fn pwned_in_range(range_body: &str, suffix: &str) -> bool {
    range_body.lines().any(|line| {
        let (s, n) = line.trim().split_once(':').unwrap_or((line.trim(), "0"));
        s.eq_ignore_ascii_case(suffix) && n.trim().parse::<u64>().unwrap_or(0) > 0
    })
}

/* ----------------------------------------------------- one-time codes */

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// RFC 4648 base32 without padding, as authenticator apps expect.
pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let mut buffer: u32 = 0;
    let mut bits = 0;
    for &b in data {
        buffer = (buffer << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            out.push(B32[((buffer >> (bits - 5)) & 31) as usize] as char);
            bits -= 5;
        }
    }
    if bits > 0 {
        out.push(B32[((buffer << (5 - bits)) & 31) as usize] as char);
    }
    out
}

pub fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buffer: u32 = 0;
    let mut bits = 0;
    for c in text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '=' && *c != '-')
    {
        let v = B32
            .iter()
            .position(|&x| x as char == c.to_ascii_uppercase())? as u32;
        buffer = (buffer << 5) | v;
        bits += 5;
        if bits >= 8 {
            out.push((buffer >> (bits - 8)) as u8);
            bits -= 8;
        }
    }
    Some(out)
}

/// TOTP step length (RFC 6238), seconds.
pub const TOTP_STEP: i64 = 30;

/// The six-digit code for `secret` at step `step` (RFC 4226 / 6238, SHA-1).
pub fn totp_at(secret: &[u8], step: i64) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("HMAC takes any key length");
    mac.update(&(step as u64).to_be_bytes());
    let h = mac.finalize().into_bytes();
    let offset = (h[19] & 0x0f) as usize;
    let bin = ((h[offset] as u32 & 0x7f) << 24)
        | ((h[offset + 1] as u32) << 16)
        | ((h[offset + 2] as u32) << 8)
        | h[offset + 3] as u32;
    format!("{:06}", bin % 1_000_000)
}

/// The step a typed `code` matches, allowing one step of clock drift either
/// way, and only a step after `last_used` so a code cannot be used twice.
pub fn totp_check(secret: &[u8], code: &str, now_secs: i64, last_used: i64) -> Option<i64> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let now = now_secs.div_euclid(TOTP_STEP);
    [now - 1, now, now + 1]
        .into_iter()
        .filter(|s| *s > last_used)
        .find(|s| constant_eq(totp_at(secret, *s).as_bytes(), code.as_bytes()))
}

/// The address authenticator apps read from the QR code.
pub fn otpauth_uri(secret_b32: &str, label: &str) -> String {
    let enc = |s: &str| crate::auth::encode(s);
    format!(
        "otpauth://totp/{}?secret={secret_b32}&issuer=Moomu&algorithm=SHA1&digits=6&period=30",
        enc(&format!("Moomu:{label}"))
    )
}

/// How many recovery codes an account gets.
pub const RECOVERY_CODES: usize = 10;

/// A recovery code such as `k7m2q-9xhvd` from 7 random bytes (50 bits used).
pub fn recovery_code(bytes: [u8; 7]) -> String {
    let s = base32_encode(&bytes).to_lowercase();
    format!("{}-{}", &s[..5], &s[5..10])
}

/// A typed recovery code as stored: lower case, without spaces or dashes.
pub fn normalize_recovery(code: &str) -> String {
    code.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// A six-digit code for email sign in, from 4 random bytes.
pub fn email_code(bytes: [u8; 4]) -> String {
    format!("{:06}", u32::from_be_bytes(bytes) % 1_000_000)
}

/// Hash of a short code tied to one request, so equal codes for different
/// requests never share a hash.
pub fn code_hash(request_id: &str, code: &str) -> String {
    let digits: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    hex::encode(Sha256::digest(
        format!("{request_id}:{}", digits.to_lowercase()).as_bytes(),
    ))
}

/// Compare without stopping at the first difference.
pub fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/* ------------------------------------------------------------ base64url */

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Base64url without padding, as WebAuthn uses.
pub fn b64url_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = chunk.len();
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let v = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        for i in 0..=n {
            out.push(B64[((v >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

/// Reads base64url or standard base64, with or without padding.
pub fn b64url_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut buffer: u32 = 0;
    let mut bits = 0;
    for c in text.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        } as u32;
        buffer = (buffer << 6) | v;
        bits += 6;
        if bits >= 8 {
            out.push((buffer >> (bits - 8)) as u8);
            bits -= 8;
        }
    }
    Some(out)
}

/* --------------------------------------------------------------- CBOR */

/// The subset of CBOR that WebAuthn uses.
#[derive(Debug, Clone, PartialEq)]
pub enum Cbor {
    Int(i64),
    Bytes(Vec<u8>),
    Text(String),
    Array(Vec<Cbor>),
    Map(Vec<(Cbor, Cbor)>),
    Bool(bool),
    Null,
}

impl Cbor {
    pub fn get(&self, key: &Cbor) -> Option<&Cbor> {
        match self {
            Cbor::Map(m) => m.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn int(&self, key: i64) -> Option<&Cbor> {
        self.get(&Cbor::Int(key))
    }
    pub fn text(&self, key: &str) -> Option<&Cbor> {
        self.get(&Cbor::Text(key.into()))
    }
    pub fn as_bytes(&self) -> Option<&[u8]> {
        match self {
            Cbor::Bytes(b) => Some(b),
            _ => None,
        }
    }
    pub fn as_int(&self) -> Option<i64> {
        match self {
            Cbor::Int(i) => Some(*i),
            _ => None,
        }
    }
}

/// Decode one CBOR item from the front of `data`: the item and how many
/// bytes it used. Nesting and lengths are bounded so bad input cannot run
/// away.
pub fn cbor_decode(data: &[u8]) -> Option<(Cbor, usize)> {
    decode_at(data, 0, 0)
}

fn decode_at(data: &[u8], pos: usize, depth: u8) -> Option<(Cbor, usize)> {
    if depth > 8 {
        return None;
    }
    let first = *data.get(pos)?;
    let major = first >> 5;
    let info = first & 31;
    let (arg, mut at) = match info {
        0..=23 => (info as u64, pos + 1),
        24 => (*data.get(pos + 1)? as u64, pos + 2),
        25 => (
            u16::from_be_bytes(data.get(pos + 1..pos + 3)?.try_into().ok()?) as u64,
            pos + 3,
        ),
        26 => (
            u32::from_be_bytes(data.get(pos + 1..pos + 5)?.try_into().ok()?) as u64,
            pos + 5,
        ),
        27 => (
            u64::from_be_bytes(data.get(pos + 1..pos + 9)?.try_into().ok()?),
            pos + 9,
        ),
        _ => return None, // indefinite lengths are not used by WebAuthn
    };
    let len = |n: u64| -> Option<usize> { (n <= data.len() as u64).then_some(n as usize) };
    let value = match major {
        0 => Cbor::Int(i64::try_from(arg).ok()?),
        1 => Cbor::Int(-1 - i64::try_from(arg).ok()?),
        2 => {
            let n = len(arg)?;
            let v = data.get(at..at.checked_add(n)?)?.to_vec();
            at += n;
            Cbor::Bytes(v)
        }
        3 => {
            let n = len(arg)?;
            let v = std::str::from_utf8(data.get(at..at.checked_add(n)?)?)
                .ok()?
                .to_string();
            at += n;
            Cbor::Text(v)
        }
        4 => {
            let n = len(arg)?;
            let mut items = Vec::with_capacity(n.min(64));
            for _ in 0..n {
                let (item, next) = decode_at(data, at, depth + 1)?;
                items.push(item);
                at = next;
            }
            Cbor::Array(items)
        }
        5 => {
            let n = len(arg)?;
            let mut items = Vec::with_capacity(n.min(64));
            for _ in 0..n {
                let (k, next) = decode_at(data, at, depth + 1)?;
                let (v, next) = decode_at(data, next, depth + 1)?;
                items.push((k, v));
                at = next;
            }
            Cbor::Map(items)
        }
        7 => match info {
            20 => Cbor::Bool(false),
            21 => Cbor::Bool(true),
            22 | 23 => Cbor::Null,
            _ => return None,
        },
        _ => return None, // tags and floats are not used by WebAuthn
    };
    Some((value, at))
}

/* ------------------------------------------------------------ WebAuthn */

/// Signature algorithms Moomu accepts, in the order it asks for them:
/// ES256, EdDSA (Ed25519) and RS256 (COSE ids).
pub const PASSKEY_ALGS: [i64; 3] = [-7, -8, -257];

/// What an authenticator reports about itself on every use.
#[derive(Debug, Clone, PartialEq)]
pub struct AuthData {
    pub rp_id_hash: [u8; 32],
    pub flags: u8,
    pub sign_count: u32,
    /// The new credential's id and its COSE public key, at registration.
    pub credential: Option<(Vec<u8>, Cbor)>,
}

impl AuthData {
    /// User present: someone touched the authenticator.
    pub fn user_present(&self) -> bool {
        self.flags & 0x01 != 0
    }
    /// User verified: with a PIN, fingerprint or face.
    pub fn user_verified(&self) -> bool {
        self.flags & 0x04 != 0
    }
    /// Backup eligible: a synced passkey (iCloud Keychain, Google Password Manager…).
    pub fn backup_eligible(&self) -> bool {
        self.flags & 0x08 != 0
    }
}

pub fn parse_auth_data(data: &[u8]) -> Option<AuthData> {
    if data.len() < 37 {
        return None;
    }
    let rp_id_hash: [u8; 32] = data[..32].try_into().ok()?;
    let flags = data[32];
    let sign_count = u32::from_be_bytes(data[33..37].try_into().ok()?);
    let credential = if flags & 0x40 != 0 {
        // aaguid (16), id length (2), id, COSE key.
        let len = u16::from_be_bytes(data.get(53..55)?.try_into().ok()?) as usize;
        if len == 0 || len > 1023 {
            return None;
        }
        let id = data.get(55..55 + len)?.to_vec();
        let (key, _) = cbor_decode(data.get(55 + len..)?)?;
        Some((id, key))
    } else {
        None
    };
    Some(AuthData {
        rp_id_hash,
        flags,
        sign_count,
        credential,
    })
}

/// The authenticator data inside a registration's attestation object. Moomu
/// asks for no attestation, so the statement itself is not checked.
pub fn parse_attestation(att: &[u8]) -> Option<AuthData> {
    let (obj, _) = cbor_decode(att)?;
    parse_auth_data(obj.text("authData")?.as_bytes()?)
}

/// A COSE public key as a JWK WebCrypto can import, with its COSE algorithm.
pub fn cose_to_jwk(key: &Cbor) -> Option<(Value, i64)> {
    let kty = key.int(1)?.as_int()?;
    let alg = key.int(3)?.as_int()?;
    match (kty, alg) {
        // EC2, P-256, ES256.
        (2, -7) => {
            if key.int(-1)?.as_int()? != 1 {
                return None;
            }
            let x = key.int(-2)?.as_bytes()?;
            let y = key.int(-3)?.as_bytes()?;
            (x.len() == 32 && y.len() == 32).then(|| {
                (
                    json!({"kty": "EC", "crv": "P-256", "x": b64url_encode(x), "y": b64url_encode(y)}),
                    -7,
                )
            })
        }
        // OKP, Ed25519, EdDSA.
        (1, -8) => {
            if key.int(-1)?.as_int()? != 6 {
                return None;
            }
            let x = key.int(-2)?.as_bytes()?;
            (x.len() == 32).then(|| {
                (
                    json!({"kty": "OKP", "crv": "Ed25519", "x": b64url_encode(x)}),
                    -8,
                )
            })
        }
        // RSA, RS256.
        (3, -257) => {
            let n = key.int(-1)?.as_bytes()?;
            let e = key.int(-2)?.as_bytes()?;
            (n.len() >= 256 && n.len() <= 1024 && !e.is_empty() && e.len() <= 8).then(|| {
                (
                    json!({"kty": "RSA", "n": b64url_encode(n), "e": b64url_encode(e)}),
                    -257,
                )
            })
        }
        _ => None,
    }
}

/// What the browser signed alongside the authenticator data.
#[derive(Debug, Clone, PartialEq)]
pub struct ClientData {
    pub kind: String,
    pub challenge: String,
    pub origin: String,
    pub cross_origin: bool,
}

pub fn parse_client_data(json_bytes: &[u8]) -> Option<ClientData> {
    let v: Value = serde_json::from_slice(json_bytes).ok()?;
    Some(ClientData {
        kind: v["type"].as_str()?.to_string(),
        challenge: v["challenge"].as_str()?.to_string(),
        origin: v["origin"].as_str()?.to_string(),
        cross_origin: v["crossOrigin"].as_bool().unwrap_or(false),
    })
}

/// Why a passkey answer is refused, or `None` when the parts the server can
/// check without the key are right: the type, challenge, origin, relying
/// party and the user-present flag. The signature is checked separately.
pub fn passkey_problem(
    client: &ClientData,
    auth: &AuthData,
    kind: &str,
    challenge: &[u8],
    origin: &str,
    rp_id: &str,
) -> Option<&'static str> {
    if client.kind != kind {
        return Some("wrong type");
    }
    let sent = b64url_decode(&client.challenge).unwrap_or_default();
    if !constant_eq(&sent, challenge) {
        return Some("wrong challenge");
    }
    if client.origin != origin || client.cross_origin {
        return Some("wrong origin");
    }
    if auth.rp_id_hash != <[u8; 32]>::from(Sha256::digest(rp_id.as_bytes())) {
        return Some("wrong site");
    }
    if !auth.user_present() {
        return Some("no user presence");
    }
    None
}

/// The bytes an assertion signs: authenticator data then SHA-256 of the
/// client data JSON.
pub fn signed_bytes(auth_data: &[u8], client_data_json: &[u8]) -> Vec<u8> {
    let mut v = auth_data.to_vec();
    v.extend_from_slice(&Sha256::digest(client_data_json));
    v
}

/// An ECDSA signature from DER (what authenticators send) to the raw r‖s
/// form WebCrypto verifies, each half `size` bytes.
pub fn der_to_raw(der: &[u8], size: usize) -> Option<Vec<u8>> {
    fn int(data: &[u8], pos: usize, size: usize) -> Option<(Vec<u8>, usize)> {
        if *data.get(pos)? != 0x02 {
            return None;
        }
        let len = *data.get(pos + 1)? as usize;
        let mut v = data.get(pos + 2..pos + 2 + len)?;
        while v.len() > size && v[0] == 0 {
            v = &v[1..];
        }
        if v.len() > size {
            return None;
        }
        let mut out = vec![0u8; size - v.len()];
        out.extend_from_slice(v);
        Some((out, pos + 2 + len))
    }
    if *der.first()? != 0x30 {
        return None;
    }
    let total = *der.get(1)? as usize;
    if total + 2 != der.len() {
        return None;
    }
    let (r, next) = int(der, 2, size)?;
    let (s, end) = int(der, next, size)?;
    (end == der.len()).then(|| [r, s].concat())
}

/// A short name for a new passkey from the browser's user agent, such as
/// "Chrome on Mac", so the list in Settings tells them apart.
pub fn passkey_name(user_agent: &str, synced: bool) -> String {
    let ua = user_agent.to_lowercase();
    let browser = if ua.contains("edg/") {
        "Edge"
    } else if ua.contains("firefox/") {
        "Firefox"
    } else if ua.contains("chrome/") || ua.contains("crios/") {
        "Chrome"
    } else if ua.contains("safari/") {
        "Safari"
    } else {
        ""
    };
    let system = if ua.contains("iphone") || ua.contains("ipad") {
        "iPhone or iPad"
    } else if ua.contains("android") {
        "Android"
    } else if ua.contains("mac os") {
        "Mac"
    } else if ua.contains("windows") {
        "Windows"
    } else if ua.contains("linux") || ua.contains("cros") {
        "Linux"
    } else {
        ""
    };
    match (browser, system, synced) {
        ("", "", _) => "Passkey".into(),
        ("", s, _) => format!("Passkey on {s}"),
        (b, "", _) => format!("{b} passkey"),
        (b, s, _) => format!("{b} on {s}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames() {
        assert_eq!(normalize_username("  Haruxee "), Some("haruxee".into()));
        assert_eq!(
            normalize_username("dj.moo-moo_1"),
            Some("dj.moo-moo_1".into())
        );
        assert_eq!(normalize_username("ab"), None);
        assert_eq!(normalize_username(&"a".repeat(31)), None);
        assert_eq!(normalize_username(&"a".repeat(30)), Some("a".repeat(30)));
        assert_eq!(normalize_username("me@example.com"), None);
        assert_eq!(normalize_username(".moo"), None);
        assert_eq!(normalize_username("moo-"), None);
        assert_eq!(normalize_username("mo..o"), None);
        assert_eq!(normalize_username("mo o"), None);
        assert_eq!(normalize_username("m\u{f6}\u{f6}"), None);
        assert_eq!(
            password_problem("haruxee", Some("haruxee")),
            Some("Use at least 10 characters.")
        );
        assert_eq!(
            password_problem("moomoomoo1", Some("moomoomoo1")),
            Some("Use something other than your email address or username.")
        );
    }

    #[test]
    fn emails() {
        assert_eq!(
            normalize_email("  Josh@Moomu.Live "),
            Some("josh@moomu.live".into())
        );
        assert_eq!(
            normalize_email("a.b+c@sub.example.co"),
            Some("a.b+c@sub.example.co".into())
        );
        for bad in [
            "",
            "josh",
            "josh@",
            "@moomu.live",
            "a b@c.de",
            "a@b",
            "a@-b.com",
            "a..b@c.de",
            "a@b.1",
            "a@b..com",
            "<a>@b.com",
        ] {
            assert_eq!(normalize_email(bad), None, "{bad}");
        }
        assert_eq!(mask_email("josh@moomu.live"), "j•••@moomu.live");
    }

    #[test]
    fn passwords() {
        assert!(password_problem("short", None).is_some());
        assert!(password_problem("aaaaaaaaaaaa", None).is_some());
        assert!(password_problem("password123", None).is_some());
        assert!(password_problem("josh@moomu.live", Some("josh@moomu.live")).is_some());
        assert_eq!(
            password_problem("correct horse battery", Some("josh@moomu.live")),
            None
        );

        let phc = hash_password("correct horse battery", &[7u8; 16]);
        assert!(phc.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
        assert!(verify_password("correct horse battery", &phc));
        assert!(!verify_password("correct horse batterz", &phc));
        assert!(!verify_password("x", "not a hash"));
        assert!(!password_needs_rehash(&phc));
        // A cheaper hash made elsewhere still checks, and is flagged for an upgrade.
        let weak = Argon2::new(
            Algorithm::Argon2id,
            Version::V0x13,
            Params::new(4096, 1, 1, Some(32)).unwrap(),
        )
        .hash_password(b"pw-weak-one", &SaltString::encode_b64(&[1u8; 16]).unwrap())
        .unwrap()
        .to_string();
        assert!(verify_password("pw-weak-one", &weak));
        assert!(password_needs_rehash(&weak));
    }

    #[test]
    fn pwned() {
        // SHA-1 of "password" is 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8.
        let (prefix, suffix) = pwned_prefix("password");
        assert_eq!(prefix, "5BAA6");
        assert_eq!(suffix, "1E4C9B93F3F0682250B6CF8331B7EE68FD8");
        let body = "0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\n";
        assert!(pwned_in_range(body, &suffix));
        assert!(
            !pwned_in_range("1E4C9B93F3F0682250B6CF8331B7EE68FD8:0", &suffix),
            "padding entries count 0"
        );
        assert!(!pwned_in_range(body, "AAAA"));
    }

    #[test]
    fn base32_round_trip() {
        assert_eq!(base32_encode(b"foobar"), "MZXW6YTBOI");
        assert_eq!(base32_decode("MZXW6YTBOI").unwrap(), b"foobar");
        assert_eq!(base32_decode("mzxw 6ytb oi").unwrap(), b"foobar");
        assert_eq!(base32_decode("1"), None);
    }

    #[test]
    fn totp_rfc6238() {
        // RFC 6238 appendix B, SHA-1, last six digits.
        let secret = b"12345678901234567890";
        assert_eq!(totp_at(secret, 59 / 30), "287082");
        assert_eq!(totp_at(secret, 1111111109 / 30), "081804");
        assert_eq!(totp_at(secret, 1234567890 / 30), "005924");
        assert_eq!(totp_at(secret, 2000000000 / 30), "279037");

        let now = 1234567890;
        let step = now / 30;
        let code = totp_at(secret, step);
        assert_eq!(totp_check(secret, &code, now, 0), Some(step));
        assert_eq!(
            totp_check(secret, &format!("{} {}", &code[..3], &code[3..]), now, 0),
            Some(step)
        );
        assert_eq!(totp_check(secret, &code, now, step), None, "used once only");
        assert_eq!(
            totp_check(secret, &totp_at(secret, step - 1), now, 0),
            Some(step - 1),
            "drift"
        );
        assert_eq!(totp_check(secret, &totp_at(secret, step - 2), now, 0), None);
        assert_eq!(totp_check(secret, "12345", now, 0), None);
        assert!(otpauth_uri("ABC", "josh@moomu.live")
            .starts_with("otpauth://totp/Moomu%3Ajosh%40moomu.live?secret=ABC&issuer=Moomu"));
    }

    #[test]
    fn short_codes() {
        let c = recovery_code([1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(c.len(), 11);
        assert_eq!(normalize_recovery(&c.to_uppercase()), c.replace('-', ""));
        assert_eq!(email_code([0, 0, 0, 7]), "000007");
        assert_ne!(code_hash("a", "123456"), code_hash("b", "123456"));
        assert_eq!(code_hash("a", "123 456"), code_hash("a", "123456"));
    }

    #[test]
    fn base64url() {
        for n in 0..20 {
            let v: Vec<u8> = (0..n).map(|i| (i * 37 + 11) as u8).collect();
            assert_eq!(b64url_decode(&b64url_encode(&v)).unwrap(), v);
        }
        assert_eq!(b64url_encode(b"\xfb\xff"), "-_8");
        assert_eq!(b64url_decode("+/8=").unwrap(), b"\xfb\xff");
    }

    fn cose_es256() -> Vec<u8> {
        // {1: 2, 3: -7, -1: 1, -2: x(32), -3: y(32)}
        let mut v = vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20];
        v.extend([1u8; 32]);
        v.extend([0x22, 0x58, 0x20]);
        v.extend([2u8; 32]);
        v
    }

    #[test]
    fn auth_data_and_keys() {
        let rp = Sha256::digest(b"moomu.live");
        let mut data = rp.to_vec();
        data.push(0x45); // UP, UV, AT
        data.extend(9u32.to_be_bytes());
        data.extend([0u8; 16]);
        data.extend(3u16.to_be_bytes());
        data.extend([9, 8, 7]);
        data.extend(cose_es256());
        let a = parse_auth_data(&data).unwrap();
        assert!(a.user_present() && a.user_verified() && !a.backup_eligible());
        assert_eq!(a.sign_count, 9);
        let (id, key) = a.credential.clone().unwrap();
        assert_eq!(id, vec![9, 8, 7]);
        let (jwk, alg) = cose_to_jwk(&key).unwrap();
        assert_eq!(alg, -7);
        assert_eq!(jwk["crv"], "P-256");
        assert_eq!(
            b64url_decode(jwk["x"].as_str().unwrap()).unwrap(),
            vec![1u8; 32]
        );

        // An attestation object {"fmt": "none", "attStmt": {}, "authData": data}.
        let mut att = vec![0xa3, 0x63];
        att.extend(b"fmt");
        att.extend([0x64]);
        att.extend(b"none");
        att.extend([0x67]);
        att.extend(b"attStmt");
        att.extend([0xa0, 0x68]);
        att.extend(b"authData");
        att.extend([0x59]);
        att.extend((data.len() as u16).to_be_bytes());
        att.extend(&data);
        assert_eq!(parse_attestation(&att).unwrap(), a);

        let challenge = [5u8; 32];
        let client = parse_client_data(
            format!(
                r#"{{"type":"webauthn.create","challenge":"{}","origin":"https://moomu.live","crossOrigin":false}}"#,
                b64url_encode(&challenge)
            )
            .as_bytes(),
        )
        .unwrap();
        assert_eq!(
            passkey_problem(
                &client,
                &a,
                "webauthn.create",
                &challenge,
                "https://moomu.live",
                "moomu.live"
            ),
            None
        );
        assert!(passkey_problem(
            &client,
            &a,
            "webauthn.get",
            &challenge,
            "https://moomu.live",
            "moomu.live"
        )
        .is_some());
        assert!(passkey_problem(
            &client,
            &a,
            "webauthn.create",
            &[6u8; 32],
            "https://moomu.live",
            "moomu.live"
        )
        .is_some());
        assert!(passkey_problem(
            &client,
            &a,
            "webauthn.create",
            &challenge,
            "https://evil.example",
            "moomu.live"
        )
        .is_some());
        assert!(passkey_problem(
            &client,
            &a,
            "webauthn.create",
            &challenge,
            "https://moomu.live",
            "evil.example"
        )
        .is_some());

        // Truncated or hostile input never panics.
        for n in 0..data.len() {
            let _ = parse_auth_data(&data[..n]);
            let _ = cbor_decode(&data[..n]);
        }
        assert_eq!(
            cbor_decode(&[0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
            None
        );
    }

    #[test]
    fn der_signatures() {
        // r has a leading zero for its sign bit, s is short.
        let mut der = vec![0x30, 0x00, 0x02, 0x21, 0x00];
        der.extend([0x80u8; 32]);
        der.extend([0x02, 0x1f]);
        der.extend([0x11u8; 31]);
        der[1] = (der.len() - 2) as u8;
        let raw = der_to_raw(&der, 32).unwrap();
        assert_eq!(raw.len(), 64);
        assert_eq!(&raw[..32], &[0x80u8; 32]);
        assert_eq!(raw[32], 0);
        assert_eq!(&raw[33..], &[0x11u8; 31]);
        assert_eq!(der_to_raw(&der[..der.len() - 1], 32), None);
    }

    #[test]
    fn passkey_names() {
        let mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15";
        assert_eq!(passkey_name(mac, true), "Safari on Mac");
        let win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0";
        assert_eq!(passkey_name(win, false), "Edge on Windows");
        assert_eq!(passkey_name("", false), "Passkey");
    }
}
