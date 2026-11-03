//! Tauri IPC commands behind the `platform` ports (ARCHITECTURE.md section 16.2).
//!
//! Every command is `async` and moves its work to a blocking thread (`spawn_blocking`), so SQLite
//! and file I/O never run on the main thread or the async runtime. Document data is opaque bytes
//! end to end (ADR-014); nothing here decodes MessagePack.
//!
//! Conventions:
//!
//! * Commands whose payload is only small structured data take ordinary (camelCase) JSON arguments.
//! * Commands with a binary payload take the raw request body (`tauri::ipc::Request`) and read it
//!   through [`payload::body_bytes`]; their other arguments are `x-dvizh-*` headers.
//! * Binary results are `tauri::ipc::Response`. Multi-part results use the frame format of
//!   [`crate::frame`].
//! * Every failure is a [`ShellError`], serialised as `{ code, message }`.

use crate::board_db::{self, BoardSummary};
use crate::errors::{ShellError, ShellResult};
use crate::handles::{Direction, HandleInfo};
use crate::library::{self, NewBoardArgs};
use crate::limits::{
    MAX_APPEND_BODY_BYTES, MAX_FILE_BYTES, MAX_MARK_SYNCED, MAX_SETTINGS_BYTES, MAX_SNAPSHOT_BYTES,
};
use crate::payload::{self, optional_bytes};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Request, Response};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;

/// Names of every command registered by [`crate::run`], for `build.rs` and the capability file.
pub const COMMAND_NAMES: &[&str] = &[
    "board_list",
    "board_create",
    "board_delete",
    "board_duplicate",
    "board_import",
    "board_export",
    "session_open",
    "session_close",
    "session_load",
    "session_append_ops",
    "session_write_snapshot",
    "session_unsynced_ops",
    "session_mark_synced",
    "blob_put",
    "blob_get",
    "meta_set",
    "settings_read",
    "settings_write",
    "file_pick_open",
    "file_pick_save",
    "file_read",
    "file_write",
    "app_info",
    "shell_set_title",
];

/// Runs `work` on the blocking pool.
async fn blocking<T, F>(work: F) -> ShellResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> ShellResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| ShellError::Internal(format!("the worker failed: {error}")))?
}

/// Body bytes, bounded before the copy so a hostile caller cannot make us allocate without limit.
fn bounded_body(request: &Request<'_>, limit: usize) -> ShellResult<Vec<u8>> {
    if let tauri::ipc::InvokeBody::Raw(raw) = request.body() {
        if raw.len() > limit {
            return Err(ShellError::TooLarge(
                "the request payload is too large".into(),
            ));
        }
    }
    let bytes = payload::body_bytes(request.body())?;
    if bytes.len() > limit {
        return Err(ShellError::TooLarge(
            "the request payload is too large".into(),
        ));
    }
    Ok(bytes)
}

// ---------------------------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------------------------

#[tauri::command]
pub async fn board_list(state: State<'_, AppState>) -> Result<Vec<BoardSummary>, ShellError> {
    let state = state.inner().clone();
    blocking(move || state.library.list()).await
}

#[tauri::command]
pub async fn board_create(
    state: State<'_, AppState>,
    init: NewBoardArgs,
) -> Result<String, ShellError> {
    let state = state.inner().clone();
    blocking(move || state.library.create(&init)).await
}

#[tauri::command]
pub async fn board_delete(state: State<'_, AppState>, id: String) -> Result<(), ShellError> {
    let state = state.inner().clone();
    blocking(move || state.delete_board(&id)).await
}

#[tauri::command]
pub async fn board_duplicate(state: State<'_, AppState>, id: String) -> Result<String, ShellError> {
    let state = state.inner().clone();
    blocking(move || state.library.duplicate(&id)).await
}

#[tauri::command]
pub async fn board_import(
    state: State<'_, AppState>,
    handle: String,
) -> Result<String, ShellError> {
    let state = state.inner().clone();
    blocking(move || {
        let path = state.handles.resolve(&handle, Direction::Open)?;
        state.library.import(&path)
    })
    .await
}

