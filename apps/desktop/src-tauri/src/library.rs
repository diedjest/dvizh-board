//! The board library: the directory of `.dvizh` files and the preferences file.
//!
//! Default location is `<data dir>/dvizh-board/boards/<ULID>.dvizh` (ARCHITECTURE.md section 15.1).
//! The file name is the board id, so renaming a board only changes `meta.title` (section 15.2).
//! Every path is built from a validated id (see [`crate::ids`]) and never from caller text.

use crate::board_db::{self, Access, BoardSummary, NewBoardRecord, BOARD_EXTENSION};
use crate::errors::{ShellError, ShellResult};
use crate::ids;
use crate::limits::{
    MAX_FILE_BYTES, MAX_IMPORT_FILE_BYTES, MAX_SETTINGS_BYTES, MAX_TITLE_BYTES, MAX_TOKEN_BYTES,
};
use rusqlite::Connection;
use serde::Deserialize;
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Arguments of `board_create`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewBoardArgs {
    /// Board id; generated when absent.
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    /// Replica id; generated when absent.
    #[serde(default)]
    pub actor_id: Option<String>,
    pub schema_version: u32,
}

/// The on-disk library under a root directory.
#[derive(Debug, Clone)]
pub struct Library {
    root: PathBuf,
}

fn now_millis() -> ShellResult<i64> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ShellError::Internal("system clock is before 1970".into()))?;
    i64::try_from(elapsed.as_millis()).map_err(|_| ShellError::Internal("clock overflow".into()))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name: OsString = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// Removes a database file and its `-wal` / `-shm` companions. Missing files are fine.
