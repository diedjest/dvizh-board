use super::*;
use crate::testutil::TempDir;
use serde_json::{json, Value};
use std::path::PathBuf;

const ID: &str = "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B";

fn record() -> NewBoardRecord<'static> {
    NewBoardRecord {
        id: ID,
        title: "Алгебра ∑ 🧮",
        actor_id: "actor-1",
        schema_version: 1,
        created_at: 1_730_000_000_000,
    }
}

fn make_board(dir: &TempDir) -> (PathBuf, Connection) {
    let path = dir.join("board.dvizh");
    create_file(&path, &record()).unwrap();
    let connection = open(&path, Access::ReadWrite).unwrap();
    (path, connection)
}

fn op<'a>(n: usize, data: &'a [u8]) -> OpRow<'a> {
    OpRow {
        tx_id: format!("tx:{n}"),
        actor: "actor-1".into(),
        hlc: format!("{:015}-000000-actor-1", 1000 + n),
        ts: 1_730_000_000_000 + i64::try_from(n).unwrap(),
        data,
    }
}

struct Loaded {
    header: Value,
    parts: Vec<Vec<u8>>,
}

fn load(connection: &mut Connection) -> Loaded {
    let frame_bytes = load_state(connection, ID).unwrap();
    let parts: Vec<Vec<u8>> = frame::decode(&frame_bytes)
        .unwrap()
        .into_iter()
        .map(<[u8]>::to_vec)
        .collect();
    let header = serde_json::from_slice(&parts[0]).unwrap();
    Loaded { header, parts }
}

fn all_bytes() -> Vec<u8> {
    (0..=255).collect()
}

