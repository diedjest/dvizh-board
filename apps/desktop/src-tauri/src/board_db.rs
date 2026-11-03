//! SQLite board storage (rusqlite, bundled). ARCHITECTURE.md sections 15.1 and 15.2.
//!
//! A board is one SQLite database. This module creates and opens it, and implements every operation
//! a session needs. **It never interprets document data** (ADR-014): snapshots, op batches, blobs,
//! thumbnails and session state are `BLOB`s that go in and come out byte for byte. The only values
//! read as something other than bytes are the container's own `meta` entries (title, timestamps,
//! schema version, actor id), because listing boards and file naming need them.
//!
//! `meta` encoding: every value is a `BLOB`. `title`, `board_id` and `actor_id` hold UTF-8 text;
//! `created_at` and `schema_version` hold ASCII decimal digits, so `sqlite3` can read them.

use crate::errors::{ShellError, ShellResult};
use crate::frame::{self, FrameWriter};
use crate::limits::{
    MAX_APPEND_ROWS, MAX_BLOB_BYTES, MAX_META_VALUE_BYTES, MAX_OP_ROW_BYTES, MAX_SNAPSHOT_BYTES,
    MAX_TITLE_BYTES, MAX_TOKEN_BYTES, MAX_UNSYNCED_PAGE,
};
use rusqlite::config::DbConfig;
use rusqlite::types::ValueRef;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

/// `PRAGMA application_id`: "DVZH".
pub const APPLICATION_ID: i64 = 0x4456_5A48;
/// `PRAGMA user_version`: the container format version this build writes and understands.
pub const USER_VERSION: i64 = 1;
/// File extension of a board.
pub const BOARD_EXTENSION: &str = "dvizh";

/// Exact DDL of ARCHITECTURE.md section 15.1 (pragmas are applied separately).
pub const SCHEMA_DDL: &str = "\
CREATE TABLE meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);

CREATE TABLE snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  op_seq INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  data BLOB NOT NULL
);

CREATE TABLE oplog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  hlc TEXT NOT NULL,
  ts INTEGER NOT NULL,
  data BLOB NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE blobs (
  hash TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL
);
";

/// Tables and their `(column, declared type)` lists, in declaration order.
const EXPECTED_TABLES: &[(&str, &[(&str, &str)])] = &[
    ("meta", &[("key", "TEXT"), ("value", "BLOB")]),
    (
        "snapshot",
        &[
            ("id", "INTEGER"),
            ("op_seq", "INTEGER"),
            ("schema_version", "INTEGER"),
            ("data", "BLOB"),
        ],
    ),
    (
        "oplog",
        &[
            ("seq", "INTEGER"),
            ("tx_id", "TEXT"),
            ("actor", "TEXT"),
            ("hlc", "TEXT"),
            ("ts", "INTEGER"),
            ("data", "BLOB"),
            ("synced", "INTEGER"),
        ],
    ),
    (
        "blobs",
        &[
            ("hash", "TEXT"),
            ("mime", "TEXT"),
            ("size", "INTEGER"),
            ("data", "BLOB"),
        ],
    ),
];

/// `meta` keys a session may write through `meta_set`.
pub const WRITABLE_META_KEYS: &[&str] = &[
    "title",
    "schema_version",
    "actor_id",
    "thumbnail",
    "session_state",
];

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// How a board file is opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    /// Reads and writes. Switches the database to WAL mode.
    ReadWrite,
    /// Reads only. Never modifies a file (used to inspect files that may be foreign).
    ReadOnly,
}

/// Container-level facts about a board, sent to the UI in `session_load`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardMeta {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub actor_id: String,
    pub schema_version: u32,
    /// Ops with `seq` up to here are included in the snapshot (0 when there is no snapshot).
    pub snapshot_op_seq: i64,
    /// The schema version the snapshot data was written under, if there is a snapshot.
    pub snapshot_schema_version: Option<u32>,
    /// The highest `oplog.seq` (0 when the log is empty).
    pub last_seq: i64,
}

/// One row of `board_list`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSummary {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub schema_version: u32,
}

/// Values for a new board file.
pub struct NewBoardRecord<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub actor_id: &'a str,
    pub schema_version: u32,
    pub created_at: i64,
}

