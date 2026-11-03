//! Managed application state: the library, the session map and the file-handle allowlist.
//!
//! `session_id -> Mutex<Connection>` (ARCHITECTURE.md section 16.2). Each command locks the
//! session's connection inside `spawn_blocking`, so SQLite work never runs on the async runtime
//! and two commands for one board never interleave their statements.

use crate::board_db::Access;
use crate::errors::{ShellError, ShellResult};
use crate::handles::FileHandles;
use crate::library::Library;
use rusqlite::Connection;
use std::collections::HashMap;
use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// One open board.
pub struct Session {
    board_id: String,
    connection: Mutex<Connection>,
}

impl Session {
    /// The id of the board this session has open.
    #[must_use]
    pub fn board_id(&self) -> &str {
        &self.board_id
    }

    /// Runs `work` with exclusive use of the connection. Call from a blocking thread.
    ///
    /// A panic in an earlier command poisons the mutex; the connection itself is still sound
    /// (SQLite rolled back any open transaction), so the poison is cleared rather than propagated.
    pub fn with_connection<R>(
        &self,
        work: impl FnOnce(&mut Connection, &str) -> ShellResult<R>,
    ) -> ShellResult<R> {
        let mut guard: MutexGuard<'_, Connection> = self
            .connection
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        work(&mut guard, &self.board_id)
    }
}

/// The open sessions.
#[derive(Default)]
pub struct Sessions {
    next: AtomicU32,
    map: Mutex<HashMap<u32, Arc<Session>>>,
}

impl Sessions {
    fn lock(&self) -> MutexGuard<'_, HashMap<u32, Arc<Session>>> {
        self.map.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn insert(&self, board_id: String, connection: Connection) -> ShellResult<u32> {
        let id = self
            .next
            .fetch_add(1, Ordering::Relaxed)
            .checked_add(1)
            .ok_or_else(|| ShellError::Internal("session ids exhausted".into()))?;
        let session = Arc::new(Session {
            board_id,
            connection: Mutex::new(connection),
        });
        self.lock().insert(id, session);
        Ok(id)
    }

    /// Finds an open session.
    ///
    /// # Errors
    ///
    /// `invalid_session` when the id is unknown or already closed.
    pub fn get(&self, id: u32) -> ShellResult<Arc<Session>> {
        self.lock()
            .get(&id)
            .cloned()
            .ok_or_else(|| ShellError::InvalidSession("unknown or closed session".into()))
    }

    /// Closes a session. The connection closes when the last command using it finishes.
    ///
    /// # Errors
    ///
    /// `invalid_session` when the id is unknown or already closed.
    pub fn close(&self, id: u32) -> ShellResult<()> {
        self.lock()
            .remove(&id)
            .map(|_| ())
            .ok_or_else(|| ShellError::InvalidSession("unknown or closed session".into()))
    }

    /// Closes every session of one board, returning how many were open.
    pub fn close_board(&self, board_id: &str) -> usize {
        let mut map = self.lock();
        let before = map.len();
        map.retain(|_, session| session.board_id != board_id);
        before - map.len()
    }

    /// Closes everything (the page reloaded).
    pub fn close_all(&self) {
        self.lock().clear();
    }

    /// Number of open sessions.
    #[must_use]
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// True when no session is open.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Everything a command needs.
pub struct Shared {
    pub library: Library,
    pub sessions: Sessions,
    pub handles: FileHandles,
}

/// Cheaply clonable handle to [`Shared`], so blocking closures can own a reference.
#[derive(Clone)]
pub struct AppState(Arc<Shared>);

impl AppState {
    /// State for a library rooted at `root`.
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self(Arc::new(Shared {
            library: Library::new(root),
            sessions: Sessions::default(),
            handles: FileHandles::new(),
        }))
    }

    /// Opens a session on a board and returns its id.
    ///
    /// # Errors
    ///
    /// `not_found`, `not_a_board`, `unsupported_version`, and the other errors of
    /// [`board_db::open`].
    pub fn open_session(&self, board_id: &str) -> ShellResult<u32> {
        let connection = self.library.open(board_id, Access::ReadWrite)?;
        self.sessions.insert(board_id.to_owned(), connection)
    }

    /// Deletes a board, closing its sessions first (an open file cannot be deleted on Windows).
    ///
    /// # Errors
    ///
    /// See [`Library::delete`].
    pub fn delete_board(&self, board_id: &str) -> ShellResult<()> {
        self.library.board_path(board_id)?;
        let closed = self.sessions.close_board(board_id);
        if closed > 0 {
            log::info!("closed {closed} session(s) before deleting a board");
        }
        self.library.delete(board_id)
    }

    /// Forgets all sessions and file handles (called when the page reloads or navigates).
    pub fn reset(&self) {
        self.sessions.close_all();
        self.handles.clear();
    }
}

impl Deref for AppState {
    type Target = Shared;

    fn deref(&self) -> &Shared {
        &self.0
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