fn count(connection: &Connection, table: &str) -> i64 {
    connection
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

// --- schema and pragmas ------------------------------------------------------------------------

#[test]
fn creates_the_exact_section_15_1_schema_and_pragmas() {
    let dir = TempDir::new();
    let (path, connection) = make_board(&dir);
    drop(connection);
    assert!(
        !dir.join("board.dvizh-wal").exists(),
        "a created board is self-contained"
    );

    let plain = Connection::open(&path).unwrap();
    let pragma = |name: &str| -> i64 {
        plain
            .pragma_query_value(None, name, |row| row.get(0))
            .unwrap()
    };
    assert_eq!(
        pragma("application_id"),
        0x4456_5A48,
        "application_id is DVZH"
    );
    assert_eq!(pragma("user_version"), 1);
    let journal_mode: String = plain
        .pragma_query_value(None, "journal_mode", |r| r.get(0))
        .unwrap();
    assert_eq!(journal_mode, "wal");

    // (name, type, notnull, default, pk) per column, in order.
    type Column = (&'static str, &'static str, i64, Option<&'static str>, i64);
    let expected: [(&str, Vec<Column>); 4] = [
        (
            "meta",
            vec![("key", "TEXT", 0, None, 1), ("value", "BLOB", 1, None, 0)],
        ),
        (
            "snapshot",
            vec![
                ("id", "INTEGER", 0, None, 1),
                ("op_seq", "INTEGER", 1, None, 0),
                ("schema_version", "INTEGER", 1, None, 0),
                ("data", "BLOB", 1, None, 0),
            ],
        ),
        (
            "oplog",
            vec![
                ("seq", "INTEGER", 0, None, 1),
                ("tx_id", "TEXT", 1, None, 0),
                ("actor", "TEXT", 1, None, 0),
                ("hlc", "TEXT", 1, None, 0),
                ("ts", "INTEGER", 1, None, 0),
                ("data", "BLOB", 1, None, 0),
                ("synced", "INTEGER", 1, Some("0"), 0),
            ],
        ),
        (
            "blobs",
            vec![
                ("hash", "TEXT", 0, None, 1),
                ("mime", "TEXT", 1, None, 0),
                ("size", "INTEGER", 1, None, 0),
                ("data", "BLOB", 1, None, 0),
            ],
        ),
    ];
    for (table, columns) in expected {
        let mut statement = plain
            .prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info(?1)")
            .unwrap();
        let actual: Vec<(String, String, i64, Option<String>, i64)> = statement
            .query_map([table], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let wanted: Vec<(String, String, i64, Option<String>, i64)> = columns
            .into_iter()
            .map(|(n, t, nn, d, pk)| (n.into(), t.into(), nn, d.map(Into::into), pk))
            .collect();
        assert_eq!(actual, wanted, "table {table}");
    }

    let sql = |name: &str| -> String {
        plain
            .query_row(
                "SELECT sql FROM sqlite_master WHERE name = ?1",
                [name],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert!(sql("snapshot").contains("CHECK (id = 1)"));
    assert!(sql("oplog").contains("AUTOINCREMENT"));
    let objects: Vec<(String, String)> = plain
        .prepare("SELECT type, name FROM sqlite_master ORDER BY name")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for (kind, name) in &objects {
        let known = ["blobs", "meta", "oplog", "snapshot", "sqlite_sequence"]
            .contains(&name.as_str())
            || (kind == "index" && name.starts_with("sqlite_autoindex_"));
        assert!(known, "unexpected object {kind} {name}");
    }
}

#[test]
fn the_snapshot_table_holds_a_single_row() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    let insert = |id: i64| {
        connection.execute(
            "INSERT INTO snapshot (id, op_seq, schema_version, data) VALUES (?1, 0, 1, x'00')",
            [id],
        )
    };
    assert!(insert(1).is_ok());
    assert!(
        insert(2).is_err(),
        "CHECK (id = 1) must reject a second snapshot row"
    );
}

#[test]
fn a_connection_opened_read_write_uses_wal_and_normal_synchronous() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    let synchronous: i64 = connection
        .pragma_query_value(None, "synchronous", |r| r.get(0))
        .unwrap();
    assert_eq!(synchronous, 1, "NORMAL");
    let mode: String = connection
        .pragma_query_value(None, "journal_mode", |r| r.get(0))
        .unwrap();
    assert_eq!(mode, "wal");
}

#[test]
fn records_the_container_facts_in_meta() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let loaded = load(&mut connection);
    assert_eq!(
        loaded.header["meta"],
        json!({
            "id": ID,
            "title": "Алгебра ∑ 🧮",
            "createdAt": 1_730_000_000_000_i64,
            "actorId": "actor-1",
            "schemaVersion": 1,
            "snapshotOpSeq": 0,
            "snapshotSchemaVersion": null,
            "lastSeq": 0
        })
    );
    assert_eq!(loaded.header["hasSnapshot"], json!(false));
    assert_eq!(loaded.header["opCount"], json!(0));
    assert_eq!(
        loaded.parts.len(),
        4,
        "header, snapshot, thumbnail, session state"
    );
    assert!(loaded.parts[1..].iter().all(Vec::is_empty));
}

#[test]
fn refuses_to_create_over_an_existing_file() {
    let dir = TempDir::new();
    let (path, connection) = make_board(&dir);
    drop(connection);
    let error = create_file(&path, &record()).unwrap_err();
    assert_eq!(error.code(), "already_exists");
}

// --- append and load order -----------------------------------------------------------------------

#[test]
fn appended_ops_load_in_order_and_byte_exact() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let everything = all_bytes();
    // Bytes that no parser should be asked to understand: invalid UTF-8, invalid MessagePack (0xC1
    // is the one byte MessagePack never uses), a NUL, an empty batch.
    let batches: Vec<Vec<u8>> = vec![
        everything.clone(),
        vec![0xC1, 0xFF, 0xFE, 0x00, 0x00],
        vec![],
        vec![0x93, 0x01, 0x02, 0x03],
        b"{\"not\":\"opaque\"}".to_vec(),
    ];
    let first: Vec<OpRow<'_>> = batches[..2]
        .iter()
        .enumerate()
        .map(|(i, d)| op(i, d))
        .collect();
    let second: Vec<OpRow<'_>> = batches[2..]
        .iter()
        .enumerate()
        .map(|(i, d)| op(i + 2, d))
        .collect();
    append_ops(&mut connection, &first).unwrap();
    append_ops(&mut connection, &second).unwrap();

    let loaded = load(&mut connection);
    assert_eq!(loaded.header["opCount"], json!(5));
    assert_eq!(loaded.header["meta"]["lastSeq"], json!(5));
    assert_eq!(loaded.parts.len(), 4 + 5);
    for (index, expected) in batches.iter().enumerate() {
        assert_eq!(
            &loaded.parts[4 + index],
            expected,
            "op {index} must round-trip exactly"
        );
    }
}

#[test]
fn sequence_numbers_follow_arrival_not_envelope_order() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    // The hlc and ts of the second batch are older than the first: storage orders by arrival.
    let late = OpRow {
        ts: 9_999,
        ..op(1, b"first")
    };
    let early = OpRow {
        ts: 1,
        ..op(2, b"second")
    };
    append_ops(&mut connection, &[late]).unwrap();
    append_ops(&mut connection, &[early]).unwrap();
    let loaded = load(&mut connection);
    assert_eq!(loaded.parts[4], b"first");
    assert_eq!(loaded.parts[5], b"second");
}

#[test]
fn an_empty_append_is_a_no_op() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    append_ops(&mut connection, &[]).unwrap();
    assert_eq!(count(&connection, "oplog"), 0);
}

#[test]
fn a_failing_row_rolls_back_the_whole_append() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    connection
        .execute_batch(
            "CREATE TEMP TRIGGER reject_boom BEFORE INSERT ON oplog WHEN NEW.tx_id = 'boom' \
             BEGIN SELECT RAISE(ABORT, 'rejected'); END;",
        )
        .unwrap();
    let rows = vec![
        op(1, b"a"),
        OpRow {
            tx_id: "boom".into(),
            ..op(2, b"b")
        },
        op(3, b"c"),
    ];
    let error = append_ops(&mut connection, &rows).unwrap_err();
    assert_eq!(error.code(), "database");
    assert_eq!(count(&connection, "oplog"), 0, "all or nothing");
    append_ops(&mut connection, &[op(4, b"d")]).unwrap();
    assert_eq!(count(&connection, "oplog"), 1);
}

