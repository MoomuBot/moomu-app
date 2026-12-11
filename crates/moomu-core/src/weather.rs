//! `!weather`: reading what chat typed as a place, fixing common
//! misspellings, choosing among Open-Meteo's matches and writing the reply.
//!
//! Open-Meteo's place search only matches the start of a name, so "Pairs"
//! or "Londn" find nothing there. This module tidies what chat typed ("what's
//! the weather in austin tx?" becomes Austin with Texas to narrow it), lists
//! the searches to try, and corrects big cities' names against [`CITIES`].
//! The Worker runs the searches, keeps the answers and limits how often
//! chat may reach the services (see its `weather`).

use serde_json::Value;

/// The longest place name read, in characters.
pub const MAX_QUERY: usize = 80;
/// Place searches one `!weather` may make, typo fixes included.
pub const MAX_SEARCHES: usize = 4;
/// A match this big is taken as meant even when a famous city is spelled
/// almost the same ("Tokio, Texas" is not, so `tokio` becomes Tokyo).
pub const BIG_PLACE: i64 = 10_000;

/// What chat asked for.
#[derive(Debug, Clone, PartialEq)]
pub enum Ask {
    /// Nothing that reads as a place.
    Nothing,
    /// Two numbers, such as "48.85, 2.35".
    Coords {
        lat: f64,
        lon: f64,
    },
    Place(Place),
}

/// A place by name.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    /// The tidied text in lower case: what its answer is kept under.
    pub key: String,
    /// The tidied text as typed, for "Could not find a place called ...".
    pub shown: String,
    /// Searches to try in order, best guess first.
    pub tries: Vec<Search>,
}

/// One place search: the name to look up and words that narrow it down
/// (a state, region, country or country code).
#[derive(Debug, Clone, PartialEq)]
pub struct Search {
    pub name: String,
    pub narrow: Vec<String>,
}

/// Words people put around a place that are not part of it.
#[rustfmt::skip]
const LEAD: &[&str] = &[
    "what", "whats", "what's", "how", "hows", "how's", "is", "it", "its", "it's", "weather",
    "like", "in", "for", "at", "please", "pls", "plz", "current", "currently", "temp",
    "temperature", "check", "tell", "show", "give", "me", "us", "of", "to", "near", "around",
    "outside", "forecast", "today", "now", "rn",
];
#[rustfmt::skip]
const TAIL: &[&str] = &[
    "today", "now", "rn", "currently", "please", "pls", "plz", "thanks", "thx", "ty", "celsius",
    "fahrenheit", "c", "f", "weather", "temp", "temperature", "forecast", "in", "for", "at",
    "pls", "rn", "tonight", "outside",
];

/// Short names chat uses for big places: what to search, and its narrowing.
const NICKNAMES: &[(&str, &str, &str)] = &[
    ("nyc", "New York", "us"),
    ("new york city", "New York", "us"),
    ("ny city", "New York", "us"),
    ("manhattan", "New York", "us"),
    ("la", "Los Angeles", "us"),
    ("l a", "Los Angeles", "us"),
    ("sf", "San Francisco", "us"),
    ("san fran", "San Francisco", "us"),
    ("frisco", "San Francisco", "us"),
    ("dc", "Washington", "district of columbia"),
    ("d c", "Washington", "district of columbia"),
    ("washington dc", "Washington", "district of columbia"),
    ("washington d c", "Washington", "district of columbia"),
    ("vegas", "Las Vegas", "us"),
    ("philly", "Philadelphia", "us"),
    ("nola", "New Orleans", "us"),
    ("atl", "Atlanta", "us"),
    ("chi", "Chicago", "us"),
    ("chitown", "Chicago", "us"),
    ("chi town", "Chicago", "us"),
    ("slc", "Salt Lake City", "us"),
    ("kc", "Kansas City", "missouri"),
    ("st louis", "St. Louis", "us"),
    ("saint louis", "St. Louis", "us"),
    ("stl", "St. Louis", "us"),
    ("st paul", "Saint Paul", "us"),
    ("htown", "Houston", "us"),
    ("h town", "Houston", "us"),
    ("big apple", "New York", "us"),
    ("hk", "Hong Kong", ""),
    ("cdmx", "Mexico City", ""),
    ("mexico df", "Mexico City", ""),
    ("rio", "Rio de Janeiro", ""),
    ("sao paulo", "Sao Paulo", ""),
    ("saigon", "Ho Chi Minh City", ""),
    ("hcmc", "Ho Chi Minh City", ""),
    ("bombay", "Mumbai", ""),
    ("calcutta", "Kolkata", ""),
    ("madras", "Chennai", ""),
    ("peking", "Beijing", ""),
    ("kiev", "Kyiv", ""),
    ("ldn", "London", "gb"),
    ("the big smoke", "London", "gb"),
];

