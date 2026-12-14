//! Gallery files carry their own still poster so browsing never starts video
//! downloads. Ignore file names and browser-supplied MIME types.
use moomu_core::media::{max_size, sniff, MAX_VIDEO};
use std::ops::Range;

const MAX_PREVIEW: usize = 256_000;
pub(super) const MAX_UPLOAD: usize = 4 + MAX_PREVIEW + MAX_VIDEO;

pub(super) struct Upload<'a> {
    pub preview: &'a [u8],
    pub file: &'a [u8],
    pub ext: &'static str,
}

// Reject oversized frames before offering them to a reviewer's browser.
fn dimensions(width: u32, height: u32, max: u32) -> bool {
    width > 0
        && height > 0
        && width <= max
        && height <= max
        && width.saturating_mul(height) <= 32_000_000
}

fn jpeg(bytes: &[u8], max: u32) -> bool {
    if !bytes.starts_with(b"\xff\xd8") || !bytes.ends_with(b"\xff\xd9") {
        return false;
    }
    let mut rest = &bytes[2..];
    while rest.len() >= 9 && rest[0] == 0xff {
        if rest[1] == 0xff {
            rest = &rest[1..];
            continue;
        }
        let len = u16::from_be_bytes([rest[2], rest[3]]) as usize;
        if len < 2 || len + 2 > rest.len() {
            return false;
        }
        if matches!(rest[1], 0xc0..=0xc2) {
            let h = u16::from_be_bytes([rest[5], rest[6]]);
            let w = u16::from_be_bytes([rest[7], rest[8]]);
            return len >= 8 && dimensions(w.into(), h.into(), max);
        }
        rest = &rest[2 + len..];
    }
    false
}

fn webp(data: &[u8]) -> bool {
    if data.len() < 30
        || u32::from_le_bytes(data[4..8].try_into().unwrap()) as usize != data.len() - 8
    {
        return false;
    }
    let le = |p| u16::from_le_bytes([data[p], data[p + 1]]) as u32;
    let (w, h) = match &data[12..16] {
        b"VP8 " if data[23..26] == [0x9d, 0x01, 0x2a] => (le(26) & 0x3fff, le(28) & 0x3fff),
        b"VP8L" if data[20] == 0x2f => {
            let packed = u32::from_le_bytes(data[21..25].try_into().unwrap());
            ((packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1)
        }
        b"VP8X" if data[20] & 2 == 0 => (
            le(24) + ((data[26] as u32) << 16) + 1,
            le(27) + ((data[29] as u32) << 16) + 1,
        ),
        _ => return false,
    };
    dimensions(w, h, 8192)
}

fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|window| window == needle)
}

// Browser decoding and operator review are separate. These checks distinguish
// the allowed containers, including video tracks vs audio-only MP4 / WebM.
fn supported(file: &[u8], ext: &str) -> bool {
    match ext {
        "jpg" => jpeg(file, 8192),
        "png"
            if file.len() >= 45
                && &file[8..16] == b"\0\0\0\rIHDR"
                && file.ends_with(b"IEND\xaeB\x60\x82") =>
        {
            let read = |i| u32::from_be_bytes(file[i..i + 4].try_into().unwrap());
            dimensions(read(16), read(20), 8192)
                && !contains(&file[..file.len().min(1024)], b"acTL")
        }
        "webp" => webp(file),
        "mp4" => contains(file, b"moov") && contains(file, b"vide") && contains(file, b"mdat"),
        "webm" => contains(&file[..file.len().min(128)], b"webm") && contains(file, b"V_"),
        _ => false,
    }
}

/// Wire layout: poster length (big-endian u32), JPEG poster, original file.
pub(super) fn unpack(body: &[u8]) -> Option<Upload<'_>> {
    let n = u32::from_be_bytes(body.get(..4)?.try_into().ok()?) as usize;
    if n > MAX_PREVIEW || body.len() <= 4 + n || body.len() > MAX_UPLOAD {
        return None;
    }
    let (preview, file) = body[4..].split_at(n);
    let (_, ext, _) = sniff(file)?;
    (file.len() <= max_size(ext) && jpeg(preview, 768) && supported(file, ext)).then_some(Upload {
        preview,
        file,
        ext,
    })
}

/// A single HTTP byte range, represented with an exclusive upper bound.
pub(super) fn byte_range(header: &str, size: usize) -> Option<Range<usize>> {
    let (from, to) = header.trim().strip_prefix("bytes=")?.split_once('-')?;
    let number = |s: &str| {
        if s.bytes().all(|b| b.is_ascii_digit()) {
            s.parse::<usize>().ok()
        } else {
            None
        }
    };
    let (start, end) = if from.is_empty() {
        (size.saturating_sub(number(to)?), size)
    } else {
        (
            number(from)?,
            if to.is_empty() {
                size
            } else {
                number(to)?.saturating_add(1).min(size)
            },
        )
    };
    (start < end).then_some(start..end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_single_video_seeks() {
        for (header, expected) in [
            ("bytes=0-0", 0..1),
            ("bytes=7-", 7..10),
            ("bytes=-4", 6..10),
            ("bytes=-30", 0..10),
            ("bytes=2-20", 2..10),
        ] {
            assert_eq!(byte_range(header, 10), Some(expected));
        }
        for header in [
            "bytes=10-",
            "bytes=-0",
            "bytes=8-5",
            "bytes=0-2,5-6",
            "seconds=0-1",
            "bytes=+1-",
            "bytes=--4",
            "bytes=-",
        ] {
            assert_eq!(byte_range(header, 10), None);
        }
    }

    #[test]
    fn rejects_malformed_or_unsupported_files() {
        for body in [
            &b""[..],
            b"\xff\xff\xff\xffquick",
            b"\x00\x00\x00\x03jpg\xff\xd8\xff",
            b"not a photo",
        ] {
            assert!(unpack(body).is_none());
        }
        assert!(!supported(b"\0\0\0\x20ftypisom\0\0\0\0moovmdat", "mp4"));
        assert!(!supported(b"\x1a\x45\xdf\xa3webmA_OPUS", "webm"));
        assert!(!supported(b"\xff\xd8\xff\xd9", "jpg"));
    }

    #[test]
    fn lossless_webp_checks_high_bits_of_the_height() {
        let mut file = [0; 30];
        file[..16].copy_from_slice(b"RIFF\x16\0\0\0WEBPVP8L");
        file[20] = 0x2f;
        assert!(webp(&file));
        file[24] = 0x08;
        assert!(!webp(&file));
    }
}