/// One op-log row to append. `data` is opaque and borrows from the request body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpRow<'a> {
    pub tx_id: String,
    pub actor: String,
    pub hlc: String,
    pub ts: i64,
    pub data: &'a [u8],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpRowHeader {
    tx_id: String,
    actor: String,
    hlc: String,
    ts: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredOpHeader {
    seq: i64,
    tx_id: String,
    actor: String,
    hlc: String,
    ts: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadHeader<'a> {
    meta: &'a BoardMeta,
    has_snapshot: bool,
    has_thumbnail: bool,
    has_session_state: bool,
    op_count: usize,
}

fn json_bytes<T: Serialize>(value: &T) -> ShellResult<Vec<u8>> {
    serde_json::to_vec(value)
        .map_err(|e| ShellError::Internal(format!("cannot encode header: {e}")))
}

// ---------------------------------------------------------------------------------------------
// Creating and opening
// ---------------------------------------------------------------------------------------------

/// Applies per-connection safety settings. A board file may come from another person
/// (ARCHITECTURE.md section 20), so schema-embedded SQL gets no privileges.
fn harden(connection: &Connection) -> ShellResult<()> {
    connection.busy_timeout(BUSY_TIMEOUT)?;
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    Ok(())
}

/// Creates a new board database at `path`, which must not exist, with the exact section 15.1 schema
/// and pragmas. The file is self-contained when this returns (the WAL is checkpointed and removed).
///
/// # Errors
///
/// `already_exists` if `path` exists; otherwise I/O and SQLite failures.
pub fn create_file(path: &Path, init: &NewBoardRecord<'_>) -> ShellResult<()> {
    if path.exists() {
        return Err(ShellError::AlreadyExists(
            "the board file already exists".into(),
        ));
    }
    let mut connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    harden(&connection)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "NORMAL")?;
    connection.pragma_update(None, "application_id", APPLICATION_ID)?;
    connection.pragma_update(None, "user_version", USER_VERSION)?;

    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(SCHEMA_DDL)?;
    set_meta_raw(&tx, "board_id", init.id.as_bytes())?;
    set_meta_raw(&tx, "title", init.title.as_bytes())?;
    set_meta_raw(&tx, "created_at", init.created_at.to_string().as_bytes())?;
    set_meta_raw(&tx, "actor_id", init.actor_id.as_bytes())?;
    set_meta_raw(
        &tx,
        "schema_version",
        init.schema_version.to_string().as_bytes(),
    )?;
    tx.commit()?;
    checkpoint(&connection, "TRUNCATE")?;
    Ok(())
}

/// Opens an existing board file and checks that it really is one.
///
/// The `application_id` is read before anything is written, so opening a foreign SQLite file never
/// modifies it.
///
/// # Errors
///
/// `not_found`, `not_a_board` (not SQLite, wrong `application_id`, unexpected schema),
/// `unsupported_version` (newer container), `corrupt`, `busy`, and I/O failures.
pub fn open(path: &Path, access: Access) -> ShellResult<Connection> {
    let metadata = std::fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(ShellError::NotFound("no such board file".into()));
    }
    let flags = match access {
        Access::ReadWrite => OpenFlags::SQLITE_OPEN_READ_WRITE,
        Access::ReadOnly => OpenFlags::SQLITE_OPEN_READ_ONLY,
    } | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection = Connection::open_with_flags(path, flags)?;
    harden(&connection)?;
    verify_container(&connection)?;
    if access == Access::ReadWrite {
        connection.pragma_update(None, "synchronous", "NORMAL")?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
    }
    Ok(connection)
}

/// Checks `application_id`, `user_version`, and that the schema is exactly the section 15.1 one.
///
/// # Errors
///
/// See [`open`].
pub fn verify_container(connection: &Connection) -> ShellResult<()> {
    let application_id: i64 =
        connection.pragma_query_value(None, "application_id", |row| row.get(0))?;
    if application_id != APPLICATION_ID {
        return Err(ShellError::NotABoard(
            "the file is not a Dvizh board (application id mismatch)".into(),
        ));
    }
    let user_version: i64 =
        connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if user_version > USER_VERSION {
        return Err(ShellError::UnsupportedVersion(format!(
            "the board uses container format {user_version}; this build understands up to {USER_VERSION}"
        )));
    }
    if user_version < USER_VERSION {
        return Err(ShellError::Corrupt(format!(
            "the board has invalid container format {user_version}"
        )));
    }
    verify_schema(connection)
}

