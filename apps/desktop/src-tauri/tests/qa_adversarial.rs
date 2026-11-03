//! QA adversarial tests for the M03a storage layer. They use only the public API of the library
//! crate and probe hostile inputs: crafted board files, file-handle abuse, binary decoders on
//! malformed input, error-message leakage, and session races.

use dvizh_board_lib::board_db::{self, Access, NewBoardRecord, OpRow};
use dvizh_board_lib::errors::ShellError;
use dvizh_board_lib::frame;
use dvizh_board_lib::handles::{Direction, FileHandles};
use dvizh_board_lib::library::{Library, NewBoardArgs};
use dvizh_board_lib::payload::decode_base64;
use dvizh_board_lib::state::AppState;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

static COUNTER: AtomicU32 = AtomicU32::new(0);

struct Dir(PathBuf);

impl Dir {
    fn new() -> Self {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("dvizh-qa-{}-{n}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const ID: &str = "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B";

fn new_args() -> NewBoardArgs {
    serde_json::from_value(serde_json::json!({
        "title": "QA", "schemaVersion": 1, "actorId": "qa"
    }))
    .unwrap()
}

fn make_board_file(path: &Path) {
    board_db::create_file(
        path,
        &NewBoardRecord {
            id: ID,
            title: "QA",
            actor_id: "qa",
            schema_version: 1,
            created_at: 1,
        },
    )
    .unwrap();
}

/// Tiny deterministic generator so the tests need no extra dependency.
struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }
    fn byte(&mut self) -> u8 {
        (self.next() & 0xFF) as u8
    }
    fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.byte()).collect()
    }
}

// ---------------------------------------------------------------------------------------------
// base64: differential test against an independent encoder, plus non-canonical forms
// ---------------------------------------------------------------------------------------------

fn encode_base64(data: &[u8], pad: bool) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
        let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(A[((n >> 18) & 63) as usize] as char);
        out.push(A[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(A[((n >> 6) & 63) as usize] as char);
        } else if pad {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(A[(n & 63) as usize] as char);
        } else if pad {
            out.push('=');
        }
    }
    out
}

#[test]
fn base64_matches_an_independent_encoder_for_every_length() {
    let mut rng = Lcg(7);
    for length in 0..300 {
        let data = rng.bytes(length);
        for pad in [true, false] {
            let text = encode_base64(&data, pad);
            assert_eq!(
                decode_base64(&text).unwrap(),
                data,
                "len {length} pad {pad}"
            );
        }
    }
}

#[test]
fn base64_rejects_every_non_canonical_or_foreign_form() {
    let bad = [
        "Zh==",                             // non-zero trailing bits
        "Zm9=",                             // non-zero trailing bits (3 chars)
        "Zg=\n",                            // newline after padding
        "Zg==\n",                           // trailing newline
        "\nZg==",                           // leading newline
        " Zg==",                            // space
        "Zm9v\r\n",                         // CRLF
        "Zm-v",                             // url-safe alphabet
        "Zm_v",                             // url-safe alphabet
        "Zm9v====",                         // too much padding
        "=Zg=",                             // leading padding
        "Zg=a",                             // padding not at end
        "Z\u{0}g==",                        // NUL
        "Zm9\u{e9}",                        // non-ASCII
        "\u{ff1a}\u{ff1a}\u{ff1a}\u{ff1a}", // full-width characters
        "Z",                                // one char cannot encode anything
        "Zm9vY",                            // 5 chars: one dangling char
    ];
    for text in bad {
        assert!(decode_base64(text).is_err(), "{text:?} must be rejected");
    }
}

#[test]
fn base64_never_panics_on_arbitrary_text() {
    let mut rng = Lcg(99);
    for _ in 0..3000 {
        let length = (rng.next() % 40) as usize;
        let text: String = (0..length)
            .map(|_| {
                let pool = b"AZaz09+/=-_ \n\t\0";
                pool[(rng.next() as usize) % pool.len()] as char
            })
            .collect();
        let _ = decode_base64(&text);
    }
}

// ---------------------------------------------------------------------------------------------
// frames
// ---------------------------------------------------------------------------------------------

