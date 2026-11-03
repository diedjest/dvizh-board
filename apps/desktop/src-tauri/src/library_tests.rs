use super::*;
use crate::testutil::TempDir;
use rusqlite::Connection;

fn library(dir: &TempDir) -> Library {
    Library::new(dir.join("root"))
}

fn args(title: &str) -> NewBoardArgs {
    NewBoardArgs {
        id: None,
        title: title.into(),
        actor_id: Some("actor-1".into()),
        schema_version: 1,
    }
}

/// Fills a board with ops, a snapshot, a blob and meta so copies can be compared.
fn fill(library: &Library, id: &str) {
    let mut connection = library.open(id, Access::ReadWrite).unwrap();
    let datas: [&[u8]; 3] = [&[0xC1, 0, 255], b"", &[1, 2, 3]];
    let body_rows: Vec<board_db::OpRow<'_>> = datas
        .iter()
        .enumerate()
        .map(|(i, data)| board_db::OpRow {
            tx_id: format!("tx{i}"),
            actor: "actor-1".into(),
            hlc: format!("h{i}"),
            ts: 1_800_000_000_000 + i64::try_from(i).unwrap(),
            data,
        })
        .collect();
    board_db::append_ops(&mut connection, &body_rows).unwrap();
    board_db::write_snapshot(&mut connection, 1, b"snapshot-bytes").unwrap();
    board_db::put_blob(
        &connection,
        &format!("sha256:{}", "ab".repeat(32)),
        "image/png",
        b"PNG",
    )
    .unwrap();
    board_db::set_meta(&connection, "thumbnail", b"thumb").unwrap();
}

fn load_parts(library: &Library, id: &str) -> Vec<Vec<u8>> {
    let mut connection = library.open(id, Access::ReadOnly).unwrap();
    let frame = board_db::load_state(&mut connection, id).unwrap();
    crate::frame::decode(&frame)
        .unwrap()
        .into_iter()
        .map(<[u8]>::to_vec)
        .collect()
}

fn header(parts: &[Vec<u8>]) -> serde_json::Value {
    serde_json::from_slice(&parts[0]).unwrap()
}

fn foreign_sqlite(path: &Path, application_id: i64) {
    let connection = Connection::open(path).unwrap();
    connection
        .pragma_update(None, "application_id", application_id)
        .unwrap();
    connection
        .execute_batch("CREATE TABLE t (x); INSERT INTO t VALUES (1);")
        .unwrap();
}

// --- create, list, delete ----------------------------------------------------------------------------------------

#[test]
fn an_empty_library_lists_nothing_and_creates_nothing() {
    let dir = TempDir::new();
    let library = library(&dir);
    assert!(library.list().unwrap().is_empty());
    assert!(
        !dir.join("root").exists(),
        "reading must not create directories"
    );
}

#[test]
fn creates_a_board_file_named_by_its_id() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("Тест")).unwrap();
    let stem = id.strip_prefix("board:").unwrap();
    assert!(ids::is_ulid(stem));
    let path = dir
        .join("root")
        .join("boards")
        .join(format!("{stem}.dvizh"));
    assert!(path.is_file(), "{path:?}");
    assert!(
        !stem.contains(':'),
        "the colon of the id never reaches the file name"
    );
    let listed = library.list().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, id);
    assert_eq!(listed[0].title, "Тест");
    assert_eq!(listed[0].schema_version, 1);
    assert_eq!(listed[0].updated_at, listed[0].created_at);
    assert!(listed[0].created_at > 1_700_000_000_000);
    let names: Vec<String> = std::fs::read_dir(library.boards_dir())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        names,
        vec![format!("{stem}.dvizh")],
        "no staging or WAL files are left behind"
    );
}

#[test]
fn creates_with_an_explicit_id_and_refuses_to_reuse_it() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B";
    let mut request = args("First");
    request.id = Some(id.into());
    assert_eq!(library.create(&request).unwrap(), id);
    request.title = "Second".into();
    assert_eq!(
        library.create(&request).unwrap_err().code(),
        "already_exists"
    );
    assert_eq!(
        library.list().unwrap()[0].title,
        "First",
        "the original is untouched"
    );
}

