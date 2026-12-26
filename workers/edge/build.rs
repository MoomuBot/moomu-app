//! Embeds the website and dashboard (built by `npm run build:site` into
//! `site/dist`) into the Worker, so one upload carries everything. Files the
//! overlays need from the site (their fonts, the bot's pictures) live in
//! `static/` beside this file.
//!
//! HTML, code and page chunks deploy together so they reference the same build.
//!
//! When `site/dist` has not been built (for example `cargo clippy` alone), each
//! file is replaced by a short note so the Worker still compiles.

use sha2::{Digest, Sha256};
use std::{env, fs, path::Path};

/// Files the Worker serves from the site build (see site/vite.config.ts).
const FILES: &[&str] = &[
    "index.html",
    "assets/dusk.webp",
    "assets/broadcast.webp",
    "assets/tour-overview.webp",
    "assets/tour-alerts.webp",
    "assets/tour-commands.webp",
    "assets/tour-analytics.webp",
    "assets/moomu-glass.webp",
    "assets/moomu-share.jpg",
    "assets/chat.webp",
    "assets/control.webp",
    "assets/chat-icon.webp",
    "assets/control-icon.webp",
    "assets/index.css",
    "favicon.svg",
    "favicon.ico",
    "apple-touch-icon.png",
    "fonts/jetbrains-mono-wght.woff2",
    "fonts/LICENSE-JetBrainsMono.txt",
    "fonts/plus-jakarta-sans-latin-wght.woff2",
    "fonts/plus-jakarta-sans-latin-ext-wght.woff2",
    "fonts/LICENSE-PlusJakartaSans.txt",
];

/// Files the Worker serves from `static/`.
const STATIC: &[&str] = &[
    "moomubot.png",
    "mod-badge.png",
    "fonts/inter-latin-wght.woff2",
    "fonts/LICENSE-Inter.txt",
    "fonts/geist-mono-wght.woff2",
    "fonts/LICENSE-Geist.txt",
    "fonts/stack-sans-text-400.woff2",
    "fonts/stack-sans-text-500.woff2",
    "fonts/stack-sans-headline-600.woff2",
    "fonts/LICENSE-StackSans.txt",
];

/// Files that `index.html` links with a version, so browsers can keep them
/// for a year and still fetch a new build at once.
const VERSIONED: &[&str] = &["/assets/index.css"];

/// Every file in a served folder must be listed, or its address would fall
/// through to the channel pages (as `/moomubot.png` once did).
fn check_listed(root: &str, dir: &Path, prefix: &str, list: &[&str]) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let name = format!("{prefix}{}", e.file_name().to_string_lossy());
        if e.path().is_dir() {
            check_listed(root, &e.path(), &format!("{name}/"), list);
        } else if !list.contains(&name.as_str()) {
            panic!("{root}/{name} is not served: add it to build.rs and to src/web.rs");
        }
    }
}

fn copy(from: &Path, files: &[&str], out: &Path) {
    println!("cargo:rerun-if-changed={}", from.display());
    for f in files {
        let src = from.join(f);
        println!("cargo:rerun-if-changed={}", src.display());
        let dst = out.join(f);
        fs::create_dir_all(dst.parent().unwrap()).unwrap();
        let bytes = fs::read(&src)
            .unwrap_or_else(|_| b"The site is not built. Run npm run build:site.".to_vec());
        fs::write(&dst, bytes).unwrap();
    }
}

fn main() {
    let here = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).to_path_buf();
    let public = here.join("../../site/public");
    let fixed = here.join("static");
    println!("cargo:rerun-if-changed={}", public.display());
    check_listed("site/public", &public, "", FILES);
    check_listed("workers/edge/static", &fixed, "", STATIC);
    for f in STATIC {
        assert!(!FILES.contains(f), "{f} is listed twice in build.rs");
    }
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("web");
    let dist = here.join("../../site/dist");
    copy(&dist, FILES, &out);
    copy(&fixed, STATIC, &out);

    // Only compiled modules in this build are addressable. No filesystem
    // lookup or fallback to HTML for a missing module at runtime.
    let dir = dist.join("assets/chunks");
    let mut chunks = String::new();
    if dir.exists() {
        let mut names = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        names.sort();
        for name in names {
            assert!(
                name.ends_with(".js")
                    && name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            );
            let file = format!("assets/chunks/{name}");
            copy(&dist, &[&file], &out);
            chunks.push_str(&format!(
                "\"/{file}\" => Some(web_file!(\"{file}\").as_slice()),\n"
            ));
        }
    }
    let chunks = if chunks.is_empty() {
        "{ let _ = path; None }".to_string()
    } else {
        format!("match path {{\n{chunks}_ => None }}")
    };
    fs::write(out.join("chunks.rs"), chunks).unwrap();

    // Point index.html at versioned CSS. Vite versions the modules.
    let index_path = out.join("index.html");
    let mut index = fs::read_to_string(&index_path).unwrap();
    for f in VERSIONED {
        let bytes = fs::read(out.join(f.trim_start_matches('/'))).unwrap();
        let version = &hex(&Sha256::digest(&bytes))[..12];
        index = index.replace(&format!("\"{f}\""), &format!("\"{f}?v={version}\""));
    }
    fs::write(&index_path, &index).unwrap();

    // The page's Content-Security-Policy allows its one inline script (the
    // theme, applied before paint) by hash, and no other inline script.
    let hashes: Vec<String> = inline_scripts(&index)
        .map(|s| format!("'sha256-{}'", base64(&Sha256::digest(s.as_bytes()))))
        .collect();
    fs::write(out.join("script-hashes.txt"), hashes.join(" ")).unwrap();
}

/// The bodies of `<script>` tags without attributes.
fn inline_scripts(html: &str) -> impl Iterator<Item = &str> {
    html.split("<script>")
        .skip(1)
        .filter_map(|rest| rest.split_once("</script>").map(|(body, _)| body))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ABC[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}
