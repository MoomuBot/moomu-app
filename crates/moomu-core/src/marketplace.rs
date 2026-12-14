//! Public card metadata and optional per-piece code. Settings are rendered
//! by the dashboard outside the widget sandbox and need their own validation.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

const MAX_SOURCE_BYTES: usize = 95_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Product {
    pub title: String,
    pub seller: String,
    pub description: String,
    pub parts: Vec<String>,
    pub price_cents: u32,
    pub creative: Creative,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sources: BTreeMap<String, Source>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    html: String,
    css: String,
    js: String,
    fields: String,
    format: String,
}

// Field names are copied into plain JS objects and looked up with "in".
fn safe_key(key: &str) -> bool {
    !key.trim().is_empty()
        && !key.chars().any(char::is_control)
        && !matches!(
            key,
            "__proto__"
                | "constructor"
                | "prototype"
                | "hasOwnProperty"
                | "toString"
                | "toLocaleString"
                | "valueOf"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "__defineGetter__"
                | "__defineSetter__"
                | "__lookupGetter__"
                | "__lookupSetter__"
        )
}

fn valid_field(name: &str, field: &Value) -> bool {
    let Some(attrs) = field.as_object() else {
        return false;
    };
    if !safe_key(name)
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
    {
        return false;
    }
    // Matches the Field interface consumed by the overlay settings editor.
    if !attrs.iter().all(|(key, value)| match key.as_str() {
        "type" | "label" | "group" => value.is_string(),
        "value" => value.is_string() || value.is_number() || value.is_boolean() || value.is_null(),
        "options" => value
            .as_object()
            .is_some_and(|options| options.iter().all(|(k, v)| safe_key(k) && v.is_string())),
        "min" | "max" => value.is_number(),
        "step" => value.as_f64().is_some_and(|v| v > 0.0),
        _ => false,
    }) {
        return false;
    }
    if field["type"] == "slider" {
        let min = field["min"].as_f64().unwrap_or(0.0);
        let max = field["max"].as_f64().unwrap_or(100.0);
        let step = field["step"].as_f64().unwrap_or(1.0);
        if max <= min || !((max - min) / step).is_finite() {
            return false;
        }
        let value = &field["value"];
        if !value.is_null()
            && !value.is_number()
            && !value
                .as_str()
                .is_some_and(|s| s.parse::<f64>().is_ok_and(f64::is_finite))
        {
            return false;
        }
    }
    true
}