/// Read what chat typed after `!weather`.
pub fn read(args: &[String]) -> Ask {
    // Mentions, links and emotes-as-symbols are not places.
    let kept: Vec<&str> = args
        .iter()
        .flat_map(|a| a.split_whitespace())
        .filter(|w| !w.starts_with('@') && !w.contains("://") && !w.starts_with("www."))
        .collect();
    let raw: String = kept.join(" ").chars().take(MAX_QUERY * 2).collect();
    let mut text = String::new();
    for c in raw.chars() {
        match c {
            ';' | '/' | '|' | '\\' | '(' | ')' | '[' | ']' => text.push(','),
            '’' | '`' | '´' => text.push('\''),
            c if c.is_alphanumeric() || matches!(c, ',' | '.' | '-' | '\'' | ' ') => text.push(c),
            _ => text.push(' '),
        }
    }
    if let Some((lat, lon)) = coords(&text) {
        return Ask::Coords { lat, lon };
    }

    // Split into comma parts, each a list of words.
    let mut parts: Vec<Vec<String>> = text
        .split(',')
        .map(|p| {
            p.split_whitespace()
                .map(|w| {
                    w.trim_matches(|c| c == '.' || c == '-' || c == '\'')
                        .to_string()
                })
                .filter(|w| !w.is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|p: &Vec<String>| !p.is_empty())
        .collect();
    // Filler before the place: "what's the weather like in ...".
    while let Some(first) = parts.first_mut() {
        while let Some(w) = first.first().map(|w| w.to_lowercase()) {
            let next_filler = first
                .get(1)
                .is_some_and(|n| LEAD.contains(&n.to_lowercase().as_str()));
            if first.len() > 1 && (LEAD.contains(&w.as_str()) || (w == "the" && next_filler)) {
                first.remove(0);
            } else {
                break;
            }
        }
        // A part that was only filler, such as "weather, Paris".
        if first.len() == 1 && LEAD.contains(&first[0].to_lowercase().as_str()) && parts.len() > 1 {
            parts.remove(0);
        } else {
            break;
        }
    }
    // Filler after it: "... right now please".
    while let Some(last) = parts.last_mut() {
        loop {
            let n = last.len();
            let w = last[n - 1].to_lowercase();
            if n >= 3 && w == "now" && last[n - 2].eq_ignore_ascii_case("right") {
                last.truncate(n - 2);
            } else if n > 1 && TAIL.contains(&w.as_str()) {
                last.truncate(n - 1);
            } else {
                break;
            }
        }
        let only = last.len() == 1 && TAIL.contains(&last[0].to_lowercase().as_str());
        if only && parts.len() > 1 {
            parts.pop();
        } else {
            break;
        }
    }
    let parts: Vec<String> = parts.into_iter().map(|p| p.join(" ")).collect();
    let Some(first) = parts.first() else {
        return Ask::Nothing;
    };
    let shown: String = parts.join(", ").chars().take(MAX_QUERY).collect();
    let lone = fold(first);
    if parts.len() == 1 && (LEAD.contains(&lone.as_str()) || TAIL.contains(&lone.as_str())) {
        return Ask::Nothing;
    }
    let key = fold(&shown);
    let mut narrow_given: Vec<String> = parts[1..].iter().map(|p| fold(p)).collect();

    // A nickname, such as NYC or Vegas.
    let mut name = first.chars().take(MAX_QUERY).collect::<String>();
    if let Some((_, real, n)) = NICKNAMES.iter().find(|(nick, _, _)| *nick == lone) {
        name = real.to_string();
        if !n.is_empty() && narrow_given.is_empty() {
            narrow_given.push(n.to_string());
        }
    }

    let mut tries = vec![Search {
        name: name.clone(),
        narrow: narrow_given.clone(),
    }];
    // No comma: "Austin TX", "Paris France", "London Ontario". Try the last
    // words as the narrowing, a known state or country first.
    let words: Vec<&str> = name.split_whitespace().collect();
    if narrow_given.is_empty() && words.len() > 1 {
        let mut splits: Vec<usize> = (1..words.len()).rev().take(2).collect();
        if let Some(k) = (1..words.len())
            .rev()
            .take(2)
            .find(|&k| is_region(&words[k..].join(" ")))
        {
            splits.retain(|&s| s != k);
            splits.insert(0, k);
        }
        for k in splits {
            let mut name = words[..k].join(" ");
            if let Some((_, real, _)) = NICKNAMES.iter().find(|(nick, _, _)| *nick == fold(&name)) {
                name = real.to_string();
            }
            tries.push(Search {
                name,
                narrow: vec![fold(&words[k..].join(" "))],
            });
        }
    }
    tries.dedup();
    tries.truncate(MAX_SEARCHES);
    Ask::Place(Place { key, shown, tries })
}

/// Two numbers as latitude and longitude.
fn coords(text: &str) -> Option<(f64, f64)> {
    let nums: Vec<&str> = text
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .collect();
    let [a, b] = nums.as_slice() else {
        return None;
    };
    let (lat, lon) = (a.parse::<f64>().ok()?, b.parse::<f64>().ok()?);
    ((-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
        && (a.contains('.') || b.contains('.')))
    .then_some((lat, lon))
}

/// Lower case, accents dropped, only letters, digits and single spaces:
/// how names are compared.
pub fn fold(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'č' => 'c',
            'ď' | 'đ' => 'd',
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => 'e',
            'ğ' => 'g',
            'ì' | 'í' | 'î' | 'ï' | 'ī' | 'ı' => 'i',
            'ł' => 'l',
            'ñ' | 'ń' | 'ň' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ő' => 'o',
            'ř' => 'r',
            'ś' | 'š' | 'ş' | 'ș' => 's',
            'ť' | 'ţ' | 'ț' => 't',
            'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' => 'u',
            'ý' | 'ÿ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            'ß' => 's',
            c => c,
        };
        if c.is_alphanumeric() {
            out.push(c);
        } else if !out.is_empty()
            && !out.ends_with(' ')
            && (c.is_whitespace() || c == '-' || c == '.')
        {
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

/// Edits between two strings, a swap of neighbours counting as one.
pub fn distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let (n, m) = (a.len(), b.len());
    let mut d = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    d[0] = (0..=m).collect();
    for i in 1..=n {
        for j in 1..=m {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut v = (d[i - 1][j] + 1)
                .min(d[i][j - 1] + 1)
                .min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(d[i - 2][j - 2] + 1);
            }
            d[i][j] = v;
        }
    }
    d[n][m]
}

/// How many slips a name of this length may have and still be recognised.
fn slips(len: usize) -> usize {
    match len {
        0..=3 => 0,
        4..=5 => 1,
        6..=9 => 2,
        _ => 3,
    }
}

/// A big city's name for a misspelt one: "pairs" is Paris, "londn" London.
/// `None` when the name is already right or nothing is close enough.
pub fn correct(name: &str) -> Option<&'static str> {
    let n = fold(name);
    if n.chars().count() < 4 || CITIES.iter().any(|c| fold(c) == n) {
        return None;
    }
    let allowed = slips(n.chars().count());
    let mut best: Option<(usize, &'static str)> = None;
    for c in CITIES {
        let d = distance(&n, &fold(c));
        if d <= allowed && best.is_none_or(|(bd, _)| d < bd) {
            best = Some((d, c));
        }
    }
    best.map(|(_, c)| c)
}

/// Whether the last words of a place name read as a state, province or
/// country ("tx", "texas", "uk", "ontario").
fn is_region(words: &str) -> bool {
    let w = fold(words);
    state_code(&w).is_some()
        || country_code_for(&w).is_some()
        || STATES.iter().any(|(_, s)| fold(s) == w)
        || PROVINCES.iter().any(|(c, s)| *c == w || fold(s) == w)
}

/// Whether Open-Meteo's place `r` is in the region, country or country code
/// `w`, allowing a slip in longer words ("texs").
pub fn fits(r: &Value, w: &str) -> bool {
    let w = fold(w);
    if w.is_empty() {
        return true;
    }
    let cc = r["country_code"].as_str().unwrap_or("").to_lowercase();
    if country_code_for(&w).is_some_and(|c| c == cc) {
        return true;
    }
    if cc == "us" && state_code(&w).is_some_and(|s| r["admin1"].as_str() == Some(s)) {
        return true;
    }
    if cc == "ca"
        && PROVINCES
            .iter()
            .any(|(c, s)| *c == w && r["admin1"].as_str() == Some(*s))
    {
        return true;
    }
    let one = |w: &str| {
        ["admin1", "admin2", "admin3", "country", "country_code"]
            .iter()
            .filter_map(|k| r[*k].as_str())
            .map(fold)
            .any(|v| {
                v == w
                    || (w.chars().count() >= 3 && v.starts_with(w))
                    || (w.chars().count() >= 4 && distance(&v, w) <= 1)
            })
    };
    // "ontario canada": each word on its own when the whole does not fit.
    one(&w) || (w.contains(' ') && w.split(' ').all(|p| fits(r, p)))
}

/// The best of Open-Meteo's places for a search: the first (they come
/// biggest first) that fits every narrowing word, one named exactly as
/// typed winning over one that only starts the same.
pub fn choose<'a>(results: &'a [Value], s: &Search) -> Option<&'a Value> {
    let fitting: Vec<&Value> = results
        .iter()
        .filter(|r| s.narrow.iter().all(|w| fits(r, w)))
        .collect();
    let name = fold(&s.name);
    fitting
        .iter()
        .find(|r| r["name"].as_str().map(fold).as_deref() == Some(name.as_str()))
        .or_else(|| fitting.first())
        .copied()
}

