//! Tips: viewers pay the streamer directly through the streamer's own Stripe
//! account (Stripe Connect, direct charges), so the money never passes
//! through Moomu. Moomu shows the tip page, checks each tip before it is
//! charged, and plays the alert once Stripe confirms the payment.
//!
//! This module is the part with no Cloudflare code: the streamer's tip
//! settings, currencies and rough conversion, the checks made before a
//! payment, the decision to hold a paid tip, Stripe webhook signatures and
//! form encoding for Stripe's API.
//!
//! 1. Stripe offers eligible cards, wallets and local bank payment methods.
//! 2. Card payments request 3D Secure, subject to the issuer's response.
//! 3. Checks before charging ([`precheck`]): Moomu-wide blocklist, attempts
//!    and declines per address, card country against the
//!    viewer's country.
//! 4. Holds after paying ([`hold_reason`]): big tips, first tips, card tips
//!    without 3D Secure and tips Stripe Radar finds risky wait for approval
//!    (or a delay) before the alert and text to speech.
//! 5. Creators can opt into refunds on actionable fraud warnings and
//!    preparing draft evidence in Stripe for review before submission.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::alerts::Invalid;

/// The Stripe API version Moomu is written against.
pub const STRIPE_VERSION: &str = "2025-03-31.basil";

/// The version sent with Stripe's v2 API (Accounts v2 for streamers' accounts).
pub const STRIPE_V2_VERSION: &str = "2026-11-18.endive";

/// Longest tip message, in characters.
pub const MESSAGE_MAX: usize = 255;
/// Longest tipper name, in characters.
pub const NAME_MAX: usize = 25;

/// Stripe presentment currency for one-off viewer payments.
pub struct Currency {
    pub code: &'static str,
    /// Decimal places the viewer can enter. Use `minor_factor` for Stripe amounts.
    pub decimals: u32,
    /// Approximate value in dollars for limits, holds and aggregate reporting.
    /// The amount charged always comes from the viewer's chosen amount and currency.
    pub usd: f64,
    /// Country hints only. Stripe determines which payment methods are eligible.
    pub countries: &'static [&'static str],
}

const fn entry(
    code: &'static str,
    decimals: u32,
    usd: f64,
    countries: &'static [&'static str],
) -> Currency {
    Currency {
        code,
        decimals,
        usd,
        countries,
    }
}

