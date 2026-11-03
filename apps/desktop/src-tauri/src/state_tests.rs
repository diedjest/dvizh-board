use super::*;
use crate::board_db::{self, OpRow};
use crate::frame;
use crate::library::NewBoardArgs;
use crate::testutil::TempDir;

fn state(dir: &TempDir) -> AppState {
    AppState::new(dir.join("root"))
}

fn new_board(state: &AppState) -> String {
    state
        .library
        .create(&NewBoardArgs {
            id: None,
            title: "T".into(),
            actor_id: Some("a".into()),
            schema_version: 1,
        })
        .unwrap()
}

fn row(n: usize, data: &[u8]) -> OpRow<'_> {
    OpRow {
        tx_id: format!("tx{n}"),
        actor: "a".into(),
        hlc: format!("h{n}"),
        ts: 1,
        data,
    }
}

#[test]
fn sessions_get_distinct_ids_and_close_independently() {
    let dir = TempDir::new();
    let state = state(&dir);
    let a = new_board(&state);
    let b = new_board(&state);
    let first = state.open_session(&a).unwrap();
    let second = state.open_session(&b).unwrap();
    let third = state.open_session(&a).unwrap();
    assert!(first != second && second != third && first != third);
    assert_eq!(state.sessions.len(), 3);
    assert_eq!(state.sessions.get(second).unwrap().board_id(), b);
    state.sessions.close(second).unwrap();
    assert_eq!(
        state.sessions.get(second).err().unwrap().code(),
        "invalid_session"
    );
    assert!(state.sessions.get(first).is_ok() && state.sessions.get(third).is_ok());
}

#[test]
fn closing_twice_or_using_an_unknown_session_is_invalid_session() {
    let dir = TempDir::new();
    let state = state(&dir);
    let id = state.open_session(&new_board(&state)).unwrap();
    state.sessions.close(id).unwrap();
    assert_eq!(
        state.sessions.close(id).unwrap_err().code(),
        "invalid_session"
    );
    assert_eq!(
        state.sessions.get(0).err().unwrap().code(),
        "invalid_session"
    );
    assert_eq!(
        state.sessions.get(u32::MAX).err().unwrap().code(),
        "invalid_session"
    );
}