/// Whether a chosen place is surely the one meant: named as typed (or
/// starting so, like "San Fran"), and either big or with no famous city
/// spelled almost the same.
pub fn sure(r: &Value, s: &Search) -> bool {
    let name = fold(&s.name);
    let Some(found) = r["name"].as_str().map(fold) else {
        return false;
    };
    let big = r["population"].as_i64().unwrap_or(0) >= BIG_PLACE;
    if found == name {
        big || correct(&s.name).is_none()
    } else {
        found.starts_with(&name) && big
    }
}

/// Of the places a shortened search found, the one closest in spelling to
/// what was typed, if any is close enough.
pub fn nearest<'a>(results: &'a [Value], s: &Search) -> Option<&'a Value> {
    let name = fold(&s.name);
    let allowed = slips(name.chars().count());
    results
        .iter()
        .filter(|r| s.narrow.iter().all(|w| fits(r, w)))
        .filter_map(|r| {
            let d = distance(&name, &fold(r["name"].as_str()?));
            (d <= allowed).then_some((d, r))
        })
        .min_by_key(|(d, r)| (*d, -r["population"].as_i64().unwrap_or(0)))
        .map(|(_, r)| r)
}

/// The search to make when nothing matched: the name less its last two
/// letters, which still finds "London" from "Londno".
pub fn shortened(s: &Search) -> Option<Search> {
    let n: Vec<char> = s.name.trim().chars().collect();
    (n.len() >= 5).then(|| Search {
        name: n[..n.len() - 2].iter().collect(),
        narrow: s.narrow.clone(),
    })
}