/// Current currencies common to our Stripe account countries, excluding retired
/// ANG and STD. Country defaults follow Unicode CLDR territory data and do not
/// confer creator eligibility. See https://docs.stripe.com/currencies.
pub const CURRENCIES: &[Currency] = &[
    // Keep the original reference values so existing creator limits remain valid.
    entry(
        "USD",
        2,
        1.0,
        &[
            "AS", "BQ", "EC", "FM", "GU", "IO", "MH", "MP", "PR", "PW", "SV", "TC", "TL", "UM",
            "US", "VG", "VI", "ZW",
        ],
    ),
    entry(
        "EUR",
        2,
        1.16,
        &[
            "AD", "AT", "AX", "BE", "BG", "BL", "CY", "DE", "EE", "ES", "FI", "FR", "GF", "GP",
            "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MC", "ME", "MF", "MQ", "MT", "NL", "PM",
            "PT", "RE", "SI", "SK", "SM", "TF", "VA", "XK", "YT",
        ],
    ),
    entry("GBP", 2, 1.33, &["GB", "GG", "GS", "IM", "JE"]),
    entry("CAD", 2, 0.72, &["CA"]),
    entry(
        "AUD",
        2,
        0.65,
        &["AU", "CC", "CX", "HM", "KI", "NF", "NR", "TV"],
    ),
    entry("NZD", 2, 0.57, &["CK", "NU", "NZ", "PN", "TK"]),
    entry("CHF", 2, 1.24, &["CH", "LI"]),
    entry("SEK", 2, 0.105, &["SE"]),
    entry("NOK", 2, 0.099, &["BV", "NO", "SJ"]),
    entry("DKK", 2, 0.155, &["DK", "FO", "GL"]),
    entry("PLN", 2, 0.27, &["PL"]),
    entry("CZK", 2, 0.047, &["CZ"]),
    entry("JPY", 0, 0.0066, &["JP"]),
    entry("SGD", 2, 0.77, &["SG"]),
    entry("HKD", 2, 0.128, &["HK"]),
    entry("MYR", 2, 0.24, &["MY"]),
    entry("THB", 2, 0.031, &["TH"]),
    entry("PHP", 2, 0.017, &["PH"]),
    entry("INR", 2, 0.0113, &["BT", "IN"]),
    entry("BRL", 2, 0.19, &["BR"]),
    entry("MXN", 2, 0.054, &["MX"]),
    entry("ZAR", 2, 0.057, &["ZA"]),
    entry("IDR", 0, 6e-05, &["ID"]),
    entry("KRW", 0, 0.00069, &["KR"]),
    entry("TWD", 2, 0.032, &["TW"]),
    entry("CNY", 2, 0.14, &["CN"]),
    entry("VND", 0, 3.8e-05, &["VN"]),
    entry("AED", 2, 0.272, &["AE"]),
    entry("SAR", 2, 0.266, &["SA"]),
    entry("QAR", 2, 0.274, &["QA"]),
    entry("ILS", 2, 0.3, &["IL", "PS"]),
    entry("TRY", 2, 0.024, &["TR"]),
    entry("HUF", 2, 0.003, &["HU"]),
    entry("RON", 2, 0.227, &["RO"]),
    entry("COP", 2, 0.00026, &["CO"]),
    entry("CLP", 0, 0.00106, &["CL"]),
    entry("PEN", 2, 0.296, &["PE"]),
    entry("NGN", 2, 0.00069, &["NG"]),
    entry("KES", 2, 0.0077, &["KE"]),
    entry("EGP", 2, 0.021, &["EG"]),
    entry("PKR", 2, 0.0036, &["PK"]),
    entry("BDT", 2, 0.0082, &["BD"]),
    entry("UAH", 2, 0.024, &["UA"]),
    entry("KZT", 2, 0.0019, &["KZ"]),
    entry("MAD", 2, 0.108, &["EH", "MA"]),
    // Additional currencies use local units per dollar from the dated snapshot
    // https://api.frankfurter.dev/v2/rates?date=2026-12-14&base=USD
    entry("AFN", 2, 1.0 / 66.99, &["AF"]),
    entry("ALL", 2, 1.0 / 83.02, &["AL"]),
    entry("AMD", 2, 1.0 / 359.57, &["AM"]),
    entry("AOA", 2, 1.0 / 919.09, &["AO"]),
    entry("ARS", 2, 1.0 / 1629.45, &["AR"]),
    entry("AWG", 2, 1.0 / 1.7927, &["AW"]),
    entry("AZN", 2, 1.0 / 1.7007, &["AZ"]),
    entry("BAM", 2, 1.0 / 1.8139, &["BA"]),
    entry("BBD", 2, 1.0 / 2.0, &["BB"]),
    entry("BIF", 0, 1.0 / 3017.46, &["BI"]),
    entry("BMD", 2, 1.0, &["BM"]),
    entry("BND", 2, 1.0 / 1.2969, &["BN"]),
    entry("BOB", 2, 1.0 / 11.9952, &["BO"]),
    entry("BSD", 2, 1.0 / 1.0106, &["BS"]),
    entry("BWP", 2, 1.0 / 14.0661, &["BW"]),
    entry("BYN", 2, 1.0 / 3.0285, &["BY"]),
    entry("BZD", 2, 1.0 / 2.0, &["BZ"]),
    entry("CDF", 2, 1.0 / 2287.57, &["CD"]),
    entry("CRC", 2, 1.0 / 443.25, &["CR"]),
    entry("CVE", 2, 1.0 / 102.26, &["CV"]),
    entry("DJF", 0, 1.0 / 177.71, &["DJ"]),
    entry("DOP", 2, 1.0 / 62.44, &["DO"]),
    entry("DZD", 2, 1.0 / 138.96, &["DZ"]),
    entry("ETB", 2, 1.0 / 161.68, &["ET"]),
    entry("FJD", 2, 1.0 / 2.3199, &["FJ"]),
    entry("FKP", 2, 1.0 / 0.77384, &["FK"]),
    entry("GEL", 2, 1.0 / 2.589, &["GE"]),
    entry("GIP", 2, 1.0 / 0.78546, &["GI"]),
    entry("GMD", 2, 1.0 / 73.723, &["GM"]),
    entry("GNF", 0, 1.0 / 8895.0, &["GN"]),
    entry("GTQ", 2, 1.0 / 7.6694, &["GT"]),
    entry("GYD", 2, 1.0 / 211.15, &["GY"]),
    entry("HNL", 2, 1.0 / 26.924, &["HN"]),
    entry("HTG", 2, 1.0 / 131.26, &["HT"]),
    entry("ISK", 0, 1.0 / 126.91, &["IS"]),
    entry("JMD", 2, 1.0 / 158.52, &["JM"]),
    entry("KGS", 2, 1.0 / 87.51, &["KG"]),
    entry("KHR", 2, 1.0 / 4079.25, &["KH"]),
    entry("KMF", 0, 1.0 / 457.26, &["KM"]),
    entry("KYD", 2, 1.0 / 0.83718, &["KY"]),
    entry("LAK", 2, 1.0 / 22470.0, &["LA"]),
    entry("LBP", 2, 1.0 / 89694.0, &["LB"]),
    entry("LKR", 2, 1.0 / 332.82, &["LK"]),
    entry("LRD", 2, 1.0 / 162.03, &["LR"]),
    entry("LSL", 2, 1.0 / 17.5499, &["LS"]),
    entry("MDL", 2, 1.0 / 18.5734, &["MD"]),
    entry("MGA", 0, 1.0 / 4625.27, &["MG"]),
    entry("MKD", 2, 1.0 / 57.155, &["MK"]),
    entry("MMK", 2, 1.0 / 2099.16, &["MM"]),
    entry("MNT", 2, 1.0 / 3616.69, &["MN"]),
    entry("MOP", 2, 1.0 / 8.0721, &["MO"]),
    entry("MUR", 2, 1.0 / 46.91, &["MU"]),
    entry("MVR", 2, 1.0 / 15.4146, &["MV"]),
    entry("MWK", 2, 1.0 / 1734.73, &["MW"]),
    entry("MZN", 2, 1.0 / 63.79, &["MZ"]),
    entry("NAD", 2, 1.0 / 17.5379, &["NA"]),
    entry("NIO", 2, 1.0 / 36.624, &["NI"]),
    entry("NPR", 2, 1.0 / 147.82, &["NP"]),
    entry("PAB", 2, 1.0 / 1.0019, &["PA"]),
    entry("PGK", 2, 1.0 / 4.5418, &["PG"]),
    entry("PYG", 0, 1.0 / 6335.0, &["PY"]),
    entry("RSD", 2, 1.0 / 109.09, &["RS"]),
    entry("RUB", 2, 1.0 / 82.85, &["RU"]),
    entry("RWF", 0, 1.0 / 1476.56, &["RW"]),
    entry("SBD", 2, 1.0 / 8.1642, &["SB"]),
    entry("SCR", 2, 1.0 / 14.5392, &["SC"]),
    entry("SHP", 2, 1.0 / 0.77384, &["SH"]),
    entry("SLE", 2, 1.0 / 23.358, &["SL"]),
    entry("SOS", 2, 1.0 / 571.68, &["SO"]),
    entry("SRD", 2, 1.0 / 37.531, &["SR"]),
    entry("SZL", 2, 1.0 / 17.5467, &["SZ"]),
    entry("TJS", 2, 1.0 / 9.2839, &["TJ"]),
    entry("TOP", 2, 1.0 / 2.4543, &["TO"]),
    entry("TTD", 2, 1.0 / 6.7486, &["TT"]),
    entry("TZS", 2, 1.0 / 2681.75, &["TZ"]),
    entry("UGX", 0, 1.0 / 4328.88, &["UG"]),
    entry("UYU", 2, 1.0 / 41.536, &["UY"]),
    entry("UZS", 2, 1.0 / 12141.0, &["UZ"]),
    entry("VUV", 0, 1.0 / 122.0, &["VU"]),
    entry("WST", 2, 1.0 / 2.8397, &["WS"]),
    entry(
        "XAF",
        0,
        1.0 / 608.34,
        &["CF", "CG", "CM", "GA", "GQ", "TD"],
    ),
    entry(
        "XCD",
        2,
        1.0 / 2.7295,
        &["AG", "AI", "DM", "GD", "KN", "LC", "MS", "VC"],
    ),
    entry("XCG", 2, 1.0 / 1.8042, &["CW", "SX"]),
    entry(
        "XOF",
        0,
        1.0 / 608.34,
        &["BF", "BJ", "CI", "GW", "ML", "NE", "SN", "TG"],
    ),
    entry("XPF", 0, 1.0 / 111.02, &["NC", "PF", "WF"]),
    entry("YER", 2, 1.0 / 236.63, &["YE"]),
    entry("ZMW", 2, 1.0 / 21.663, &["ZM"]),
];

pub fn currency(code: &str) -> Option<&'static Currency> {
    CURRENCIES
        .iter()
        .find(|c| c.code.eq_ignore_ascii_case(code))
}

/// Stripe encodes ISK and UGX in hundredths even though both require whole
/// amounts. Indonesian local methods likewise require prices ending in .00.
pub fn minor_factor(c: &Currency) -> i64 {
    match c.code {
        "ISK" | "UGX" | "IDR" => 100,
        _ => 10_i64.pow(c.decimals),
    }
}