#[test]
fn a_second_connection_sees_committed_ops_and_nothing_else() {
    let dir = TempDir::new();
    let (path, mut writer) = make_board(&dir);
    let mut reader = open(&path, Access::ReadWrite).unwrap();
    append_ops(&mut writer, &[op(1, b"one")]).unwrap();
    assert_eq!(load(&mut reader).header["opCount"], json!(1));
    append_ops(&mut writer, &[op(2, b"two")]).unwrap();
    assert_eq!(load(&mut reader).header["opCount"], json!(2));
}

// --- append body decoding --------------------------------------------------------------------------

fn append_body(headers: &Value, datas: &[&[u8]]) -> Vec<u8> {
    let header = serde_json::to_vec(headers).unwrap();
    let mut parts: Vec<&[u8]> = vec![&header];
    parts.extend_from_slice(datas);
    frame::encode(&parts).unwrap()
}

fn envelope(tx: &str) -> Value {
    json!({ "txId": tx, "actor": "a", "hlc": "h", "ts": 5 })
}

#[test]
fn decodes_a_well_formed_append_body() {
    let body = append_body(&json!([envelope("t1"), envelope("t2")]), &[b"x", &[0xC1]]);
    let rows = decode_append_body(&body).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].tx_id, "t1");
    assert_eq!(rows[1].data, &[0xC1]);
    assert_eq!(rows[1].ts, 5);
}

#[test]
fn rejects_malformed_append_bodies() {
    let bad_json = frame::encode(&[b"not json"]).unwrap();
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("no parts", frame::encode(&[]).unwrap()),
        ("not a frame", vec![1, 2, 3]),
        ("header is not json", bad_json),
        ("count mismatch", append_body(&json!([envelope("t1")]), &[])),
        (
            "count mismatch the other way",
            append_body(&json!([]), &[b"x"]),
        ),
        ("header is an object", append_body(&json!({}), &[])),
        (
            "unknown field",
            append_body(
                &json!([{ "txId": "t", "actor": "a", "hlc": "h", "ts": 1, "seq": 9 }]),
                &[b""],
            ),
        ),
        (
            "missing field",
            append_body(&json!([{ "txId": "t", "actor": "a", "hlc": "h" }]), &[b""]),
        ),
        (
            "negative ts",
            append_body(
                &json!([{ "txId": "t", "actor": "a", "hlc": "h", "ts": -1 }]),
                &[b""],
            ),
        ),
        (
            "fractional ts",
            append_body(
                &json!([{ "txId": "t", "actor": "a", "hlc": "h", "ts": 1.5 }]),
                &[b""],
            ),
        ),
        (
            "empty tx id",
            append_body(
                &json!([{ "txId": "", "actor": "a", "hlc": "h", "ts": 1 }]),
                &[b""],
            ),
        ),
        (
            "huge actor",
            append_body(
                &json!([{ "txId": "t", "actor": "a".repeat(257), "hlc": "h", "ts": 1 }]),
                &[b""],
            ),
        ),
        (
            "wrong type",
            append_body(
                &json!([{ "txId": 5, "actor": "a", "hlc": "h", "ts": 1 }]),
                &[b""],
            ),
        ),
    ];
    for (name, body) in cases {
        let error = decode_append_body(&body).unwrap_err();
        assert!(
            ["invalid_argument", "too_large"].contains(&error.code()),
            "{name}: {error}"
        );
    }
}

#[test]
fn rejects_an_oversize_op_batch() {
    let big = vec![0u8; MAX_OP_ROW_BYTES + 1];
    let body = append_body(&json!([envelope("t1")]), &[&big]);
    assert_eq!(decode_append_body(&body).unwrap_err().code(), "too_large");
}

// --- snapshot and compaction -------------------------------------------------------------------------

#[test]
fn compaction_replaces_the_snapshot_and_load_skips_included_ops() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let batches: Vec<Vec<u8>> = (0..5u8).map(|n| vec![n; 3]).collect();
    let rows: Vec<OpRow<'_>> = batches.iter().enumerate().map(|(i, d)| op(i, d)).collect();
    append_ops(&mut connection, &rows).unwrap();

    let snapshot = all_bytes();
    write_snapshot(&mut connection, 3, &snapshot).unwrap();
    let loaded = load(&mut connection);
    assert_eq!(loaded.header["hasSnapshot"], json!(true));
    assert_eq!(loaded.header["meta"]["snapshotOpSeq"], json!(3));
    assert_eq!(loaded.header["meta"]["snapshotSchemaVersion"], json!(1));
    assert_eq!(loaded.header["meta"]["lastSeq"], json!(5));
    assert_eq!(
        loaded.header["opCount"],
        json!(2),
        "only ops after the snapshot replay"
    );
    assert_eq!(loaded.parts[1], snapshot, "snapshot is byte-exact");
    assert_eq!(loaded.parts[4], batches[3]);
    assert_eq!(loaded.parts[5], batches[4]);
    assert_eq!(
        count(&connection, "oplog"),
        5,
        "older ops stay for sync and time-lapse"
    );
    assert_eq!(count(&connection, "snapshot"), 1);

    // A second compaction replaces the single row.
    write_snapshot(&mut connection, 5, b"newer").unwrap();
    let loaded = load(&mut connection);
    assert_eq!(loaded.parts[1], b"newer");
    assert_eq!(loaded.header["opCount"], json!(0));
    assert_eq!(count(&connection, "snapshot"), 1);

    // Re-writing at the same position is allowed (a snapshot can be refreshed).
    write_snapshot(&mut connection, 5, b"newest").unwrap();
    assert_eq!(load(&mut connection).parts[1], b"newest");
}