/// How a place is named in the reply: "Austin, Texas, United States".
pub fn label(r: &Value) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for k in ["name", "admin1", "country"] {
        if let Some(v) = r[k].as_str().filter(|v| !v.is_empty()) {
            if !parts.contains(&v) {
                parts.push(v);
            }
        }
    }
    parts.join(", ")
}

/// Countries and territories that measure in Fahrenheit and miles per hour,
/// so their weather leads with those.
#[rustfmt::skip]
const FAHRENHEIT: &[&str] = &[
    "us", "pr", "gu", "vi", "as", "mp", "um", "lr", "bs", "bz", "ky", "pw", "fm", "mh",
];

/// Words for a WMO weather code, as Open-Meteo sends it.
pub fn weather_words(code: i64) -> &'static str {
    match code {
        0 => "Clear",
        1 => "Mostly clear",
        2 => "Partly cloudy",
        3 => "Overcast",
        45 | 48 => "Foggy",
        51 | 53 | 55 => "Drizzle",
        56 | 57 => "Freezing drizzle",
        61 => "Light rain",
        63 => "Rain",
        65 => "Heavy rain",
        66 | 67 => "Freezing rain",
        71 => "Light snow",
        73 => "Snow",
        75 => "Heavy snow",
        77 => "Snow grains",
        80 | 81 => "Rain showers",
        82 => "Heavy rain showers",
        85 | 86 => "Snow showers",
        95 => "Thunderstorms",
        96 | 99 => "Thunderstorms with hail",
        _ => "Unsettled",
    }
}

/// The compass point a wind comes from.
pub fn compass(degrees: f64) -> &'static str {
    const POINTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    let i = ((degrees.rem_euclid(360.0) + 22.5) / 45.0) as usize % 8;
    POINTS[i]
}

/// One line about the weather now, in both units: Fahrenheit and mph
/// first for places that use them, Celsius and km/h first elsewhere.
pub fn line(place: &str, country_code: &str, current: &Value) -> Option<String> {
    let t = current["temperature_2m"].as_f64()?;
    let feels = current["apparent_temperature"].as_f64().unwrap_or(t);
    let us = FAHRENHEIT.contains(&country_code.to_lowercase().as_str());
    let temp = |c: f64| {
        let (c, f) = (c.round() as i64, (c * 9.0 / 5.0 + 32.0).round() as i64);
        if us {
            format!("{f}°F ({c}°C)")
        } else {
            format!("{c}°C ({f}°F)")
        }
    };
    let mut out = format!(
        "Weather in {place}: {}, {}, feels like {}.",
        weather_words(current["weather_code"].as_i64().unwrap_or(-1)),
        temp(t),
        temp(feels)
    );
    if let Some(h) = current["relative_humidity_2m"].as_f64() {
        out.push_str(&format!(" Humidity {}%.", h.round() as i64));
    }
    if let Some(w) = current["wind_speed_10m"].as_f64() {
        let (k, m) = (w.round() as i64, (w / 1.609_344).round() as i64);
        if us {
            out.push_str(&format!(" Wind {m} mph ({k} km/h)"));
        } else {
            out.push_str(&format!(" Wind {k} km/h ({m} mph)"));
        }
        match current["wind_direction_10m"].as_f64() {
            Some(d) if w >= 1.0 => out.push_str(&format!(" from the {}.", compass(d))),
            _ => out.push('.'),
        }
    }
    Some(out)
}

/// The country code a word stands for, when it is a common short name.
fn country_code_for(w: &str) -> Option<&'static str> {
    const NAMES: &[(&str, &str)] = &[
        ("us", "us"),
        ("usa", "us"),
        ("u s", "us"),
        ("u s a", "us"),
        ("america", "us"),
        ("united states", "us"),
        ("united states of america", "us"),
        ("uk", "gb"),
        ("u k", "gb"),
        ("gb", "gb"),
        ("britain", "gb"),
        ("great britain", "gb"),
        ("united kingdom", "gb"),
        ("england", "gb"),
        ("scotland", "gb"),
        ("wales", "gb"),
        ("northern ireland", "gb"),
        ("uae", "ae"),
        ("emirates", "ae"),
        ("holland", "nl"),
        ("the netherlands", "nl"),
        ("korea", "kr"),
        ("south korea", "kr"),
        ("czechia", "cz"),
        ("czech republic", "cz"),
        ("turkey", "tr"),
        ("turkiye", "tr"),
        ("russia", "ru"),
        ("vietnam", "vn"),
        ("deutschland", "de"),
        ("espana", "es"),
        ("nz", "nz"),
        ("aus", "au"),
        ("oz", "au"),
        ("can", "ca"),
        ("mex", "mx"),
        ("phl", "ph"),
        ("ph", "ph"),
        ("jp", "jp"),
        ("fr", "fr"),
        ("de", "de"),
        ("ca", "ca"),
    ];
    NAMES.iter().find(|(n, _)| *n == w).map(|(_, c)| *c)
}

