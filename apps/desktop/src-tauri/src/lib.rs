//! Dvizh Board desktop shell. Native responsibilities only (SQLite, file system, dialogs,
//! window lifecycle); it never parses document contents (ARCHITECTURE.md section 4.2).

mod board_db;
mod commands;
mod errors;

/// Starts the Tauri application.
///
/// # Panics
///
/// Panics if the Tauri runtime cannot start; there is nothing to recover to at that point.
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Dvizh Board");
}

#[cfg(test)]
mod tests {
    const CONFIG: &str = include_str!("../tauri.conf.json");

    #[test]
    fn config_declares_the_app_identity() {
        assert!(CONFIG.contains("\"productName\": \"Dvizh Board\""));
        assert!(CONFIG.contains("\"identifier\": \"app.dvizh.board\""));
    }
}