#[test]
fn rejects_bad_ids_titles_and_actors_on_create() {
    let dir = TempDir::new();
    let library = library(&dir);
    for bad in [
        "",
        "board:../../evil",
        "board:..\\evil",
        "page:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B",
        "C:\\x",
    ] {
        let mut request = args("t");
        request.id = Some(bad.into());
        assert_eq!(
            library.create(&request).unwrap_err().code(),
            "invalid_argument",
            "{bad:?}"
        );
    }
    let mut long_title = args(&"t".repeat(MAX_TITLE_BYTES + 1));
    assert_eq!(library.create(&long_title).unwrap_err().code(), "too_large");
    long_title.title = "ok".into();
    long_title.actor_id = Some(String::new());
    assert_eq!(
        library.create(&long_title).unwrap_err().code(),
        "invalid_argument"
    );
    long_title.actor_id = Some("a".repeat(MAX_TOKEN_BYTES + 1));
    assert_eq!(
        library.create(&long_title).unwrap_err().code(),
        "invalid_argument"
    );
    assert!(library.list().unwrap().is_empty());
}

#[test]
fn generates_an_actor_id_when_none_is_given() {
    let dir = TempDir::new();
    let library = library(&dir);
    let mut request = args("t");
    request.actor_id = None;
    let id = library.create(&request).unwrap();
    let parts = load_parts(&library, &id);
    let actor = header(&parts)["meta"]["actorId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(ids::is_ulid(&actor), "{actor}");
}

#[test]
fn lists_most_recently_updated_first_and_skips_foreign_files() {
    let dir = TempDir::new();
    let library = library(&dir);
    let older = library.create(&args("older")).unwrap();
    let newer = library.create(&args("newer")).unwrap();
    // `older` receives an op with a later timestamp, which makes it the most recently updated.
    let mut connection = library.open(&older, Access::ReadWrite).unwrap();
    let row = board_db::OpRow {
        tx_id: "t".into(),
        actor: "a".into(),
        hlc: "h".into(),
        ts: 4_000_000_000_000,
        data: b"x",
    };
    board_db::append_ops(&mut connection, &[row]).unwrap();
    drop(connection);

    // Files that must be ignored without being modified.
    let boards = library.boards_dir();
    let foreign = boards.join("01JC8Z3Q5R7T9V1W2X3Y4Z5A6B.dvizh");
    foreign_sqlite(&foreign, 42);
    let garbage = boards.join("01JC8Z3Q5R7T9V1W2X3Y4Z5A6C.dvizh");
    std::fs::write(
        &garbage,
        b"garbage bytes that are not a database at all, padded out a little",
    )
    .unwrap();
    std::fs::write(boards.join("notes.txt"), b"hi").unwrap();
    std::fs::write(
        boards.join("01JC8Z3Q5R7T9V1W2X3Y4Z5A6D.create.tmp"),
        b"half written",
    )
    .unwrap();
    std::fs::create_dir(boards.join("01JC8Z3Q5R7T9V1W2X3Y4Z5A6E.dvizh")).unwrap();
    let foreign_before = std::fs::read(&foreign).unwrap();

    let listed = library.list().unwrap();
    let titles: Vec<&str> = listed.iter().map(|b| b.title.as_str()).collect();
    assert_eq!(titles, vec!["older", "newer"]);
    assert_eq!(listed[0].id, older);
    assert_eq!(listed[0].updated_at, 4_000_000_000_000);
    assert_eq!(listed[1].id, newer);
    assert_eq!(
        std::fs::read(&foreign).unwrap(),
        foreign_before,
        "listing never modifies files"
    );
}

#[test]
fn deletes_a_board_with_its_wal_files() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("t")).unwrap();
    let path = library.board_path(&id).unwrap();
    let held = library.open(&id, Access::ReadWrite).unwrap();
    assert!(with_suffix(&path, "-wal").exists());
    drop(held);
    library.delete(&id).unwrap();
    assert!(!path.exists());
    assert!(!with_suffix(&path, "-wal").exists() && !with_suffix(&path, "-shm").exists());
    assert_eq!(library.delete(&id).unwrap_err().code(), "not_found");
    assert!(library.list().unwrap().is_empty());
}

