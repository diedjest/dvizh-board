//! The opaque file-handle allowlist (ARCHITECTURE.md sections 16.2 and 20).
//!
//! The web content never sees a path. A file dialog runs in Rust; the chosen path is stored here
//! under a random-looking handle id and only the id (plus the bare file name, for display) goes to
//! JavaScript. `file_read`, `file_write`, `board_import` and `board_export` accept nothing but
//! handles issued here, so a compromised page cannot read or overwrite arbitrary files.
//!
//! A handle has a direction. `Open` handles (from an open dialog) can be read and imported;
//! `Save` handles (from a save dialog) can be written and exported to. The allowlist is in memory
//! only and is cleared when the page reloads.

use crate::errors::{ShellError, ShellResult};
use crate::ids;
use crate::limits::MAX_FILE_HANDLES;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Mutex;

/// What a handle may be used for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    /// Chosen in an open dialog: readable.
    Open,
    /// Chosen in a save dialog: writable.
    Save,
}

/// What JavaScript receives: an opaque id and the file's bare name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HandleInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug)]
struct Entry {
    path: PathBuf,
    direction: Direction,
}

#[derive(Default)]
struct Inner {
    entries: HashMap<String, Entry>,
    order: VecDeque<String>,
}

/// The allowlist.
#[derive(Default)]
pub struct FileHandles {
    inner: Mutex<Inner>,
}

impl FileHandles {
    /// An empty allowlist.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Issues a handle for a path the user just chose. The oldest handle is evicted past the cap.
    ///
    /// # Errors
    ///
    /// `internal` if an id cannot be generated.
    pub fn register(&self, path: PathBuf, direction: Direction) -> ShellResult<HandleInfo> {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let id = format!("fh:{}", ids::new_ulid()?);
        let mut inner = self.lock();
        inner.entries.insert(id.clone(), Entry { path, direction });
        inner.order.push_back(id.clone());
        while inner.order.len() > MAX_FILE_HANDLES {
            if let Some(oldest) = inner.order.pop_front() {
                inner.entries.remove(&oldest);
            }
        }
        Ok(HandleInfo { id, name })
    }

    /// The path behind a handle of the given direction.
    ///
    /// # Errors
    ///
    /// `invalid_handle` when the id is unknown or was issued for the other direction.
    pub fn resolve(&self, id: &str, direction: Direction) -> ShellResult<PathBuf> {
        let inner = self.lock();
        match inner.entries.get(id) {
            Some(entry) if entry.direction == direction => Ok(entry.path.clone()),
            Some(_) => Err(ShellError::InvalidHandle(
                "the file handle cannot be used for this operation".into(),
            )),
            None => Err(ShellError::InvalidHandle("unknown file handle".into())),
        }
    }

    /// Forgets every handle (the page reloaded, so JavaScript lost them anyway).
    pub fn clear(&self) {
        let mut inner = self.lock();
        inner.entries.clear();
        inner.order.clear();
    }

    /// Number of live handles (tests and diagnostics).
    #[must_use]
    pub fn len(&self) -> usize {
        self.lock().entries.len()
    }

    /// True when no handle is live.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issues_opaque_handles_that_resolve_to_their_path() {
        let handles = FileHandles::new();
        let info = handles
            .register(
                PathBuf::from("C:/secret/folder/board.dvizh"),
                Direction::Open,
            )
            .unwrap();
        assert_eq!(info.name, "board.dvizh");
        assert!(info.id.starts_with("fh:"));
        assert!(!info.id.contains("secret"), "the id must not leak the path");
        assert_eq!(
            handles.resolve(&info.id, Direction::Open).unwrap(),
            PathBuf::from("C:/secret/folder/board.dvizh")
        );
    }

    #[test]
    fn rejects_unknown_ids_including_raw_paths() {
        let handles = FileHandles::new();
        for bad in [
            "",
            "fh:",
            "C:/Windows/system32/config",
            "../../etc/passwd",
            "fh:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B",
        ] {
            let error = handles.resolve(bad, Direction::Open).unwrap_err();
            assert_eq!(error.code(), "invalid_handle", "{bad}");
        }
    }

    #[test]
    fn a_handle_only_works_in_its_own_direction() {
        let handles = FileHandles::new();
        let open = handles
            .register(PathBuf::from("in.dvizh"), Direction::Open)
            .unwrap();
        let save = handles
            .register(PathBuf::from("out.dvizh"), Direction::Save)
            .unwrap();
        assert_eq!(
            handles
                .resolve(&open.id, Direction::Save)
                .unwrap_err()
                .code(),
            "invalid_handle"
        );
        assert_eq!(
            handles
                .resolve(&save.id, Direction::Open)
                .unwrap_err()
                .code(),
            "invalid_handle"
        );
        assert!(handles.resolve(&save.id, Direction::Save).is_ok());
    }

    #[test]
    fn evicts_the_oldest_handle_past_the_cap() {
        let handles = FileHandles::new();
        let first = handles
            .register(PathBuf::from("0.dvizh"), Direction::Open)
            .unwrap();
        let mut last = first.clone();
        for index in 1..=MAX_FILE_HANDLES {
            last = handles
                .register(PathBuf::from(format!("{index}.dvizh")), Direction::Open)
                .unwrap();
        }
        assert_eq!(handles.len(), MAX_FILE_HANDLES);
        assert!(handles.resolve(&first.id, Direction::Open).is_err());
        assert!(handles.resolve(&last.id, Direction::Open).is_ok());
    }

    #[test]
    fn clear_forgets_everything() {
        let handles = FileHandles::new();
        let info = handles
            .register(PathBuf::from("a.dvizh"), Direction::Open)
            .unwrap();
        handles.clear();
        assert!(handles.is_empty());
        assert!(handles.resolve(&info.id, Direction::Open).is_err());
    }
}