/// Collapses whitespace and case so two spellings of the same DDL statement compare equal.
fn normalize_sql(sql: &str) -> String {
    sql.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

/// The normalized `CREATE TABLE` statement of every section 15.1 table, keyed by table name, from
/// [`SCHEMA_DDL`].
fn expected_table_sql() -> Vec<(String, String)> {
    SCHEMA_DDL
        .split(';')
        .map(normalize_sql)
        .filter(|statement| !statement.is_empty())
        .filter_map(|statement| {
            // "create table <name> (...": the name is the third word.
            let name = statement.split_whitespace().nth(2)?.to_owned();
            Some((name, statement))
        })
        .collect()
}

/// Checks that the file contains the four section 15.1 tables and nothing else.
///
/// Column names and types alone are not enough: `pragma_table_info` hides generated columns, and a
/// column list says nothing about constraints (`CHECK (id = 1)`), `WITHOUT ROWID`, `STRICT` or
/// defaults. A hostile file could keep the column list and change those. So each table's stored
/// `CREATE TABLE` text must equal the one this build writes (whitespace and case aside), and the
/// extended column list (`table_xinfo`, which includes hidden and generated columns) must match too.
fn verify_schema(connection: &Connection) -> ShellResult<()> {
    let expected_sql = expected_table_sql();
    let mut statement = connection.prepare("SELECT type, name, sql FROM sqlite_master")?;
    let mut rows = statement.query([])?;
    let mut tables_seen = 0;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let name: String = row.get(1)?;
        let sql: Option<String> = row.get(2)?;
        let known_table = kind == "table" && EXPECTED_TABLES.iter().any(|(t, _)| *t == name);
        if known_table {
            tables_seen += 1;
            let matches = sql.as_deref().is_some_and(|text| {
                let text = normalize_sql(text);
                expected_sql
                    .iter()
                    .any(|(table, statement)| *table == name && *statement == text)
            });
            if !matches {
                return Err(ShellError::Corrupt(format!(
                    "table `{name}` does not match the board schema"
                )));
            }
        } else if !((kind == "table" && name == "sqlite_sequence")
            || (kind == "index" && name.starts_with("sqlite_autoindex_")))
        {
            // Views, triggers and foreign tables are never part of a board; refusing them keeps
            // schema-embedded SQL from a hostile file out of this process.
            return Err(ShellError::NotABoard(
                "the file contains database objects a board never has".into(),
            ));
        }
    }
    if tables_seen != EXPECTED_TABLES.len() {
        return Err(ShellError::Corrupt(
            "the board is missing required tables".into(),
        ));
    }
    for (table, expected) in EXPECTED_TABLES {
        let mut info =
            connection.prepare("SELECT name, type, hidden FROM pragma_table_xinfo(?1)")?;
        let columns: Vec<(String, String, i64)> = info
            .query_map([table], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<_, _>>()?;
        let matches = columns.len() == expected.len()
            && columns.iter().zip(expected.iter()).all(
                |((name, kind, hidden), (want_name, want_kind))| {
                    name == want_name && kind.eq_ignore_ascii_case(want_kind) && *hidden == 0
                },
            );
        if !matches {
            return Err(ShellError::Corrupt(format!(
                "table `{table}` does not match the board schema"
            )));
        }
    }
    Ok(())
}

fn checkpoint(connection: &Connection, mode: &str) -> ShellResult<()> {
    connection.query_row(&format!("PRAGMA wal_checkpoint({mode})"), [], |_| Ok(()))?;
    Ok(())
}

/// Folds the write-ahead log into the main file and truncates it, so the database file is
/// self-contained (used before a file is moved or copied).
///
/// # Errors
///
/// SQLite failures (`busy` while another connection is reading).
pub fn checkpoint_truncate(connection: &Connection) -> ShellResult<()> {
    checkpoint(connection, "TRUNCATE")
}

// ---------------------------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------------------------

fn meta_bytes(connection: &Connection, key: &str) -> ShellResult<Option<Vec<u8>>> {
    let value = connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            Ok(match row.get_ref(0)? {
                ValueRef::Blob(bytes) | ValueRef::Text(bytes) => Some(bytes.to_vec()),
                _ => None,
            })
        })
        .optional()?;
    Ok(value.flatten())
}