impl Source {
    fn validate(&self, part: &str) -> Result<(), &'static str> {
        if self.html.len() + self.css.len() + self.js.len() + self.fields.len() > MAX_SOURCE_BYTES {
            return Err("Use at most 95,000 bytes of HTML, CSS, JavaScript and fields per piece.");
        }
        if self.format != "moomu" && (self.format != "streamelements" || part == "screen") {
            return Err("Choose Moomu or StreamElements format. Screens use Moomu format.");
        }
        if self.html.trim().is_empty() && self.js.trim().is_empty() {
            return Err("Add HTML or JavaScript to each custom piece.");
        }
        if !self.fields.trim().is_empty() {
            let fields = serde_json::from_str::<serde_json::Map<String, Value>>(&self.fields)
                .map_err(|_| "Fields must be one JSON object.")?;
            if !fields.iter().all(|(name, field)| valid_field(name, field)) {
                return Err("Check the field names, labels, values, options and slider settings.");
            }
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Creative {
    layout: String,
    accent: String,
    ink: String,
    surface: String,
    font: String,
    motion: String,
    motif: String,
}

pub fn valid_text(text: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&text.chars().count())
        && !text.chars().any(|c| {
            c.is_control()
                || matches!(c, '<' | '>' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
}

impl Product {
    pub fn validate(&mut self) -> Result<(), &'static str> {
        self.seller = self.seller.trim().to_string();
        self.title = self.title.trim().to_string();
        self.description = self.description.trim().to_string();
        for name in [&self.seller, &self.title] {
            if !valid_text(name, 2, 40)
                || !name
                    .chars()
                    .all(|c| c.is_alphanumeric() || " -_&'’.".contains(c))
                || !name.chars().any(char::is_alphanumeric)
            {
                return Err("Use 2 to 40 characters for the seller name and title. Use letters, numbers and simple punctuation.");
            }
        }
        if self.seller.to_ascii_lowercase().contains("moomu") {
            return Err("Choose a seller name without the Moomu brand.");
        }
        if !valid_text(&self.description, 0, 320) {
            return Err("Use up to 320 characters of plain text in the description.");
        }
        if self.parts.is_empty()
            || self.parts.len() > 4
            || self.parts.iter().enumerate().any(|(i, part)| {
                !matches!(part.as_str(), "alert" | "chat" | "latest" | "screen")
                    || self.parts[..i].contains(part)
            })
        {
            return Err("Choose one or more different pieces.");
        }
        if self.price_cents != 0 && !(500..=15000).contains(&self.price_cents) {
            return Err("Choose Free or set a price from $5 to $150 USD.");
        }
        for (part, source) in &self.sources {
            if !self.parts.contains(part) {
                return Err("Only add code for a piece included in this design.");
            }
            source.validate(part)?;
        }
        let c = &self.creative;
        if !matches!(c.layout.as_str(), "ribbon" | "folio" | "orbit")
            || !matches!(c.font.as_str(), "sans" | "serif" | "mono")
            || !matches!(c.motion.as_str(), "rise" | "slide" | "fade" | "still")
            || !matches!(c.motif.as_str(), "star" | "wave" | "diamond" | "none")
            || !color(&c.ink)
            || !color(&c.surface)
            || !color(&c.accent)
        {
            return Err("Choose a supported design and use six-digit hex colors.");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn product() -> serde_json::Value {
        json!({"seller":"Studio A","title":"Field notes","description":"An editorial set",
            "parts":["alert","chat"],"priceCents":1250,"creative":{
            "layout":"folio","font":"mono","motion":"rise","motif":"star",
            "accent":"#adcBED","ink":"#111111","surface":"#ffffff"}})
    }

    fn source() -> Value {
        json!({"format":"moomu","html":"<p>Hello</p>","css":"","js":"","fields":""})
    }

    fn valid(p: Value) -> bool {
        serde_json::from_value::<Product>(p).is_ok_and(|mut p| p.validate().is_ok())
    }

    #[test]
    fn custom_pieces_belong_to_the_product_and_use_a_supported_format() {
        let mut p = product();
        p["sources"] = json!({});
        let saved =
            serde_json::to_value(serde_json::from_value::<Product>(p.clone()).unwrap()).unwrap();
        assert!(saved.get("sources").is_none());
        p["sources"]["alert"] = source();
        p["sources"]["chat"] = source();
        p["sources"]["chat"]["format"] = json!("streamelements");
        assert!(valid(p.clone()));
        let mut extra = p.clone();
        extra["sources"]["alert"]["values"] = json!({});
        assert!(!valid(extra));
        p["sources"]["screen"] = source();
        assert!(!valid(p.clone()));
        p["parts"] = json!(["chat", "screen", "alert"]);
        assert!(valid(p.clone()));
        for format in ["streamelements", "untrusted"] {
            p["sources"]["screen"]["format"] = json!(format);
            assert!(!valid(p.clone()));
        }
        p["sources"] = json!({"alert":source()});
        p["sources"]["alert"]["html"] = json!("   ");
        assert!(!valid(p.clone()));
        p["sources"]["alert"]["js"] = json!("Moomu.on('alert', () => {});");
        assert!(valid(p));
    }

    #[test]
    fn source_limit_counts_utf8_across_the_four_files_per_piece() {
        let mut p = product();
        p["parts"] = json!(["alert", "screen", "chat", "latest"]);
        let piece =
            json!({"format":"moomu","html":"é".repeat(47_498),"css":"\n","js":"x","fields":"{}"});
        p["sources"] = json!({"alert":piece,"screen":piece,"chat":piece,"latest":piece});
        assert!(valid(p.clone()));
        p["sources"]["alert"]["css"] = json!("é");
        assert!(!valid(p));
    }

    #[test]
    fn settings_cannot_inject_prototype_keys_or_invalid_dashboard_controls() {
        let mut p = product();
        p["sources"] = json!({"alert":source()});
        for text in [
            "",
            "{}",
            include_str!("../../../widgets/moomu-spotlight.json"),
            include_str!("../../../widgets/twitch-chat.json"),
        ] {
            p["sources"]["alert"]["fields"] = json!(text);
            assert!(valid(p.clone()));
        }
        for text in [
            "not json",
            "[]",
            "null",
            r#"{"x":false}"#,
            r#"{"x":[]}"#,
            r#"{"__proto__":{}}"#,
            r#"{"constructor":{}}"#,
            r#"{"a.b":{}}"#,
            r#"{"x":{"group":42}}"#,
            r#"{"x":{"label":{}}}"#,
            r#"{"x":{"type":[]}}"#,
            r#"{"x":{"value":{"toString":null}}}"#,
            r#"{"x":{"foo":"unknown"}}"#,
            r#"{"x":{"options":{"prototype":"label"}}}"#,
            r#"{"x":{"options":{"k":{}}}}"#,
            r#"{"x":{"options":["a"]}}"#,
            r#"{"x":{"min":"1"}}"#,
            r#"{"x":{"step":0}}"#,
            r#"{"x":{"type":"slider","min":20,"max":10}}"#,
            r#"{"x":{"type":"slider","value":"NaN"}}"#,
        ] {
            p["sources"]["alert"]["fields"] = json!(text);
            assert!(!valid(p.clone()), "accepted {text}");
        }
    }

    #[test]
    fn only_allowlisted_products() {
        assert!(valid(product()));
        for bad in [
            json!({"code":"alert(1)"}),
            json!({"seller":"Moomu support"}),
            json!({"parts":["screen","screen"]}),
            json!({"parts":["js"]}),
            json!({"title":"../../Sale"}),
            json!({"priceCents":15001}),
            json!({"priceCents":-1}),
        ] {
            let mut p = product();
            p.as_object_mut()
                .unwrap()
                .extend(bad.as_object().unwrap().clone());
            assert!(!valid(p));
        }
        for field in ["layout", "accent", "ink", "font", "motion", "motif", "css"] {
            let mut p = product();
            p["creative"][field] = json!("url(https://invalid)");
            assert!(!valid(p));
        }
    }
    #[test]
    fn price_bounds_in_cents() {
        for (amount, ok) in [
            (0, true),
            (1, false),
            (499, false),
            (500, true),
            (15000, true),
            (15001, false),
        ] {
            let mut p: Product = serde_json::from_value(product()).unwrap();
            p.price_cents = amount;
            assert_eq!(p.validate().is_ok(), ok);
        }
    }
}