/// US state names for their two letter codes, so "Austin, TX" works.
const STATES: [(&str, &str); 51] = [
    ("al", "Alabama"),
    ("ak", "Alaska"),
    ("az", "Arizona"),
    ("ar", "Arkansas"),
    ("ca", "California"),
    ("co", "Colorado"),
    ("ct", "Connecticut"),
    ("de", "Delaware"),
    ("dc", "District of Columbia"),
    ("fl", "Florida"),
    ("ga", "Georgia"),
    ("hi", "Hawaii"),
    ("id", "Idaho"),
    ("il", "Illinois"),
    ("in", "Indiana"),
    ("ia", "Iowa"),
    ("ks", "Kansas"),
    ("ky", "Kentucky"),
    ("la", "Louisiana"),
    ("me", "Maine"),
    ("md", "Maryland"),
    ("ma", "Massachusetts"),
    ("mi", "Michigan"),
    ("mn", "Minnesota"),
    ("ms", "Mississippi"),
    ("mo", "Missouri"),
    ("mt", "Montana"),
    ("ne", "Nebraska"),
    ("nv", "Nevada"),
    ("nh", "New Hampshire"),
    ("nj", "New Jersey"),
    ("nm", "New Mexico"),
    ("ny", "New York"),
    ("nc", "North Carolina"),
    ("nd", "North Dakota"),
    ("oh", "Ohio"),
    ("ok", "Oklahoma"),
    ("or", "Oregon"),
    ("pa", "Pennsylvania"),
    ("ri", "Rhode Island"),
    ("sc", "South Carolina"),
    ("sd", "South Dakota"),
    ("tn", "Tennessee"),
    ("tx", "Texas"),
    ("ut", "Utah"),
    ("vt", "Vermont"),
    ("va", "Virginia"),
    ("wa", "Washington"),
    ("wv", "West Virginia"),
    ("wi", "Wisconsin"),
    ("wy", "Wyoming"),
];

fn state_code(w: &str) -> Option<&'static str> {
    STATES.iter().find(|(c, _)| *c == w).map(|(_, n)| *n)
}

/// Canada's provinces and territories with their postal codes.
const PROVINCES: [(&str, &str); 13] = [
    ("ab", "Alberta"),
    ("bc", "British Columbia"),
    ("mb", "Manitoba"),
    ("nb", "New Brunswick"),
    ("nl", "Newfoundland and Labrador"),
    ("ns", "Nova Scotia"),
    ("nt", "Northwest Territories"),
    ("nu", "Nunavut"),
    ("on", "Ontario"),
    ("pe", "Prince Edward Island"),
    ("qc", "Quebec"),
    ("sk", "Saskatchewan"),
    ("yt", "Yukon"),
];