#[tauri::command]
pub async fn board_export(
    state: State<'_, AppState>,
    id: String,
    handle: String,
) -> Result<(), ShellError> {
    let state = state.inner().clone();
    blocking(move || {
        let path = state.handles.resolve(&handle, Direction::Save)?;
        state.library.export(&id, &path)
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

#[tauri::command]
pub async fn session_open(state: State<'_, AppState>, board_id: String) -> Result<u32, ShellError> {
    let state = state.inner().clone();
    blocking(move || state.open_session(&board_id)).await
}

#[tauri::command]
pub async fn session_close(state: State<'_, AppState>, session: u32) -> Result<(), ShellError> {
    state.sessions.close(session)
}

#[tauri::command]
pub async fn session_load(
    state: State<'_, AppState>,
    session: u32,
) -> Result<Response, ShellError> {
    let session = state.sessions.get(session)?;
    let frame = blocking(move || session.with_connection(board_db::load_state)).await?;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn session_append_ops(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<(), ShellError> {
    let session = state
        .sessions
        .get(payload::header_u32(request.headers(), payload::H_SESSION)?)?;
    let body = bounded_body(&request, MAX_APPEND_BODY_BYTES)?;
    blocking(move || {
        let rows = board_db::decode_append_body(&body)?;
        session.with_connection(|connection, _| board_db::append_ops(connection, &rows))
    })
    .await
}

#[tauri::command]
pub async fn session_write_snapshot(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<(), ShellError> {
    let session = state
        .sessions
        .get(payload::header_u32(request.headers(), payload::H_SESSION)?)?;
    let op_seq = payload::header_i64(request.headers(), payload::H_OP_SEQ)?;
    let data = bounded_body(&request, MAX_SNAPSHOT_BYTES)?;
    blocking(move || {
        session.with_connection(|connection, _| board_db::write_snapshot(connection, op_seq, &data))
    })
    .await
}

#[tauri::command]
pub async fn session_unsynced_ops(
    state: State<'_, AppState>,
    session: u32,
    after_seq: i64,
    limit: u32,
) -> Result<Response, ShellError> {
    let session = state.sessions.get(session)?;
    let limit = usize::try_from(limit).map_err(|_| ShellError::invalid("limit"))?;
    let frame = blocking(move || {
        session
            .with_connection(|connection, _| board_db::unsynced_ops(connection, after_seq, limit))
    })
    .await?;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn session_mark_synced(
    state: State<'_, AppState>,
    session: u32,
    seqs: Vec<i64>,
) -> Result<(), ShellError> {
    if seqs.len() > MAX_MARK_SYNCED {
        return Err(ShellError::TooLarge("too many sequence numbers".into()));
    }
    let session = state.sessions.get(session)?;
    blocking(move || {
        session.with_connection(|connection, _| board_db::mark_synced(connection, &seqs))
    })
    .await
}

#[tauri::command]
pub async fn blob_put(state: State<'_, AppState>, request: Request<'_>) -> Result<(), ShellError> {
    let session = state
        .sessions
        .get(payload::header_u32(request.headers(), payload::H_SESSION)?)?;
    let hash = payload::header_str(request.headers(), payload::H_HASH)?.to_owned();
    let mime = payload::header_str(request.headers(), payload::H_MIME)?.to_owned();
    let data = bounded_body(&request, crate::limits::MAX_BLOB_BYTES)?;
    blocking(move || {
        session.with_connection(|connection, _| board_db::put_blob(connection, &hash, &mime, &data))
    })
    .await
}

#[tauri::command]
pub async fn blob_get(
    state: State<'_, AppState>,
    session: u32,
    hash: String,
) -> Result<Response, ShellError> {
    let session = state.sessions.get(session)?;
    let data = blocking(move || {
        session.with_connection(|connection, _| board_db::get_blob(connection, &hash))
    })
    .await?;
    Ok(Response::new(optional_bytes(data)))
}

#[tauri::command]
pub async fn meta_set(state: State<'_, AppState>, request: Request<'_>) -> Result<(), ShellError> {
    let session = state
        .sessions
        .get(payload::header_u32(request.headers(), payload::H_SESSION)?)?;
    let key = payload::header_str(request.headers(), payload::H_KEY)?.to_owned();
    let value = bounded_body(&request, crate::limits::MAX_META_VALUE_BYTES)?;
    blocking(move || {
        session.with_connection(|connection, _| board_db::set_meta(connection, &key, &value))
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Settings and files
// ---------------------------------------------------------------------------------------------

#[tauri::command]
pub async fn settings_read(state: State<'_, AppState>) -> Result<Response, ShellError> {
    let state = state.inner().clone();
    let data = blocking(move || state.library.read_settings()).await?;
    Ok(Response::new(optional_bytes(data)))
}

#[tauri::command]
pub async fn settings_write(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<(), ShellError> {
    let data = bounded_body(&request, MAX_SETTINGS_BYTES)?;
    let state = state.inner().clone();
    blocking(move || state.library.write_settings(&data)).await
}

/// Options of a file dialog. The title and filter names come from the UI (already translated).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PickOptions {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub default_name: Option<String>,
    #[serde(default)]
    pub filters: Vec<PickFilter>,
}

/// A named group of file extensions.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PickFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

impl PickOptions {
    /// Rejects values a dialog should never be asked to show.
    fn validate(&self) -> ShellResult<()> {
        let text_ok = |text: &str| text.len() <= 256 && !text.chars().any(char::is_control);
        if !self.title.as_deref().is_none_or(text_ok)
            || !self.default_name.as_deref().is_none_or(text_ok)
        {
            return Err(ShellError::invalid(
                "dialog text is too long or has control characters",
            ));
        }
        if self.filters.len() > 16 {
            return Err(ShellError::invalid("too many dialog filters"));
        }
        for filter in &self.filters {
            let extensions_ok = filter.extensions.len() <= 16
                && filter.extensions.iter().all(|e| {
                    !e.is_empty() && e.len() <= 16 && e.bytes().all(|b| b.is_ascii_alphanumeric())
                });
            if !text_ok(&filter.name) || !extensions_ok {
                return Err(ShellError::invalid("a dialog filter is malformed"));
            }
        }
        Ok(())
    }
}

async fn pick<R: Runtime>(
    app: AppHandle<R>,
    state: AppState,
    options: PickOptions,
    direction: Direction,
) -> ShellResult<Option<HandleInfo>> {
    options.validate()?;
    let chosen = blocking(move || {
        let mut dialog = app.dialog().file();
        if let Some(title) = &options.title {
            dialog = dialog.set_title(title);
        }
        if let Some(name) = &options.default_name {
            dialog = dialog.set_file_name(name);
        }
        for filter in &options.filters {
            let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
            dialog = dialog.add_filter(&filter.name, &extensions);
        }
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        let file = match direction {
            Direction::Open => dialog.blocking_pick_file(),
            Direction::Save => dialog.blocking_save_file(),
        };
        file.map(|path| {
            path.into_path()
                .map_err(|_| ShellError::invalid("the chosen location is not a file path"))
        })
        .transpose()
    })
    .await?;
    chosen
        .map(|path| state.handles.register(path, direction))
        .transpose()
}

#[tauri::command]
pub async fn file_pick_open<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    options: PickOptions,
) -> Result<Option<HandleInfo>, ShellError> {
    pick(app, state.inner().clone(), options, Direction::Open).await
}

#[tauri::command]
pub async fn file_pick_save<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    options: PickOptions,
) -> Result<Option<HandleInfo>, ShellError> {
    pick(app, state.inner().clone(), options, Direction::Save).await
}

#[tauri::command]
pub async fn file_read(state: State<'_, AppState>, handle: String) -> Result<Response, ShellError> {
    let state = state.inner().clone();
    let bytes = blocking(move || {
        let path = state.handles.resolve(&handle, Direction::Open)?;
        library::read_file_limited(&path, MAX_FILE_BYTES)
    })
    .await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn file_write(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<(), ShellError> {
    let handle = payload::header_str(request.headers(), payload::H_HANDLE)?.to_owned();
    let data = bounded_body(&request, MAX_FILE_BYTES)?;
    let state = state.inner().clone();
    blocking(move || {
        let path = state.handles.resolve(&handle, Direction::Save)?;
        library::write_user_file(&path, &data)
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------------------------

/// What `platform.info` needs from the native side.
#[derive(Debug, Clone, Serialize)]
pub struct AppInfo {
    pub os: &'static str,
    pub version: &'static str,
}

/// The native side of `platform.info`.
#[must_use]
pub fn current_app_info() -> AppInfo {
    AppInfo {
        os: std::env::consts::OS,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
pub async fn app_info() -> Result<AppInfo, ShellError> {
    Ok(current_app_info())
}

#[tauri::command]
pub async fn shell_set_title<R: Runtime>(
    app: AppHandle<R>,
    title: String,
) -> Result<(), ShellError> {
    if title.len() > 512 || title.chars().any(char::is_control) {
        return Err(ShellError::invalid(
            "window title is too long or has control characters",
        ));
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| ShellError::NotFound("no main window".into()))?;
    window
        .set_title(&title)
        .map_err(|error| ShellError::Internal(format!("cannot set the title: {error}")))
}

/// Development only: lets the smoke path report its result to the process log.
#[cfg(debug_assertions)]
#[tauri::command]
pub async fn dev_report(line: String) -> Result<(), ShellError> {
    log::info!("[smoke] {}", line.chars().take(2000).collect::<String>());
    Ok(())
}