#[test]
fn compaction_validates_the_sequence_number() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    append_ops(&mut connection, &[op(1, b"a"), op(2, b"b")]).unwrap();
    assert_eq!(
        write_snapshot(&mut connection, 3, b"s").unwrap_err().code(),
        "invalid_argument"
    );
    assert_eq!(
        write_snapshot(&mut connection, -1, b"s")
            .unwrap_err()
            .code(),
        "invalid_argument"
    );
    write_snapshot(&mut connection, 2, b"s").unwrap();
    assert_eq!(
        write_snapshot(&mut connection, 1, b"older")
            .unwrap_err()
            .code(),
        "invalid_argument",
        "a snapshot never moves backwards"
    );
    assert_eq!(
        load(&mut connection).parts[1],
        b"s",
        "failed writes change nothing"
    );
}

#[test]
fn an_empty_board_can_snapshot_at_zero() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    write_snapshot(&mut connection, 0, b"initial").unwrap();
    let loaded = load(&mut connection);
    assert_eq!(loaded.parts[1], b"initial");
    assert_eq!(loaded.header["meta"]["snapshotOpSeq"], json!(0));
}

#[test]
fn a_snapshot_records_the_schema_version_current_at_the_time() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    write_snapshot(&mut connection, 0, b"v1").unwrap();
    assert_eq!(
        load(&mut connection).header["meta"]["snapshotSchemaVersion"],
        json!(1)
    );
    set_meta(&connection, "schema_version", b"2").unwrap();
    write_snapshot(&mut connection, 0, b"v2").unwrap();
    let header = load(&mut connection).header;
    assert_eq!(header["meta"]["snapshotSchemaVersion"], json!(2));
    assert_eq!(header["meta"]["schemaVersion"], json!(2));
}

#[test]
fn compaction_is_one_transaction() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    append_ops(&mut connection, &[op(1, b"a")]).unwrap();
    write_snapshot(&mut connection, 1, b"first").unwrap();
    connection
        .execute_batch(
            "CREATE TEMP TRIGGER reject_snapshot BEFORE UPDATE ON snapshot \
             BEGIN SELECT RAISE(ABORT, 'rejected'); END;",
        )
        .unwrap();
    assert!(write_snapshot(&mut connection, 1, b"second").is_err());
    assert_eq!(load(&mut connection).parts[1], b"first");
}

#[test]
fn rejects_an_oversize_snapshot_without_touching_the_database() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let huge = vec![0u8; MAX_SNAPSHOT_BYTES + 1];
    assert_eq!(
        write_snapshot(&mut connection, 0, &huge)
            .unwrap_err()
            .code(),
        "too_large"
    );
    assert_eq!(count(&connection, "snapshot"), 0);
}

// --- blobs ---------------------------------------------------------------------------------------------

fn hash(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

#[test]
fn blobs_round_trip_byte_exact() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    let data = all_bytes();
    put_blob(&connection, &hash(1), "image/png", &data).unwrap();
    put_blob(&connection, &hash(2), "application/octet-stream", &[]).unwrap();
    assert_eq!(get_blob(&connection, &hash(1)).unwrap().unwrap(), data);
    assert_eq!(
        get_blob(&connection, &hash(2)).unwrap().unwrap(),
        Vec::<u8>::new()
    );
    assert_eq!(
        get_blob(&connection, &hash(3)).unwrap(),
        None,
        "unknown hash is None, not an error"
    );
    let (mime, size): (String, i64) = connection
        .query_row(
            "SELECT mime, size FROM blobs WHERE hash = ?1",
            [hash(1)],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((mime.as_str(), size), ("image/png", 256));
}

#[test]
fn putting_the_same_hash_twice_keeps_one_row() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    put_blob(&connection, &hash(1), "image/png", b"first").unwrap();
    put_blob(&connection, &hash(1), "image/png", b"first").unwrap();
    assert_eq!(count(&connection, "blobs"), 1);
    assert_eq!(get_blob(&connection, &hash(1)).unwrap().unwrap(), b"first");
}

