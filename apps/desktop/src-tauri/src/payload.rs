//! Reading binary request payloads, through one helper.
//!
//! Desktop sends bytes as a raw request body (`InvokeBody::Raw`). Android's raw bodies are not
//! supported by Tauri, so for Phase 2 the same bytes may arrive as a JSON array of numbers or as a
//! base64 string. [`body_bytes`] accepts all three, and every binary command reads its payload
//! through it. Other arguments of a binary command travel in `x-dvizh-*` request headers.

use crate::errors::{ShellError, ShellResult};
use serde_json::Value;
use tauri::http::HeaderMap;
use tauri::ipc::InvokeBody;

/// Header carrying the session id.
pub const H_SESSION: &str = "x-dvizh-session";
/// Header carrying `op_seq` for `session_write_snapshot`.
pub const H_OP_SEQ: &str = "x-dvizh-op-seq";
/// Header carrying a `meta` key.
pub const H_KEY: &str = "x-dvizh-key";
/// Header carrying a blob hash.
pub const H_HASH: &str = "x-dvizh-hash";
/// Header carrying a blob mime type.
pub const H_MIME: &str = "x-dvizh-mime";
/// Header carrying a file-handle id.
pub const H_HANDLE: &str = "x-dvizh-handle";

/// Turns a request body into bytes.
///
/// # Errors
///
/// `invalid_argument` when the body is JSON of any other shape, a number outside `0..=255`, or
/// malformed base64.
pub fn body_bytes(body: &InvokeBody) -> ShellResult<Vec<u8>> {
    match body {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(value) => json_bytes(value),
    }
}

fn json_bytes(value: &Value) -> ShellResult<Vec<u8>> {
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| {
                item.as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| ShellError::invalid("byte array holds a non-byte value"))
            })
            .collect(),
        Value::String(text) => decode_base64(text),
        _ => Err(ShellError::invalid("the payload is not binary")),
    }
}

/// Decodes standard-alphabet base64 (padding optional, whitespace not allowed).
///
/// # Errors
///
/// `invalid_argument` for characters outside the alphabet, misplaced padding, or an impossible
/// length.
pub fn decode_base64(text: &str) -> ShellResult<Vec<u8>> {
    let malformed = || ShellError::invalid("malformed base64");
    let trimmed = text.trim_end_matches('=');
    if text.len() - trimmed.len() > 2
        || (!text.len().is_multiple_of(4) && text.len() != trimmed.len())
    {
        return Err(malformed());
    }
    let mut out = Vec::with_capacity(trimmed.len() * 3 / 4);
    let mut accumulator: u32 = 0;
    let mut bits = 0u32;
    for byte in trimmed.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(malformed()),
        };
        accumulator = (accumulator << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(u8::try_from((accumulator >> bits) & 0xFF).map_err(|_| malformed())?);
        }
    }
    // A trailing group of one character cannot encode a byte; leftover bits must be zero.
    if trimmed.len() % 4 == 1 || (accumulator & ((1 << bits) - 1)) != 0 {
        return Err(malformed());
    }
    Ok(out)
}

/// A required header as text.
///
/// # Errors
///
/// `invalid_argument` when the header is missing or not visible ASCII.
pub fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> ShellResult<&'a str> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ShellError::invalid(format!("missing or invalid header {name}")))
}

/// A required header as an unsigned 32-bit integer.
///
/// # Errors
///
/// `invalid_argument` when the header is missing or not decimal digits.
pub fn header_u32(headers: &HeaderMap, name: &str) -> ShellResult<u32> {
    header_str(headers, name)?
        .parse()
        .map_err(|_| ShellError::invalid(format!("header {name} is not a number")))
}

/// A required header as a signed 64-bit integer.
///
/// # Errors
///
/// `invalid_argument` when the header is missing or not a decimal integer.
pub fn header_i64(headers: &HeaderMap, name: &str) -> ShellResult<i64> {
    header_str(headers, name)?
        .parse()
        .map_err(|_| ShellError::invalid(format!("header {name} is not a number")))
}

