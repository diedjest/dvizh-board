/**
 * The wire contract with the native shell, pinned to byte vectors that the Rust tests assert too
 * (`GOLDEN_LOAD_FRAME_HEX` and `GOLDEN_APPEND_BODY_HEX` in `board_db_tests.rs`). If either side
 * changes the format, one of the two suites fails.
 */
import { describe, expect, it } from 'vitest';
import { createTauriPlatform } from '../src/index';
import { asResponse, BOARD, fromHex, scriptedShell, toHex } from './helpers';

const GOLDEN_LOAD_FRAME_HEX =
  '06000000060100007b226d657461223a7b226964223a22626f6172643a30314a43385a3351355237543956315732583359345a35413642222c227469746c65223a22476f6c64656e222c22637265617465644174223a313733303030303030303030302c226163746f724964223a226163746f722d31222c22736368656d6156657273696f6e223a312c22736e617073686f744f70536571223a312c22736e617073686f74536368656d6156657273696f6e223a312c226c617374536571223a337d2c22686173536e617073686f74223a747275652c226861735468756d626e61696c223a747275652c2268617353657373696f6e5374617465223a66616c73652c226f70436f756e74223a327d0300000001020301000000090000000000000000020000009301';

const GOLDEN_APPEND_BODY_HEX =
  '03000000690000005b7b2274784964223a2274783a31222c226163746f72223a226163746f722d31222c22686c63223a226831222c227473223a357d2c7b2274784964223a2274783a32222c226163746f72223a226163746f722d31222c22686c63223a226832222c227473223a367d5d03000000c100ff00000000';

describe('wire contract with the native shell', () => {
  it('parses the load frame the Rust shell produces', async () => {
    const { transport } = scriptedShell({
      app_info: () => ({ os: 'windows', version: '0.0.0' }),
      session_open: () => 1,
      session_load: () => asResponse(fromHex(GOLDEN_LOAD_FRAME_HEX)),
    });
    const platform = await createTauriPlatform({ transport });
    const session = await platform.boards.open(BOARD);
    const state = await session.loadState();

    expect(state.meta).toEqual({
      id: BOARD,
      title: 'Golden',
      createdAt: 1_730_000_000_000,
      actorId: 'actor-1',
      schemaVersion: 1,
      snapshotOpSeq: 1,
      snapshotSchemaVersion: 1,
      lastSeq: 3,
      thumbnail: Uint8Array.of(9),
      sessionState: null,
    });
    expect([...(state.snapshot ?? [])]).toEqual([1, 2, 3]);
    expect(state.ops.map((op) => [...op])).toEqual([[], [0x93, 0x01]]);
  });

  it('sends the append body the Rust shell decodes', async () => {
    const { transport, calls } = scriptedShell({
      app_info: () => ({ os: 'windows', version: '0.0.0' }),
      session_open: () => 7,
      session_append_ops: () => null,
    });
    const platform = await createTauriPlatform({ transport });
    const session = await platform.boards.open(BOARD);
    await session.appendOps([
      { txId: 'tx:1', actor: 'actor-1', hlc: 'h1', ts: 5, data: Uint8Array.of(0xc1, 0x00, 0xff) },
      { txId: 'tx:2', actor: 'actor-1', hlc: 'h2', ts: 6, data: new Uint8Array(0) },
    ]);
    const append = calls.find((c) => c.command === 'session_append_ops');
    expect(append?.args).toBeInstanceOf(Uint8Array);
    expect(toHex(append?.args as Uint8Array)).toBe(GOLDEN_APPEND_BODY_HEX);
    expect(append?.headers).toEqual({ 'x-dvizh-session': '7' });
  });

  it('does not send a seq the shell would refuse', async () => {
    const { transport, calls } = scriptedShell({
      app_info: () => ({ os: 'linux', version: '1' }),
      session_open: () => 1,
      session_append_ops: () => null,
    });
    const session = await (await createTauriPlatform({ transport })).boards.open(BOARD);
    await session.appendOps([
      { seq: 99, txId: 't', actor: 'a', hlc: 'h', ts: 1, data: Uint8Array.of(1) },
    ]);
    const body = calls.find((c) => c.command === 'session_append_ops')?.args as Uint8Array;
    const text = new TextDecoder().decode(body);
    expect(text).not.toContain('seq');
  });
});