#[test]
fn blobs_reject_malformed_hashes_and_mime_types() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    let upper = format!("sha256:{}", "AB".repeat(32));
    let short = format!("sha256:{}", "ab".repeat(31));
    let bad_hashes = [
        "",
        "sha256:",
        "md5:abcd",
        &upper,
        &short,
        "sha256:../../etc/passwd",
        "sha256:zz00000000000000000000000000000000000000000000000000000000000000",
    ];
    for bad in bad_hashes {
        assert_eq!(
            put_blob(&connection, bad, "image/png", b"x")
                .unwrap_err()
                .code(),
            "invalid_argument",
            "{bad}"
        );
        assert_eq!(
            get_blob(&connection, bad).unwrap_err().code(),
            "invalid_argument",
            "{bad}"
        );
    }
    for bad in [
        "",
        "png",
        "/png",
        "image/",
        "image/png/x",
        "image/ png",
        "image/png\n",
        "ü/png",
    ] {
        assert_eq!(
            put_blob(&connection, &hash(1), bad, b"x")
                .unwrap_err()
                .code(),
            "invalid_argument",
            "{bad:?}"
        );
    }
    assert_eq!(count(&connection, "blobs"), 0);
}

#[test]
fn rejects_an_oversize_blob() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    let huge = vec![0u8; MAX_BLOB_BYTES + 1];
    assert_eq!(
        put_blob(&connection, &hash(1), "image/png", &huge)
            .unwrap_err()
            .code(),
        "too_large"
    );
    assert_eq!(count(&connection, "blobs"), 0);
}

// --- meta ------------------------------------------------------------------------------------------------

#[test]
fn meta_values_round_trip_through_load() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let thumbnail = all_bytes();
    set_meta(&connection, "title", "Новая доска".as_bytes()).unwrap();
    set_meta(&connection, "thumbnail", &thumbnail).unwrap();
    set_meta(&connection, "session_state", &[0xC1, 0x00]).unwrap();
    let loaded = load(&mut connection);
    assert_eq!(loaded.header["meta"]["title"], json!("Новая доска"));
    assert_eq!(loaded.header["hasThumbnail"], json!(true));
    assert_eq!(loaded.header["hasSessionState"], json!(true));
    assert_eq!(loaded.parts[2], thumbnail);
    assert_eq!(loaded.parts[3], vec![0xC1, 0x00]);
    // Overwriting keeps one row per key.
    set_meta(&connection, "title", b"Again").unwrap();
    assert_eq!(count(&connection, "meta"), 7);
}

#[test]
fn meta_rejects_unknown_fixed_and_malformed_entries() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    for key in ["board_id", "created_at", "", "nope", "title ", "TITLE"] {
        assert_eq!(
            set_meta(&connection, key, b"x").unwrap_err().code(),
            "invalid_argument",
            "{key:?}"
        );
    }
    assert_eq!(
        set_meta(&connection, "title", &[0xFF, 0xFE])
            .unwrap_err()
            .code(),
        "invalid_argument"
    );
    assert_eq!(
        set_meta(&connection, "title", &vec![b'a'; MAX_TITLE_BYTES + 1])
            .unwrap_err()
            .code(),
        "too_large"
    );
    assert_eq!(
        set_meta(&connection, "actor_id", b"").unwrap_err().code(),
        "invalid_argument"
    );
    for bad in ["", "x", "-1", "1.5", "+2", "99999999999", " 2"] {
        assert_eq!(
            set_meta(&connection, "schema_version", bad.as_bytes())
                .unwrap_err()
                .code(),
            "invalid_argument",
            "{bad:?}"
        );
    }
    assert_eq!(
        set_meta(
            &connection,
            "thumbnail",
            &vec![0u8; MAX_META_VALUE_BYTES + 1]
        )
        .unwrap_err()
        .code(),
        "too_large"
    );
    set_meta(&connection, "schema_version", b"7").unwrap();
}

// --- unsynced ops --------------------------------------------------------------------------------------------

fn parse_frame(bytes: &[u8]) -> (Value, Vec<Vec<u8>>) {
    let parts: Vec<Vec<u8>> = frame::decode(bytes)
        .unwrap()
        .into_iter()
        .map(<[u8]>::to_vec)
        .collect();
    (
        serde_json::from_slice(&parts[0]).unwrap(),
        parts[1..].to_vec(),
    )
}