/// Big and well known cities, spelled as Open-Meteo names them, for fixing
/// typos. Not a list of where weather works: every place Open-Meteo knows
/// works when spelled right.
#[rustfmt::skip]
pub const CITIES: &[&str] = &[
    // United States
    "New York", "Los Angeles", "Chicago", "Houston", "Phoenix", "Philadelphia", "San Antonio",
    "San Diego", "Dallas", "Austin", "Jacksonville", "Fort Worth", "San Jose", "Columbus",
    "Charlotte", "Indianapolis", "San Francisco", "Seattle", "Denver", "Oklahoma City",
    "Nashville", "Washington", "El Paso", "Las Vegas", "Boston", "Detroit", "Portland",
    "Louisville", "Memphis", "Baltimore", "Milwaukee", "Albuquerque", "Tucson", "Fresno",
    "Sacramento", "Mesa", "Atlanta", "Kansas City", "Colorado Springs", "Omaha", "Raleigh",
    "Miami", "Virginia Beach", "Long Beach", "Oakland", "Minneapolis", "Bakersfield", "Tulsa",
    "Tampa", "Arlington", "Wichita", "Aurora", "New Orleans", "Cleveland", "Honolulu",
    "Anaheim", "Henderson", "Orlando", "Lexington", "Stockton", "Riverside", "Irvine",
    "Corpus Christi", "Newark", "Santa Ana", "Cincinnati", "Pittsburgh", "Saint Paul",
    "Greensboro", "Jersey City", "Durham", "Lincoln", "North Las Vegas", "Plano", "Anchorage",
    "Gilbert", "Madison", "Reno", "Chandler", "St. Louis", "Chula Vista", "Buffalo",
    "Fort Wayne", "Lubbock", "St. Petersburg", "Toledo", "Laredo", "Chesapeake", "Glendale",
    "Winston-Salem", "Port St. Lucie", "Scottsdale", "Garland", "Boise", "Norfolk", "Spokane",
    "Richmond", "Fremont", "Huntsville", "Frisco", "Cape Coral", "Santa Clarita",
    "San Bernardino", "Tacoma", "Hialeah", "Baton Rouge", "Modesto", "Fontana", "McKinney",
    "Moreno Valley", "Des Moines", "Fayetteville", "Salt Lake City", "Yonkers", "Worcester",
    "Rochester", "Sioux Falls", "Little Rock", "Amarillo", "Tallahassee", "Grand Rapids",
    "Columbia", "Overland Park", "Knoxville", "Birmingham", "Chattanooga", "Providence",
    "Savannah", "Charleston", "Pasadena", "Hartford", "Syracuse", "Albany", "Burlington",
    "Fargo", "Billings", "Cheyenne", "Juneau", "Montpelier", "Concord", "Dover", "Trenton",
    "Annapolis", "Harrisburg", "Springfield", "Jackson", "Montgomery", "Bismarck", "Pierre",
    "Topeka", "Helena", "Olympia", "Salem", "Carson City", "Santa Fe", "Augusta", "Frankfort",
    "Lansing", "Ann Arbor", "Akron", "Dayton", "Shreveport", "Mobile", "Pensacola",
    "Gainesville", "Fort Lauderdale", "West Palm Beach", "Key West", "Palm Springs",
    "Santa Barbara", "Santa Monica", "Berkeley", "Palo Alto", "Eugene", "Boulder", "Provo",
    "Ogden", "Flagstaff", "Yuma", "San Juan",
    // Canada
    "Toronto", "Montreal", "Vancouver", "Calgary", "Edmonton", "Ottawa", "Winnipeg", "Quebec",
    "Hamilton", "Kitchener", "London", "Victoria", "Halifax", "Saskatoon", "Regina",
    "St. John's", "Windsor", "Kelowna", "Whitehorse", "Yellowknife", "Mississauga", "Brampton",
    "Surrey",
    // Latin America
    "Mexico City", "Guadalajara", "Monterrey", "Puebla", "Tijuana", "Cancun", "Merida",
    "Havana", "Santo Domingo", "Guatemala City", "San Salvador", "Tegucigalpa", "Managua",
    "Panama City", "Bogota", "Medellin", "Cali", "Caracas", "Quito", "Guayaquil", "Lima",
    "La Paz", "Santiago", "Buenos Aires", "Cordoba", "Rosario", "Montevideo", "Asuncion",
    "Sao Paulo", "Rio de Janeiro", "Brasilia", "Salvador", "Fortaleza", "Belo Horizonte",
    "Manaus", "Curitiba", "Recife", "Porto Alegre", "Kingston",
    // Europe
    "London", "Manchester", "Liverpool", "Leeds", "Glasgow", "Edinburgh", "Cardiff", "Belfast",
    "Bristol", "Sheffield", "Newcastle upon Tyne", "Nottingham", "Leicester", "Dublin", "Cork",
    "Paris", "Marseille", "Lyon", "Toulouse", "Nice", "Nantes", "Strasbourg", "Bordeaux",
    "Lille", "Berlin", "Hamburg", "Munich", "Cologne", "Frankfurt am Main", "Stuttgart",
    "Dusseldorf", "Dortmund", "Leipzig", "Dresden", "Hanover", "Nuremberg", "Bremen", "Madrid",
    "Barcelona", "Valencia", "Seville", "Zaragoza", "Malaga", "Bilbao", "Palma", "Lisbon",
    "Porto", "Rome", "Milan", "Naples", "Turin", "Palermo", "Genoa", "Bologna", "Florence",
    "Venice", "Amsterdam", "Rotterdam", "The Hague", "Utrecht", "Eindhoven", "Brussels",
    "Antwerp", "Ghent", "Luxembourg", "Zurich", "Geneva", "Basel", "Bern", "Lausanne", "Vienna",
    "Graz", "Salzburg", "Innsbruck", "Prague", "Brno", "Bratislava", "Budapest", "Warsaw",
    "Krakow", "Lodz", "Wroclaw", "Poznan", "Gdansk", "Copenhagen", "Aarhus", "Stockholm",
    "Gothenburg", "Malmo", "Oslo", "Bergen", "Helsinki", "Reykjavik", "Tallinn", "Riga",
    "Vilnius", "Minsk", "Kyiv", "Kharkiv", "Odesa", "Lviv", "Moscow", "Saint Petersburg",
    "Novosibirsk", "Yekaterinburg", "Kazan", "Bucharest", "Cluj-Napoca", "Sofia", "Belgrade",
    "Zagreb", "Ljubljana", "Sarajevo", "Skopje", "Tirana", "Podgorica", "Chisinau", "Athens",
    "Thessaloniki", "Nicosia", "Valletta", "Istanbul", "Ankara", "Izmir", "Antalya", "Monaco",
    // Africa and the Middle East
    "Cairo", "Alexandria", "Casablanca", "Rabat", "Marrakesh", "Tunis", "Algiers", "Tripoli",
    "Lagos", "Abuja", "Accra", "Dakar", "Abidjan", "Nairobi", "Mombasa", "Addis Ababa",
    "Dar es Salaam", "Kampala", "Kigali", "Kinshasa", "Luanda", "Johannesburg", "Cape Town",
    "Durban", "Pretoria", "Harare", "Lusaka", "Maputo", "Antananarivo", "Khartoum", "Dubai",
    "Abu Dhabi", "Doha", "Riyadh", "Jeddah", "Mecca", "Medina", "Kuwait City", "Manama",
    "Muscat", "Tehran", "Baghdad", "Damascus", "Beirut", "Amman", "Jerusalem", "Tel Aviv",
    "Baku", "Tbilisi", "Yerevan",
    // Asia and Oceania
    "Tokyo", "Osaka", "Kyoto", "Yokohama", "Nagoya", "Sapporo", "Fukuoka", "Kobe", "Hiroshima",
    "Seoul", "Busan", "Incheon", "Pyongyang", "Beijing", "Shanghai", "Guangzhou", "Shenzhen",
    "Chengdu", "Chongqing", "Wuhan", "Hangzhou", "Nanjing", "Tianjin", "Xi'an", "Hong Kong",
    "Macau", "Taipei", "Kaohsiung", "Manila", "Quezon City", "Cebu City", "Davao", "Hanoi",
    "Ho Chi Minh City", "Da Nang", "Bangkok", "Chiang Mai", "Phuket", "Phnom Penh", "Vientiane",
    "Yangon", "Kuala Lumpur", "Penang", "Singapore", "Jakarta", "Surabaya", "Bandung",
    "Denpasar", "Mumbai", "Delhi", "New Delhi", "Bengaluru", "Hyderabad", "Chennai", "Kolkata",
    "Pune", "Ahmedabad", "Jaipur", "Lucknow", "Goa", "Karachi", "Lahore", "Islamabad", "Dhaka",
    "Kathmandu", "Colombo", "Kabul", "Tashkent", "Almaty", "Astana", "Ulaanbaatar", "Sydney",
    "Melbourne", "Brisbane", "Perth", "Adelaide", "Gold Coast", "Canberra", "Hobart", "Darwin",
    "Cairns", "Auckland", "Wellington", "Christchurch", "Queenstown", "Suva",
];

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn place(args: &str) -> Place {
        let args: Vec<String> = args.split_whitespace().map(String::from).collect();
        match read(&args) {
            Ask::Place(p) => p,
            other => panic!("{args:?} read as {other:?}"),
        }
    }

    fn first(args: &str) -> (String, Vec<String>) {
        let p = place(args);
        (p.tries[0].name.clone(), p.tries[0].narrow.clone())
    }

    #[test]
    fn reads_odd_wording() {
        assert_eq!(first("Austin, TX"), ("Austin".into(), vec!["tx".into()]));
        assert_eq!(first("in paris?"), ("paris".into(), vec![]));
        assert_eq!(
            first("what's the weather like in Tokyo right now"),
            ("Tokyo".into(), vec![])
        );
        assert_eq!(
            first("whats the weather in london, uk pls"),
            ("london".into(), vec!["uk".into()])
        );
        assert_eq!(first("for @ann Berlin!!"), ("Berlin".into(), vec![]));
        assert_eq!(first("\"Seattle\" 🌧️"), ("Seattle".into(), vec![]));
        assert_eq!(first("The Hague"), ("The Hague".into(), vec![]));
        assert_eq!(first("Isle of Man"), ("Isle of Man".into(), vec![]));
        assert_eq!(
            first("Paris (Texas)"),
            ("Paris".into(), vec!["texas".into()])
        );
        assert_eq!(first("nyc"), ("New York".into(), vec!["us".into()]));
        assert_eq!(
            first("Vegas in fahrenheit"),
            ("Las Vegas".into(), vec!["us".into()])
        );
        assert_eq!(place("in paris?").key, "paris");
        for nothing in ["", "   ", "?!", "@ann", "weather", "today", "https://x.y/z"] {
            let args: Vec<String> = nothing.split_whitespace().map(String::from).collect();
            assert_eq!(read(&args), Ask::Nothing, "{nothing:?}");
        }
        assert_eq!(
            read(&["48.85,".into(), "2.35".into()]),
            Ask::Coords {
                lat: 48.85,
                lon: 2.35
            }
        );
        // A zip code is a place, not coordinates.
        assert!(matches!(read(&["90210".into()]), Ask::Place(_)));
    }

    #[test]
    fn splits_without_a_comma() {
        let p = place("austin tx");
        assert_eq!(p.tries[0].name, "austin tx");
        assert_eq!(
            p.tries[1],
            Search {
                name: "austin".into(),
                narrow: vec!["tx".into()]
            }
        );
        // A state of two words is tried before splitting it.
        let p = place("Albany New York");
        assert_eq!(
            p.tries[1],
            Search {
                name: "Albany".into(),
                narrow: vec!["new york".into()]
            }
        );
        // Not a known region: the last word, then the last two.
        let p = place("london ontario canada");
        assert_eq!(p.tries.len(), 3);
        assert_eq!(p.tries[1].name, "london ontario");
        assert_eq!(p.tries[2].name, "london");
        let p = place("la california");
        assert_eq!(
            p.tries[1],
            Search {
                name: "Los Angeles".into(),
                narrow: vec!["california".into()]
            }
        );
        assert!(place("one two three four five six").tries.len() <= MAX_SEARCHES);
    }

    #[test]
    fn fixes_typos() {
        assert_eq!(correct("Pairs"), Some("Paris"));
        assert_eq!(correct("londn"), Some("London"));
        assert_eq!(correct("tokio"), Some("Tokyo"));
        assert_eq!(correct("seatle"), Some("Seattle"));
        assert_eq!(correct("los angelos"), Some("Los Angeles"));
        assert_eq!(correct("sna francisco"), Some("San Francisco"));
        assert_eq!(correct("chicgo"), Some("Chicago"));
        assert_eq!(correct("Austin"), None);
        assert_eq!(correct("Smallville"), None);
        assert_eq!(correct("Bob"), None);
        assert_eq!(distance("ab", "ba"), 1);
        assert_eq!(fold("São  Paulo-City"), "sao paulo city");
        assert_eq!(fold("St. Louis"), "st louis");
    }

    #[test]
    fn chooses_a_place() {
        let austin = vec![
            json!({"name": "Austin", "admin1": "Minnesota", "country": "United States", "country_code": "US", "population": 24000}),
            json!({"name": "Austin", "admin1": "Texas", "country": "United States", "country_code": "US", "population": 960000}),
        ];
        let s = |n: &str, w: &[&str]| Search {
            name: n.into(),
            narrow: w.iter().map(|w| w.to_string()).collect(),
        };
        assert_eq!(
            choose(&austin, &s("Austin", &["tx"])).unwrap()["admin1"],
            "Texas"
        );
        assert_eq!(
            choose(&austin, &s("Austin", &["texs"])).unwrap()["admin1"],
            "Texas"
        );
        assert_eq!(
            choose(&austin, &s("Austin", &["usa"])).unwrap()["admin1"],
            "Minnesota"
        );
        assert_eq!(
            choose(&austin, &s("Austin", &[])).unwrap()["admin1"],
            "Minnesota"
        );
        assert!(choose(&austin, &s("Austin", &["france"])).is_none());
        assert!(sure(&austin[1], &s("Austin", &[])));

        let london = vec![
            json!({"name": "London", "admin1": "Ontario", "country": "Canada", "country_code": "CA", "population": 383822}),
        ];
        assert!(choose(&london, &s("London", &["on"])).is_some());
        assert!(choose(&london, &s("London", &["ontario canada"])).is_some());
        assert!(choose(&london, &s("London", &["ontario france"])).is_none());
        let uk = json!({"name": "London", "admin1": "England", "country": "United Kingdom", "country_code": "GB", "population": 8961989});
        assert!(fits(&uk, "uk") && fits(&uk, "england") && !fits(&uk, "usa"));

        // A tiny Tokio is not surely what "tokio" meant.
        let tokio =
            json!({"name": "Tokio", "admin1": "Texas", "country_code": "US", "population": 150});
        assert!(!sure(&tokio, &s("tokio", &[])));
        // "San Fran" starts the big city's name.
        let sf = json!({"name": "San Francisco", "country_code": "US", "population": 864816});
        assert!(sure(&sf, &s("san fran", &[])));

        let near = vec![
            json!({"name": "Londonderry", "population": 1000}),
            json!({"name": "London", "population": 8961989}),
        ];
        let short = shortened(&s("Londno", &[])).unwrap();
        assert_eq!(short.name, "Lond");
        assert_eq!(nearest(&near, &s("Londno", &[])).unwrap()["name"], "London");
        assert!(shortened(&s("Rome", &[])).is_none());
        assert_eq!(label(&uk), "London, England, United Kingdom");
    }

    #[test]
    fn writes_the_line() {
        let now = json!({"temperature_2m": 21.4, "apparent_temperature": 20.0, "relative_humidity_2m": 55,
                         "weather_code": 2, "wind_speed_10m": 16.1, "wind_direction_10m": 200});
        assert_eq!(
            line("Austin, Texas, United States", "US", &now).unwrap(),
            "Weather in Austin, Texas, United States: Partly cloudy, 71°F (21°C), feels like 68°F (20°C). Humidity 55%. Wind 10 mph (16 km/h) from the S."
        );
        assert_eq!(
            line("Paris, Île-de-France, France", "FR", &now).unwrap(),
            "Weather in Paris, Île-de-France, France: Partly cloudy, 21°C (71°F), feels like 20°C (68°F). Humidity 55%. Wind 16 km/h (10 mph) from the S."
        );
        assert!(line("Nowhere", "", &json!({})).is_none());
        assert_eq!(compass(350.0), "N");
    }
}