#[test]
fn ids_cannot_escape_the_boards_directory() {
    let dir = TempDir::new();
    let library = library(&dir);
    let outside = dir.join("outside.dvizh");
    std::fs::write(&outside, b"mine").unwrap();
    for bad in [
        "board:../../outside",
        "board:..\\..\\outside",
        "../outside.dvizh",
        "..\\outside.dvizh",
        "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B/../x",
        outside.to_str().unwrap(),
    ] {
        assert_eq!(
            library.board_path(bad).unwrap_err().code(),
            "invalid_argument",
            "{bad}"
        );
        assert_eq!(
            library.delete(bad).unwrap_err().code(),
            "invalid_argument",
            "{bad}"
        );
        assert!(library.open(bad, Access::ReadWrite).is_err(), "{bad}");
        assert!(library.duplicate(bad).is_err(), "{bad}");
        assert!(library.export(bad, &dir.join("x.dvizh")).is_err(), "{bad}");
    }
    assert_eq!(std::fs::read(&outside).unwrap(), b"mine");
}

#[test]
fn a_stale_staging_file_does_not_block_creation() {
    let dir = TempDir::new();
    let library = library(&dir);
    std::fs::create_dir_all(library.boards_dir()).unwrap();
    let id = "board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B";
    let staging = library
        .boards_dir()
        .join("01JC8Z3Q5R7T9V1W2X3Y4Z5A6B.create.tmp");
    std::fs::write(&staging, b"left over from a crash").unwrap();
    let mut request = args("t");
    request.id = Some(id.into());
    assert_eq!(library.create(&request).unwrap(), id);
    assert!(!staging.exists());
}

// --- duplicate -----------------------------------------------------------------------------------------------

#[test]
fn duplicates_a_board_byte_exact_under_a_new_id() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("Original")).unwrap();
    fill(&library, &id);
    let copy = library.duplicate(&id).unwrap();
    assert_ne!(copy, id);
    assert!(ids::board_stem(&copy).is_ok());

    let original_parts = load_parts(&library, &id);
    let copy_parts = load_parts(&library, &copy);
    assert_eq!(
        original_parts[1..],
        copy_parts[1..],
        "snapshot, thumbnail, session state and ops are identical"
    );
    let original_header = header(&original_parts);
    let copy_header = header(&copy_parts);
    assert_eq!(copy_header["meta"]["id"], serde_json::json!(copy));
    assert_eq!(
        copy_header["meta"]["title"],
        original_header["meta"]["title"]
    );
    assert_eq!(
        copy_header["meta"]["lastSeq"],
        original_header["meta"]["lastSeq"]
    );

    let connection = library.open(&copy, Access::ReadOnly).unwrap();
    let blob = board_db::get_blob(&connection, &format!("sha256:{}", "ab".repeat(32))).unwrap();
    assert_eq!(blob.as_deref(), Some(&b"PNG"[..]));
    assert_eq!(
        board_db::read_board_id(&connection).unwrap().as_deref(),
        Some(copy.as_str())
    );
    assert_eq!(library.list().unwrap().len(), 2);
    assert_eq!(
        library
            .duplicate("board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B")
            .unwrap_err()
            .code(),
        "not_found"
    );
}

