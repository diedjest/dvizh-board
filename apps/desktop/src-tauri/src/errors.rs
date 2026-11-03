//! Shell error type returned over IPC (ARCHITECTURE.md section 16.2).
//!
//! Every command fails with a [`ShellError`]. It serialises as `{ "code": "...", "message": "..." }`
//! so the TypeScript side can branch on a stable `code` and show (or log) the `message`. Messages
//! never contain document data, and they carry no absolute paths: the player's user name would be
//! in them.

use rusqlite::ffi::ErrorCode as SqliteCode;
use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};
use std::fmt;
use std::io;

/// Every `code` value the shell can produce. `packages/platform` lists the same strings in
/// `PLATFORM_ERROR_CODES`; a Vitest test in `platform-tauri` compares the two lists.
pub const CODES: &[&str] = &[
    "not_found",
    "already_exists",
    "invalid_argument",
    "invalid_session",
    "invalid_handle",
    "not_a_board",
    "unsupported_version",
    "corrupt",
    "too_large",
    "busy",
    "disk_full",
    "read_only",
    "permission_denied",
    "io",
    "database",
    "internal",
];

/// The typed error enum. The payload of each variant is the human-readable message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellError {
    /// The board, blob, session target or file does not exist.
    NotFound(String),
    /// Something with that name or id already exists.
    AlreadyExists(String),
    /// A request argument is malformed or out of range.
    InvalidArgument(String),
    /// The session id is unknown (closed, or the page reloaded).
    InvalidSession(String),
    /// The file handle is unknown or has the wrong direction.
    InvalidHandle(String),
    /// The file is not a Dvizh board (wrong `application_id`, not SQLite, or a foreign schema).
    NotABoard(String),
    /// The container format is newer than this build understands.
    UnsupportedVersion(String),
    /// The database is damaged.
    Corrupt(String),
    /// A payload exceeds its size limit.
    TooLarge(String),
    /// Another connection holds the database lock for too long.
    Busy(String),
    /// The disk is full.
    DiskFull(String),
    /// The file or database is read-only.
    ReadOnly(String),
    /// The operating system refused access.
    PermissionDenied(String),
    /// Any other file-system failure.
    Io(String),
    /// Any other SQLite failure.
    Database(String),
    /// A bug or runtime failure inside the shell (for example a panicked worker).
    Internal(String),
}

impl ShellError {
    /// The stable machine-readable code (an entry of [`CODES`]).
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "not_found",
            Self::AlreadyExists(_) => "already_exists",
            Self::InvalidArgument(_) => "invalid_argument",
            Self::InvalidSession(_) => "invalid_session",
            Self::InvalidHandle(_) => "invalid_handle",
            Self::NotABoard(_) => "not_a_board",
            Self::UnsupportedVersion(_) => "unsupported_version",
            Self::Corrupt(_) => "corrupt",
            Self::TooLarge(_) => "too_large",
            Self::Busy(_) => "busy",
            Self::DiskFull(_) => "disk_full",
            Self::ReadOnly(_) => "read_only",
            Self::PermissionDenied(_) => "permission_denied",
            Self::Io(_) => "io",
            Self::Database(_) => "database",
            Self::Internal(_) => "internal",
        }
    }

    /// The human-readable message.
    #[must_use]
    pub fn message(&self) -> &str {
        match self {
            Self::NotFound(m)
            | Self::AlreadyExists(m)
            | Self::InvalidArgument(m)
            | Self::InvalidSession(m)
            | Self::InvalidHandle(m)
            | Self::NotABoard(m)
            | Self::UnsupportedVersion(m)
            | Self::Corrupt(m)
            | Self::TooLarge(m)
            | Self::Busy(m)
            | Self::DiskFull(m)
            | Self::ReadOnly(m)
            | Self::PermissionDenied(m)
            | Self::Io(m)
            | Self::Database(m)
            | Self::Internal(m) => m,
        }
    }

    /// Shorthand for [`ShellError::InvalidArgument`].
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::InvalidArgument(message.into())
    }
}

impl fmt::Display for ShellError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code(), self.message())
    }
}

impl std::error::Error for ShellError {}

impl Serialize for ShellError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut out = serializer.serialize_struct("ShellError", 2)?;
        out.serialize_field("code", self.code())?;
        out.serialize_field("message", self.message())?;
        out.end()
    }
}

impl From<rusqlite::Error> for ShellError {
    fn from(error: rusqlite::Error) -> Self {
        if let Some(code) = error.sqlite_error_code() {
            let message = format!("SQLite: {error}");
            return match code {
                SqliteCode::DatabaseBusy | SqliteCode::DatabaseLocked => {
                    Self::Busy("the board database is locked by another connection".into())
                }
                SqliteCode::NotADatabase => {
                    Self::NotABoard("the file is not a SQLite database".into())
                }
                SqliteCode::DatabaseCorrupt => Self::Corrupt(message),
                SqliteCode::DiskFull => Self::DiskFull("the disk is full".into()),
                SqliteCode::ReadOnly => Self::ReadOnly("the board database is read-only".into()),
                SqliteCode::TooBig => Self::TooLarge(message),
                SqliteCode::PermissionDenied => Self::PermissionDenied(message),
                SqliteCode::CannotOpen => Self::Io(message),
                _ => Self::Database(message),
            };
        }
        match error {
            rusqlite::Error::QueryReturnedNoRows => Self::NotFound("no such row".into()),
            other => Self::Database(format!("SQLite: {other}")),
        }
    }
}