#[test]
fn unsynced_ops_page_in_order_and_skip_synced_rows() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let datas: Vec<Vec<u8>> = (0..6u8).map(|n| vec![n, 0xC1]).collect();
    let rows: Vec<OpRow<'_>> = datas.iter().enumerate().map(|(i, d)| op(i, d)).collect();
    append_ops(&mut connection, &rows).unwrap();

    let (header, parts) = parse_frame(&unsynced_ops(&connection, 0, 4).unwrap());
    let seqs: Vec<i64> = header
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h["seq"].as_i64().unwrap())
        .collect();
    assert_eq!(seqs, vec![1, 2, 3, 4]);
    assert_eq!(parts, datas[..4].to_vec());
    assert_eq!(header[0]["txId"], json!("tx:0"));
    assert_eq!(header[0]["actor"], json!("actor-1"));
    assert_eq!(header[0]["ts"], json!(1_730_000_000_000_i64));

    mark_synced(&mut connection, &[2, 3, 999]).unwrap();
    let (header, parts) = parse_frame(&unsynced_ops(&connection, 0, 10).unwrap());
    let seqs: Vec<i64> = header
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h["seq"].as_i64().unwrap())
        .collect();
    assert_eq!(seqs, vec![1, 4, 5, 6]);
    assert_eq!(parts.len(), 4);

    let (header, _) = parse_frame(&unsynced_ops(&connection, 4, 10).unwrap());
    assert_eq!(header.as_array().unwrap().len(), 2, "afterSeq is exclusive");
    let (header, parts) = parse_frame(&unsynced_ops(&connection, 6, 10).unwrap());
    assert!(header.as_array().unwrap().is_empty() && parts.is_empty());
}

#[test]
fn unsynced_ops_validate_their_arguments() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    assert_eq!(
        unsynced_ops(&connection, -1, 10).unwrap_err().code(),
        "invalid_argument"
    );
    assert_eq!(
        unsynced_ops(&connection, 0, 0).unwrap_err().code(),
        "invalid_argument"
    );
    assert_eq!(
        unsynced_ops(&connection, 0, MAX_UNSYNCED_PAGE + 1)
            .unwrap_err()
            .code(),
        "invalid_argument"
    );
    assert_eq!(
        mark_synced(&mut connection, &[1, -2]).unwrap_err().code(),
        "invalid_argument"
    );
}

// --- VACUUM INTO ---------------------------------------------------------------------------------------------

#[test]
fn vacuum_into_writes_a_consistent_valid_board_including_wal_content() {
    let dir = TempDir::new();
    let (path, mut connection) = make_board(&dir);
    let datas: Vec<Vec<u8>> = vec![all_bytes(), vec![0xC1], vec![]];
    let rows: Vec<OpRow<'_>> = datas.iter().enumerate().map(|(i, d)| op(i, d)).collect();
    append_ops(&mut connection, &rows).unwrap();
    write_snapshot(&mut connection, 1, b"snap").unwrap();
    put_blob(&connection, &hash(9), "image/png", b"png").unwrap();
    set_meta(&connection, "thumbnail", b"thumb").unwrap();
    // The connection is still open, so recent writes may live only in the WAL: a raw file copy of
    // `path` would miss them.
    assert!(dir.join("board.dvizh-wal").exists());

    let target = dir.join("copy.dvizh");
    vacuum_into(&connection, &target).unwrap();

    let mut copy = open(&target, Access::ReadWrite).unwrap();
    let loaded = load(&mut copy);
    assert_eq!(loaded.parts[1], b"snap");
    assert_eq!(loaded.parts[2], b"thumb");
    assert_eq!(loaded.header["opCount"], json!(2));
    assert_eq!(loaded.parts[4], datas[1]);
    assert_eq!(loaded.parts[5], datas[2]);
    assert_eq!(get_blob(&copy, &hash(9)).unwrap().unwrap(), b"png");

    // The copy carries the container identity.
    let plain = Connection::open(&target).unwrap();
    let application_id: i64 = plain
        .pragma_query_value(None, "application_id", |r| r.get(0))
        .unwrap();
    assert_eq!(application_id, 0x4456_5A48);
    let user_version: i64 = plain
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(user_version, 1);

    // The original is untouched.
    assert_eq!(count(&connection, "oplog"), 3);
    drop(path);
}

#[test]
fn vacuum_into_refuses_an_existing_target() {
    let dir = TempDir::new();
    let (_, connection) = make_board(&dir);
    let target = dir.join("taken.dvizh");
    std::fs::write(&target, b"precious").unwrap();
    assert_eq!(
        vacuum_into(&connection, &target).unwrap_err().code(),
        "already_exists"
    );
    assert_eq!(std::fs::read(&target).unwrap(), b"precious");
}

// --- foreign and damaged files ---------------------------------------------------------------------------------

fn foreign_sqlite(dir: &TempDir, application_id: i64) -> PathBuf {
    let path = dir.join("foreign.db");
    let connection = Connection::open(&path).unwrap();
    connection
        .pragma_update(None, "application_id", application_id)
        .unwrap();
    connection
        .execute_batch("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes (body) VALUES ('hello');")
        .unwrap();
    path
}

#[test]
fn rejects_a_foreign_sqlite_file_by_application_id_without_modifying_it() {
    let dir = TempDir::new();
    for application_id in [0, 1, 0x4456_5A47, 0x7FFF_FFFF] {
        let path = foreign_sqlite(&dir, application_id);
        let before = std::fs::read(&path).unwrap();
        for access in [Access::ReadWrite, Access::ReadOnly] {
            let error = open(&path, access).unwrap_err();
            assert_eq!(
                error.code(),
                "not_a_board",
                "application_id {application_id:#x} {access:?}"
            );
        }
        assert_eq!(
            std::fs::read(&path).unwrap(),
            before,
            "the foreign file must be byte-identical"
        );
        assert!(!dir.join("foreign.db-wal").exists(), "no WAL was created");
        let mode: String = Connection::open(&path)
            .unwrap()
            .pragma_query_value(None, "journal_mode", |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "delete", "the journal mode was not switched to WAL");
        std::fs::remove_file(&path).unwrap();
    }
}

