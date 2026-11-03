//! Checks on the shell's configuration files: the Tauri config matches ARCHITECTURE.md section 16.2,
//! capabilities grant exactly the custom commands, and no Rust code touches MessagePack.

use crate::commands::COMMAND_NAMES;
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn repo_root() -> PathBuf {
    manifest_dir().join("../../..")
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
}

fn json(path: &Path) -> Value {
    serde_json::from_str(&read(path)).unwrap()
}

#[test]
fn tauri_config_matches_section_16_2() {
    let config = json(&manifest_dir().join("tauri.conf.json"));
    assert_eq!(config["identifier"], "app.dvizh.board");
    let window = &config["app"]["windows"][0];
    assert_eq!(window["title"], "Dvizh Board");
    assert_eq!(window["width"], 1440);
    assert_eq!(window["height"], 900);
    assert_eq!(
        window["useHttpsScheme"], true,
        "the origin must be stable and secure"
    );
    assert_eq!(window["label"], "main");

    // The CSP must be exactly the one in the architecture document.
    let architecture = read(&repo_root().join("ARCHITECTURE.md"));
    let marker = "\"csp\": \"";
    let start = architecture
        .find(marker)
        .expect("ARCHITECTURE.md lists the CSP")
        + marker.len();
    let end = start + architecture[start..].find('"').unwrap();
    let expected = &architecture[start..end];
    assert!(expected.starts_with("default-src 'self'"), "{expected}");
    assert_eq!(config["app"]["security"]["csp"], expected);
    assert!(
        config["app"]["security"].get("devCsp").is_none(),
        "dev uses the same policy (Vite serves the page, so Tauri injects none)"
    );
}

#[test]
fn the_csp_blocks_remote_code_and_connections() {
    let config = json(&manifest_dir().join("tauri.conf.json"));
    let csp = config["app"]["security"]["csp"].as_str().unwrap();
    for forbidden in [
        "'unsafe-eval'",
        "http:",
        "https:",
        "*",
        "ws:",
        "wss:",
        "script-src 'self' 'unsafe-inline'",
    ] {
        // `http://ipc.localhost` is the one permitted http origin.
        let without_ipc = csp.replace("http://ipc.localhost", "");
        assert!(
            !without_ipc.contains(forbidden),
            "CSP must not contain {forbidden}: {csp}"
        );
    }
    assert!(csp.contains("script-src 'self' 'wasm-unsafe-eval'"));
}

fn quoted_strings(text: &str) -> Vec<String> {
    text.split('"')
        .skip(1)
        .step_by(2)
        .map(str::to_owned)
        .collect()
}