fn meta_text(connection: &Connection, key: &str) -> ShellResult<Option<String>> {
    Ok(meta_bytes(connection, key)?.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
}

fn meta_number<T: std::str::FromStr>(connection: &Connection, key: &str) -> ShellResult<Option<T>> {
    match meta_text(connection, key)? {
        None => Ok(None),
        Some(text) => text
            .trim()
            .parse::<T>()
            .map(Some)
            .map_err(|_| ShellError::Corrupt(format!("meta `{key}` is not a number"))),
    }
}

fn set_meta_raw(connection: &Connection, key: &str, value: &[u8]) -> ShellResult<()> {
    connection.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// Sets `board_id` (used when a file is duplicated or imported under a new id).
///
/// # Errors
///
/// SQLite failures.
pub fn set_board_id(connection: &Connection, id: &str) -> ShellResult<()> {
    set_meta_raw(connection, "board_id", id.as_bytes())
}

/// Reads the board's `board_id` meta entry, if present.
///
/// # Errors
///
/// SQLite failures.
pub fn read_board_id(connection: &Connection) -> ShellResult<Option<String>> {
    meta_text(connection, "board_id")
}

/// Writes one `meta` value after validating it.
///
/// Only [`WRITABLE_META_KEYS`] are accepted: `board_id` and `created_at` are fixed for the life of
/// a board.
///
/// # Errors
///
/// `invalid_argument` for an unknown key or a malformed value; `too_large` for oversize values.
pub fn set_meta(connection: &Connection, key: &str, value: &[u8]) -> ShellResult<()> {
    if !WRITABLE_META_KEYS.contains(&key) {
        return Err(ShellError::invalid("meta key is not writable"));
    }
    match key {
        "title" => {
            let text = std::str::from_utf8(value)
                .map_err(|_| ShellError::invalid("title is not valid UTF-8"))?;
            if text.len() > MAX_TITLE_BYTES {
                return Err(ShellError::TooLarge("title is too long".into()));
            }
        }
        "actor_id" => {
            let text = std::str::from_utf8(value)
                .map_err(|_| ShellError::invalid("actor id is not valid UTF-8"))?;
            if text.is_empty() || text.len() > MAX_TOKEN_BYTES {
                return Err(ShellError::invalid("actor id must be 1-256 bytes"));
            }
        }
        "schema_version" => {
            let ok = std::str::from_utf8(value)
                .ok()
                .is_some_and(|text| text.parse::<u32>().is_ok() && !text.starts_with('+'));
            if !ok {
                return Err(ShellError::invalid("schema_version must be decimal digits"));
            }
        }
        _ => {
            if value.len() > MAX_META_VALUE_BYTES {
                return Err(ShellError::TooLarge("meta value is too large".into()));
            }
        }
    }
    set_meta_raw(connection, key, value)
}

/// Reads container facts for `session_load` and `board_list`. `id` is the board id (from the file
/// name, which is the source of truth).
///
/// # Errors
///
/// `corrupt` when `schema_version` is missing or not a number.
pub fn read_meta(connection: &Connection, id: &str) -> ShellResult<BoardMeta> {
    let schema_version = meta_number::<u32>(connection, "schema_version")?
        .ok_or_else(|| ShellError::Corrupt("the board has no schema_version".into()))?;
    let snapshot: Option<(i64, u32)> = connection
        .query_row(
            "SELECT op_seq, schema_version FROM snapshot WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let last_seq: i64 =
        connection.query_row("SELECT COALESCE(MAX(seq), 0) FROM oplog", [], |row| {
            row.get(0)
        })?;
    Ok(BoardMeta {
        id: id.to_owned(),
        title: meta_text(connection, "title")?.unwrap_or_default(),
        created_at: meta_number::<i64>(connection, "created_at")?.unwrap_or(0),
        actor_id: meta_text(connection, "actor_id")?.unwrap_or_default(),
        schema_version,
        snapshot_op_seq: snapshot.map_or(0, |(seq, _)| seq),
        snapshot_schema_version: snapshot.map(|(_, version)| version),
        last_seq,
    })
}

/// The list entry for a board.
///
/// # Errors
///
/// See [`read_meta`].
pub fn summary(connection: &Connection, id: &str) -> ShellResult<BoardSummary> {
    let meta = read_meta(connection, id)?;
    let last_ts: Option<i64> = connection
        .query_row(
            "SELECT ts FROM oplog ORDER BY seq DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    Ok(BoardSummary {
        id: meta.id,
        title: meta.title,
        created_at: meta.created_at,
        updated_at: last_ts.unwrap_or(meta.created_at).max(meta.created_at),
        schema_version: meta.schema_version,
    })
}

// ---------------------------------------------------------------------------------------------
// Session operations
// ---------------------------------------------------------------------------------------------

/// Builds the `session_load` frame: header JSON, snapshot, thumbnail, session state, then one part
/// per op-log row after the snapshot, in `seq` order. Reads from a single consistent snapshot.
///
/// # Errors
///
/// SQLite failures; `corrupt` for non-blob data columns.
pub fn load_state(connection: &mut Connection, id: &str) -> ShellResult<Vec<u8>> {
    let tx = connection.transaction_with_behavior(TransactionBehavior::Deferred)?;
    let meta = read_meta(&tx, id)?;
    let snapshot: Option<Vec<u8>> = tx
        .query_row("SELECT data FROM snapshot WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()?;
    let thumbnail = meta_bytes(&tx, "thumbnail")?;
    let session_state = meta_bytes(&tx, "session_state")?;
    let (count, bytes): (i64, i64) = tx.query_row(
        "SELECT COUNT(*), COALESCE(SUM(LENGTH(data)), 0) FROM oplog WHERE seq > ?1",
        [meta.snapshot_op_seq],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let op_count =
        usize::try_from(count).map_err(|_| ShellError::Corrupt("negative op count".into()))?;
    let header = json_bytes(&LoadHeader {
        meta: &meta,
        has_snapshot: snapshot.is_some(),
        has_thumbnail: thumbnail.is_some(),
        has_session_state: session_state.is_some(),
        op_count,
    })?;
    let payload_hint = header.len()
        + snapshot.as_ref().map_or(0, Vec::len)
        + thumbnail.as_ref().map_or(0, Vec::len)
        + session_state.as_ref().map_or(0, Vec::len)
        + usize::try_from(bytes).unwrap_or(0);
    let mut writer = FrameWriter::new(4 + op_count, payload_hint)?;
    writer.push(&header)?;
    writer.push(snapshot.as_deref().unwrap_or(&[]))?;
    writer.push(thumbnail.as_deref().unwrap_or(&[]))?;
    writer.push(session_state.as_deref().unwrap_or(&[]))?;
    {
        let mut statement = tx.prepare("SELECT data FROM oplog WHERE seq > ?1 ORDER BY seq")?;
        let mut rows = statement.query([meta.snapshot_op_seq])?;
        while let Some(row) = rows.next()? {
            match row.get_ref(0)? {
                ValueRef::Blob(data) => writer.push(data)?,
                _ => return Err(ShellError::Corrupt("oplog data is not a blob".into())),
            }
        }
    }
    writer.finish()
}

fn validate_token(name: &str, value: &str) -> ShellResult<()> {
    if value.is_empty() || value.len() > MAX_TOKEN_BYTES {
        return Err(ShellError::invalid(format!(
            "{name} must be 1-{MAX_TOKEN_BYTES} bytes"
        )));
    }
    Ok(())
}

/// Parses a `session_append_ops` body: part 0 is a JSON array of `{ txId, actor, hlc, ts }`, parts
/// 1..n are the matching op bytes (opaque). The data slices borrow from `body`.
///
/// # Errors
///
/// `invalid_argument` for any malformed part; `too_large` for oversize rows or row counts.
pub fn decode_append_body(body: &[u8]) -> ShellResult<Vec<OpRow<'_>>> {
    let parts = frame::decode(body)?;
    let (header, data) = parts
        .split_first()
        .ok_or_else(|| ShellError::invalid("append body has no header"))?;
    let headers: Vec<OpRowHeader> = serde_json::from_slice(header)
        .map_err(|_| ShellError::invalid("append header is not a valid JSON array of envelopes"))?;
    if headers.len() != data.len() {
        return Err(ShellError::invalid(
            "append header and data part counts differ",
        ));
    }
    if headers.len() > MAX_APPEND_ROWS {
        return Err(ShellError::TooLarge(
            "too many op batches in one append".into(),
        ));
    }
    headers
        .into_iter()
        .zip(data.iter().copied())
        .map(|(header, data)| {
            validate_token("txId", &header.tx_id)?;
            validate_token("actor", &header.actor)?;
            validate_token("hlc", &header.hlc)?;
            if header.ts < 0 {
                return Err(ShellError::invalid("ts must not be negative"));
            }
            if data.len() > MAX_OP_ROW_BYTES {
                return Err(ShellError::TooLarge("one op batch is too large".into()));
            }
            Ok(OpRow {
                tx_id: header.tx_id,
                actor: header.actor,
                hlc: header.hlc,
                ts: header.ts,
                data,
            })
        })
        .collect()
}

/// Appends op-log rows in one transaction (all or none). Sequence numbers come from SQLite's
/// `AUTOINCREMENT`, so rows are ordered by arrival.
///
/// # Errors
///
/// SQLite failures; nothing is written when any row fails.
pub fn append_ops(connection: &mut Connection, rows: &[OpRow<'_>]) -> ShellResult<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    {
        let mut insert = tx.prepare_cached(
            "INSERT INTO oplog (tx_id, actor, hlc, ts, data) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for row in rows {
            insert.execute(params![row.tx_id, row.actor, row.hlc, row.ts, row.data])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Replaces the snapshot ("compaction"): the snapshot now includes every op up to `op_seq`.
///
/// The snapshot's `schema_version` is the board's current `meta.schema_version`. Older ops stay in
/// the log (section 15.2, "Op retention"); `load_state` simply stops returning them.
///
/// # Errors
///
/// `invalid_argument` if `op_seq` moves backwards or points past the end of the log; `too_large`
/// for an oversize snapshot.
pub fn write_snapshot(connection: &mut Connection, op_seq: i64, data: &[u8]) -> ShellResult<()> {
    if data.len() > MAX_SNAPSHOT_BYTES {
        return Err(ShellError::TooLarge("the snapshot is too large".into()));
    }
    if op_seq < 0 {
        return Err(ShellError::invalid("op_seq must not be negative"));
    }
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current: i64 = tx
        .query_row("SELECT op_seq FROM snapshot WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()?
        .unwrap_or(0);
    let last_seq: i64 = tx.query_row("SELECT COALESCE(MAX(seq), 0) FROM oplog", [], |row| {
        row.get(0)
    })?;
    if op_seq < current {
        return Err(ShellError::invalid(
            "op_seq would move the snapshot backwards",
        ));
    }
    if op_seq > last_seq {
        return Err(ShellError::invalid(
            "op_seq is beyond the end of the op log",
        ));
    }
    let schema_version = meta_number::<u32>(&tx, "schema_version")?
        .ok_or_else(|| ShellError::Corrupt("the board has no schema_version".into()))?;
    tx.execute(
        "INSERT INTO snapshot (id, op_seq, schema_version, data) VALUES (1, ?1, ?2, ?3) \
         ON CONFLICT(id) DO UPDATE SET op_seq = excluded.op_seq, \
         schema_version = excluded.schema_version, data = excluded.data",
        params![op_seq, schema_version, data],
    )?;
    tx.commit()?;
    // Best effort: keep the WAL from growing after a large write. Busy readers are not an error.
    let _ = checkpoint(connection, "PASSIVE");
    Ok(())
}

fn validate_blob_hash(hash: &str) -> ShellResult<()> {
    let ok = hash.strip_prefix("sha256:").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    });
    if ok {
        Ok(())
    } else {
        Err(ShellError::invalid(
            "blob hash must be sha256: followed by 64 lower-case hex digits",
        ))
    }
}

fn validate_mime(mime: &str) -> ShellResult<()> {
    let ok = !mime.is_empty()
        && mime.len() <= 127
        && mime.bytes().all(|b| b.is_ascii_graphic())
        && mime.matches('/').count() == 1
        && !mime.starts_with('/')
        && !mime.ends_with('/');
    if ok {
        Ok(())
    } else {
        Err(ShellError::invalid("mime type is malformed"))
    }
}

/// Stores a content-addressed blob. Putting the same hash again is a no-op (the first bytes win).
///
/// # Errors
///
/// `invalid_argument` for a malformed hash or mime type; `too_large` for oversize data.
pub fn put_blob(connection: &Connection, hash: &str, mime: &str, data: &[u8]) -> ShellResult<()> {
    validate_blob_hash(hash)?;
    validate_mime(mime)?;
    if data.len() > MAX_BLOB_BYTES {
        return Err(ShellError::TooLarge("the blob is too large".into()));
    }
    let size = i64::try_from(data.len()).map_err(|_| ShellError::TooLarge("blob size".into()))?;
    connection.execute(
        "INSERT OR IGNORE INTO blobs (hash, mime, size, data) VALUES (?1, ?2, ?3, ?4)",
        params![hash, mime, size, data],
    )?;
    Ok(())
}

/// Reads a blob, or `None` if the hash is unknown.
///
/// # Errors
///
/// `invalid_argument` for a malformed hash.
pub fn get_blob(connection: &Connection, hash: &str) -> ShellResult<Option<Vec<u8>>> {
    validate_blob_hash(hash)?;
    Ok(connection
        .query_row("SELECT data FROM blobs WHERE hash = ?1", [hash], |row| {
            row.get(0)
        })
        .optional()?)
}

/// Builds a frame of op-log rows not yet marked synced, after `after_seq`, oldest first: part 0 is
/// a JSON array of `{ seq, txId, actor, hlc, ts }`, parts 1..n are the op bytes.
///
/// # Errors
///
/// `invalid_argument` for a negative `after_seq` or a `limit` outside `1..=10_000`.
pub fn unsynced_ops(connection: &Connection, after_seq: i64, limit: usize) -> ShellResult<Vec<u8>> {
    if after_seq < 0 {
        return Err(ShellError::invalid("afterSeq must not be negative"));
    }
    if limit == 0 || limit > MAX_UNSYNCED_PAGE {
        return Err(ShellError::invalid(format!(
            "limit must be 1-{MAX_UNSYNCED_PAGE}"
        )));
    }
    let limit = i64::try_from(limit).map_err(|_| ShellError::invalid("limit"))?;
    let mut statement = connection.prepare(
        "SELECT seq, tx_id, actor, hlc, ts, data FROM oplog \
         WHERE synced = 0 AND seq > ?1 ORDER BY seq LIMIT ?2",
    )?;
    let mut headers = Vec::new();
    let mut datas: Vec<Vec<u8>> = Vec::new();
    let mut rows = statement.query(params![after_seq, limit])?;
    while let Some(row) = rows.next()? {
        headers.push(StoredOpHeader {
            seq: row.get(0)?,
            tx_id: row.get(1)?,
            actor: row.get(2)?,
            hlc: row.get(3)?,
            ts: row.get(4)?,
        });
        match row.get_ref(5)? {
            ValueRef::Blob(data) => datas.push(data.to_vec()),
            _ => return Err(ShellError::Corrupt("oplog data is not a blob".into())),
        }
    }
    let header = json_bytes(&headers)?;
    let mut parts: Vec<&[u8]> = Vec::with_capacity(1 + datas.len());
    parts.push(&header);
    parts.extend(datas.iter().map(Vec::as_slice));
    frame::encode(&parts)
}

/// Marks op-log rows as synced. Unknown sequence numbers are ignored.
///
/// # Errors
///
/// `invalid_argument` for a negative sequence number.
pub fn mark_synced(connection: &mut Connection, seqs: &[i64]) -> ShellResult<()> {
    if seqs.iter().any(|seq| *seq < 0) {
        return Err(ShellError::invalid("sequence numbers must not be negative"));
    }
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    {
        let mut update = tx.prepare_cached("UPDATE oplog SET synced = 1 WHERE seq = ?1")?;
        for seq in seqs {
            update.execute([seq])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Writes a consistent copy of the database to `target` with `VACUUM INTO` (never a raw file copy
/// of an open database, section 15.2). `target` must not exist.
///
/// # Errors
///
/// `invalid_argument` for a non-UTF-8 path; `already_exists` if `target` exists.
pub fn vacuum_into(connection: &Connection, target: &Path) -> ShellResult<()> {
    if target.exists() {
        return Err(ShellError::AlreadyExists(
            "the export target already exists".into(),
        ));
    }
    let target = target
        .to_str()
        .ok_or_else(|| ShellError::invalid("the target path is not valid UTF-8"))?;
    connection.execute("VACUUM INTO ?1", [target])?;
    Ok(())
}

#[cfg(test)]
#[path = "board_db_tests.rs"]
mod tests;