/// Sorted names of the entries directly inside `path`.
fn listing(path: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(path)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

// --- export and import ---------------------------------------------------------------------------------------

#[test]
fn exports_a_valid_standalone_board_and_overwrites_atomically() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("Export me")).unwrap();
    fill(&library, &id);
    let target = dir.join("out.dvizh");
    std::fs::write(&target, b"old contents the user agreed to overwrite").unwrap();
    library.export(&id, &target).unwrap();

    let exported = board_db::open(&target, Access::ReadOnly).unwrap();
    board_db::verify_container(&exported).unwrap();
    assert_eq!(
        listing(dir.path()),
        vec!["out.dvizh", "root"],
        "no staging files left next to the target"
    );
    let mut exported = board_db::open(&target, Access::ReadWrite).unwrap();
    let frame = board_db::load_state(&mut exported, &id).unwrap();
    let parts: Vec<Vec<u8>> = crate::frame::decode(&frame)
        .unwrap()
        .into_iter()
        .map(<[u8]>::to_vec)
        .collect();
    assert_eq!(parts[1], b"snapshot-bytes");
    assert_eq!(
        parts[4], b"",
        "op 2 after the snapshot at seq 1, empty bytes preserved"
    );
}

#[test]
fn a_failed_export_leaves_the_target_alone() {
    let dir = TempDir::new();
    let library = library(&dir);
    let target = dir.join("out.dvizh");
    std::fs::write(&target, b"keep me").unwrap();
    assert_eq!(
        library
            .export("board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B", &target)
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(std::fs::read(&target).unwrap(), b"keep me");
    assert_eq!(
        listing(dir.path()),
        vec!["out.dvizh"],
        "no staging files left next to the target"
    );
}

#[test]
fn import_round_trips_and_assigns_a_new_id_on_conflict() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("Shared")).unwrap();
    fill(&library, &id);
    let file = dir.join("shared.dvizh");
    library.export(&id, &file).unwrap();

    // The original is still in the library, so the import must not reuse its id.
    let imported = library.import(&file).unwrap();
    assert_ne!(imported, id);
    assert_eq!(
        load_parts(&library, &id)[1..],
        load_parts(&library, &imported)[1..]
    );
    assert_eq!(
        header(&load_parts(&library, &imported))["meta"]["id"],
        serde_json::json!(imported)
    );
    assert_eq!(library.list().unwrap().len(), 2);

    // With the original gone, the file's own id is free again and is kept.
    library.delete(&id).unwrap();
    library.delete(&imported).unwrap();
    let restored = library.import(&file).unwrap();
    assert_eq!(restored, id);
    assert!(
        std::fs::read(&file).is_ok(),
        "the source file is never consumed"
    );
}

#[test]
fn import_rejects_foreign_damaged_and_newer_files_without_side_effects() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("Good")).unwrap();
    let good = dir.join("good.dvizh");
    library.export(&id, &good).unwrap();
    library.delete(&id).unwrap();

    let foreign = dir.join("foreign.dvizh");
    foreign_sqlite(&foreign, 7);
    let text = dir.join("text.dvizh");
    std::fs::write(
        &text,
        b"not a database, merely a text file with enough bytes in it",
    )
    .unwrap();
    let empty = dir.join("empty.dvizh");
    std::fs::write(&empty, b"").unwrap();
    let newer = dir.join("newer.dvizh");
    std::fs::copy(&good, &newer).unwrap();
    Connection::open(&newer)
        .unwrap()
        .pragma_update(None, "user_version", 2)
        .unwrap();
    let with_trigger = dir.join("trigger.dvizh");
    std::fs::copy(&good, &with_trigger).unwrap();
    Connection::open(&with_trigger)
        .unwrap()
        .execute_batch("CREATE TRIGGER t AFTER INSERT ON oplog BEGIN DELETE FROM blobs; END")
        .unwrap();
    let no_version = dir.join("noversion.dvizh");
    std::fs::copy(&good, &no_version).unwrap();
    Connection::open(&no_version)
        .unwrap()
        .execute("DELETE FROM meta WHERE key = 'schema_version'", [])
        .unwrap();

    let cases = [
        (&foreign, "not_a_board"),
        (&text, "not_a_board"),
        (&empty, "not_a_board"),
        (&newer, "unsupported_version"),
        (&with_trigger, "not_a_board"),
        (&no_version, "corrupt"),
        (&dir.join("missing.dvizh"), "not_found"),
    ];
    for (file, code) in cases {
        let before = std::fs::read(file).ok();
        let error = library.import(file).unwrap_err();
        assert_eq!(error.code(), code, "{file:?}: {error}");
        assert_eq!(
            std::fs::read(file).ok(),
            before,
            "{file:?} must not be modified"
        );
    }
    assert!(library.list().unwrap().is_empty());
    if let Ok(entries) = std::fs::read_dir(library.boards_dir()) {
        assert_eq!(entries.count(), 0, "failed imports leave no files");
    }
}