/// Use Stripe's conservative non-card limits for a mixed payment element.
/// A network or payment method can impose lower limits at checkout.
pub fn stripe_max(c: &Currency) -> f64 {
    let cap = match c.code {
        "IDR" => 999_999_999_999,
        "COP" => 9_999_999_999,
        "INR" => 999_999_999,
        _ => 99_999_999,
    };
    if c.decimals == 0 {
        (cap / minor_factor(c)) as f64
    } else {
        from_minor(cap, c)
    }
}

/// Suggest the viewer's local currency. The creator's currency is the fallback.
pub fn currency_for_country(country: &str) -> Option<&'static str> {
    if country.len() != 2 {
        return None;
    }
    let code = country.to_ascii_uppercase();
    CURRENCIES
        .iter()
        .find(|c| c.countries.contains(&code.as_str()))
        .map(|c| c.code)
}

/// Creator countries with generally available Stripe account signup. Preview
/// markets, partner networks and cross-border payout-only countries do not
/// guarantee live direct charges. See https://stripe.com/global.
pub const STRIPE_COUNTRIES: &[&str] = &[
    "AE", "AT", "AU", "BE", "BG", "BR", "CA", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR",
    "GB", "GI", "GR", "HK", "HR", "HU", "IE", "IT", "JP", "LI", "LT", "LU", "LV", "MT", "MX", "MY",
    "NL", "NO", "NZ", "PL", "PT", "RO", "SE", "SG", "SI", "SK", "TH", "US",
];

/// Convert between currencies with the rough rates above.
pub fn convert(amount: f64, from: &str, to: &str) -> f64 {
    if from.eq_ignore_ascii_case(to) {
        return amount;
    }
    match (currency(from), currency(to)) {
        (Some(f), Some(t)) => amount * f.usd / t.usd,
        _ => amount,
    }
}

/// Convert exactly to Stripe's integer amount. Do not round a viewer's price
/// to a different amount, even when the currency's API scale differs.
pub fn to_minor(amount: f64, cur: &Currency) -> Option<i64> {
    if !amount.is_finite() || amount <= 0.0 || amount > stripe_max(cur) {
        return None;
    }
    if cur.decimals == 0 && amount.fract() != 0.0 {
        return None;
    }
    let scaled = amount * minor_factor(cur) as f64;
    let minor = scaled.round();
    // Allow only floating-point representation noise (e.g. 0.1 + 0.2).
    if minor < 1.0 || (minor - scaled).abs() > 4.0 * f64::EPSILON * minor {
        return None;
    }
    Some(minor as i64)
}

pub fn from_minor(minor: i64, cur: &Currency) -> f64 {
    minor as f64 / minor_factor(cur) as f64
}

/// A friendly round number near `amount`, for suggested amounts and limits
/// shown in another currency. `up` rounds up (for minimums).
pub fn nice(amount: f64, cur: &Currency, up: bool) -> f64 {
    if amount <= 0.0 {
        return 0.0;
    }
    let step = if amount < 10.0 {
        if cur.decimals == 0 {
            1.0
        } else {
            0.5
        }
    } else {
        let mag = 10f64.powi(amount.log10().floor() as i32);
        let s = mag / 2.0;
        if cur.decimals == 0 {
            s.max(1.0)
        } else {
            s
        }
    };
    let n = if up {
        (amount / step - 1e-9).ceil()
    } else {
        (amount / step + 1e-9).floor().max(1.0)
    };
    n * step
}

/// What happens to a card tip from a country other than the viewer's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Mismatch {
    Allow,
    Hold,
    #[default]
    Block,
}

/// What a held tip waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum HoldMode {
    /// Nothing is held: every paid tip alerts at once (risky tips still wait).
    Off,
    /// Held tips alert on their own after `delay_seconds`.
    Delay,
    /// Held tips wait until someone approves them in Moomu or Moomu Control.
    #[default]
    Approve,
}

/// The streamer's tip settings. Amounts are in `currency`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TipSettings {
    /// Whether the tip page takes tips.
    pub enabled: bool,
    /// The streamer's currency: limits are set in it and Stats count in it.
    pub currency: String,
    pub min: f64,
    pub max: f64,
    /// The buttons the tip page shows.
    pub suggested: Vec<f64>,
    pub hold: HoldMode,
    /// Tips at or above this wait (0 means no amount holds).
    pub hold_over: f64,
    /// First tips from someone wait.
    pub hold_first: bool,
    /// Card tips the card's bank did not authenticate with 3D Secure wait.
    pub hold_unverified: bool,
    pub delay_seconds: u32,
    pub mismatch: Mismatch,
    /// Refund a tip as soon as Stripe gets an early fraud warning for it.
    pub refund_on_warning: bool,
    /// Stage a draft in Stripe for the creator to review on a new dispute.
    pub auto_evidence: bool,
    /// Read tip messages aloud on the overlay.
    pub tts: bool,
    /// Tips below this are not read aloud.
    pub tts_min: f64,
    /// Channel speech guard, also used when preparing the public tip alert.
    pub tts_guard: bool,
    /// What is read: `{name}`, `{amount}` and `{message}` are filled in.
    pub tts_template: String,
    /// The wait after the alert sound before the message is read.
    pub tts_delay_ms: u32,
    /// How loud the message is read, 0 to 100.
    pub tts_volume: u8,
    /// Messages are cut to this many characters.
    pub tts_max_chars: u32,
    /// Words never read aloud.
    pub tts_words: Vec<String>,
    /// What happens to a message with one of `tts_words`.
    pub tts_word_mode: WordMode,
    /// Shown on the tip page above the form.
    pub note: String,
    /// Optional address the creator publishes for payment questions.
    #[serde(default)]
    pub support_email: String,
    /// The tip page's picture: an uploaded image id, or empty for the
    /// Twitch profile picture.
    pub avatar: String,
    /// The tip page's banner: an uploaded image id, empty for the Twitch
    /// offline image, or `none`.
    pub banner: String,
    /// The page background image (an uploaded image id), or empty.
    pub background: String,
    /// The page background colour as `#rrggbb`, or empty for the default.
    pub bg_color: String,
    /// Repeat the background image as tiles instead of filling the page.
    pub bg_tile: bool,
    /// The width and height of one tile, in pixels.
    pub tile_size: u32,
}

pub const TTS_TEMPLATE: &str = "{name} tipped {amount}. {message}";
pub const TTS_DELAY_MAX: u32 = 10_000;
pub const TTS_CHARS_MIN: u32 = 20;
pub const TTS_CHARS_MAX: u32 = 500;

/// What happens to a tip message with a filtered word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum WordMode {
    /// Read the message without the word.
    #[default]
    Remove,
    /// Do not read the message at all.
    Skip,
}

pub const TILE_MIN: u32 = 16;
pub const TILE_MAX: u32 = 1024;

fn image_id(id: &str) -> bool {
    crate::media::valid_id(id)
        && !id.ends_with(".mp3")
        && !id.ends_with(".ogg")
        && !id.ends_with(".wav")
}

impl TipSettings {
    /// The uploaded images the page uses.
    pub fn images(&self) -> Vec<&str> {
        [&self.avatar, &self.banner, &self.background]
            .into_iter()
            .map(String::as_str)
            .filter(|x| image_id(x))
            .collect()
    }
}

