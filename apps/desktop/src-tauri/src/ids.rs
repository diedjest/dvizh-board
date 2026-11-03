//! Board and handle identifiers.
//!
//! A board id is `board:<ULID>`, the same shape `@dvizh/schema` validates. The container layer needs
//! it for exactly one reason: the file name is the board id (ARCHITECTURE.md section 15.2), so the
//! id is validated strictly. That check is also what keeps every path the shell builds inside the
//! boards directory. Nothing else about the document is known here.

use crate::errors::{ShellError, ShellResult};
use std::time::{SystemTime, UNIX_EPOCH};

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const BOARD_PREFIX: &str = "board:";
const ULID_LEN: usize = 26;

/// True when `value` is a canonical ULID: 26 upper-case Crockford characters, the first 0-7.
#[must_use]
pub fn is_ulid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == ULID_LEN
        && matches!(bytes.first(), Some(b'0'..=b'7'))
        && bytes.iter().all(|b| CROCKFORD.contains(b))
}

/// Validates `board:<ULID>` and returns the ULID part (used as the file stem).
///
/// # Errors
///
/// `invalid_argument` when the id has any other shape.
pub fn board_stem(id: &str) -> ShellResult<&str> {
    match id.strip_prefix(BOARD_PREFIX) {
        Some(stem) if is_ulid(stem) => Ok(stem),
        _ => Err(ShellError::invalid("malformed board id")),
    }
}

/// The board id for a file stem, or `None` when the stem is not a ULID.
#[must_use]
pub fn board_id_from_stem(stem: &str) -> Option<String> {
    is_ulid(stem).then(|| format!("{BOARD_PREFIX}{stem}"))
}

/// Generates a fresh ULID. Randomness comes from SQLite's `randomblob`, which is seeded from the
/// operating system, so the shell needs no random-number dependency.
///
/// # Errors
///
/// `database` / `internal` when SQLite cannot be opened or returns unexpected data.
pub fn new_ulid() -> ShellResult<String> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ShellError::Internal("system clock is before 1970".into()))?
        .as_millis();
    let connection = rusqlite::Connection::open_in_memory()?;
    let random: Vec<u8> = connection.query_row("SELECT randomblob(10)", [], |row| row.get(0))?;
    let random: [u8; 10] = random
        .try_into()
        .map_err(|_| ShellError::Internal("randomblob returned the wrong length".into()))?;
    Ok(encode_ulid(millis, random))
}

/// Generates a fresh board id.
///
/// # Errors
///
/// See [`new_ulid`].
pub fn new_board_id() -> ShellResult<String> {
    Ok(format!("{BOARD_PREFIX}{}", new_ulid()?))
}

/// Encodes a 48-bit millisecond timestamp and 80 random bits as a ULID.
#[must_use]
pub fn encode_ulid(millis: u128, random: [u8; 10]) -> String {
    let mut low: u128 = 0;
    for byte in random {
        low = (low << 8) | u128::from(byte);
    }
    let value = ((millis & 0xFFFF_FFFF_FFFF) << 80) | low;
    let mut out = [0u8; ULID_LEN];
    for (index, slot) in out.iter_mut().enumerate() {
        let shift = 5 * (ULID_LEN - 1 - index);
        *slot = CROCKFORD[usize::try_from((value >> shift) & 0x1F).unwrap_or(0)];
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_canonical_board_ids() {
        let id = "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B";
        assert_eq!(board_stem(id).unwrap(), "01JC8Z3Q5R7T9V1W2X3Y4Z5A6B");
        assert_eq!(
            board_id_from_stem("01JC8Z3Q5R7T9V1W2X3Y4Z5A6B").as_deref(),
            Some(id)
        );
    }

    #[test]
    fn rejects_anything_that_could_escape_the_boards_directory() {
        for bad in [
            "",
            "board:",
            "board:../../x",
            "board:..\\x",
            "page:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B",
            "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6",   // 25 chars
            "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6BC", // 27 chars
            "board:01jc8z3q5r7t9v1w2x3y4z5a6b",  // lower case
            "board:81JC8Z3Q5R7T9V1W2X3Y4Z5A6B",  // first char above 7
            "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6U",  // U is not Crockford
            "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B.dvizh",
            "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B\0",
            "C:board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B",
        ] {
            assert!(board_stem(bad).is_err(), "{bad:?} must be rejected");
        }
    }

    #[test]
    fn encodes_the_ulid_specification_example_layout() {
        // All zero is the smallest ULID; all ones in the timestamp gives first char 7.
        assert_eq!(encode_ulid(0, [0; 10]), "00000000000000000000000000");
        let max_time = encode_ulid(0xFFFF_FFFF_FFFF, [0xFF; 10]);
        assert_eq!(max_time, "7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
        assert!(is_ulid(&max_time));
        // The timestamp occupies the first ten characters: one millisecond changes only them.
        let a = encode_ulid(1, [0; 10]);
        assert_eq!(a, "00000000010000000000000000");
    }

    #[test]
    fn generated_ids_are_valid_and_unique() {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..200 {
            let id = new_board_id().unwrap();
            assert!(board_stem(&id).is_ok(), "{id}");
            assert!(seen.insert(id), "duplicate id");
        }
    }

    #[test]
    fn generated_ids_sort_by_creation_time() {
        let first = new_ulid().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let second = new_ulid().unwrap();
        assert!(first[..10] < second[..10], "{first} then {second}");
    }
}