#[test]
fn frame_decode_never_panics_and_round_trips_random_parts() {
    let mut rng = Lcg(3);
    for _ in 0..4000 {
        let length = (rng.next() % 48) as usize;
        let bytes = rng.bytes(length);
        let _ = frame::decode(&bytes);
    }
    for _ in 0..200 {
        let count = (rng.next() % 10) as usize;
        let parts: Vec<Vec<u8>> = (0..count)
            .map(|_| {
                let n = (rng.next() % 300) as usize;
                rng.bytes(n)
            })
            .collect();
        let refs: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
        let encoded = frame::encode(&refs).unwrap();
        let decoded = frame::decode(&encoded).unwrap();
        assert_eq!(decoded.len(), parts.len());
        for (a, b) in decoded.iter().zip(&parts) {
            assert_eq!(*a, b.as_slice());
        }
        // Any single-byte truncation must be rejected, never accepted as a shorter frame.
        if !encoded.is_empty() {
            assert!(frame::decode(&encoded[..encoded.len() - 1]).is_err());
        }
    }
}

// ---------------------------------------------------------------------------------------------
// file-handle allowlist
// ---------------------------------------------------------------------------------------------

#[test]
fn handles_never_resolve_for_guessed_traversal_or_prefixed_ids() {
    let handles = FileHandles::new();
    let real = handles
        .register(PathBuf::from("C:/users/someone/in.dvizh"), Direction::Open)
        .unwrap();
    let suffix = real.id.strip_prefix("fh:").unwrap();
    let tricks = vec![
        suffix.to_string(),                       // without the prefix
        format!("{} ", real.id),                  // trailing space
        format!(" {}", real.id),                  // leading space
        real.id.to_lowercase(),                   // case folding
        format!("{}/../x", real.id),              // traversal suffix
        format!("{}\0", real.id),                 // NUL
        real.id[..real.id.len() - 1].to_string(), // prefix of a real id
        format!("{}x", real.id),                  // extension of a real id
        "fh:*".to_string(),
        "*".to_string(),
        "..".to_string(),
        "C:/users/someone/in.dvizh".to_string(),
        "\\\\server\\share\\x".to_string(),
        "file:///C:/Windows/win.ini".to_string(),
    ];
    for trick in tricks {
        assert!(
            handles.resolve(&trick, Direction::Open).is_err(),
            "{trick:?} must not resolve"
        );
        assert!(handles.resolve(&trick, Direction::Save).is_err());
    }
    assert!(handles.resolve(&real.id, Direction::Open).is_ok());
}

#[test]
fn handles_are_unique_isolated_per_instance_and_the_cap_holds() {
    let a = FileHandles::new();
    let b = FileHandles::new();
    let mut seen = std::collections::HashSet::new();
    let mut ids = Vec::new();
    for i in 0..500 {
        let info = a
            .register(PathBuf::from(format!("{i}.dvizh")), Direction::Open)
            .unwrap();
        assert!(seen.insert(info.id.clone()), "duplicate handle id");
        ids.push(info.id);
    }
    assert!(
        a.len() <= 64,
        "the allowlist must stay bounded, got {}",
        a.len()
    );
    for id in &ids {
        assert!(b.resolve(id, Direction::Open).is_err(), "another instance");
    }
    // The newest handles survive; the oldest are gone.
    assert!(a.resolve(ids.last().unwrap(), Direction::Open).is_ok());
    assert!(a.resolve(&ids[0], Direction::Open).is_err());
}

#[test]
fn handle_display_name_is_only_the_file_name() {
    let handles = FileHandles::new();
    for (path, name) in [
        ("C:/Users/alice/secret/board.dvizh", "board.dvizh"),
        ("/home/alice/x.dvizh", "x.dvizh"),
        ("plain.dvizh", "plain.dvizh"),
    ] {
        let info = handles
            .register(PathBuf::from(path), Direction::Open)
            .unwrap();
        assert_eq!(info.name, name);
        assert!(!info.id.contains("alice"));
    }
}

// ---------------------------------------------------------------------------------------------
// hostile board files
// ---------------------------------------------------------------------------------------------