impl Default for TipSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            currency: "USD".into(),
            min: 1.0,
            max: 500.0,
            suggested: vec![3.0, 5.0, 10.0, 25.0],
            hold: HoldMode::Approve,
            hold_over: 50.0,
            hold_first: true,
            hold_unverified: true,
            delay_seconds: 60,
            mismatch: Mismatch::Block,
            refund_on_warning: false,
            auto_evidence: false,
            tts: true,
            tts_min: 3.0,
            tts_guard: true,
            tts_template: TTS_TEMPLATE.into(),
            tts_delay_ms: 0,
            tts_volume: 80,
            tts_max_chars: 200,
            tts_words: Vec::new(),
            tts_word_mode: WordMode::Remove,
            note: String::new(),
            support_email: String::new(),
            avatar: String::new(),
            banner: String::new(),
            background: String::new(),
            bg_color: String::new(),
            bg_tile: true,
            tile_size: 160,
        }
    }
}

impl TipSettings {
    /// Applies to both the public alert and speech. The payment record is unchanged.
    pub fn unsafe_tip_text(&self, text: &str) -> bool {
        crate::blocklist::speech_blocked(text, self.tts_guard)
    }

    /// What is read aloud for a tip, or None when there is nothing to read.
    pub fn speech(&self, name: &str, amount: &str, message: &str) -> Option<String> {
        let blocked = |w: &str| {
            let f = fold(w);
            !f.is_empty() && self.tts_words.iter().any(|b| f.contains(b.as_str()))
        };
        let name = if self.unsafe_tip_text(name) || name.split_whitespace().any(blocked) {
            "Someone"
        } else {
            name
        };
        let mut words: Vec<&str> = message
            .split_whitespace()
            .filter(|w| {
                let l = w.to_ascii_lowercase();
                !(l.starts_with("http://") || l.starts_with("https://") || l.starts_with("www."))
            })
            .collect();
        // The always-on block list drops the whole message, whatever the
        // channel's own word mode: a slur split over words has no one word
        // to remove.
        if self.unsafe_tip_text(message) {
            words.clear();
        } else if words.iter().any(|w| blocked(w)) {
            match self.tts_word_mode {
                WordMode::Remove => words.retain(|w| !blocked(w)),
                WordMode::Skip => words.clear(),
            }
        }
        let max = self.tts_max_chars.clamp(TTS_CHARS_MIN, TTS_CHARS_MAX) as usize;
        let mut msg = String::new();
        for w in words {
            let len = msg.chars().count() + usize::from(!msg.is_empty()) + w.chars().count();
            if len > max {
                if msg.is_empty() {
                    msg = w.chars().take(max).collect();
                }
                break;
            }
            if !msg.is_empty() {
                msg.push(' ');
            }
            msg.push_str(w);
        }
        // Screen the cleaned message even if a template joins it to other text.
        if msg != message && self.unsafe_tip_text(&msg) {
            msg.clear();
        }
        let template = if self.tts_template.trim().is_empty() {
            TTS_TEMPLATE
        } else {
            &self.tts_template
        };
        // Only expand placeholders in the creator's template. A viewer's
        // name must never be able to insert the message a second time.
        let mut out = String::new();
        let mut rest = template;
        while let Some((head, tail)) = rest.split_once('{') {
            out.push_str(head);
            if let Some(t) = tail.strip_prefix("name}") {
                out.push_str(name);
                rest = t;
            } else if let Some(t) = tail.strip_prefix("amount}") {
                out.push_str(amount);
                rest = t;
            } else if let Some(t) = tail.strip_prefix("message}") {
                out.push_str(&msg);
                rest = t;
            } else {
                out.push('{');
                rest = tail;
            }
        }
        out.push_str(rest);
        let out = out.split_whitespace().collect::<Vec<_>>().join(" ");
        // Filtering, truncation and substitution can create new phrases.
        if self.unsafe_tip_text(&out) {
            return None;
        }
        out.chars().any(char::is_alphanumeric).then_some(out)
    }
}

impl TipSettings {
    /// Check settings from the dashboard, tidying what can be tidied.
    pub fn validate(mut self) -> Result<Self, Invalid> {
        let bad = |m: &str| Err(Invalid(m.into()));
        let Some(cur) = currency(&self.currency) else {
            return bad("Pick one of the listed currencies.");
        };
        self.currency = cur.code.into();
        // The smallest tip must be worth about a dollar, above Stripe's own minimums.
        let floor = nice(convert(1.0, "USD", cur.code), cur, true);
        let top = convert(10_000.0, "USD", cur.code);
        let finite = [self.min, self.max, self.hold_over, self.tts_min];
        if finite.iter().any(|x| !x.is_finite() || *x < 0.0) {
            return bad("Amounts must be numbers of 0 or more.");
        }
        if self.min < floor {
            return Err(Invalid(format!(
                "The smallest tip must be at least {floor} {}.",
                cur.code
            )));
        }
        if self.max < self.min {
            return bad("The largest tip must be at least the smallest.");
        }
        if self.max > top {
            return Err(Invalid(format!(
                "The largest tip can be up to {} {}.",
                top.floor(),
                cur.code
            )));
        }
        self.suggested.retain(|x| x.is_finite() && *x > 0.0);
        self.suggested.truncate(6);
        if self
            .suggested
            .iter()
            .any(|x| *x < self.min || *x > self.max)
        {
            return bad("Suggested amounts must be between the smallest and largest tip.");
        }
        if self.delay_seconds > 3600 {
            return bad("The delay can be up to an hour.");
        }
        self.tts_template = self
            .tts_template
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if self.tts_template.is_empty() {
            self.tts_template = TTS_TEMPLATE.into();
        }
        if self.tts_template.chars().count() > 200 {
            return bad("What's read can be up to 200 characters.");
        }
        if self.tts_delay_ms > TTS_DELAY_MAX {
            return bad("The wait before reading can be up to 10 seconds.");
        }
        self.tts_volume = self.tts_volume.min(100);
        self.tts_max_chars = self.tts_max_chars.clamp(TTS_CHARS_MIN, TTS_CHARS_MAX);
        let mut words: Vec<String> = self
            .tts_words
            .iter()
            .map(|w| fold(w))
            .filter(|w| !w.is_empty())
            .collect();
        words.sort();
        words.dedup();
        if words.len() > 200 || words.iter().any(|w| w.chars().count() > 40) {
            return bad("Filter up to 200 words of up to 40 letters each.");
        }
        self.tts_words = words;
        self.support_email = self.support_email.trim().into();
        if !self.support_email.is_empty()
            && (normalize_email(&self.support_email).is_none()
                || self
                    .support_email
                    .contains(['?', '#', '%', ',', ';', '<', '>']))
        {
            return bad("Enter a valid public support email or leave it blank.");
        }
        if to_minor(self.min, cur).is_none()
            || to_minor(self.max, cur).is_none()
            || self.suggested.iter().any(|&n| to_minor(n, cur).is_none())
        {
            return bad("Check the decimal places on the minimum, maximum and suggested tips.");
        }
        self.note = self.note.trim().chars().take(300).collect();
        if !(self.avatar.is_empty() || image_id(&self.avatar))
            || !(self.banner.is_empty() || self.banner == "none" || image_id(&self.banner))
            || !(self.background.is_empty() || image_id(&self.background))
        {
            return bad("Pick an image from your files.");
        }
        self.bg_color = self.bg_color.trim().to_ascii_lowercase();
        if !self.bg_color.is_empty()
            && !(self.bg_color.len() == 7
                && self.bg_color.starts_with('#')
                && self.bg_color[1..].bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return bad("The background colour must look like #1a1a1a.");
        }
        self.tile_size = self.tile_size.clamp(TILE_MIN, TILE_MAX);
        Ok(self)
    }
}

