//! Size limits for untrusted or large inputs (ARCHITECTURE.md section 20, "size limits").
//!
//! They bound memory use and keep every payload below SQLite's default 1 GB blob ceiling.

/// One MiB.
const MIB: usize = 1024 * 1024;

/// A snapshot (all document records, MessagePack).
pub const MAX_SNAPSHOT_BYTES: usize = 512 * MIB;
/// One `oplog` row (one transaction's operations).
pub const MAX_OP_ROW_BYTES: usize = 64 * MIB;
/// The whole `session_append_ops` request body.
pub const MAX_APPEND_BODY_BYTES: usize = 256 * MIB;
/// Rows in one append request.
pub const MAX_APPEND_ROWS: usize = 100_000;
/// One image blob.
pub const MAX_BLOB_BYTES: usize = 256 * MIB;
/// A value in the `meta` table (thumbnail, session state).
pub const MAX_META_VALUE_BYTES: usize = 16 * MIB;
/// The preferences file.
pub const MAX_SETTINGS_BYTES: usize = MIB;
/// A file read or written through a dialog handle.
pub const MAX_FILE_BYTES: usize = 512 * MIB;
/// A `.dvizh` file accepted by import.
pub const MAX_IMPORT_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Rows returned by one `session_unsynced_ops` call.
pub const MAX_UNSYNCED_PAGE: usize = 10_000;
/// Sequence numbers accepted by one `session_mark_synced` call.
pub const MAX_MARK_SYNCED: usize = 100_000;
/// Longest board title, in bytes.
pub const MAX_TITLE_BYTES: usize = 1024;
/// Longest identifier-like string (actor, transaction id, hybrid logical clock stamp).
pub const MAX_TOKEN_BYTES: usize = 256;
/// File handles kept in the allowlist before the oldest is evicted.
pub const MAX_FILE_HANDLES: usize = 64;