fn tamper(dir: &Dir, name: &str, sql: &str) -> PathBuf {
    let path = dir.join(name);
    make_board_file(&path);
    let connection = Connection::open(&path).unwrap();
    connection.execute_batch(sql).unwrap();
    drop(connection);
    path
}

#[test]
fn import_rejects_hostile_schema_objects() {
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    let cases = [
        (
            "trigger",
            "CREATE TRIGGER t AFTER INSERT ON oplog BEGIN DELETE FROM blobs; END",
        ),
        ("view", "CREATE VIEW v AS SELECT load_extension('x')"),
        ("analyze stat table", "ANALYZE"),
        ("extra table2", "CREATE TABLE evil(x)"),
        ("index", "CREATE INDEX i ON oplog(ts)"),
        (
            "partial index",
            "CREATE INDEX i ON oplog(ts) WHERE synced = 0",
        ),
        ("virtual table", "CREATE VIRTUAL TABLE v USING fts5(a)"),
    ];
    for (name, sql) in cases {
        let path = tamper(&dir, &format!("{}.dvizh", name.replace(' ', "_")), sql);
        let before = std::fs::read(&path).unwrap();
        let error = library.import(&path).unwrap_err();
        assert!(
            matches!(error.code(), "not_a_board" | "corrupt"),
            "{name}: {error}"
        );
        assert_eq!(
            std::fs::read(&path).unwrap(),
            before,
            "{name}: source modified"
        );
    }
    // Nothing was imported.
    assert!(library.list().unwrap().is_empty());
}

/// A generated column does not show up in `pragma_table_info`, so the schema check could miss it.
/// A hostile file must not be able to smuggle SQL expressions into the library this way.
#[test]
#[ignore = "QA finding P3: verify_schema uses pragma_table_info, which hides generated columns; run with --ignored"]
fn import_rejects_hidden_generated_columns() {
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    let path = tamper(
        &dir,
        "gen.dvizh",
        "ALTER TABLE blobs ADD COLUMN g INTEGER GENERATED ALWAYS AS (length(data)) VIRTUAL",
    );
    let result = library.import(&path);
    assert!(
        result.is_err(),
        "a table with a hidden generated column is not the section 15.1 schema"
    );
}

#[test]
#[ignore = "QA finding P3: verify_schema ignores constraints such as CHECK (id = 1); run with --ignored"]
fn import_rejects_check_constraint_and_table_option_tampering() {
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    // snapshot without its CHECK (id = 1): same columns, different constraint.
    let path = dir.join("nocheck.dvizh");
    make_board_file(&path);
    {
        let c = Connection::open(&path).unwrap();
        c.execute_batch(
            "PRAGMA writable_schema = ON;
             UPDATE sqlite_master SET sql = replace(sql, 'CHECK (id = 1)', '') WHERE name = 'snapshot';",
        )
        .unwrap();
    }
    let result = library.import(&path);
    assert!(
        result.is_err(),
        "a snapshot table without CHECK (id = 1) is not the section 15.1 schema"
    );
}

