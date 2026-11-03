//! Dvizh Board desktop shell. Native responsibilities only (SQLite, file system, dialogs,
//! window lifecycle); it never parses document contents (ARCHITECTURE.md section 4.2, ADR-014).
//!
//! Layout: [`board_db`] is the SQLite container, [`library`] the directory of boards, [`state`] the
//! session map, [`handles`] the file-handle allowlist, [`payload`] and [`frame`] the binary IPC
//! encoding, and [`commands`] the thin Tauri layer over them.

pub mod board_db;
pub mod commands;
pub mod errors;
pub mod frame;
pub mod handles;
pub mod ids;
pub mod library;
pub mod limits;
pub mod payload;
pub mod state;

#[cfg(test)]
mod config_tests;
#[cfg(test)]
mod testutil;

use state::AppState;
use std::path::PathBuf;
use tauri::webview::PageLoadEvent;
use tauri::Manager;

/// Where boards and preferences live: `<data dir>/dvizh-board` (section 15.1). Debug builds honour
/// `DVIZH_DATA_DIR` so development and tests never touch real boards.
fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, tauri::Error> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("DVIZH_DATA_DIR") {
        return Ok(PathBuf::from(dir));
    }
    Ok(app.path().data_dir()?.join("dvizh-board"))
}

/// Builds the invoke handler. `dev_report` exists only in debug builds.
macro_rules! invoke_handler {
    ($($extra:path),*) => {
        tauri::generate_handler![
            commands::board_list,
            commands::board_create,
            commands::board_delete,
            commands::board_duplicate,
            commands::board_import,
            commands::board_export,
            commands::session_open,
            commands::session_close,
            commands::session_load,
            commands::session_append_ops,
            commands::session_write_snapshot,
            commands::session_unsynced_ops,
            commands::session_mark_synced,
            commands::blob_put,
            commands::blob_get,
            commands::meta_set,
            commands::settings_read,
            commands::settings_write,
            commands::file_pick_open,
            commands::file_pick_save,
            commands::file_read,
            commands::file_write,
            commands::app_info,
            commands::shell_set_title
            $(, $extra)*
        ]
    };
}

/// Registers every command on `builder`. Generic over the runtime so the IPC tests can use the
/// mock runtime with exactly the production handler list.
pub fn register_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(debug_assertions)]
    {
        builder.invoke_handler(invoke_handler!(commands::dev_report))
    }
    #[cfg(not(debug_assertions))]
    {
        builder.invoke_handler(invoke_handler!())
    }
}

/// Starts the Tauri application.
///
/// # Panics
///
/// Panics if the Tauri runtime cannot start; there is nothing to recover to at that point.
pub fn run() {
    let builder = tauri::Builder::default()
        // Must be registered first so a second launch is intercepted before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let root = data_root(app.handle())?;
            log::info!("board library at {}", root.display());
            app.manage(AppState::new(root));
            Ok(())
        })
        // A reload or navigation discards every JavaScript handle, so drop the native ones too.
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), PageLoadEvent::Started) {
                if let Some(state) = webview.try_state::<AppState>() {
                    state.reset();
                }
            }
        });

    register_commands(builder)
        .run(tauri::generate_context!())
        .expect("error while running Dvizh Board");
}