#[test]
fn opening_a_missing_or_malformed_board_fails_cleanly() {
    let dir = TempDir::new();
    let state = state(&dir);
    assert_eq!(
        state
            .open_session("board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B")
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(
        state.open_session("../x").unwrap_err().code(),
        "invalid_argument"
    );
    assert!(state.sessions.is_empty());
}

#[test]
fn creates_appends_reloads_and_reads_back_byte_exact() {
    // The same sequence as the desktop smoke path, below the IPC layer.
    let dir = TempDir::new();
    let state = state(&dir);
    let board = new_board(&state);
    let session = state
        .sessions
        .get(state.open_session(&board).unwrap())
        .unwrap();
    let payloads: Vec<Vec<u8>> = (0..5u8)
        .map(|n| {
            (0..=255u8)
                .map(|b| b.wrapping_mul(n).wrapping_add(n))
                .collect()
        })
        .collect();
    let rows: Vec<OpRow<'_>> = payloads
        .iter()
        .enumerate()
        .map(|(i, d)| row(i, d))
        .collect();
    session
        .with_connection(|connection, _| board_db::append_ops(connection, &rows))
        .unwrap();

    // Reload through a brand-new session, as a reopened board would.
    drop(session);
    state.sessions.close_all();
    let session = state
        .sessions
        .get(state.open_session(&board).unwrap())
        .unwrap();
    let frame_bytes = session.with_connection(board_db::load_state).unwrap();
    let parts = frame::decode(&frame_bytes).unwrap();
    assert_eq!(parts.len(), 4 + payloads.len());
    for (index, payload) in payloads.iter().enumerate() {
        assert_eq!(parts[4 + index], payload.as_slice());
    }
}

#[test]
fn concurrent_appends_to_one_session_are_all_stored() {
    let dir = TempDir::new();
    let state = state(&dir);
    let board = new_board(&state);
    let id = state.open_session(&board).unwrap();
    let handles: Vec<_> = (0..8)
        .map(|worker| {
            let session = state.sessions.get(id).unwrap();
            std::thread::spawn(move || {
                for step in 0..25 {
                    let data = vec![u8::try_from(worker).unwrap(), u8::try_from(step).unwrap()];
                    let rows = [row(worker * 100 + step, &data)];
                    session
                        .with_connection(|connection, _| board_db::append_ops(connection, &rows))
                        .unwrap();
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }
    let session = state.sessions.get(id).unwrap();
    let frame_bytes = session.with_connection(board_db::load_state).unwrap();
    let parts = frame::decode(&frame_bytes).unwrap();
    assert_eq!(parts.len(), 4 + 200);
    let mut seen: Vec<&[u8]> = parts[4..].to_vec();
    // Per worker the steps must appear in order (each worker appends sequentially).
    for worker in 0..8u8 {
        let steps: Vec<u8> = seen
            .iter()
            .filter(|p| p[0] == worker)
            .map(|p| p[1])
            .collect();
        assert_eq!(steps, (0..25).collect::<Vec<u8>>(), "worker {worker}");
    }
    seen.sort_unstable();
    seen.dedup();
    assert_eq!(seen.len(), 200, "no op lost or duplicated");
}

#[test]
fn a_panic_in_one_command_does_not_wedge_the_session() {
    let dir = TempDir::new();
    let state = state(&dir);
    let id = state.open_session(&new_board(&state)).unwrap();
    let session = state.sessions.get(id).unwrap();
    let doomed = state.sessions.get(id).unwrap();
    let result = std::thread::spawn(move || {
        let _ = doomed.with_connection::<()>(|_, _| panic!("a command bug"));
    })
    .join();
    assert!(result.is_err(), "the thread panicked");
    let rows = [row(1, b"after")];
    session
        .with_connection(|connection, _| board_db::append_ops(connection, &rows))
        .unwrap();
    let frame_bytes = session.with_connection(board_db::load_state).unwrap();
    assert_eq!(frame::decode(&frame_bytes).unwrap().len(), 5);
}

#[test]
fn deleting_a_board_closes_its_sessions_first() {
    let dir = TempDir::new();
    let state = state(&dir);
    let doomed = new_board(&state);
    let kept = new_board(&state);
    let s1 = state.open_session(&doomed).unwrap();
    let s2 = state.open_session(&doomed).unwrap();
    let s3 = state.open_session(&kept).unwrap();
    state.delete_board(&doomed).unwrap();
    assert_eq!(
        state.sessions.get(s1).err().unwrap().code(),
        "invalid_session"
    );
    assert_eq!(
        state.sessions.get(s2).err().unwrap().code(),
        "invalid_session"
    );
    assert!(
        state.sessions.get(s3).is_ok(),
        "other boards' sessions survive"
    );
    assert_eq!(state.library.list().unwrap().len(), 1);
    assert_eq!(state.delete_board(&doomed).unwrap_err().code(), "not_found");
    assert_eq!(
        state.delete_board("board:../../x").unwrap_err().code(),
        "invalid_argument"
    );
}

#[test]
fn reset_forgets_sessions_and_file_handles() {
    use crate::handles::Direction;
    let dir = TempDir::new();
    let state = state(&dir);
    let session = state.open_session(&new_board(&state)).unwrap();
    let handle = state
        .handles
        .register(dir.join("x.dvizh"), Direction::Open)
        .unwrap();
    state.reset();
    assert!(state.sessions.get(session).is_err());
    assert!(state.handles.resolve(&handle.id, Direction::Open).is_err());
}

#[test]
fn a_session_outlives_its_map_entry_until_the_running_command_finishes() {
    let dir = TempDir::new();
    let state = state(&dir);
    let id = state.open_session(&new_board(&state)).unwrap();
    let running = state.sessions.get(id).unwrap();
    state.sessions.close(id).unwrap();
    // The in-flight command still has a working connection.
    let rows = [row(1, b"x")];
    running
        .with_connection(|connection, _| board_db::append_ops(connection, &rows))
        .unwrap();
}