/// Prefixes `data` with a presence flag: `[1, ...data]` or `[0]`. Lets a binary response say
/// "nothing there" without raising an error.
#[must_use]
pub fn optional_bytes(data: Option<Vec<u8>>) -> Vec<u8> {
    match data {
        Some(mut bytes) => {
            bytes.insert(0, 1);
            bytes
        }
        None => vec![0],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tauri::http::{HeaderName, HeaderValue};

    #[test]
    fn raw_bodies_pass_through_byte_for_byte() {
        let all: Vec<u8> = (0..=255).collect();
        assert_eq!(body_bytes(&InvokeBody::Raw(all.clone())).unwrap(), all);
        assert!(body_bytes(&InvokeBody::Raw(vec![])).unwrap().is_empty());
    }

    #[test]
    fn number_arrays_decode_for_android() {
        let body = InvokeBody::Json(json!([0, 1, 127, 128, 255]));
        assert_eq!(body_bytes(&body).unwrap(), vec![0, 1, 127, 128, 255]);
        for bad in [
            json!([256]),
            json!([-1]),
            json!([1.5]),
            json!(["a"]),
            json!([null]),
        ] {
            assert_eq!(
                body_bytes(&InvokeBody::Json(bad)).unwrap_err().code(),
                "invalid_argument"
            );
        }
    }

    #[test]
    fn base64_strings_decode_for_android() {
        let cases: [(&str, &[u8]); 7] = [
            ("", b""),
            ("Zg==", b"f"),
            ("Zg", b"f"),
            ("Zm8=", b"fo"),
            ("Zm9v", b"foo"),
            ("Zm9vYg==", b"foob"),
            ("/+8A", &[0xFF, 0xEF, 0x00]),
        ];
        for (text, expected) in cases {
            let decoded = body_bytes(&InvokeBody::Json(json!(text))).unwrap();
            assert_eq!(decoded, expected, "{text:?}");
        }
    }

    #[test]
    fn base64_round_trips_every_byte_value() {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let data: Vec<u8> = (0..=255).chain(0..=100).collect();
        let mut encoded = String::new();
        for chunk in data.chunks(3) {
            let value = chunk
                .iter()
                .enumerate()
                .fold(0u32, |acc, (i, b)| acc | (u32::from(*b) << (16 - 8 * i)));
            for index in 0..=chunk.len() {
                encoded.push(ALPHABET[((value >> (18 - 6 * index)) & 63) as usize] as char);
            }
            for _ in chunk.len()..3 {
                encoded.push('=');
            }
        }
        assert_eq!(decode_base64(&encoded).unwrap(), data);
    }

    #[test]
    fn rejects_malformed_base64() {
        for bad in [
            "Z", "Zg=", "Zg===", "Z=g=", "Zm9v!", "Zm 9v", "Zh==", "====", "A",
        ] {
            assert_eq!(
                decode_base64(bad).unwrap_err().code(),
                "invalid_argument",
                "{bad:?}"
            );
        }
    }

    #[test]
    fn rejects_non_binary_json() {
        for bad in [json!({"a": 1}), json!(5), json!(null), json!(true)] {
            assert_eq!(
                body_bytes(&InvokeBody::Json(bad)).unwrap_err().code(),
                "invalid_argument"
            );
        }
    }

    #[test]
    fn reads_typed_headers() {
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static(H_SESSION),
            HeaderValue::from_static("42"),
        );
        headers.insert(
            HeaderName::from_static(H_OP_SEQ),
            HeaderValue::from_static("-7"),
        );
        headers.insert(
            HeaderName::from_static(H_KEY),
            HeaderValue::from_static("title"),
        );
        assert_eq!(header_u32(&headers, H_SESSION).unwrap(), 42);
        assert_eq!(header_i64(&headers, H_OP_SEQ).unwrap(), -7);
        assert_eq!(header_str(&headers, H_KEY).unwrap(), "title");
        assert!(
            header_u32(&headers, H_OP_SEQ).is_err(),
            "negative is not u32"
        );
        assert!(header_str(&headers, H_HASH).is_err(), "missing header");
        headers.insert(
            HeaderName::from_static(H_HASH),
            HeaderValue::from_static("4x"),
        );
        assert!(header_u32(&headers, H_HASH).is_err());
    }

    #[test]
    fn optional_bytes_carries_a_presence_flag() {
        assert_eq!(optional_bytes(None), vec![0]);
        assert_eq!(optional_bytes(Some(vec![])), vec![1]);
        assert_eq!(optional_bytes(Some(vec![9, 8])), vec![1, 9, 8]);
    }
}
