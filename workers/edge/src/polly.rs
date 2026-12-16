//! Amazon Polly's Brian for all spoken alerts and redemptions. Needs the
//! Worker secrets `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (an IAM
//! user allowed `polly:SynthesizeSpeech`); `AWS_REGION` is optional.

use moomu_core::speech;
use serde_json::json;
use worker::*;

/// A short line Polly reads to show it answers.
const DEMO: &str = "Hello.";

/// The access key id and its secret, when both are set.
fn keys(env: &Env) -> Option<(String, String)> {
    let get = |k: &str| {
        env.secret(k)
            .ok()
            .map(|v| v.to_string())
            .filter(|v| !v.is_empty())
    };
    Some((get("AWS_ACCESS_KEY_ID")?, get("AWS_SECRET_ACCESS_KEY")?))
}

thread_local! {
    // Cache availability only. Never retain viewer text or audio in a shared isolate.
    static HEALTH: std::cell::Cell<Option<(bool, u64)>> = const { std::cell::Cell::new(None) };
}

fn available() -> Option<bool> {
    HEALTH.with(|h| h.get()).and_then(|(ok, at)| {
        let ttl = if ok { 3_600_000 } else { 60_000 };
        (Date::now().as_millis().saturating_sub(at) < ttl).then_some(ok)
    })
}

async fn brian(env: &Env, text: &str) -> Option<Vec<u8>> {
    keys(env)?;
    if available() == Some(false) {
        return None;
    }
    let audio = match speak(env, text).await {
        Ok(bytes) if !bytes.is_empty() => Some(bytes),
        Ok(_) => None,
        Err(e) => {
            console_warn!("Brian is unavailable: {e}");
            None
        }
    };
    HEALTH.with(|h| h.set(Some((audio.is_some(), Date::now().as_millis()))));
    audio
}

pub(crate) async fn ready(env: &Env) -> bool {
    if let Some(ok) = available() {
        return ok;
    }
    brian(env, DEMO).await.is_some()
}

/// Tips and channel rewards use the same voice, including a preview sent
/// from the dashboard. Keep alerts audible during a Polly outage.
pub(crate) async fn render(env: &Env, text: &str) -> Result<Vec<u8>> {
    if let Some(audio) = brian(env, text).await {
        return Ok(audio);
    }
    let stream = env
        .ai("AI")?
        .run_bytes(
            "@cf/deepgram/aura-2-en",
            json!({"text":text,"speaker":"draco"}),
        )
        .await?;
    let audio = Response::from_stream(stream)?.bytes().await?;
    if audio.is_empty() {
        return Err(Error::RustError("no audio".into()));
    }
    Ok(audio)
}

/// `text` read by Brian, as MP3.
async fn speak(env: &Env, text: &str) -> Result<Vec<u8>> {
    let (access, secret) = keys(env).ok_or_else(|| Error::RustError("no AWS keys".into()))?;
    let region = env
        .var("AWS_REGION")
        .map(|v| v.to_string())
        .ok()
        .filter(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .unwrap_or_else(|| "us-east-2".into());
    let host = format!("polly.{region}.amazonaws.com");
    let body = json!({
        "Engine": "standard",
        "OutputFormat": "mp3",
        "SampleRate": "22050",
        "Text": text,
        "TextType": "text",
        "VoiceId": speech::POLLY_VOICE,
    })
    .to_string();
    let date = speech::amz_date(&String::from(js_sys::Date::new_0().to_iso_string()));
    let auth = speech::aws_authorization(
        &speech::AwsRequest {
            method: "POST",
            host: &host,
            path: "/v1/speech",
            query: "",
            headers: &[("content-type", "application/json")],
            body: body.as_bytes(),
            region: &region,
            service: "polly",
            date: &date,
        },
        &access,
        &secret,
    );
    let headers = Headers::new();
    headers.set("Content-Type", "application/json")?;
    headers.set("X-Amz-Date", &date)?;
    headers.set("Authorization", &auth)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(body.into()));
    let mut res = Fetch::Request(Request::new_with_init(
        &format!("https://{host}/v1/speech"),
        &init,
    )?)
    .send()
    .await?;
    if res.status_code() != 200 {
        // Avoid logging AWS response bodies, which can include request details.
        return Err(Error::RustError(format!(
            "Polly returned HTTP {}",
            res.status_code()
        )));
    }
    res.bytes().await
}