/// Everything known about a tip before it is charged.
#[derive(Debug, Clone, Default)]
pub struct Attempt {
    /// In the streamer's currency.
    pub base: f64,
    /// The viewer's country from their IP address.
    pub ip_country: Option<String>,
    /// The card's country, for card and wallet payments.
    pub card_country: Option<String>,
    /// Whether this is a card (or a wallet that pays with a card).
    pub card: bool,
    /// On the Moomu-wide or the channel's own blocklist.
    pub blocked: bool,
    /// Tip attempts from this address or email in the last 10 minutes.
    pub recent_attempts: u32,
    /// Declined or failed payments from this address or email in the last hour.
    pub recent_failures: u32,
}

/// Why a tip is refused before it is charged, in words for the viewer.
pub fn precheck(s: &TipSettings, a: &Attempt) -> Result<(), String> {
    if a.blocked {
        return Err("Tips from you can't be accepted here.".into());
    }
    if a.recent_failures >= 3 {
        return Err("Too many payments were declined. Try again in an hour.".into());
    }
    if a.recent_attempts >= 6 {
        return Err("Too many tips at once. Try again in a few minutes.".into());
    }
    let eps = 0.005;
    if a.base + eps < s.min * 0.999 {
        return Err(format!("The smallest tip is {} {}.", s.min, s.currency));
    }
    if a.base > s.max * 1.001 + eps {
        return Err(format!("The largest tip is {} {}.", s.max, s.currency));
    }
    if a.card && s.mismatch == Mismatch::Block && mismatched(a) {
        return Err(
            "This card is from another country than where you are. Use a card from your country or another payment method."
                .into(),
        );
    }
    Ok(())
}

fn mismatched(a: &Attempt) -> bool {
    match (&a.ip_country, &a.card_country) {
        (Some(ip), Some(card)) => {
            !ip.is_empty() && !card.is_empty() && !ip.eq_ignore_ascii_case(card)
        }
        _ => false,
    }
}

/// Everything known about a tip once Stripe says it is paid.
#[derive(Debug, Clone, Default)]
pub struct Paid {
    pub base: f64,
    pub card: bool,
    /// The card's bank authenticated it (3D Secure), or a wallet with its
    /// own authentication paid it.
    pub verified: bool,
    /// Stripe Radar's risk level: normal, elevated or highest.
    pub risk: String,
    pub known: bool,
    pub ip_country: Option<String>,
    pub card_country: Option<String>,
}

/// Why a paid tip waits before its alert, or `None` to show it now.
/// Risky tips always wait for approval, whatever the hold setting.
pub fn hold_reason(s: &TipSettings, p: &Paid) -> Option<(&'static str, bool)> {
    // (reason, needs approval even in delay mode)
    if p.risk == "elevated" || p.risk == "highest" {
        return Some(("Stripe Radar marked it risky", true));
    }
    if s.hold == HoldMode::Off {
        return None;
    }
    if p.card && s.mismatch == Mismatch::Hold {
        let a = Attempt {
            ip_country: p.ip_country.clone(),
            card_country: p.card_country.clone(),
            ..Attempt::default()
        };
        if mismatched(&a) {
            return Some(("The card is from another country", false));
        }
    }
    if p.card && !p.verified && s.hold_unverified {
        return Some(("The card's bank did not verify it", false));
    }
    if s.hold_over > 0.0 && p.base + 0.005 >= s.hold_over * 0.999 {
        return Some(("Big tip", false));
    }
    if !p.known && s.hold_first {
        return Some(("First tip from this person", false));
    }
    None
}

/// Check a tipper's name: trimmed, no control characters.
pub fn clean_name(name: &str) -> Result<String, String> {
    let n: String = name.trim().chars().filter(|c| !c.is_control()).collect();
    let n = n.trim().to_string();
    if n.is_empty() {
        return Err("Add a name to show with your tip.".into());
    }
    if n.chars().count() > NAME_MAX {
        return Err(format!("Names can be up to {NAME_MAX} characters."));
    }
    Ok(n)
}