#[test]
fn rejects_files_that_are_not_databases() {
    let dir = TempDir::new();
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("empty", vec![]),
        (
            "text",
            b"definitely not a database, just some text that is long enough".to_vec(),
        ),
        ("zeros", vec![0u8; 4096]),
        ("png", {
            let mut v = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
            v.extend(vec![7u8; 600]);
            v
        }),
    ];
    for (name, bytes) in cases {
        let path = dir.join(&format!("{name}.dvizh"));
        std::fs::write(&path, &bytes).unwrap();
        for access in [Access::ReadWrite, Access::ReadOnly] {
            let error = open(&path, access).unwrap_err();
            assert_eq!(error.code(), "not_a_board", "{name} {access:?}: {error}");
        }
        assert_eq!(std::fs::read(&path).unwrap(), bytes, "{name} was modified");
    }
}

#[test]
fn reports_missing_files_and_directories_as_not_found() {
    let dir = TempDir::new();
    assert_eq!(
        open(&dir.join("nope.dvizh"), Access::ReadWrite)
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(
        open(dir.path(), Access::ReadOnly).unwrap_err().code(),
        "not_found"
    );
    assert!(
        !dir.join("nope.dvizh").exists(),
        "opening must never create a file"
    );
}

#[test]
fn rejects_a_board_with_a_newer_container_version() {
    let dir = TempDir::new();
    let (path, connection) = make_board(&dir);
    connection.pragma_update(None, "user_version", 2).unwrap();
    drop(connection);
    let error = open(&path, Access::ReadWrite).unwrap_err();
    assert_eq!(error.code(), "unsupported_version");
    let connection = Connection::open(&path).unwrap();
    connection.pragma_update(None, "user_version", 0).unwrap();
    drop(connection);
    assert_eq!(
        open(&path, Access::ReadWrite).unwrap_err().code(),
        "corrupt"
    );
}

#[test]
fn rejects_a_board_with_a_foreign_schema_or_embedded_sql() {
    let dir = TempDir::new();
    let tamper = |sql: &str| -> ShellResult<Connection> {
        let path = dir.join("tampered.dvizh");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir.join("tampered.dvizh-wal"));
        let _ = std::fs::remove_file(dir.join("tampered.dvizh-shm"));
        create_file(&path, &record()).unwrap();
        let connection = Connection::open(&path).unwrap();
        connection.execute_batch(sql).unwrap();
        drop(connection);
        open(&path, Access::ReadWrite)
    };
    let cases = [
        ("extra table", "CREATE TABLE extra (x)", "not_a_board"),
        ("view", "CREATE VIEW v AS SELECT * FROM meta", "not_a_board"),
        (
            "trigger",
            "CREATE TRIGGER t AFTER INSERT ON oplog BEGIN DELETE FROM blobs; END",
            "not_a_board",
        ),
        ("extra index", "CREATE INDEX i ON oplog (ts)", "not_a_board"),
        ("missing table", "DROP TABLE blobs", "corrupt"),
        (
            "extra column",
            "ALTER TABLE blobs ADD COLUMN extra TEXT",
            "corrupt",
        ),
        (
            "renamed column",
            "ALTER TABLE blobs RENAME COLUMN mime TO kind",
            "corrupt",
        ),
    ];
    for (name, sql, code) in cases {
        let error = tamper(sql)
            .err()
            .unwrap_or_else(|| panic!("{name} must be rejected"));
        assert_eq!(error.code(), code, "{name}: {error}");
    }
}

#[test]
fn a_missing_schema_version_is_corruption_not_a_default() {
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    connection
        .execute("DELETE FROM meta WHERE key = 'schema_version'", [])
        .unwrap();
    assert_eq!(
        load_state(&mut connection, ID).unwrap_err().code(),
        "corrupt"
    );
    connection
        .execute(
            "INSERT INTO meta (key, value) VALUES ('schema_version', x'6162')",
            [],
        )
        .unwrap();
    assert_eq!(
        load_state(&mut connection, ID).unwrap_err().code(),
        "corrupt"
    );
}

#[test]
fn a_read_only_connection_cannot_write() {
    let dir = TempDir::new();
    let (path, connection) = make_board(&dir);
    drop(connection);
    let mut reader = open(&path, Access::ReadOnly).unwrap();
    let error = append_ops(&mut reader, &[op(1, b"x")]).unwrap_err();
    assert_eq!(error.code(), "read_only");
}

// --- the layer treats documents as opaque ----------------------------------------------------------------------------

