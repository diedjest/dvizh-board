//! Build script. The command list here MUST match `commands::COMMAND_NAMES` plus `dev_report`
//! (a unit test in `src/config_tests.rs` compares them): listing the commands makes Tauri generate
//! an `allow-<command>` permission for each, and then a command is callable only when a capability
//! grants it (ARCHITECTURE.md section 16.2, "least-privilege capabilities").

const COMMANDS: &[&str] = &[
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
    "dev_report",
];

fn main() {
    embed_test_manifest();
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}

/// On Windows the integration-test executables need the Common Controls v6 manifest that
/// `tauri-build` embeds only into the application binary.
fn embed_test_manifest() {
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    if windows && msvc {
        let dir = std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR");
        println!("cargo:rerun-if-changed=test.manifest");
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTINPUT:{dir}/test.manifest");
    }
}