#[test]
fn a_hostile_meta_title_cannot_escape_through_the_listing() {
    // Board ids come from the file name; titles are only data. A title full of path characters or
    // control bytes must round-trip as text and never influence any path.
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    let id = library.create(&new_args()).unwrap();
    let state = AppState::new(dir.join("lib"));
    let session = state.open_session(&id).unwrap();
    let nasty = "../../x\u{0}\r\n'; DROP TABLE meta; --";
    state
        .sessions
        .get(session)
        .unwrap()
        .with_connection(|c, _| board_db::set_meta(c, "title", nasty.as_bytes()))
        .unwrap();
    state.sessions.close(session).unwrap();
    let listed = library.list().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].title, nasty);
    assert_eq!(
        std::fs::read_dir(dir.join("lib").join("boards"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn import_of_a_board_whose_declared_id_is_hostile_gets_a_fresh_id_inside_the_library() {
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    let path = dir.join("evil.dvizh");
    make_board_file(&path);
    {
        let c = Connection::open(&path).unwrap();
        c.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'board_id'",
            ["board:../../../evil".as_bytes()],
        )
        .unwrap();
    }
    let id = library.import(&path).unwrap();
    assert!(id.starts_with("board:"));
    let boards = dir.join("lib").join("boards");
    let entries: Vec<_> = std::fs::read_dir(&boards)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert!(entries[0].ends_with(".dvizh"));
    assert!(!dir.join("evil").exists());
}

// ---------------------------------------------------------------------------------------------
// error messages must not leak paths
// ---------------------------------------------------------------------------------------------

fn assert_no_path_leak(error: &ShellError, secrets: &[&str]) {
    let text = format!("{error}");
    for secret in secrets {
        assert!(!text.contains(secret), "error leaks `{secret}`: {text}");
    }
}

fn leak_fixture() -> (Dir, Library, String, Vec<String>) {
    let dir = Dir::new();
    let root = dir.join("lib");
    let library = Library::new(&root);
    let id = library.create(&new_args()).unwrap();
    let mut secrets = vec![
        root.to_string_lossy().into_owned(),
        dir.0.to_string_lossy().into_owned(),
        "dvizh-qa-".to_string(),
    ];
    if let Ok(user) = std::env::var("USERNAME").or_else(|_| std::env::var("USER")) {
        if user.len() > 2 {
            secrets.push(user);
        }
    }
    (dir, library, id, secrets)
}

fn refs(secrets: &[String]) -> Vec<&str> {
    secrets.iter().map(String::as_str).collect()
}

#[test]
fn import_errors_do_not_leak_absolute_paths() {
    let (dir, library, _id, secrets) = leak_fixture();
    let secrets = refs(&secrets);
    assert_no_path_leak(
        &library.import(&dir.join("missing.dvizh")).unwrap_err(),
        &secrets,
    );
    assert_no_path_leak(&library.import(&dir.0).unwrap_err(), &secrets);
    let text_file = dir.join("t.dvizh");
    std::fs::write(&text_file, b"hello hello hello hello hello").unwrap();
    assert_no_path_leak(&library.import(&text_file).unwrap_err(), &secrets);
}

#[test]
#[ignore = "QA finding P2: SQLite error text from VACUUM INTO embeds the absolute staging path (errors.rs promises no absolute paths); run with --ignored"]
fn export_to_a_missing_directory_does_not_leak_the_path() {
    let (dir, library, id, secrets) = leak_fixture();
    let target = dir.join("no-such-dir").join("out.dvizh");
    let error = library.export(&id, &target).unwrap_err();
    assert_no_path_leak(&error, &refs(&secrets));
}

#[test]
fn export_onto_a_directory_does_not_leak_the_path() {
    let (dir, library, id, secrets) = leak_fixture();
    let as_dir = dir.join("is-a-dir");
    std::fs::create_dir_all(&as_dir).unwrap();
    let error = library.export(&id, &as_dir).unwrap_err();
    assert_no_path_leak(&error, &refs(&secrets));
}

#[test]
fn file_errors_do_not_leak_absolute_paths() {
    let (dir, _library, _id, secrets) = leak_fixture();
    let secrets = refs(&secrets);
    assert_no_path_leak(
        &dvizh_board_lib::library::write_user_file(&dir.join("nope").join("f.bin"), b"x")
            .unwrap_err(),
        &secrets,
    );
    assert_no_path_leak(
        &dvizh_board_lib::library::read_file_limited(&dir.join("missing"), 10).unwrap_err(),
        &secrets,
    );
}

// ---------------------------------------------------------------------------------------------
// append / snapshot / blob / meta boundaries
// ---------------------------------------------------------------------------------------------

fn frame_body(header: &str, parts: &[&[u8]]) -> Vec<u8> {
    let mut all: Vec<&[u8]> = vec![header.as_bytes()];
    all.extend_from_slice(parts);
    frame::encode(&all).unwrap()
}

#[test]
fn append_bodies_with_hostile_headers_are_rejected_atomically() {
    let dir = Dir::new();
    let path = dir.join("b.dvizh");
    make_board_file(&path);
    let mut c = board_db::open(&path, Access::ReadWrite).unwrap();
    let long = "x".repeat(257);
    let cases: Vec<(String, Vec<u8>)> = vec![
        (
            "float ts".into(),
            frame_body(r#"[{"txId":"a","actor":"b","hlc":"c","ts":1.5}]"#, &[b"d"]),
        ),
        (
            "ts above i64".into(),
            frame_body(
                r#"[{"txId":"a","actor":"b","hlc":"c","ts":9223372036854775808}]"#,
                &[b"d"],
            ),
        ),
        (
            "negative ts".into(),
            frame_body(r#"[{"txId":"a","actor":"b","hlc":"c","ts":-1}]"#, &[b"d"]),
        ),
        (
            "missing field".into(),
            frame_body(r#"[{"txId":"a","actor":"b","ts":1}]"#, &[b"d"]),
        ),
        (
            "extra field".into(),
            frame_body(
                r#"[{"txId":"a","actor":"b","hlc":"c","ts":1,"seq":5}]"#,
                &[b"d"],
            ),
        ),
        (
            "empty txId".into(),
            frame_body(r#"[{"txId":"","actor":"b","hlc":"c","ts":1}]"#, &[b"d"]),
        ),
        (
            "long hlc".into(),
            frame_body(
                &format!(r#"[{{"txId":"a","actor":"b","hlc":"{long}","ts":1}}]"#),
                &[b"d"],
            ),
        ),
        (
            "header not an array".into(),
            frame_body(r#"{"txId":"a"}"#, &[b"d"]),
        ),
        (
            "count mismatch (more data)".into(),
            frame_body(
                r#"[{"txId":"a","actor":"b","hlc":"c","ts":1}]"#,
                &[b"d", b"e"],
            ),
        ),
        (
            "count mismatch (less data)".into(),
            frame_body(r#"[{"txId":"a","actor":"b","hlc":"c","ts":1}]"#, &[]),
        ),
        ("header not UTF-8".into(), {
            let all: Vec<&[u8]> = vec![&[0xFF, 0xFE, 0x5B, 0x5D], b"d"];
            frame::encode(&all).unwrap()
        }),
        ("no parts at all".into(), vec![0, 0, 0, 0]),
    ];
    for (name, body) in cases {
        let error = board_db::decode_append_body(&body)
            .map(|rows| rows.len())
            .expect_err(&format!("{name} must be rejected"));
        assert!(
            matches!(error.code(), "invalid_argument" | "too_large"),
            "{name}: {error}"
        );
    }
    // A valid first row followed by an invalid second must not produce rows at all (decode is
    // all-or-nothing, so nothing partial can be appended).
    let body = frame_body(
        r#"[{"txId":"a","actor":"b","hlc":"c","ts":1},{"txId":"","actor":"b","hlc":"c","ts":1}]"#,
        &[b"d", b"e"],
    );
    assert!(board_db::decode_append_body(&body).is_err());
    let loaded = board_db::load_state(&mut c, ID).unwrap();
    assert_eq!(
        frame::decode(&loaded).unwrap().len(),
        4,
        "no ops were stored"
    );
}

#[test]
fn append_accepts_extreme_but_valid_values_and_keeps_bytes_exact() {
    let dir = Dir::new();
    let path = dir.join("b.dvizh");
    make_board_file(&path);
    let mut c = board_db::open(&path, Access::ReadWrite).unwrap();
    let max = "x".repeat(256);
    let data: Vec<u8> = (0..=255u8).cycle().take(5000).collect();
    let body = frame_body(
        &format!(
            r#"[{{"txId":"{max}","actor":"{max}","hlc":"{max}","ts":9223372036854775807}},
                {{"txId":"é","actor":"日本","hlc":"🙂","ts":0}}]"#
        ),
        &[&data, b""],
    );
    let rows: Vec<OpRow<'_>> = board_db::decode_append_body(&body).unwrap();
    board_db::append_ops(&mut c, &rows).unwrap();
    let frame_bytes = board_db::load_state(&mut c, ID).unwrap();
    let parts = frame::decode(&frame_bytes).unwrap();
    assert_eq!(parts[4], data.as_slice());
    assert!(parts[5].is_empty());
}

#[test]
fn snapshot_sequence_numbers_at_the_extremes_are_errors_not_panics() {
    let dir = Dir::new();
    let path = dir.join("b.dvizh");
    make_board_file(&path);
    let mut c = board_db::open(&path, Access::ReadWrite).unwrap();
    for seq in [i64::MIN, -1, 1, i64::MAX] {
        let error = board_db::write_snapshot(&mut c, seq, b"s").unwrap_err();
        assert_eq!(error.code(), "invalid_argument", "{seq}");
    }
    // Nothing was written by the failed attempts.
    let loaded = board_db::load_state(&mut c, ID).unwrap();
    let parts = frame::decode(&loaded).unwrap();
    assert!(parts[1].is_empty());
    board_db::write_snapshot(&mut c, 0, b"ok").unwrap();
}

#[test]
fn unsynced_ops_and_mark_synced_handle_extremes() {
    let dir = Dir::new();
    let path = dir.join("b.dvizh");
    make_board_file(&path);
    let mut c = board_db::open(&path, Access::ReadWrite).unwrap();
    for (after, limit) in [(-1, 1), (0, 0), (0, 10_001), (i64::MIN, 1)] {
        assert_eq!(
            board_db::unsynced_ops(&c, after, limit).unwrap_err().code(),
            "invalid_argument",
            "{after} {limit}"
        );
    }
    // Reading past the end of the log is an empty page, not an error.
    let page = board_db::unsynced_ops(&c, i64::MAX, 10).unwrap();
    assert_eq!(frame::decode(&page).unwrap().len(), 1);
    // Marking unknown or huge sequence numbers is a no-op.
    board_db::mark_synced(&mut c, &[i64::MAX, 0, 5, 5, 5]).unwrap();
    assert_eq!(
        board_db::mark_synced(&mut c, &[1, -1]).unwrap_err().code(),
        "invalid_argument"
    );
}

#[test]
fn blob_and_mime_validation_rejects_lookalikes() {
    let dir = Dir::new();
    let path = dir.join("b.dvizh");
    make_board_file(&path);
    let c = board_db::open(&path, Access::ReadWrite).unwrap();
    let good = format!("sha256:{}", "ab".repeat(32));
    let bad_hashes = vec![
        format!("SHA256:{}", "ab".repeat(32)),
        format!("sha256:{}", "AB".repeat(32)),
        format!("sha256:{}", "ab".repeat(31)),
        format!("sha256:{}g", "ab".repeat(31) + "a"),
        format!("sha256:{}\n", "ab".repeat(32)),
        format!(" sha256:{}", "ab".repeat(32)),
        format!("sha256:{}", "\u{ff10}".repeat(64)),
        format!("sha1:{}", "ab".repeat(32)),
        format!("sha256:{}'; DROP TABLE blobs;--", "ab".repeat(26)),
        String::new(),
    ];
    for hash in &bad_hashes {
        assert!(
            board_db::put_blob(&c, hash, "image/png", b"x").is_err(),
            "put {hash:?}"
        );
        assert!(board_db::get_blob(&c, hash).is_err(), "get {hash:?}");
    }
    for mime in [
        "",
        "png",
        "/png",
        "image/",
        "image/png/x",
        "image/ png",
        "image/png\n",
        "image/\u{e9}",
        "image/png;x",
        &"a/".repeat(2),
    ] {
        let result = board_db::put_blob(&c, &good, mime, b"x");
        // `;` is a graphic ASCII character, so only the structural cases below must fail.
        if !mime.contains(';') {
            assert!(result.is_err(), "mime {mime:?}");
        }
    }
    // Empty blob data is legal and distinct from "missing".
    let empty = format!("sha256:{}", "cd".repeat(32));
    board_db::put_blob(&c, &empty, "image/png", b"").unwrap();
    assert_eq!(board_db::get_blob(&c, &empty).unwrap(), Some(Vec::new()));
}

#[test]
fn meta_keys_are_matched_exactly() {
    let dir = Dir::new();
    let path = dir.join("b.dvizh");
    make_board_file(&path);
    let c = board_db::open(&path, Access::ReadWrite).unwrap();
    for key in [
        "Title",
        "title ",
        " title",
        "title\0",
        "titl\u{e9}",
        "board_id",
        "created_at",
        "",
        "title\n",
        "thumbnail2",
        "session_state ",
        "sqlite_master",
        "%",
    ] {
        assert!(board_db::set_meta(&c, key, b"x").is_err(), "key {key:?}");
    }
    for value in [
        "",
        "-1",
        "+1",
        " 1",
        "1 ",
        "1e3",
        "4294967296",
        "0x10",
        "1.0",
        "٣",
    ] {
        let result = board_db::set_meta(&c, "schema_version", value.as_bytes());
        assert!(result.is_err(), "schema_version {value:?} must be rejected");
    }
    assert!(board_db::set_meta(&c, "schema_version", &[0xFF, 0xFE]).is_err());
    assert!(board_db::set_meta(&c, "title", &[0xFF, 0xFE]).is_err());
    assert!(board_db::set_meta(&c, "actor_id", b"").is_err());
    // Binary meta values are stored untouched, including NUL bytes.
    let value: Vec<u8> = (0..=255u8).collect();
    board_db::set_meta(&c, "thumbnail", &value).unwrap();
    board_db::set_meta(&c, "session_state", &[]).unwrap();
}

// ---------------------------------------------------------------------------------------------
// session races
// ---------------------------------------------------------------------------------------------

#[test]
fn closing_a_session_while_appends_are_in_flight_never_corrupts_the_log() {
    let dir = Dir::new();
    let state = AppState::new(dir.join("lib"));
    let id = state.library.create(&new_args()).unwrap();
    for _round in 0..5 {
        let session = state.open_session(&id).unwrap();
        let ok = Arc::new(AtomicU32::new(0));
        let mut threads = Vec::new();
        for t in 0..6u32 {
            let state = state.clone();
            let ok = Arc::clone(&ok);
            threads.push(std::thread::spawn(move || {
                for n in 0..40u32 {
                    let payload = [t as u8, n as u8];
                    let body = frame_body(
                        &format!(r#"[{{"txId":"t{t}n{n}","actor":"a","hlc":"h","ts":1}}]"#),
                        &[&payload],
                    );
                    match state.sessions.get(session) {
                        Ok(s) => {
                            let r = s.with_connection(|c, _| {
                                let rows = board_db::decode_append_body(&body)?;
                                board_db::append_ops(c, &rows)
                            });
                            if r.is_ok() {
                                ok.fetch_add(1, Ordering::SeqCst);
                            } else {
                                panic!("append failed: {r:?}");
                            }
                        }
                        Err(e) => assert_eq!(e.code(), "invalid_session"),
                    }
                }
            }));
        }
        let closer = {
            let state = state.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(2));
                let _ = state.sessions.close(session);
            })
        };
        for t in threads {
            t.join().unwrap();
        }
        closer.join().unwrap();
        // Every acknowledged append is in the file; nothing else is.
        let reopened = state.open_session(&id).unwrap();
        let loaded = state
            .sessions
            .get(reopened)
            .unwrap()
            .with_connection(board_db::load_state)
            .unwrap();
        let parts = frame::decode(&loaded).unwrap();
        let header: serde_json::Value = serde_json::from_slice(parts[0]).unwrap();
        let total = header["meta"]["lastSeq"].as_i64().unwrap();
        assert!(total >= i64::from(ok.load(Ordering::SeqCst)));
        state.sessions.close(reopened).unwrap();
        // Each round's rows accumulate; reset the log for the next round.
        let path = state.library.board_path(&id).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.execute("DELETE FROM oplog", []).unwrap();
    }
}

#[test]
fn deleting_a_board_while_a_command_holds_the_session_does_not_hang_or_panic() {
    let dir = Dir::new();
    let state = AppState::new(dir.join("lib"));
    let id = state.library.create(&new_args()).unwrap();
    let session = state.open_session(&id).unwrap();
    let held = state.sessions.get(session).unwrap();
    // delete_board drops the map entry but the running command still owns the connection. On
    // Windows the file cannot be removed yet; on other systems it can. Either way: no panic, no
    // hang, and a typed result.
    let result = state.delete_board(&id);
    if let Err(error) = &result {
        assert!(
            ["io", "permission_denied", "busy"].contains(&error.code()),
            "{error}"
        );
    }
    assert_eq!(
        state.sessions.get(session).err().map(|e| e.code()),
        Some("invalid_session")
    );
    drop(held);
    // Once the command finishes the delete succeeds (idempotent retry).
    if result.is_err() {
        state.delete_board(&id).unwrap();
    }
    assert!(state.library.list().unwrap().is_empty());
    assert_eq!(state.open_session(&id).unwrap_err().code(), "not_found");
}

#[test]
fn board_ids_that_try_to_escape_the_library_are_rejected_everywhere() {
    let dir = Dir::new();
    let state = AppState::new(dir.join("lib"));
    for bad in [
        "board:../../evil",
        "../evil",
        "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B/../../x",
        "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B\\..\\x",
        "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B ",
        " board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B",
        "BOARD:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B",
        "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B:x",
        "C:\\Windows\\win.ini",
        "",
    ] {
        assert_eq!(
            state.open_session(bad).unwrap_err().code(),
            "invalid_argument",
            "{bad:?}"
        );
        assert!(state.delete_board(bad).is_err(), "{bad:?}");
        assert!(state.library.duplicate(bad).is_err(), "{bad:?}");
        assert!(
            state.library.export(bad, &dir.join("x.dvizh")).is_err(),
            "{bad:?}"
        );
        let mut args = new_args();
        args.id = Some(bad.to_string());
        assert!(state.library.create(&args).is_err(), "{bad:?}");
    }
    assert!(!dir.join("evil").exists());
    assert!(!dir.join("x.dvizh").exists());
}

#[test]
fn creating_a_board_twice_with_one_id_is_already_exists_and_keeps_the_first() {
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    let mut args = new_args();
    args.id = Some(ID.to_string());
    assert_eq!(library.create(&args).unwrap(), ID);
    let before = std::fs::read(library.board_path(ID).unwrap()).unwrap();
    let error = library.create(&args).unwrap_err();
    assert_eq!(error.code(), "already_exists");
    assert_eq!(
        std::fs::read(library.board_path(ID).unwrap()).unwrap(),
        before
    );
    let leftovers: Vec<_> = std::fs::read_dir(dir.join("lib").join("boards"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(
        leftovers.len(),
        1,
        "no staging files left behind: {leftovers:?}"
    );
}

// ---------------------------------------------------------------------------------------------
// user files must not be collateral damage of the atomic-write staging names
// ---------------------------------------------------------------------------------------------

#[test]
#[ignore = "QA finding P3: write_file_atomic stages through `<name>.tmp` and silently consumes an unrelated user file of that name; run with --ignored"]
fn writing_a_user_file_never_touches_an_unrelated_sibling() {
    let dir = Dir::new();
    let target = dir.join("report.pdf");
    let sibling = dir.join("report.pdf.tmp");
    std::fs::write(&sibling, b"the user's own data").unwrap();
    dvizh_board_lib::library::write_user_file(&target, b"new").unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"new");
    assert_eq!(
        std::fs::read(&sibling).unwrap(),
        b"the user's own data",
        "an unrelated file next to the target was overwritten or removed"
    );
}

#[test]
#[ignore = "QA finding P3: export deletes a pre-existing `<target>.export.tmp` (and -wal/-shm) next to the user's file; run with --ignored"]
fn exporting_never_deletes_an_unrelated_sibling() {
    let dir = Dir::new();
    let library = Library::new(dir.join("lib"));
    let id = library.create(&new_args()).unwrap();
    let target = dir.join("out.dvizh");
    let sibling = dir.join("out.dvizh.export.tmp");
    std::fs::write(&sibling, b"the user's own data").unwrap();
    library.export(&id, &target).unwrap();
    assert_eq!(
        std::fs::read(&sibling).unwrap(),
        b"the user's own data",
        "an unrelated file next to the target was deleted"
    );
}
