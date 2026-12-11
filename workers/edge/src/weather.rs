//! `!weather` in the channel's Durable Object: Open-Meteo's place search and
//! current weather, both free and keyless. Reading what chat typed, typo
//! fixes and the reply are in `moomu_core::weather`.
//!
//! Chat cannot use it to hammer Open-Meteo: places found are kept for a
//! month and the weather at a spot for ten minutes, one `!weather` makes at
//! most a few searches (see `moomu_core::weather::MAX_SEARCHES`), and a channel may reach the services only
//! [`CALLS_PER_HOUR`] times an hour. Answers kept from before still work
//! past that.

use moomu_core::weather::{self as core, Ask, Place, Search};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::channel::ChannelDo;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS weather_cache (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS weather_calls (
    at INTEGER NOT NULL
);
";

/// Calls to Open-Meteo one channel may make in an hour.
pub(crate) const CALLS_PER_HOUR: i64 = 120;
/// How long a place found is kept.
const PLACE_TTL_MS: i64 = 30 * 86_400_000;
/// How long "no such place" is kept.
const MISSING_TTL_MS: i64 = 6 * 3_600_000;
/// How long the weather at one spot is kept (Open-Meteo updates every 15
/// minutes).
const NOW_TTL_MS: i64 = 10 * 60_000;
/// Answers kept per channel; the oldest go first.
const MAX_KEPT: i64 = 400;
/// Places asked for per search, so a state or country can narrow them.
const RESULTS: u32 = 30;

const DOWN: &str = "The weather service did not answer. Try again in a minute.";
const BUSY: &str = "Chat has checked a lot of weather this hour. Try again in a few minutes.";

/// A place to give the weather for.
#[derive(Serialize, Deserialize, Clone)]
struct Spot {
    label: String,
    lat: f64,
    lon: f64,
    #[serde(default)]
    cc: String,
}

#[derive(Deserialize)]
struct ValueRow {
    value: String,
    at: f64,
}

#[derive(Deserialize)]
struct CountRow {
    n: f64,
}

/// Why a lookup stopped.
enum Stop {
    Down,
    Busy,
}

impl ChannelDo {
    /// Answer `!weather`. Always says something.
    pub(crate) async fn weather(&self, args: &[String], now: i64) -> String {
        match self.weather_inner(args, now).await {
            Ok(line) => line,
            Err(Stop::Down) => DOWN.into(),
            Err(Stop::Busy) => BUSY.into(),
        }
    }

    async fn weather_inner(&self, args: &[String], now: i64) -> std::result::Result<String, Stop> {
        let spot = match core::read(args) {
            Ask::Nothing => {
                return Ok(
                    "Ask for a place, such as !weather Paris or !weather Austin, Texas.".into(),
                )
            }
            Ask::Coords { lat, lon } => Spot {
                label: format!("{lat:.2}, {lon:.2}"),
                lat,
                lon,
                cc: String::new(),
            },
            Ask::Place(p) => {
                let found = match self.kept(&format!("p:{}", p.key), now) {
                    Some(v) if v.is_empty() => None,
                    Some(v) => match serde_json::from_str(&v) {
                        Ok(s) => Some(s),
                        Err(_) => self.find_and_keep(&p, now).await?,
                    },
                    None => self.find_and_keep(&p, now).await?,
                };
                match found {
                    Some(s) => s,
                    None => return Ok(missing(&p)),
                }
            }
        };
        let at = format!("w:{:.2},{:.2}", spot.lat, spot.lon);
        let current = match self
            .kept(&at, now)
            .and_then(|v| serde_json::from_str::<Value>(&v).ok())
        {
            Some(v) => v,
            None => {
                let url = self.lookup_url(
                    "weather",
                    format!(
                        "https://api.open-meteo.com/v1/forecast?latitude={:.4}&longitude={:.4}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m&wind_speed_unit=kmh",
                        spot.lat, spot.lon
                    ),
                );
                let v = self.call(&url, now).await?;
                let current = v["current"].clone();
                if current.is_object() {
                    self.keep(&at, &current.to_string(), now);
                }
                current
            }
        };
        Ok(core::line(&spot.label, &spot.cc, &current)
            .unwrap_or_else(|| "The weather service sent nothing for that place.".into()))
    }

    /// Find a place and remember the answer, "none" included.
    async fn find_and_keep(&self, p: &Place, now: i64) -> std::result::Result<Option<Spot>, Stop> {
        let spot = self.find(p, now).await?.and_then(|r| {
            Some(Spot {
                label: core::label(&r),
                lat: r["latitude"].as_f64()?,
                lon: r["longitude"].as_f64()?,
                cc: r["country_code"].as_str().unwrap_or("").to_string(),
            })
        });
        let kept = match &spot {
            Some(s) => serde_json::to_string(s).unwrap_or_default(),
            None => String::new(),
        };
        self.keep(&format!("p:{}", p.key), &kept, now);
        Ok(spot)
    }

    /// The likeliest place for what chat typed: each way of reading it in
    /// turn, then a famous city spelled almost the same, then the closest
    /// spelling among places that start the same, then the best loose
    /// match seen on the way.
    async fn find(&self, p: &Place, now: i64) -> std::result::Result<Option<Value>, Stop> {
        let mut loose: Option<Value> = None;
        // The biggest place of the name, for a narrowing that fit nothing.
        let mut biggest: Option<Value> = None;
        for s in &p.tries {
            let results = self.search(&s.name, now).await?;
            match core::choose(&results, s) {
                Some(r) if core::sure(r, s) => return Ok(Some(r.clone())),
                Some(r) => {
                    loose.get_or_insert_with(|| r.clone());
                }
                None => {
                    if let Some(r) = results.first() {
                        biggest.get_or_insert_with(|| r.clone());
                    }
                }
            }
        }
        // A misspelt big city: "pairs", "londn", "austn texas". The most
        // split reading first, so its state or country still narrows it.
        if let Some((fixed, s)) = p
            .tries
            .iter()
            .rev()
            .find_map(|s| core::correct(&s.name).map(|c| (c, s)))
        {
            let fixed = Search {
                name: fixed.into(),
                narrow: s.narrow.clone(),
            };
            let results = self.search(&fixed.name, now).await?;
            if let Some(r) = core::choose(&results, &fixed)
                .or_else(|| results.first().filter(|_| s.narrow.is_empty()))
            {
                return Ok(Some(r.clone()));
            }
        }
        if loose.is_some() {
            return Ok(loose);
        }
        // A slip near the end of a smaller place's name: search its start
        // and take the closest spelling.
        if let Some(last) = p.tries.last() {
            if let Some(short) = core::shortened(last) {
                let results = self.search(&short.name, now).await?;
                if let Some(r) = core::nearest(&results, last) {
                    return Ok(Some(r.clone()));
                }
            }
        }
        // A narrowing that fit nothing: the biggest place of that name,
        // named in the reply so chat can see which it is.
        Ok(biggest)
    }

    /// One place search, kept for later so typing it again costs nothing.
    async fn search(&self, name: &str, now: i64) -> std::result::Result<Vec<Value>, Stop> {
        let key = search_key(name);
        if let Some(v) = self.kept(&key, now) {
            if let Ok(r) = serde_json::from_str(&v) {
                return Ok(r);
            }
        }
        let enc = moomu_core::auth::encode(name.trim());
        let url = self.lookup_url(
            &format!("geo/{enc}"),
            format!("https://geocoding-api.open-meteo.com/v1/search?name={enc}&count={RESULTS}&language=en&format=json"),
        );
        let v = self.call(&url, now).await?;
        let results: Vec<Value> = v["results"]
            .as_array()
            .map(|r| r.iter().map(slim).collect())
            .unwrap_or_default();
        self.keep(
            &key,
            &serde_json::to_string(&results).unwrap_or_else(|_| "[]".into()),
            now,
        );
        Ok(results)
    }

    /// GET Open-Meteo within this channel's hourly allowance.
    async fn call(&self, url: &str, now: i64) -> std::result::Result<Value, Stop> {
        let _ = self.sql.exec(
            "DELETE FROM weather_calls WHERE at < ?",
            vec![(now - 3_600_000).into()],
        );
        let used = self
            .sql
            .exec("SELECT COUNT(*) AS n FROM weather_calls", None)
            .and_then(|c| c.one::<CountRow>())
            .map(|r| r.n as i64)
            .unwrap_or(CALLS_PER_HOUR);
        if used >= CALLS_PER_HOUR {
            return Err(Stop::Busy);
        }
        let _ = self.sql.exec(
            "INSERT INTO weather_calls (at) VALUES (?)",
            vec![now.into()],
        );
        self.lookup_json(url).await.ok_or(Stop::Down)
    }

    /// A kept answer still fresh enough to use.
    fn kept(&self, key: &str, now: i64) -> Option<String> {
        let row = self
            .sql
            .exec(
                "SELECT value, at FROM weather_cache WHERE key = ?",
                vec![key.into()],
            )
            .ok()?
            .to_array::<ValueRow>()
            .ok()?
            .into_iter()
            .next()?;
        let ttl = if key.starts_with("w:") {
            NOW_TTL_MS
        } else if row.value.is_empty() || row.value == "[]" {
            MISSING_TTL_MS
        } else {
            PLACE_TTL_MS
        };
        (now - (row.at as i64) < ttl).then_some(row.value)
    }

    /// Keep an answer, letting the oldest go past [`MAX_KEPT`].
    fn keep(&self, key: &str, value: &str, now: i64) {
        let _ = self.sql.exec(
            "INSERT INTO weather_cache (key, value, at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at",
            vec![key.into(), value.into(), now.into()],
        );
        let _ = self.sql.exec(
            "DELETE FROM weather_cache WHERE key NOT IN
             (SELECT key FROM weather_cache ORDER BY at DESC LIMIT ?)",
            vec![MAX_KEPT.into()],
        );
    }
}

fn search_key(name: &str) -> String {
    format!("s:{}", core::fold(name))
}

/// Only what choosing and naming a place reads, so kept answers stay small.
fn slim(r: &Value) -> Value {
    let mut out = serde_json::Map::new();
    for k in [
        "name",
        "latitude",
        "longitude",
        "admin1",
        "admin2",
        "admin3",
        "country",
        "country_code",
        "population",
    ] {
        if !r[k].is_null() {
            out.insert(k.into(), r[k].clone());
        }
    }
    Value::Object(out)
}

fn missing(p: &Place) -> String {
    format!(
        "Could not find a place called {}. Try a bigger town nearby, or add the state or country after a comma.",
        p.shown
    )
}