fn remove_database_files(path: &Path) -> ShellResult<()> {
    for candidate in [
        path.to_path_buf(),
        with_suffix(path, "-wal"),
        with_suffix(path, "-shm"),
    ] {
        match fs::remove_file(&candidate) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

/// A fresh, unused path next to `target`, for staging a write that ends in a rename onto `target`.
///
/// The name is random (80 bits from [`ids::new_ulid`]) and independent of the target's name, so it
/// cannot collide with a file the user keeps beside the target, and it stays short however long the
/// target's name is. Callers still create it exclusively; this only avoids a name that exists now.
fn unique_sibling(target: &Path, purpose: &str) -> ShellResult<PathBuf> {
    let directory = target.parent().unwrap_or_else(|| Path::new(""));
    for _ in 0..8 {
        let candidate = directory.join(format!(".dvizh-{purpose}-{}.tmp", ids::new_ulid()?));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(ShellError::Internal(
        "could not find an unused staging file name".into(),
    ))
}

/// Writes `bytes` to `path` through a temporary sibling and a rename, so a crash leaves either the
/// old file or the new one, never a torn mix. The sibling has a unique name and is created
/// exclusively, so no other file is overwritten, and only the file this call created is removed.
///
/// # Errors
///
/// I/O failures.
pub fn write_file_atomic(path: &Path, bytes: &[u8]) -> ShellResult<()> {
    let temp = unique_sibling(path, "write")?;
    // Exclusive creation: if the name was taken in the meantime this fails and removes nothing.
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)?;
    let result = (|| -> std::io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if let Err(error) = result {
        // The file exists and is ours (created exclusively above).
        let _ = fs::remove_file(&temp);
        return Err(error.into());
    }
    Ok(())
}

/// Reads a whole file, refusing anything above `limit` bytes.
///
/// # Errors
///
/// `not_found`, `too_large`, and I/O failures.
pub fn read_file_limited(path: &Path, limit: usize) -> ShellResult<Vec<u8>> {
    let length = fs::metadata(path)?.len();
    if length > u64::try_from(limit).unwrap_or(u64::MAX) {
        return Err(ShellError::TooLarge("the file is too large".into()));
    }
    Ok(fs::read(path)?)
}

/// Writes a file chosen through a save dialog, with the shared size limit.
///
/// # Errors
///
/// `too_large` and I/O failures.
pub fn write_user_file(path: &Path, bytes: &[u8]) -> ShellResult<()> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(ShellError::TooLarge("the file is too large".into()));
    }
    write_file_atomic(path, bytes)
}

impl Library {
    /// A library rooted at `root` (nothing is created until the first write).
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// The directory holding the `.dvizh` files.
    #[must_use]
    pub fn boards_dir(&self) -> PathBuf {
        self.root.join("boards")
    }

    fn settings_path(&self) -> PathBuf {
        self.root.join("settings.bin")
    }

    /// The path of a board. Validates the id, which keeps the result inside the boards directory.
    ///
    /// # Errors
    ///
    /// `invalid_argument` for a malformed id.
    pub fn board_path(&self, id: &str) -> ShellResult<PathBuf> {
        let stem = ids::board_stem(id)?;
        Ok(self.boards_dir().join(format!("{stem}.{BOARD_EXTENSION}")))
    }

    /// Opens a board file for a session or an operation.
    ///
    /// # Errors
    ///
    /// See [`board_db::open`].
    pub fn open(&self, id: &str, access: Access) -> ShellResult<Connection> {
        board_db::open(&self.board_path(id)?, access)
    }

    /// Lists every valid board, most recently updated first. Foreign or damaged files are skipped
    /// (and logged by name) and never modified.
    ///
    /// # Errors
    ///
    /// I/O failures reading the directory (a missing directory is an empty library).
    pub fn list(&self) -> ShellResult<Vec<BoardSummary>> {
        let entries = match fs::read_dir(self.boards_dir()) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut boards = Vec::new();
        for entry in entries {
            let path = entry?.path();
            let is_board_file = path.extension().and_then(|e| e.to_str()) == Some(BOARD_EXTENSION);
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Some(id) = ids::board_id_from_stem(stem) else {
                continue;
            };
            if !is_board_file {
                continue;
            }
            // Read-write, not read-only: a read-only connection to a WAL database leaves `-wal` and
            // `-shm` files behind, while a read-write one checkpoints and removes them on close.
            // `open` verifies the container before it changes anything, so a foreign file is
            // rejected untouched.
            match board_db::open(&path, Access::ReadWrite).and_then(|c| board_db::summary(&c, &id))
            {
                Ok(summary) => boards.push(summary),
                Err(error) => log::warn!("skipping {stem}.dvizh: {error}"),
            }
        }
        boards.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(boards)
    }

    /// Creates a board file and returns its id.
    ///
    /// # Errors
    ///
    /// `invalid_argument` for a bad id, title or actor id; `already_exists` if the id is taken.
    pub fn create(&self, args: &NewBoardArgs) -> ShellResult<String> {
        if args.title.len() > MAX_TITLE_BYTES {
            return Err(ShellError::TooLarge("title is too long".into()));
        }
        let id = match &args.id {
            Some(id) => {
                ids::board_stem(id)?;
                id.clone()
            }
            None => ids::new_board_id()?,
        };
        let actor_id = match &args.actor_id {
            Some(actor) if !actor.is_empty() && actor.len() <= MAX_TOKEN_BYTES => actor.clone(),
            Some(_) => return Err(ShellError::invalid("actor id must be 1-256 bytes")),
            None => ids::new_ulid()?,
        };
        fs::create_dir_all(self.boards_dir())?;
        let target = self.board_path(&id)?;
        if target.exists() {
            return Err(ShellError::AlreadyExists(
                "a board with this id already exists".into(),
            ));
        }
        let staging = self.staging_path(&id, "create")?;
        remove_database_files(&staging)?;
        let created = board_db::create_file(
            &staging,
            &NewBoardRecord {
                id: &id,
                title: &args.title,
                actor_id: &actor_id,
                schema_version: args.schema_version,
                created_at: now_millis()?,
            },
        )
        .and_then(|()| install(&staging, &target));
        if let Err(error) = created {
            let _ = remove_database_files(&staging);
            return Err(error);
        }
        Ok(id)
    }

    /// Deletes a board file. The caller closes the board's sessions first.
    ///
    /// # Errors
    ///
    /// `not_found` if there is no such board; I/O failures (for example the file is in use).
    pub fn delete(&self, id: &str) -> ShellResult<()> {
        let path = self.board_path(id)?;
        if !path.is_file() {
            return Err(ShellError::NotFound("no such board".into()));
        }
        remove_database_files(&path)
    }

    /// Copies a board to a new id with `VACUUM INTO`.
    ///
    /// # Errors
    ///
    /// `not_found` if there is no such board; see [`board_db::open`].
    pub fn duplicate(&self, id: &str) -> ShellResult<String> {
        let source = self.open(id, Access::ReadWrite)?;
        let new_id = ids::new_board_id()?;
        self.copy_into_library(&source, &new_id, "duplicate")?;
        Ok(new_id)
    }

    /// Imports a `.dvizh` file the user picked. The file is validated, copied with `VACUUM INTO`
    /// (so none of its free pages or trailing bytes survive), and given a new board id when its
    /// own id is missing, malformed or already used (section 17).
    ///
    /// # Errors
    ///
    /// `too_large`, `not_a_board`, `unsupported_version`, `corrupt`, and I/O failures.
    pub fn import(&self, source: &Path) -> ShellResult<String> {
        if fs::metadata(source)?.len() > MAX_IMPORT_FILE_BYTES {
            return Err(ShellError::TooLarge(
                "the file is too large to import".into(),
            ));
        }
        let connection = board_db::open(source, Access::ReadOnly)?;
        board_db::read_meta(&connection, "board:import")?;
        fs::create_dir_all(self.boards_dir())?;
        let id = match board_db::read_board_id(&connection)? {
            Some(id) if ids::board_stem(&id).is_ok() && !self.board_path(&id)?.exists() => id,
            _ => ids::new_board_id()?,
        };
        self.copy_into_library(&connection, &id, "import")?;
        Ok(id)
    }

    /// Writes a consistent copy of a board to `target` (a path from a save dialog).
    ///
    /// # Errors
    ///
    /// `not_found` if there is no such board; I/O failures.
    pub fn export(&self, id: &str, target: &Path) -> ShellResult<()> {
        let connection = self.open(id, Access::ReadWrite)?;
        // A unique name that did not exist a moment ago, so everything cleaned up below is ours.
        let staging = unique_sibling(target, "export")?;
        let result = board_db::vacuum_into(&connection, &staging).and_then(|()| {
            drop(connection);
            fs::rename(&staging, target).map_err(ShellError::from)
        });
        if result.is_err() {
            let _ = remove_database_files(&staging);
        }
        result
    }

    /// Reads the preferences file, or `None` before the first write.
    ///
    /// # Errors
    ///
    /// `too_large` and I/O failures.
    pub fn read_settings(&self) -> ShellResult<Option<Vec<u8>>> {
        match read_file_limited(&self.settings_path(), MAX_SETTINGS_BYTES) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(ShellError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Replaces the preferences file atomically.
    ///
    /// # Errors
    ///
    /// `too_large` and I/O failures.
    pub fn write_settings(&self, bytes: &[u8]) -> ShellResult<()> {
        if bytes.len() > MAX_SETTINGS_BYTES {
            return Err(ShellError::TooLarge("settings are too large".into()));
        }
        fs::create_dir_all(&self.root)?;
        write_file_atomic(&self.settings_path(), bytes)
    }

    fn staging_path(&self, id: &str, purpose: &str) -> ShellResult<PathBuf> {
        let stem = ids::board_stem(id)?;
        Ok(self.boards_dir().join(format!("{stem}.{purpose}.tmp")))
    }

    /// `VACUUM INTO` a staging file, stamp the new id, and move it into place.
    fn copy_into_library(
        &self,
        source: &Connection,
        new_id: &str,
        purpose: &str,
    ) -> ShellResult<()> {
        let target = self.board_path(new_id)?;
        let staging = self.staging_path(new_id, purpose)?;
        remove_database_files(&staging)?;
        let result = (|| {
            board_db::vacuum_into(source, &staging)?;
            let copy = board_db::open(&staging, Access::ReadWrite)?;
            board_db::set_board_id(&copy, new_id)?;
            board_db::checkpoint_truncate(&copy)?;
            drop(copy);
            install(&staging, &target)
        })();
        if result.is_err() {
            let _ = remove_database_files(&staging);
        }
        result
    }
}

/// Moves a finished staging file to its final name, failing if the name is taken.
fn install(staging: &Path, target: &Path) -> ShellResult<()> {
    // Reserve the name first so two writers cannot both succeed.
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)?;
    if let Err(error) = fs::rename(staging, target) {
        let _ = fs::remove_file(target);
        return Err(error.into());
    }
    // A lingering sidecar from the staging name would be orphaned; a clean close leaves none.
    let _ = fs::remove_file(with_suffix(staging, "-wal"));
    let _ = fs::remove_file(with_suffix(staging, "-shm"));
    Ok(())
}

#[cfg(test)]
#[path = "library_tests.rs"]
mod tests;
