//! End-to-end tests of the IPC glue: real command handlers, real capability file, mock webview.
//! They exercise raw request bodies, `x-dvizh-*` headers, raw responses and the `{ code, message }`
//! error shape, which the unit tests of the individual modules cannot see.

use dvizh_board_lib::frame;
use dvizh_board_lib::handles::Direction;
use dvizh_board_lib::state::AppState;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::http::{HeaderMap, HeaderName, HeaderValue};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{Manager, WebviewWindow};

struct Harness {
    webview: WebviewWindow<MockRuntime>,
    app: tauri::App<MockRuntime>,
    state: AppState,
    root: PathBuf,
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.state.reset();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn harness() -> Harness {
    let root = std::env::temp_dir().join(format!(
        "dvizh-ipc-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let state = AppState::new(&root);
    let app = dvizh_board_lib::register_commands(mock_builder())
        .manage(state.clone())
        .build(tauri::generate_context!())
        .expect("build the mock app");
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("create the main window");
    Harness {
        webview,
        app,
        state,
        root,
    }
}

fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (name, value) in pairs {
        map.insert(
            HeaderName::from_static(name),
            HeaderValue::from_str(value).unwrap(),
        );
    }
    map
}

impl Harness {
    fn call(
        &self,
        cmd: &str,
        body: InvokeBody,
        headers: HeaderMap,
    ) -> Result<InvokeResponseBody, Value> {
        get_ipc_response(
            &self.webview,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(),
                body,
                headers,
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
    }

    fn json(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        self.call(cmd, InvokeBody::Json(args), HeaderMap::new())
            .map(|body| body.deserialize::<Value>().unwrap())
    }

    fn json_raw(&self, cmd: &str, args: Value) -> Result<InvokeResponseBody, Value> {
        self.call(cmd, InvokeBody::Json(args), HeaderMap::new())
    }

    fn raw(
        &self,
        cmd: &str,
        bytes: Vec<u8>,
        pairs: &[(&'static str, &str)],
    ) -> Result<InvokeResponseBody, Value> {
        self.call(cmd, InvokeBody::Raw(bytes), headers(pairs))
    }

    fn create_board(&self) -> String {
        self.json(
            "board_create",
            json!({ "init": { "title": "IPC", "schemaVersion": 1, "actorId": "a" } }),
        )
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
    }

    fn open_session(&self, board: &str) -> u32 {
        let id = self
            .json("session_open", json!({ "boardId": board }))
            .unwrap();
        u32::try_from(id.as_u64().unwrap()).unwrap()
    }
}

fn raw_bytes(body: InvokeResponseBody) -> Vec<u8> {
    match body {
        InvokeResponseBody::Raw(bytes) => bytes,
        InvokeResponseBody::Json(text) => panic!("expected a raw response, got JSON {text}"),
    }
}

fn append_body(count: usize, payloads: &[Vec<u8>]) -> Vec<u8> {
    let envelopes: Vec<Value> = (0..count)
        .map(|i| json!({ "txId": format!("tx{i}"), "actor": "a", "hlc": format!("h{i}"), "ts": 100 + i }))
        .collect();
    let header = serde_json::to_vec(&envelopes).unwrap();
    let mut parts: Vec<&[u8]> = vec![&header];
    parts.extend(payloads.iter().map(Vec::as_slice));
    frame::encode(&parts).unwrap()
}

fn error_code(error: &Value) -> &str {
    error["code"]
        .as_str()
        .unwrap_or_else(|| panic!("not a typed error: {error}"))
}

#[test]
fn create_append_reload_read_back_byte_exact_over_ipc() {
    let h = harness();
    let board = h.create_board();
    let session = h.open_session(&board);
    let s = session.to_string();

    let payloads: Vec<Vec<u8>> = vec![
        (0..=255u8).collect(),
        vec![0xC1, 0x00, 0xFF],
        vec![],
        vec![7; 10_000],
    ];
    h.raw(
        "session_append_ops",
        append_body(4, &payloads),
        &[("x-dvizh-session", &s)],
    )
    .unwrap();
    h.raw(
        "session_write_snapshot",
        vec![9, 8, 7],
        &[("x-dvizh-session", &s), ("x-dvizh-op-seq", "2")],
    )
    .unwrap();
    h.raw(
        "meta_set",
        "Новое имя".as_bytes().to_vec(),
        &[("x-dvizh-session", &s), ("x-dvizh-key", "title")],
    )
    .unwrap();

    // Close and reopen, as the app does after a restart.
    h.json("session_close", json!({ "session": session }))
        .unwrap();
    let again = h.open_session(&board);
    let loaded = raw_bytes(
        h.json_raw("session_load", json!({ "session": again }))
            .unwrap(),
    );
    let parts = frame::decode(&loaded).unwrap();
    let header: Value = serde_json::from_slice(parts[0]).unwrap();
    assert_eq!(header["meta"]["title"], "Новое имя");
    assert_eq!(header["meta"]["snapshotOpSeq"], 2);
    assert_eq!(header["meta"]["lastSeq"], 4);
    assert_eq!(header["opCount"], 2);
    assert_eq!(parts[1], [9, 8, 7]);
    assert_eq!(parts[4], payloads[2].as_slice());
    assert_eq!(parts[5], payloads[3].as_slice());
}

#[test]
fn unsynced_ops_and_mark_synced_over_ipc() {
    let h = harness();
    let board = h.create_board();
    let session = h.open_session(&board);
    let s = session.to_string();
    let payloads = vec![vec![1u8], vec![2u8], vec![3u8]];
    h.raw(
        "session_append_ops",
        append_body(3, &payloads),
        &[("x-dvizh-session", &s)],
    )
    .unwrap();
    h.json(
        "session_mark_synced",
        json!({ "session": session, "seqs": [1, 3] }),
    )
    .unwrap();
    let bytes = raw_bytes(
        h.json_raw(
            "session_unsynced_ops",
            json!({ "session": session, "afterSeq": 0, "limit": 10 }),
        )
        .unwrap(),
    );
    let parts = frame::decode(&bytes).unwrap();
    let header: Value = serde_json::from_slice(parts[0]).unwrap();
    assert_eq!(header.as_array().unwrap().len(), 1);
    assert_eq!(header[0]["seq"], 2);
    assert_eq!(parts[1], [2]);
}

#[test]
fn blobs_and_settings_use_a_presence_flag_in_raw_responses() {
    let h = harness();
    let board = h.create_board();
    let session = h.open_session(&board);
    let s = session.to_string();
    let hash = format!("sha256:{}", "cd".repeat(32));

    let missing = raw_bytes(
        h.json_raw("blob_get", json!({ "session": session, "hash": hash }))
            .unwrap(),
    );
    assert_eq!(missing, [0]);
    let data: Vec<u8> = (0..=255u8).rev().collect();
    h.raw(
        "blob_put",
        data.clone(),
        &[
            ("x-dvizh-session", &s),
            ("x-dvizh-hash", &hash),
            ("x-dvizh-mime", "image/png"),
        ],
    )
    .unwrap();
    let found = raw_bytes(
        h.json_raw("blob_get", json!({ "session": session, "hash": hash }))
            .unwrap(),
    );
    assert_eq!(found[0], 1);
    assert_eq!(&found[1..], data.as_slice());

    assert_eq!(
        raw_bytes(h.json_raw("settings_read", json!({})).unwrap()),
        [0]
    );
    h.raw("settings_write", br#"{"theme":"dark"}"#.to_vec(), &[])
        .unwrap();
    let settings = raw_bytes(h.json_raw("settings_read", json!({})).unwrap());
    assert_eq!(settings[0], 1);
    assert_eq!(&settings[1..], br#"{"theme":"dark"}"#);
}

#[test]
fn binary_payloads_also_arrive_as_number_arrays_and_base64() {
    // What Android will send, where raw bodies are unavailable.
    let h = harness();
    let board = h.create_board();
    let session = h.open_session(&board);
    let s = session.to_string();
    let hash = format!("sha256:{}", "ef".repeat(32));
    let pairs = [
        ("x-dvizh-session", s.as_str()),
        ("x-dvizh-hash", hash.as_str()),
        ("x-dvizh-mime", "image/png"),
    ];

    h.call(
        "blob_put",
        InvokeBody::Json(json!([0, 1, 2, 255])),
        headers(&pairs),
    )
    .unwrap();
    let stored = raw_bytes(
        h.json_raw("blob_get", json!({ "session": session, "hash": hash }))
            .unwrap(),
    );
    assert_eq!(stored, [1, 0, 1, 2, 255]);

    let hash2 = format!("sha256:{}", "12".repeat(32));
    let pairs = [
        ("x-dvizh-session", s.as_str()),
        ("x-dvizh-hash", hash2.as_str()),
        ("x-dvizh-mime", "image/png"),
    ];
    h.call("blob_put", InvokeBody::Json(json!("/+8A")), headers(&pairs))
        .unwrap();
    let bytes = raw_bytes(
        h.json_raw("blob_get", json!({ "session": session, "hash": hash2 }))
            .unwrap(),
    );
    assert_eq!(bytes, [1, 0xFF, 0xEF, 0x00]);

    let error = h
        .call("blob_put", InvokeBody::Json(json!([300])), headers(&pairs))
        .unwrap_err();
    assert_eq!(error_code(&error), "invalid_argument");
}

#[test]
fn failures_are_typed_code_message_objects() {
    let h = harness();
    let cases: Vec<(&str, Result<Value, Value>, &str)> = vec![
        (
            "unknown session",
            h.json("session_close", json!({ "session": 99 })),
            "invalid_session",
        ),
        (
            "unknown board",
            h.json(
                "session_open",
                json!({ "boardId": "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B" }),
            ),
            "not_found",
        ),
        (
            "malformed board id",
            h.json("session_open", json!({ "boardId": "../evil" })),
            "invalid_argument",
        ),
        (
            "delete missing",
            h.json(
                "board_delete",
                json!({ "id": "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B" }),
            ),
            "not_found",
        ),
        (
            "bad import handle",
            h.json("board_import", json!({ "handle": "C:/Windows/win.ini" })),
            "invalid_handle",
        ),
        (
            "bad file handle",
            h.json("file_read", json!({ "handle": "fh:nope" })),
            "invalid_handle",
        ),
    ];
    for (name, result, code) in cases {
        let error = result.unwrap_err();
        assert_eq!(error_code(&error), code, "{name}: {error}");
        assert!(
            error["message"].as_str().is_some_and(|m| !m.is_empty()),
            "{name}"
        );
        assert_eq!(
            error.as_object().unwrap().len(),
            2,
            "{name}: only code and message"
        );
    }
    let board = h.create_board();
    let session = h.open_session(&board);
    let s = session.to_string();
    let no_session_header = h
        .raw("session_append_ops", append_body(0, &[]), &[])
        .unwrap_err();
    assert_eq!(error_code(&no_session_header), "invalid_argument");
    let garbage = h
        .raw(
            "session_append_ops",
            vec![1, 2, 3],
            &[("x-dvizh-session", &s)],
        )
        .unwrap_err();
    assert_eq!(error_code(&garbage), "invalid_argument");
    let bad_key = h
        .raw(
            "meta_set",
            vec![1],
            &[("x-dvizh-session", &s), ("x-dvizh-key", "board_id")],
        )
        .unwrap_err();
    assert_eq!(error_code(&bad_key), "invalid_argument");
    let bad_seq = h
        .raw(
            "session_write_snapshot",
            vec![1],
            &[("x-dvizh-session", &s), ("x-dvizh-op-seq", "5")],
        )
        .unwrap_err();
    assert_eq!(error_code(&bad_seq), "invalid_argument");
}

#[test]
fn unknown_commands_and_unlisted_plugins_are_rejected() {
    let h = harness();
    for cmd in [
        "plugin:fs|read_file",
        "plugin:shell|execute",
        "read_any_file",
        "dev_nothing",
    ] {
        assert!(
            h.json(cmd, json!({ "path": "C:/Windows/win.ini" }))
                .is_err(),
            "{cmd}"
        );
    }
}

#[test]
fn file_handles_gate_reads_writes_import_and_export() {
    let h = harness();
    let dir = h.root.join("user");
    std::fs::create_dir_all(&dir).unwrap();
    let readable = dir.join("in.bin");
    std::fs::write(&readable, [1, 2, 3, 0xC1]).unwrap();
    let open = h
        .state
        .handles
        .register(readable.clone(), Direction::Open)
        .unwrap();
    let save = h
        .state
        .handles
        .register(dir.join("out.dvizh"), Direction::Save)
        .unwrap();

    let read = raw_bytes(
        h.json_raw("file_read", json!({ "handle": open.id }))
            .unwrap(),
    );
    assert_eq!(read, [1, 2, 3, 0xC1]);
    let wrong_direction = h
        .json("file_read", json!({ "handle": save.id }))
        .unwrap_err();
    assert_eq!(error_code(&wrong_direction), "invalid_handle");
    let cannot_write_a_read_handle = h
        .raw("file_write", vec![1], &[("x-dvizh-handle", &open.id)])
        .unwrap_err();
    assert_eq!(error_code(&cannot_write_a_read_handle), "invalid_handle");
    assert_eq!(
        std::fs::read(&readable).unwrap(),
        [1, 2, 3, 0xC1],
        "a read handle never overwrites"
    );

    h.raw("file_write", vec![5, 6, 7], &[("x-dvizh-handle", &save.id)])
        .unwrap();
    assert_eq!(std::fs::read(dir.join("out.dvizh")).unwrap(), [5, 6, 7]);

    // Export through the save handle, then import through an open handle for the exported file.
    let board = h.create_board();
    h.json("board_export", json!({ "id": board, "handle": save.id }))
        .unwrap();
    let exported = h
        .state
        .handles
        .register(dir.join("out.dvizh"), Direction::Open)
        .unwrap();
    let imported = h
        .json("board_import", json!({ "handle": exported.id }))
        .unwrap();
    assert_ne!(
        imported.as_str().unwrap(),
        board,
        "the id is taken, so the import gets a new one"
    );
    let listed = h.json("board_list", json!({})).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 2);
    assert_eq!(listed[0]["title"], "IPC");

    let duplicate = h.json("board_duplicate", json!({ "id": board })).unwrap();
    assert_ne!(duplicate.as_str().unwrap(), board);
    h.json("board_delete", json!({ "id": board })).unwrap();
    assert_eq!(
        h.json("board_list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn app_info_and_title_commands_work() {
    let h = harness();
    let info = h.json("app_info", json!({})).unwrap();
    assert_eq!(info["os"], std::env::consts::OS);
    assert!(info["version"].as_str().is_some());
    // The mock window does not keep a title, so this checks routing and validation only.
    h.json("shell_set_title", json!({ "title": "Доска" }))
        .unwrap();
    assert!(h.app.get_webview_window("main").is_some());
    let error = h
        .json("shell_set_title", json!({ "title": "bad\ntitle" }))
        .unwrap_err();
    assert_eq!(error_code(&error), "invalid_argument");
}
