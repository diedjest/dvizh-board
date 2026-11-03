//! The binary frame used by commands that move several byte strings in one IPC message
//! (`session_load`, `session_append_ops`, `session_unsynced_ops`).
//!
//! ```text
//! frame := count:u32le  part*count
//! part  := length:u32le  bytes*length
//! ```
//!
//! Part 0 is always a small UTF-8 JSON header describing container-level facts (ids, sequence
//! numbers, timestamps). The remaining parts are document bytes that the shell copies and never
//! interprets (ADR-014). `packages/platform-tauri/src/frame.ts` implements the same format and both
//! sides test against the same golden vector.

use crate::errors::{ShellError, ShellResult};

/// Upper bound on parts in one frame. Rejects a hostile count before any allocation.
pub const MAX_PARTS: usize = 1 << 20;

/// Appends parts into one buffer without an intermediate copy of the part list.
pub struct FrameWriter {
    buffer: Vec<u8>,
    declared: usize,
    written: usize,
}

impl FrameWriter {
    /// Starts a frame that will hold exactly `parts` parts and about `payload_hint` payload bytes.
    ///
    /// # Errors
    ///
    /// `too_large` when `parts` exceeds [`MAX_PARTS`].
    pub fn new(parts: usize, payload_hint: usize) -> ShellResult<Self> {
        if parts > MAX_PARTS {
            return Err(ShellError::TooLarge("too many parts in one frame".into()));
        }
        let count =
            u32::try_from(parts).map_err(|_| ShellError::TooLarge("too many parts".into()))?;
        let mut buffer = Vec::with_capacity(4 + parts * 4 + payload_hint);
        buffer.extend_from_slice(&count.to_le_bytes());
        Ok(Self {
            buffer,
            declared: parts,
            written: 0,
        })
    }

    /// Appends one part.
    ///
    /// # Errors
    ///
    /// `too_large` when the part exceeds 4 GiB, `internal` when more parts than declared are pushed.
    pub fn push(&mut self, part: &[u8]) -> ShellResult<()> {
        if self.written >= self.declared {
            return Err(ShellError::Internal(
                "frame has more parts than declared".into(),
            ));
        }
        let length = u32::try_from(part.len())
            .map_err(|_| ShellError::TooLarge("frame part exceeds 4 GiB".into()))?;
        self.buffer.extend_from_slice(&length.to_le_bytes());
        self.buffer.extend_from_slice(part);
        self.written += 1;
        Ok(())
    }

    /// Finishes the frame.
    ///
    /// # Errors
    ///
    /// `internal` when fewer parts than declared were pushed.
    pub fn finish(self) -> ShellResult<Vec<u8>> {
        if self.written == self.declared {
            Ok(self.buffer)
        } else {
            Err(ShellError::Internal(
                "frame has fewer parts than declared".into(),
            ))
        }
    }
}

/// Encodes `parts` as a frame.
///
/// # Errors
///
/// See [`FrameWriter`].
pub fn encode(parts: &[&[u8]]) -> ShellResult<Vec<u8>> {
    let total: usize = parts.iter().map(|part| part.len()).sum();
    let mut writer = FrameWriter::new(parts.len(), total)?;
    for part in parts {
        writer.push(part)?;
    }
    writer.finish()
}

/// Splits a frame into its parts without copying.
///
/// # Errors
///
/// `invalid_argument` when the frame is truncated, has trailing bytes, or declares absurd sizes.
pub fn decode(bytes: &[u8]) -> ShellResult<Vec<&[u8]>> {
    let malformed = || ShellError::invalid("malformed binary frame");
    let (count_bytes, mut rest) = bytes.split_first_chunk::<4>().ok_or_else(malformed)?;
    let count = usize::try_from(u32::from_le_bytes(*count_bytes)).map_err(|_| malformed())?;
    // Each part needs at least its 4-byte length, so the count cannot exceed what the bytes can hold.
    if count > MAX_PARTS || count > rest.len() / 4 {
        return Err(malformed());
    }
    let mut parts = Vec::with_capacity(count);
    for _ in 0..count {
        let (length_bytes, after_length) = rest.split_first_chunk::<4>().ok_or_else(malformed)?;
        let length = usize::try_from(u32::from_le_bytes(*length_bytes)).map_err(|_| malformed())?;
        if length > after_length.len() {
            return Err(malformed());
        }
        let (part, after_part) = after_length.split_at(length);
        parts.push(part);
        rest = after_part;
    }
    if rest.is_empty() {
        Ok(parts)
    } else {
        Err(malformed())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Shared with `packages/platform-tauri/test/frame.test.ts`.
    const GOLDEN: [u8; 19] = [
        3, 0, 0, 0, // three parts
        2, 0, 0, 0, 0x61, 0x62, // "ab"
        0, 0, 0, 0, // empty
        1, 0, 0, 0, 0xFF, // one byte
    ];

    #[test]
    fn encodes_the_golden_vector() {
        let frame = encode(&[b"ab", b"", &[0xFF]]).unwrap();
        assert_eq!(frame, GOLDEN);
    }

    #[test]
    fn decodes_the_golden_vector() {
        let parts = decode(&GOLDEN).unwrap();
        assert_eq!(parts, vec![&b"ab"[..], &b""[..], &[0xFF][..]]);
    }

    #[test]
    fn round_trips_binary_parts_exactly() {
        let all_bytes: Vec<u8> = (0..=255).collect();
        let frame = encode(&[&all_bytes, &[], &all_bytes[10..20]]).unwrap();
        let parts = decode(&frame).unwrap();
        assert_eq!(parts[0], &all_bytes[..]);
        assert!(parts[1].is_empty());
        assert_eq!(parts[2], &all_bytes[10..20]);
    }

    #[test]
    fn an_empty_frame_has_zero_parts() {
        assert_eq!(encode(&[]).unwrap(), vec![0, 0, 0, 0]);
        assert!(decode(&[0, 0, 0, 0]).unwrap().is_empty());
    }

    #[test]
    fn rejects_malformed_frames() {
        let mut truncated = GOLDEN.to_vec();
        truncated.pop();
        let mut trailing = GOLDEN.to_vec();
        trailing.push(0);
        let cases: Vec<Vec<u8>> = vec![
            vec![],
            vec![1, 0],
            truncated,
            trailing,
            vec![255, 255, 255, 255],             // absurd count
            vec![1, 0, 0, 0, 255, 255, 255, 255], // absurd length
            vec![1, 0, 0, 0, 5, 0, 0, 0, 1, 2],   // length beyond the buffer
        ];
        for case in cases {
            assert_eq!(
                decode(&case).unwrap_err().code(),
                "invalid_argument",
                "{case:?}"
            );
        }
    }

    #[test]
    fn the_writer_enforces_its_declared_part_count() {
        let mut few = FrameWriter::new(2, 0).unwrap();
        few.push(b"a").unwrap();
        assert_eq!(few.finish().unwrap_err().code(), "internal");
        let mut many = FrameWriter::new(1, 0).unwrap();
        many.push(b"a").unwrap();
        assert_eq!(many.push(b"b").unwrap_err().code(), "internal");
        assert_eq!(
            FrameWriter::new(MAX_PARTS + 1, 0).err().unwrap().code(),
            "too_large"
        );
    }
}