#[test]
fn capabilities_grant_only_the_custom_commands() {
    let capability = json(&manifest_dir().join("capabilities/default.json"));
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    let granted: BTreeSet<String> = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().expect("only plain permission names").to_owned())
        .collect();
    let mut expected: BTreeSet<String> = COMMAND_NAMES
        .iter()
        .map(|name| format!("allow-{}", name.replace('_', "-")))
        .collect();
    expected.insert("allow-dev-report".into());
    assert_eq!(granted, expected);
    for permission in &granted {
        assert!(permission.starts_with("allow-"), "{permission}");
        assert!(
            !permission.contains("fs")
                && !permission.contains("shell-open")
                && !permission.contains("execute"),
            "{permission}"
        );
    }
    assert!(
        capability.get("remote").is_none(),
        "no remote origin may call commands"
    );
    let capability_files: Vec<_> = fs::read_dir(manifest_dir().join("capabilities"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(capability_files.len(), 1, "one capability file");
}

#[test]
fn the_build_script_and_handler_list_every_command() {
    let build = read(&manifest_dir().join("build.rs"));
    let block_start = build
        .find("const COMMANDS")
        .expect("build.rs lists the commands");
    let block = &build[block_start..block_start + build[block_start..].find("];").unwrap()];
    let listed: BTreeSet<String> = quoted_strings(block).into_iter().collect();
    let mut expected: BTreeSet<String> = COMMAND_NAMES.iter().map(|s| (*s).to_owned()).collect();
    expected.insert("dev_report".into());
    assert_eq!(listed, expected, "build.rs command list");

    let lib = read(&manifest_dir().join("src/lib.rs"));
    for name in COMMAND_NAMES {
        assert!(
            lib.contains(&format!("commands::{name}")),
            "{name} is not registered in lib.rs"
        );
    }
    assert!(lib.contains("commands::dev_report"));
    let commands = read(&manifest_dir().join("src/commands.rs")).replace('\u{d}', "");
    for name in COMMAND_NAMES {
        let plain = commands.contains(&format!("pub async fn {name}("));
        let generic = commands.contains(&format!("pub async fn {name}<"));
        assert!(plain || generic, "{name} is not a command");
    }
    // Debug-only: the dev report command is compiled out of release builds.
    assert!(
        commands.contains("#[cfg(debug_assertions)]\n#[tauri::command]\npub async fn dev_report")
    );
}

#[test]
fn only_the_allowed_plugins_are_used_and_no_generic_fs_or_shell() {
    let cargo = read(&manifest_dir().join("Cargo.toml"));
    let dependencies: Vec<&str> = cargo
        .lines()
        .skip_while(|l| !l.starts_with("[dependencies]"))
        .skip(1)
        .take_while(|l| !l.starts_with('['))
        .filter_map(|l| l.split('=').next())
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for plugin in [
        "tauri-plugin-dialog",
        "tauri-plugin-window-state",
        "tauri-plugin-single-instance",
        "tauri-plugin-log",
    ] {
        assert!(dependencies.contains(&plugin), "{plugin} is required");
    }
    for forbidden in [
        "tauri-plugin-fs",
        "tauri-plugin-shell",
        "tauri-plugin-http",
        "tauri-plugin-opener",
        "tauri-plugin-process",
    ] {
        assert!(
            !dependencies.contains(&forbidden),
            "{forbidden} must not be a dependency"
        );
    }
    let lib = read(&manifest_dir().join("src/lib.rs"));
    assert!(!lib.contains("tauri_plugin_fs") && !lib.contains("tauri_plugin_shell"));
    for registered in [
        "single_instance::init",
        "tauri_plugin_log::Builder",
        "window_state::Builder",
        "tauri_plugin_dialog::init",
    ] {
        assert!(lib.contains(registered), "{registered} is not registered");
    }
}

#[test]
fn no_rust_code_or_dependency_decodes_messagepack() {
    // Needles are assembled so that this file does not match itself.
    let needles = [
        ["msg", "pack"].concat(),
        ["message", "pack"].concat(),
        ["rm", "p_"].concat(),
        ["rm", "pv"].concat(),
    ];
    let mut scanned = 0;
    for entry in fs::read_dir(manifest_dir().join("src")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs")
            || path.file_name().and_then(|n| n.to_str()) == Some("config_tests.rs")
        {
            continue;
        }
        scanned += 1;
        for (number, line) in read(&path).lines().enumerate() {
            let code = line.trim_start();
            if code.starts_with("//") {
                continue;
            }
            let lower = code.to_lowercase();
            for needle in &needles {
                assert!(
                    !lower.contains(needle.as_str()),
                    "{}:{} mentions {needle}",
                    path.display(),
                    number + 1
                );
            }
        }
    }
    assert!(scanned >= 10, "the scan found the sources");

    // Neither a direct nor a transitive dependency may be a MessagePack crate.
    let lock = read(&repo_root().join("Cargo.lock"));
    for line in lock.lines().filter(|l| l.starts_with("name = ")) {
        let lower = line.to_lowercase();
        assert!(
            !lower.contains(needles[0].as_str()) && !lower.contains(needles[1].as_str()),
            "{line}"
        );
        assert!(
            !lower.starts_with(&format!("name = \"{}", needles[2].trim_end_matches('_'))),
            "{line}"
        );
    }
}