#[test]
fn the_database_never_inspects_document_bytes() {
    // Whatever the bytes are, they come back unchanged and the board stays valid.
    let dir = TempDir::new();
    let (_, mut connection) = make_board(&dir);
    let nasty: Vec<Vec<u8>> = vec![
        vec![0xC1],
        vec![0xDF, 0xFF, 0xFF, 0xFF, 0xFF],
        vec![0xDD, 0xFF, 0xFF, 0xFF, 0xFF],
        b"PRAGMA application_id = 1; DROP TABLE meta;".to_vec(),
        b"'); DROP TABLE oplog; --".to_vec(),
        vec![0; 100_000],
    ];
    let rows: Vec<OpRow<'_>> = nasty.iter().enumerate().map(|(i, d)| op(i, d)).collect();
    append_ops(&mut connection, &rows).unwrap();
    write_snapshot(&mut connection, 0, &nasty[3]).unwrap();
    let loaded = load(&mut connection);
    assert_eq!(loaded.parts[1], nasty[3]);
    for (index, expected) in nasty.iter().enumerate() {
        assert_eq!(&loaded.parts[4 + index], expected);
    }
    verify_container(&connection).unwrap();
}

// --- wire contract shared with packages/platform-tauri ----------------------------------------------------------

/// The board used by the golden vectors. Everything in it is fixed, so the frame is deterministic.
fn golden_board(dir: &TempDir) -> Connection {
    let path = dir.join("golden.dvizh");
    create_file(
        &path,
        &NewBoardRecord {
            id: ID,
            title: "Golden",
            actor_id: "actor-1",
            schema_version: 1,
            created_at: 1_730_000_000_000,
        },
    )
    .unwrap();
    let mut connection = open(&path, Access::ReadWrite).unwrap();
    let first = OpRow {
        tx_id: "tx:1".into(),
        actor: "actor-1".into(),
        hlc: "h1".into(),
        ts: 5,
        data: &[0xC1, 0x00, 0xFF],
    };
    let second = OpRow {
        tx_id: "tx:2".into(),
        actor: "actor-1".into(),
        hlc: "h2".into(),
        ts: 6,
        data: &[],
    };
    let third = OpRow {
        tx_id: "tx:3".into(),
        actor: "actor-1".into(),
        hlc: "h3".into(),
        ts: 7,
        data: &[0x93, 0x01],
    };
    append_ops(&mut connection, &[first, second, third]).unwrap();
    write_snapshot(&mut connection, 1, &[1, 2, 3]).unwrap();
    set_meta(&connection, "thumbnail", &[9]).unwrap();
    connection
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Shared with `packages/platform-tauri/test/wire.test.ts`: the TypeScript adapter must parse
/// exactly these bytes.
const GOLDEN_LOAD_FRAME_HEX: &str =
    "06000000060100007b226d657461223a7b226964223a22626f6172643a30314a43385a3351355237543956315732583359345a35413642222c227469746c65223a22476f6c64656e222c22637265617465644174223a313733303030303030303030302c226163746f724964223a226163746f722d31222c22736368656d6156657273696f6e223a312c22736e617073686f744f70536571223a312c22736e617073686f74536368656d6156657273696f6e223a312c226c617374536571223a337d2c22686173536e617073686f74223a747275652c226861735468756d626e61696c223a747275652c2268617353657373696f6e5374617465223a66616c73652c226f70436f756e74223a327d0300000001020301000000090000000000000000020000009301";

#[test]
fn the_load_frame_matches_the_golden_vector_the_adapter_parses() {
    let dir = TempDir::new();
    let mut connection = golden_board(&dir);
    let frame_bytes = load_state(&mut connection, ID).unwrap();
    assert_eq!(hex(&frame_bytes), GOLDEN_LOAD_FRAME_HEX);
}

/// What `TauriBoardSession.appendOps` sends for two envelopes; shared with `wire.test.ts`.
const GOLDEN_APPEND_BODY_HEX: &str = "03000000690000005b7b2274784964223a2274783a31222c226163746f72223a226163746f722d31222c22686c63223a226831222c227473223a357d2c7b2274784964223a2274783a32222c226163746f72223a226163746f722d31222c22686c63223a226832222c227473223a367d5d03000000c100ff00000000";

#[test]
fn the_append_body_the_adapter_sends_decodes_to_the_expected_rows() {
    let body: Vec<u8> = (0..GOLDEN_APPEND_BODY_HEX.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&GOLDEN_APPEND_BODY_HEX[i..i + 2], 16).unwrap())
        .collect();
    let rows = decode_append_body(&body).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(
        (
            rows[0].tx_id.as_str(),
            rows[0].actor.as_str(),
            rows[0].hlc.as_str(),
            rows[0].ts
        ),
        ("tx:1", "actor-1", "h1", 5)
    );
    assert_eq!(rows[0].data, &[0xC1, 0x00, 0xFF]);
    assert_eq!(
        (rows[1].tx_id.as_str(), rows[1].hlc.as_str(), rows[1].ts),
        ("tx:2", "h2", 6)
    );
    assert!(rows[1].data.is_empty());
}