impl From<io::Error> for ShellError {
    fn from(error: io::Error) -> Self {
        let message = error.to_string();
        match error.kind() {
            io::ErrorKind::NotFound => Self::NotFound(message),
            io::ErrorKind::AlreadyExists => Self::AlreadyExists(message),
            io::ErrorKind::PermissionDenied => Self::PermissionDenied(message),
            io::ErrorKind::StorageFull => Self::DiskFull(message),
            io::ErrorKind::ReadOnlyFilesystem => Self::ReadOnly(message),
            _ => Self::Io(message),
        }
    }
}

/// Result alias used throughout the shell.
pub type ShellResult<T> = Result<T, ShellError>;

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::ffi;

    fn sqlite(code: i32) -> rusqlite::Error {
        rusqlite::Error::SqliteFailure(ffi::Error::new(code), None)
    }

    fn all_variants() -> Vec<ShellError> {
        let m = || String::from("m");
        vec![
            ShellError::NotFound(m()),
            ShellError::AlreadyExists(m()),
            ShellError::InvalidArgument(m()),
            ShellError::InvalidSession(m()),
            ShellError::InvalidHandle(m()),
            ShellError::NotABoard(m()),
            ShellError::UnsupportedVersion(m()),
            ShellError::Corrupt(m()),
            ShellError::TooLarge(m()),
            ShellError::Busy(m()),
            ShellError::DiskFull(m()),
            ShellError::ReadOnly(m()),
            ShellError::PermissionDenied(m()),
            ShellError::Io(m()),
            ShellError::Database(m()),
            ShellError::Internal(m()),
        ]
    }

    #[test]
    fn codes_list_matches_the_variants_exactly() {
        let from_variants: Vec<&str> = all_variants().iter().map(ShellError::code).collect();
        assert_eq!(
            from_variants, CODES,
            "CODES must list every variant, in order"
        );
        let mut unique = CODES.to_vec();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), CODES.len(), "codes are unique");
    }

    #[test]
    fn serialises_as_code_and_message_only() {
        let value = serde_json::to_value(ShellError::NotFound("no such board".into())).unwrap();
        assert_eq!(
            value,
            serde_json::json!({ "code": "not_found", "message": "no such board" })
        );
    }

    #[test]
    fn maps_sqlite_failures_to_typed_codes() {
        let cases = [
            (ffi::SQLITE_BUSY, "busy"),
            (ffi::SQLITE_LOCKED, "busy"),
            (ffi::SQLITE_NOTADB, "not_a_board"),
            (ffi::SQLITE_CORRUPT, "corrupt"),
            (ffi::SQLITE_FULL, "disk_full"),
            (ffi::SQLITE_READONLY, "read_only"),
            (ffi::SQLITE_TOOBIG, "too_large"),
            (ffi::SQLITE_PERM, "permission_denied"),
            (ffi::SQLITE_CANTOPEN, "io"),
            (ffi::SQLITE_CONSTRAINT, "database"),
            (ffi::SQLITE_ERROR, "database"),
        ];
        for (sqlite_code, expected) in cases {
            assert_eq!(
                ShellError::from(sqlite(sqlite_code)).code(),
                expected,
                "{sqlite_code}"
            );
        }
    }

    #[test]
    fn maps_extended_sqlite_codes_by_their_primary_code() {
        let readonly_recovery = sqlite(ffi::SQLITE_READONLY_RECOVERY);
        assert_eq!(ShellError::from(readonly_recovery).code(), "read_only");
        let busy_snapshot = sqlite(ffi::SQLITE_BUSY_SNAPSHOT);
        assert_eq!(ShellError::from(busy_snapshot).code(), "busy");
    }

    #[test]
    fn maps_non_failure_rusqlite_errors() {
        assert_eq!(
            ShellError::from(rusqlite::Error::QueryReturnedNoRows).code(),
            "not_found"
        );
        assert_eq!(
            ShellError::from(rusqlite::Error::InvalidQuery).code(),
            "database"
        );
    }

    #[test]
    fn maps_io_errors_by_kind() {
        let cases = [
            (io::ErrorKind::NotFound, "not_found"),
            (io::ErrorKind::AlreadyExists, "already_exists"),
            (io::ErrorKind::PermissionDenied, "permission_denied"),
            (io::ErrorKind::StorageFull, "disk_full"),
            (io::ErrorKind::ReadOnlyFilesystem, "read_only"),
            (io::ErrorKind::BrokenPipe, "io"),
        ];
        for (kind, expected) in cases {
            assert_eq!(
                ShellError::from(io::Error::from(kind)).code(),
                expected,
                "{kind:?}"
            );
        }
    }

    #[test]
    fn database_messages_do_not_leak_busy_details() {
        let error = ShellError::from(sqlite(ffi::SQLITE_BUSY));
        assert_eq!(
            error.message(),
            "the board database is locked by another connection"
        );
    }
}