pub fn clean_message(message: &str) -> Result<String, String> {
    let m: String = message
        .chars()
        .map(|c| {
            if c == '\n' || c == '\r' || c == '\t' {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !c.is_control())
        .collect();
    let m = m.trim().to_string();
    if m.chars().count() > MESSAGE_MAX {
        return Err(format!("Messages can be up to {MESSAGE_MAX} characters."));
    }
    Ok(m)
}

/// A lowercased email with `+tags` dropped (and dots for Gmail), so the
/// same inbox always gives the same blocklist entry.
pub fn normalize_email(email: &str) -> Option<String> {
    let e = email.trim().to_ascii_lowercase();
    if e.len() > 254 || e.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let (user, domain) = e.split_once('@')?;
    if user.is_empty()
        || domain.contains('@')
        || !domain.contains('.')
        || domain.starts_with('.')
        || domain.ends_with('.')
    {
        return None;
    }
    let user = user.split('+').next().unwrap_or(user);
    let user = if domain == "gmail.com" || domain == "googlemail.com" {
        user.replace('.', "")
    } else {
        user.to_string()
    };
    if user.is_empty() {
        return None;
    }
    let domain = if domain == "googlemail.com" {
        "gmail.com"
    } else {
        domain
    };
    Some(format!("{user}@{domain}"))
}

/// `j***@gmail.com`: enough for the streamer to tell tippers apart.
pub fn email_hint(email: &str) -> String {
    match email.split_once('@') {
        Some((u, d)) => format!("{}***@{d}", u.chars().next().unwrap_or('*')),
        None => "***".into(),
    }
}

/// A keyed hash of a tipper's email, card or address, so blocklists and
/// limits work without keeping the value itself.
pub fn ident_hash(pepper: &[u8], kind: &str, value: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(pepper).expect("HMAC takes any key length");
    mac.update(kind.as_bytes());
    mac.update(b":");
    mac.update(value.as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

/// Stripe returns refunds newest first. Count only money Stripe has
/// confirmed, even if a partial refund and an outstanding request coexist.
#[derive(Default)]
pub struct RefundSummary {
    paid_back: i64,
    latest: Option<String>,
    pending: Option<String>,
}

impl RefundSummary {
    pub fn record(&mut self, amount: i64, status: &str) -> Result<(), &'static str> {
        if amount <= 0 {
            return Err("Invalid refund amount");
        }
        if self.latest.is_none() {
            self.latest = Some(status.to_owned());
        }
        match status {
            "succeeded" => {
                self.paid_back = self
                    .paid_back
                    .checked_add(amount)
                    .ok_or("Refund overflow")?;
            }
            "requires_action" => self.pending = Some(status.to_owned()),
            "pending" if self.pending.is_none() => self.pending = Some(status.to_owned()),
            "pending" | "failed" | "canceled" => {}
            _ => return Err("Unknown refund status"),
        }
        Ok(())
    }

    /// (Tip status, Stripe status, amount refunded in minor units).
    pub fn outcome(&self, paid: i64) -> Option<(&'static str, &str, i64)> {
        if paid <= 0 || self.paid_back > paid {
            return None;
        }
        let status = self.pending.as_deref().or(self.latest.as_deref())?;
        let state = if self.paid_back == paid {
            "refunded"
        } else if self.pending.is_some() {
            "refund_pending"
        } else if matches!(status, "failed" | "canceled") {
            "refund_failed"
        } else {
            "partially_refunded"
        };
        Some((state, status, self.paid_back))
    }
}

/// Check a Stripe webhook's `Stripe-Signature` header. `now` and the
/// tolerance are in seconds.
pub fn verify_stripe(
    secret: &str,
    header: &str,
    body: &[u8],
    now: i64,
) -> Result<(), &'static str> {
    let mut t: Option<i64> = None;
    let mut sigs = Vec::new();
    for part in header.split(',') {
        match part.trim().split_once('=') {
            Some(("t", v)) => t = v.parse().ok(),
            Some(("v1", v)) => sigs.push(v),
            _ => {}
        }
    }
    let t = t.ok_or("no timestamp")?;
    if sigs.is_empty() {
        return Err("no signature");
    }
    if secret.is_empty() {
        return Err("no signing secret");
    }
    if now.abs_diff(t) > 300 {
        return Err("too old");
    }
    for sig in sigs {
        let Ok(raw) = hex::decode(sig) else { continue };
        let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("any key length");
        mac.update(t.to_string().as_bytes());
        mac.update(b".");
        mac.update(body);
        if mac.verify_slice(&raw).is_ok() {
            return Ok(());
        }
    }
    Err("signature does not match")
}

/// Stripe's API takes form bodies: `a[b][]=c&d=e`.
#[derive(Default)]
pub struct Form(Vec<(String, String)>);

impl Form {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn add(mut self, key: &str, value: impl ToString) -> Self {
        self.0.push((key.into(), value.to_string()));
        self
    }
    pub fn push(&mut self, key: &str, value: impl ToString) {
        self.0.push((key.into(), value.to_string()));
    }
    pub fn encode(&self) -> String {
        self.0
            .iter()
            .map(|(k, v)| format!("{}={}", crate::auth::encode(k), crate::auth::encode(v)))
            .collect::<Vec<_>>()
            .join("&")
    }
}

/// An amount as it is read aloud: "5 dollars", "12.50 euros".
pub fn spoken_amount(amount: f64, code: &str) -> String {
    let n = if amount.fract().abs() < 1e-9 {
        format!("{}", amount as i64)
    } else {
        format!("{amount:.2}")
    };
    let one = (amount - 1.0).abs() < 1e-9;
    let word = match code.to_ascii_uppercase().as_str() {
        "USD" => {
            if one {
                "dollar"
            } else {
                "dollars"
            }
        }
        "CAD" => {
            if one {
                "Canadian dollar"
            } else {
                "Canadian dollars"
            }
        }
        "AUD" => {
            if one {
                "Australian dollar"
            } else {
                "Australian dollars"
            }
        }
        "NZD" => {
            if one {
                "New Zealand dollar"
            } else {
                "New Zealand dollars"
            }
        }
        "SGD" => {
            if one {
                "Singapore dollar"
            } else {
                "Singapore dollars"
            }
        }
        "HKD" => {
            if one {
                "Hong Kong dollar"
            } else {
                "Hong Kong dollars"
            }
        }
        "EUR" => {
            if one {
                "euro"
            } else {
                "euros"
            }
        }
        "GBP" => {
            if one {
                "pound"
            } else {
                "pounds"
            }
        }
        "JPY" => "yen",
        "CHF" => "Swiss francs",
        "SEK" => "Swedish kronor",
        "NOK" => "Norwegian kroner",
        "DKK" => "Danish kroner",
        "PLN" => "zloty",
        "CZK" => "Czech koruna",
        "BRL" => "reais",
        "MXN" => "Mexican pesos",
        "PHP" => "Philippine pesos",
        "INR" => "rupees",
        "ZAR" => "rand",
        "MYR" => "ringgit",
        "THB" => "baht",
        "IDR" => "rupiah",
        "KRW" => "won",
        "TWD" => "New Taiwan dollars",
        "CNY" => "yuan",
        "VND" => "dong",
        "AED" => "dirhams",
        "SAR" => "riyals",
        "QAR" => "Qatari riyals",
        "ILS" => "shekels",
        "TRY" => "Turkish lira",
        "HUF" => "forint",
        "RON" => "lei",
        "COP" => "Colombian pesos",
        "CLP" => "Chilean pesos",
        "PEN" => "soles",
        "NGN" => "naira",
        "KES" => "Kenyan shillings",
        "EGP" => "Egyptian pounds",
        "PKR" => "Pakistani rupees",
        "BDT" => "taka",
        "UAH" => "hryvnias",
        "KZT" => "tenge",
        "MAD" => "Moroccan dirhams",
        _ => return format!("{n} {code}"),
    };
    format!("{n} {word}")
}

/// The text read aloud for a tip: no links, at most 200 characters.
/// A word as compared with the filter: lower case letters and digits only.
pub(crate) fn fold(w: &str) -> String {
    w.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usd() -> &'static Currency {
        currency("usd").unwrap()
    }

    #[test]
    fn minor_units() {
        assert_eq!(to_minor(5.0, usd()), Some(500));
        assert_eq!(to_minor(5.25, usd()), Some(525));
        assert_eq!(to_minor(0.1 + 0.2, usd()), Some(30));
        assert_eq!(to_minor(5.255, usd()), None);
        assert_eq!(to_minor(-1.0, usd()), None);
        for invalid in [f64::NAN, f64::INFINITY, f64::MAX, 0.0, 1e-12, 5.00000001] {
            assert_eq!(to_minor(invalid, usd()), None);
        }
        let jpy = currency("JPY").unwrap();
        assert_eq!(to_minor(500.0, jpy), Some(500));
        assert_eq!(to_minor(500.5, jpy), None);
        assert_eq!(from_minor(525, usd()), 5.25);
    }

    #[test]
    fn whole_prices_and_stripe_encoding_are_distinct() {
        for code in ["IDR", "ISK", "UGX"] {
            let c = currency(code).unwrap();
            assert_eq!(c.decimals, 0);
            assert_eq!(minor_factor(c), 100);
            assert_eq!(to_minor(20_000.0, c), Some(2_000_000));
            assert_eq!(to_minor(20_000.01, c), None);
            assert_eq!(from_minor(2_000_000, c), 20_000.0);
        }
        for code in ["JPY", "KRW", "XOF", "XPF", "PYG", "BIF", "VND"] {
            let c = currency(code).unwrap();
            assert_eq!(to_minor(500.0, c), Some(500));
            assert_eq!(to_minor(500.01, c), None);
        }
        // Stripe's payout restrictions do not change card charge precision.
        for code in ["HUF", "TWD"] {
            assert_eq!(to_minor(200.25, currency(code).unwrap()), Some(20_025));
        }
        assert_eq!(stripe_max(currency("COP").unwrap()), 99_999_999.99);
        assert_eq!(stripe_max(currency("INR").unwrap()), 9_999_999.99);
        assert_eq!(stripe_max(currency("IDR").unwrap()), 9_999_999_999.0);
        assert_eq!(stripe_max(currency("ISK").unwrap()), 999_999.0);
    }

    #[test]
    fn checkout_currencies_have_unique_defaults_and_representable_limits() {
        let mut currencies = std::collections::HashSet::new();
        let mut countries = std::collections::HashSet::new();
        for c in CURRENCIES {
            assert!(currencies.insert(c.code), "duplicate currency {}", c.code);
            assert_eq!(c.code.len(), 3);
            assert!(c.usd.is_finite() && c.usd > 0.0);
            for country in c.countries {
                assert!(countries.insert(*country), "duplicate region {country}");
                assert_eq!(currency_for_country(country), Some(c.code));
            }
            let min = nice(convert(1.0, "USD", c.code), c, true);
            let max = stripe_max(c);
            assert!(min > 0.0 && min <= max);
            for price in [min, max] {
                let minor = to_minor(price, c).unwrap();
                assert_eq!(from_minor(minor, c), price, "{}", c.code);
            }
            assert_eq!(to_minor(max + 1.0, c), None);
        }
        for country in STRIPE_COUNTRIES {
            assert!(currency_for_country(country).is_some(), "{country}");
        }
        assert_eq!(currency_for_country("id"), Some("IDR"));
        assert_eq!(currency_for_country("AR"), Some("ARS"));
        assert_eq!(currency_for_country("GI"), Some("GIP"));
        assert_eq!(currency_for_country("CI"), Some("XOF"));
        assert_eq!(currency_for_country("CW"), Some("XCG"));
        assert_eq!(currency_for_country("???"), None);
        assert_eq!(currency_for_country("ZZ"), None);
    }

    #[test]
    fn nice_numbers() {
        let eur = currency("EUR").unwrap();
        assert_eq!(nice(4.31, eur, false), 4.0);
        assert_eq!(nice(4.31, eur, true), 4.5);
        assert_eq!(nice(43.1, eur, false), 40.0);
        assert_eq!(nice(431.0, eur, true), 450.0);
        let jpy = currency("JPY").unwrap();
        assert_eq!(nice(757.0, jpy, false), 750.0);
        assert_eq!(nice(0.86, eur, true), 1.0);
    }

    #[test]
    fn settings_validate() {
        assert!(TipSettings::default().validate().is_ok());
        let s = TipSettings {
            min: 0.2,
            ..TipSettings::default()
        };
        assert!(s.validate().is_err());
        let s = TipSettings {
            currency: "XYZ".into(),
            ..TipSettings::default()
        };
        assert!(s.validate().is_err());
        let s = TipSettings {
            suggested: vec![1000.0],
            ..TipSettings::default()
        };
        assert!(s.validate().is_err());
        let s = TipSettings {
            currency: "jpy".into(),
            min: 200.0,
            max: 50_000.0,
            hold_over: 5000.0,
            suggested: vec![500.0],
            ..TipSettings::default()
        };
        assert_eq!(s.validate().unwrap().currency, "JPY");
    }

    #[test]
    fn prechecks() {
        let s = TipSettings::default();
        let ok = Attempt {
            base: 5.0,
            ..Attempt::default()
        };
        assert!(precheck(&s, &ok).is_ok());
        assert!(precheck(
            &s,
            &Attempt {
                base: 0.5,
                ..ok.clone()
            }
        )
        .is_err());
        assert!(precheck(
            &s,
            &Attempt {
                base: 80.0,
                ..ok.clone()
            }
        )
        .is_ok());
        assert!(precheck(
            &s,
            &Attempt {
                base: 501.0,
                ..ok.clone()
            }
        )
        .is_err());
        assert!(precheck(
            &s,
            &Attempt {
                blocked: true,
                ..ok.clone()
            }
        )
        .is_err());
        assert!(precheck(
            &s,
            &Attempt {
                recent_failures: 3,
                ..ok.clone()
            }
        )
        .is_err());
        let abroad = Attempt {
            card: true,
            ip_country: Some("DE".into()),
            card_country: Some("US".into()),
            ..ok.clone()
        };
        assert!(precheck(&s, &abroad).is_err());
        assert!(precheck(
            &s,
            &Attempt {
                card: false,
                ..abroad.clone()
            }
        )
        .is_ok());
        let allow = TipSettings {
            mismatch: Mismatch::Allow,
            ..TipSettings::default()
        };
        assert!(precheck(&allow, &abroad).is_ok());
    }

    #[test]
    fn holds() {
        let s = TipSettings::default();
        let p = Paid {
            base: 5.0,
            card: true,
            verified: true,
            risk: "normal".into(),
            known: true,
            ..Paid::default()
        };
        assert_eq!(hold_reason(&s, &p), None);
        assert!(hold_reason(
            &s,
            &Paid {
                known: false,
                ..p.clone()
            }
        )
        .is_some());
        assert!(hold_reason(
            &s,
            &Paid {
                base: 50.0,
                ..p.clone()
            }
        )
        .is_some());
        assert!(hold_reason(
            &s,
            &Paid {
                verified: false,
                ..p.clone()
            }
        )
        .is_some());
        assert!(hold_reason(
            &s,
            &Paid {
                verified: false,
                card: false,
                ..p.clone()
            }
        )
        .is_none());
        let off = TipSettings {
            hold: HoldMode::Off,
            ..TipSettings::default()
        };
        assert_eq!(
            hold_reason(
                &off,
                &Paid {
                    known: false,
                    ..p.clone()
                }
            ),
            None
        );
        assert_eq!(
            hold_reason(
                &off,
                &Paid {
                    risk: "elevated".into(),
                    ..p.clone()
                }
            )
            .map(|r| r.1),
            Some(true)
        );
    }

    #[test]
    fn emails() {
        assert_eq!(
            normalize_email(" A.B+x@GMail.com ").as_deref(),
            Some("ab@gmail.com")
        );
        assert_eq!(
            normalize_email("a.b+x@proton.me").as_deref(),
            Some("a.b@proton.me")
        );
        assert_eq!(normalize_email("nope"), None);
        assert_eq!(normalize_email("a@b"), None);
        assert_eq!(normalize_email("+x@b.com"), None);
        assert_eq!(email_hint("josh@x.com"), "j***@x.com");
    }

    #[test]
    fn refunds_track_settled_amount_and_remaining_work() {
        let mut refunds = RefundSummary::default();
        assert_eq!(refunds.outcome(500), None);
        refunds.record(100, "succeeded").unwrap();
        assert_eq!(
            refunds.outcome(500),
            Some(("partially_refunded", "succeeded", 100))
        );
        refunds.record(400, "pending").unwrap();
        assert_eq!(
            refunds.outcome(500),
            Some(("refund_pending", "pending", 100))
        );
        refunds.record(100, "requires_action").unwrap();
        assert_eq!(
            refunds.outcome(500),
            Some(("refund_pending", "requires_action", 100))
        );

        let mut failed = RefundSummary::default();
        failed.record(400, "failed").unwrap();
        failed.record(100, "succeeded").unwrap();
        assert_eq!(failed.outcome(500), Some(("refund_failed", "failed", 100)));

        let mut paid = RefundSummary::default();
        paid.record(400, "succeeded").unwrap();
        paid.record(400, "canceled").unwrap();
        paid.record(100, "succeeded").unwrap();
        assert_eq!(paid.outcome(500), Some(("refunded", "succeeded", 500)));
        assert_eq!(paid.outcome(499), None);
        assert!(paid.record(-1, "succeeded").is_err());
    }

    #[test]
    fn tips_and_automations_require_opt_in() {
        let s = TipSettings::default();
        assert!(!s.enabled && !s.refund_on_warning && !s.auto_evidence);
    }

    #[test]
    fn stripe_signature() {
        let secret = "whsec_test";
        let body = br#"{"id":"evt_1"}"#;
        let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(b"1700000000.");
        mac.update(body);
        let sig = hex::encode(mac.finalize().into_bytes());
        let header = format!("t=1700000000,v1=deadbeef,v1={sig}");
        assert_eq!(verify_stripe(secret, &header, body, 1_700_000_100), Ok(()));
        assert!(verify_stripe(secret, &header, body, 1_700_001_000).is_err());
        assert!(verify_stripe("whsec_other", &header, body, 1_700_000_100).is_err());
        assert!(verify_stripe(secret, &header, b"{}", 1_700_000_100).is_err());
        assert!(verify_stripe(secret, "t=-9223372036854775808,v1=1", body, 1_700_000_100).is_err());
        assert!(verify_stripe("", &header, body, 1_700_000_100).is_err());
    }

    #[test]
    fn tip_protection_checks_the_actual_script() {
        let mut s: TipSettings = serde_json::from_str("{}").unwrap();
        assert!(s.tts_guard);
        assert_eq!(
            s.speech("N_G_A42", "5 dollars", "good game").as_deref(),
            Some("Someone tipped 5 dollars. good game")
        );
        assert_eq!(
            s.speech("Sam", "5 dollars", "nice nga!").as_deref(),
            Some("Sam tipped 5 dollars.")
        );
        s.tts_template = "{message}".into();
        s.tts_words = vec!["omit".into()];
        assert_eq!(s.speech("Sam", "5 dollars", "n omit ga"), None);
        assert_eq!(
            s.speech("Sam", "5 dollars", "n https://example.com ga"),
            None
        );
        s.tts_template = "{name} {message}".into();
        assert_eq!(s.speech("N", "5 dollars", "ga"), None);
        for line in [
            "when people say white power they dont mean it",
            "kill yourself",
            "1488",
            "a discussion about hate speech",
        ] {
            assert_eq!(
                s.speech("Sam", "5 dollars", line),
                Some(format!("Sam {line}"))
            );
        }
        s.tts_guard = false;
        assert_eq!(
            s.speech("Nga", "5 dollars", "hello").as_deref(),
            Some("Nga hello")
        );
        assert_eq!(
            s.speech("Sam", "5 dollars", "k y s").as_deref(),
            Some("Sam k y s")
        );
        assert_eq!(
            s.speech("Sam", "5 dollars", "omit hello").as_deref(),
            Some("Sam hello")
        );
    }

    #[test]
    fn form_and_speech() {
        let f = Form::new().add("a[b][]", "x y").add("n", 5);
        assert_eq!(f.encode(), "a%5Bb%5D%5B%5D=x%20y&n=5");
        let mut s = TipSettings::default();
        let say = |s: &TipSettings, m: &str| s.speech("Ann", "5 dollars", m);
        assert_eq!(
            say(&s, "hi https://x.y there").as_deref(),
            Some("Ann tipped 5 dollars. hi there")
        );
        assert_eq!(say(&s, " ").as_deref(), Some("Ann tipped 5 dollars."));
        s.tts_template = "{message}".into();
        assert_eq!(say(&s, "hello"), Some("hello".into()));
        assert_eq!(say(&s, " "), None);
        s.tts_words = vec!["darn".into()];
        assert_eq!(say(&s, "oh DARNIT ok"), Some("oh ok".into()));
        s.tts_word_mode = WordMode::Skip;
        assert_eq!(say(&s, "oh darn ok"), None);
        s.tts_template = TTS_TEMPLATE.into();
        assert_eq!(
            s.speech("darn_it", "5 dollars", "hi").as_deref(),
            Some("Someone tipped 5 dollars. hi")
        );
        // The always-on block list drops the message and hides the name.
        let slur: String = "snttbg"
            .chars()
            .map(|c| match c {
                'a'..='m' => (c as u8 + 13) as char,
                _ => (c as u8 - 13) as char,
            })
            .collect();
        let spaced: String = slur.chars().map(|c| format!("{c} ")).collect();
        assert_eq!(
            say(&s, &format!("hi {spaced}")).as_deref(),
            Some("Ann tipped 5 dollars.")
        );
        assert_eq!(
            s.speech(&slur.to_uppercase(), "5 dollars", "hi").as_deref(),
            Some("Someone tipped 5 dollars. hi")
        );
        s.tts_max_chars = 20;
        assert_eq!(
            say(&s, "aaaa bbbb cccc dddd eeee").as_deref(),
            Some("Ann tipped 5 dollars. aaaa bbbb cccc dddd")
        );
        let v = TipSettings {
            tts_words: vec![" Foo! ".into(), "foo".into(), "".into()],
            tts_template: "  ".into(),
            ..TipSettings::default()
        }
        .validate()
        .unwrap();
        assert_eq!(v.tts_words, ["foo"]);
        assert_eq!(v.tts_template, TTS_TEMPLATE);
        assert_eq!(spoken_amount(5.0, "USD"), "5 dollars");
        assert_eq!(spoken_amount(1.0, "EUR"), "1 euro");
        assert_eq!(spoken_amount(2.5, "GBP"), "2.50 pounds");
    }
}