#[test]
fn import_gives_a_board_without_a_usable_id_a_fresh_one() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("t")).unwrap();
    let file = dir.join("f.dvizh");
    library.export(&id, &file).unwrap();
    library.delete(&id).unwrap();
    for value in [&b"not a board id"[..], b"board:../../x", b""] {
        let connection = Connection::open(&file).unwrap();
        connection
            .execute("UPDATE meta SET value = ?1 WHERE key = 'board_id'", [value])
            .unwrap();
        drop(connection);
        let imported = library.import(&file).unwrap();
        assert!(ids::board_stem(&imported).is_ok());
        assert_ne!(imported, id);
        library.delete(&imported).unwrap();
    }
    Connection::open(&file)
        .unwrap()
        .execute("DELETE FROM meta WHERE key = 'board_id'", [])
        .unwrap();
    assert!(ids::board_stem(&library.import(&file).unwrap()).is_ok());
}

// --- settings and files --------------------------------------------------------------------------------------------

#[test]
fn settings_round_trip_atomically() {
    let dir = TempDir::new();
    let library = library(&dir);
    assert_eq!(library.read_settings().unwrap(), None);
    let bytes: Vec<u8> = (0..=255).collect();
    library.write_settings(&bytes).unwrap();
    assert_eq!(library.read_settings().unwrap(), Some(bytes));
    library.write_settings(b"").unwrap();
    assert_eq!(library.read_settings().unwrap(), Some(vec![]));
    library.write_settings(b"{\"theme\":\"dark\"}").unwrap();
    assert_eq!(
        library.read_settings().unwrap().unwrap(),
        b"{\"theme\":\"dark\"}"
    );
    let names: Vec<String> = std::fs::read_dir(dir.join("root"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["settings.bin"], "no temporary file remains");
}

#[test]
fn settings_enforce_their_size_limit() {
    let dir = TempDir::new();
    let library = library(&dir);
    library.write_settings(b"small").unwrap();
    let huge = vec![0u8; MAX_SETTINGS_BYTES + 1];
    assert_eq!(
        library.write_settings(&huge).unwrap_err().code(),
        "too_large"
    );
    assert_eq!(
        library.read_settings().unwrap().unwrap(),
        b"small",
        "a rejected write changes nothing"
    );
    std::fs::write(dir.join("root").join("settings.bin"), &huge).unwrap();
    assert_eq!(library.read_settings().unwrap_err().code(), "too_large");
}

#[test]
fn user_files_are_written_atomically_and_read_with_a_limit() {
    let dir = TempDir::new();
    let path = dir.join("picked.bin");
    write_user_file(&path, b"first").unwrap();
    write_user_file(&path, b"second").unwrap();
    assert_eq!(read_file_limited(&path, 100).unwrap(), b"second");
    assert_eq!(read_file_limited(&path, 3).unwrap_err().code(), "too_large");
    assert_eq!(
        read_file_limited(&dir.join("nope"), 100)
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(listing(dir.path()), vec!["picked.bin"]);
    let blocked = dir.join("no-such-dir").join("file.bin");
    assert_eq!(
        write_user_file(&blocked, b"x").unwrap_err().code(),
        "not_found"
    );
}

#[test]
fn import_and_export_leave_no_sidecar_files_next_to_user_files() {
    let dir = TempDir::new();
    let library = library(&dir);
    let id = library.create(&args("t")).unwrap();
    fill(&library, &id);
    let file = dir.join("shared.dvizh");
    library.export(&id, &file).unwrap();
    library.import(&file).unwrap();
    assert_eq!(
        listing(dir.path()),
        vec!["root", "shared.dvizh"],
        "no -wal/-shm/.tmp next to the user's file"
    );
}
