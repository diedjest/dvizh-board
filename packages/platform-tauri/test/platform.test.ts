import type { BlobHash, PlatformWorker } from '@dvizh/platform';
import { describe, expect, it } from 'vitest';
import { createTauriPlatform } from '../src/index';
import { asResponse, BOARD, codeOf, scriptedShell, sleep, type Handler } from './helpers';

const HASH: BlobHash = `sha256:${'ab'.repeat(32)}`;
const APP_INFO: Handler = () => ({ os: 'windows', version: '1.2.3' });

async function platformWith(handlers: Record<string, Handler>) {
  const shell = scriptedShell({ app_info: APP_INFO, ...handlers });
  const platform = await createTauriPlatform({
    transport: shell.transport,
    resourceBase: 'https://tauri.localhost/index.html',
  });
  return { platform, calls: shell.calls };
}

describe('Platform info', () => {
  it('asks the shell once and reports a desktop platform', async () => {
    const { platform, calls } = await platformWith({});
    expect(platform.info).toEqual({
      kind: 'desktop',
      os: 'windows',
      version: '1.2.3',
      features: { lowLatencyCanvas: false, predictedEvents: false },
    });
    expect(calls.map((c) => c.command)).toEqual(['app_info']);
  });

  it('rejects a malformed answer from the shell', async () => {
    const shell = scriptedShell({ app_info: () => ({ os: 5 }) });
    await expect(codeOf(createTauriPlatform({ transport: shell.transport }))).resolves.toBe(
      'invalid_response',
    );
  });
});

describe('error mapping', () => {
  it('turns { code, message } rejections into typed errors', async () => {
    const { platform } = await platformWith({
      board_delete: () => {
        throw { code: 'not_found', message: 'no such board' };
      },
    });
    const error = await platform.boards.delete(BOARD).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      code: 'not_found',
      message: 'no such board',
      name: 'TauriPlatformError',
    });
  });

  it('maps every other rejection shape to internal', async () => {
    const rejections: unknown[] = [
      'command board_delete not allowed by ACL',
      new Error('network down'),
      { code: 'made_up', message: 'x' },
      { code: 'not_found' },
      null,
      undefined,
      42,
    ];
    for (const rejection of rejections) {
      const { platform } = await platformWith({
        board_delete: () => {
          throw rejection;
        },
      });
      expect(await codeOf(platform.boards.delete(BOARD)), String(rejection)).toBe('internal');
    }
  });
});

describe('BoardRepository', () => {
  it('lists and validates summaries', async () => {
    const row = { id: BOARD, title: 'T', createdAt: 1, updatedAt: 2, schemaVersion: 1 };
    const { platform } = await platformWith({ board_list: () => [row] });
    await expect(platform.boards.list()).resolves.toEqual([row]);
  });

  it('rejects malformed list answers', async () => {
    const bad: unknown[] = [
      {},
      [{ id: 'board:x', title: 'T', createdAt: 1, updatedAt: 2, schemaVersion: 1 }],
      [{ id: BOARD, title: 5, createdAt: 1, updatedAt: 2, schemaVersion: 1 }],
      [{ id: BOARD, title: 'T', createdAt: -1, updatedAt: 2, schemaVersion: 1 }],
      [{ id: BOARD, title: 'T', createdAt: 1.5, updatedAt: 2, schemaVersion: 1 }],
      [null],
    ];
    for (const answer of bad) {
      const { platform } = await platformWith({ board_list: () => answer });
      expect(await codeOf(platform.boards.list())).toBe('invalid_response');
    }
  });

  it('creates a board and sends only the fields that were given', async () => {
    const { platform, calls } = await platformWith({ board_create: () => BOARD });
    await expect(platform.boards.create({ title: 'Т', schemaVersion: 1 })).resolves.toBe(BOARD);
    await platform.boards.create({ id: BOARD, title: 'T', schemaVersion: 2, actorId: 'me' });
    const creates = calls.filter((c) => c.command === 'board_create');
    expect(creates[0]?.args).toEqual({ init: { title: 'Т', schemaVersion: 1 } });
    expect(creates[1]?.args).toEqual({
      init: { id: BOARD, title: 'T', schemaVersion: 2, actorId: 'me' },
    });
  });

  it('refuses a malformed id from the shell', async () => {
    const { platform } = await platformWith({
      board_create: () => 'board:nope',
      board_duplicate: () => 7,
      board_import: () => '../x',
    });
    expect(await codeOf(platform.boards.create({ title: 'T', schemaVersion: 1 }))).toBe(
      'invalid_response',
    );
    expect(await codeOf(platform.boards.duplicate(BOARD))).toBe('invalid_response');
    expect(await codeOf(platform.boards.importFile({ id: 'fh:1', name: 'a' }))).toBe(
      'invalid_response',
    );
  });

  it('passes file handle ids, never names or paths, for import and export', async () => {
    const { platform, calls } = await platformWith({
      board_import: () => BOARD,
      board_export: () => null,
      board_delete: () => null,
      board_duplicate: () => BOARD,
    });
    await platform.boards.importFile({ id: 'fh:ABC', name: 'secret.dvizh' });
    await platform.boards.exportFile(BOARD, { id: 'fh:DEF', name: 'out.dvizh' });
    await platform.boards.delete(BOARD);
    await platform.boards.duplicate(BOARD);
    const sent = calls.filter((c) => c.command !== 'app_info').map((c) => [c.command, c.args]);
    expect(sent).toEqual([
      ['board_import', { handle: 'fh:ABC' }],
      ['board_export', { id: BOARD, handle: 'fh:DEF' }],
      ['board_delete', { id: BOARD }],
      ['board_duplicate', { id: BOARD }],
    ]);
  });

  it('rejects a malformed session id from the shell', async () => {
    for (const answer of [0, -1, 1.5, '1', null]) {
      const { platform } = await platformWith({ session_open: () => answer });
      expect(await codeOf(platform.boards.open(BOARD)), String(answer)).toBe('invalid_response');
    }
  });
});

describe('BoardSession', () => {
  async function open(handlers: Record<string, Handler> = {}) {
    const { platform, calls } = await platformWith({
      session_open: () => 4,
      session_close: () => null,
      ...handlers,
    });
    return { session: await platform.boards.open(BOARD), calls };
  }

  it('addresses every call to its session', async () => {
    const { session, calls } = await open({
      session_append_ops: () => null,
      session_write_snapshot: () => null,
      blob_put: () => null,
      meta_set: () => null,
      session_mark_synced: () => null,
    });
    await session.appendOps([{ txId: 't', actor: 'a', hlc: 'h', ts: 1, data: Uint8Array.of(1) }]);
    await session.writeSnapshot(1, Uint8Array.of(2));
    await session.putBlob(HASH, 'image/png', Uint8Array.of(3));
    await session.setMeta('title', Uint8Array.of(0x41));
    await session.markSynced([1, 2]);
    const sent = calls.filter((c) => !['app_info', 'session_open'].includes(c.command));
    expect(sent.map((c) => c.command)).toEqual([
      'session_append_ops',
      'session_write_snapshot',
      'blob_put',
      'meta_set',
      'session_mark_synced',
    ]);
    expect(sent[0]?.headers).toEqual({ 'x-dvizh-session': '4' });
    expect(sent[1]?.headers).toEqual({ 'x-dvizh-session': '4', 'x-dvizh-op-seq': '1' });
    expect(sent[2]?.headers).toEqual({
      'x-dvizh-session': '4',
      'x-dvizh-hash': HASH,
      'x-dvizh-mime': 'image/png',
    });
    expect(sent[3]?.headers).toEqual({ 'x-dvizh-session': '4', 'x-dvizh-key': 'title' });
    expect(sent[4]?.args).toEqual({ session: 4, seqs: [1, 2] });
    // Binary payloads are sent as the raw body, byte for byte.
    expect([...(sent[1]?.args as Uint8Array)]).toEqual([2]);
    expect([...(sent[2]?.args as Uint8Array)]).toEqual([3]);
  });

  it('sends nothing for an empty append', async () => {
    const { session, calls } = await open({ session_append_ops: () => null });
    await session.appendOps([]);
    expect(calls.some((c) => c.command === 'session_append_ops')).toBe(false);
  });

  it('validates numeric arguments before they reach the shell', async () => {
    const { session, calls } = await open({
      session_write_snapshot: () => null,
      session_append_ops: () => null,
    });
    for (const seq of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await codeOf(session.writeSnapshot(seq, new Uint8Array(0)))).toBe('invalid_argument');
    }
    for (const ts of [-1, 1.5, Number.NaN]) {
      const envelope = { txId: 't', actor: 'a', hlc: 'h', ts, data: new Uint8Array(0) };
      expect(await codeOf(session.appendOps([envelope]))).toBe('invalid_argument');
    }
    expect(
      calls.some((c) => ['session_write_snapshot', 'session_append_ops'].includes(c.command)),
    ).toBe(false);
  });

  it('keeps header values to visible ASCII', async () => {
    const { session, calls } = await open({ blob_put: () => null, meta_set: () => null });
    expect(await codeOf(session.putBlob(HASH, 'image/pñg', Uint8Array.of(1)))).toBe(
      'invalid_argument',
    );
    expect(await codeOf(session.putBlob(HASH, 'text/plain; charset=utf-8', Uint8Array.of(1)))).toBe(
      'invalid_argument',
    );
    expect(await codeOf(session.setMeta('ключ', Uint8Array.of(1)))).toBe('invalid_argument');
    expect(await codeOf(session.setMeta('a\r\nx-evil: 1', Uint8Array.of(1)))).toBe(
      'invalid_argument',
    );
    expect(calls.some((c) => c.command === 'blob_put' || c.command === 'meta_set')).toBe(false);
  });

  it('reads blobs through the presence flag', async () => {
    const answers = [Uint8Array.of(0), Uint8Array.of(1, 5, 6), Uint8Array.of(1), Uint8Array.of(7)];
    const { session } = await open({
      blob_get: () => asResponse(answers.shift() ?? new Uint8Array(0)),
    });
    await expect(session.getBlob(HASH)).resolves.toBeNull();
    await expect(session.getBlob(HASH).then((b) => [...(b ?? [])])).resolves.toEqual([5, 6]);
    await expect(session.getBlob(HASH).then((b) => b?.length)).resolves.toBe(0);
    expect(await codeOf(session.getBlob(HASH))).toBe('invalid_response');
  });

  it('accepts the Android binary forms for a blob', async () => {
    const answers: unknown[] = [[1, 9, 8], 'AQkI'];
    const { session } = await open({ blob_get: () => answers.shift() });
    await expect(session.getBlob(HASH).then((b) => [...(b ?? [])])).resolves.toEqual([9, 8]);
    await expect(session.getBlob(HASH).then((b) => [...(b ?? [])])).resolves.toEqual([9, 8]);
  });

  it('refuses a load answer whose op count disagrees with the header', async () => {
    const { encodeFrame } = await import('../src/frame');
    const header = {
      meta: {
        id: BOARD,
        title: 'T',
        createdAt: 1,
        actorId: 'a',
        schemaVersion: 1,
        snapshotOpSeq: 0,
        snapshotSchemaVersion: null,
        lastSeq: 0,
      },
      hasSnapshot: false,
      hasThumbnail: false,
      hasSessionState: false,
      opCount: 3,
    };
    const empty = new Uint8Array(0);
    const frame = encodeFrame([
      new TextEncoder().encode(JSON.stringify(header)),
      empty,
      empty,
      empty,
    ]);
    const { session } = await open({ session_load: () => asResponse(frame) });
    expect(await codeOf(session.loadState())).toBe('invalid_response');
  });

  it('refuses a load header that is not JSON or has the wrong shape', async () => {
    const { encodeFrame } = await import('../src/frame');
    const encode = (text: string) => asResponse(encodeFrame([new TextEncoder().encode(text)]));
    for (const text of ['not json', '[]', '{"meta":{}}', 'null']) {
      const { session } = await open({ session_load: () => encode(text) });
      expect(await codeOf(session.loadState()), text).toBe('invalid_response');
    }
  });

  it('refuses a snapshot schema version that is not null or a non-negative integer', async () => {
    const { encodeFrame } = await import('../src/frame');
    const frameWith = (snapshotSchemaVersion: unknown) => {
      const header = {
        meta: {
          id: BOARD,
          title: 'T',
          createdAt: 1,
          actorId: 'a',
          schemaVersion: 1,
          snapshotOpSeq: 0,
          snapshotSchemaVersion,
          lastSeq: 0,
        },
        hasSnapshot: false,
        hasThumbnail: false,
        hasSessionState: false,
        opCount: 0,
      };
      const empty = new Uint8Array(0);
      return asResponse(
        encodeFrame([new TextEncoder().encode(JSON.stringify(header)), empty, empty, empty]),
      );
    };
    for (const bad of [-1, 1.5, '1', true, {}, []]) {
      const { session } = await open({ session_load: () => frameWith(bad) });
      expect(await codeOf(session.loadState()), JSON.stringify(bad)).toBe('invalid_response');
    }
    for (const good of [null, 0, 1]) {
      const { session } = await open({ session_load: () => frameWith(good) });
      const state = await session.loadState();
      expect(state.meta.snapshotSchemaVersion, String(good)).toBe(good);
    }
  });

  it('reads unsynced ops with their sequence numbers', async () => {
    const { encodeFrame } = await import('../src/frame');
    const header = [
      { seq: 5, txId: 't5', actor: 'a', hlc: 'h5', ts: 50 },
      { seq: 9, txId: 't9', actor: 'a', hlc: 'h9', ts: 90 },
    ];
    const frame = encodeFrame([
      new TextEncoder().encode(JSON.stringify(header)),
      Uint8Array.of(0xc1),
      new Uint8Array(0),
    ]);
    const { session, calls } = await open({ session_unsynced_ops: () => asResponse(frame) });
    const ops = await session.unsyncedOps(4, 100);
    expect(ops.map((o) => [o.seq, o.txId, o.hlc, o.ts, [...o.data]])).toEqual([
      [5, 't5', 'h5', 50, [0xc1]],
      [9, 't9', 'h9', 90, []],
    ]);
    expect(calls.at(-1)?.args).toEqual({ session: 4, afterSeq: 4, limit: 100 });
  });

  it('runs commands strictly in call order even when the shell is slow on the first', async () => {
    const events: string[] = [];
    let first = true;
    const { session } = await open({
      session_append_ops: async () => {
        const label = first ? 'first' : 'second';
        events.push(`start ${label}`);
        if (first) {
          first = false;
          await sleep(30);
        }
        events.push(`end ${label}`);
        return null;
      },
    });
    const batch = [{ txId: 't', actor: 'a', hlc: 'h', ts: 1, data: Uint8Array.of(1) }];
    await Promise.all([session.appendOps(batch), session.appendOps(batch)]);
    expect(events).toEqual(['start first', 'end first', 'start second', 'end second']);
  });

  it('keeps working after one command fails', async () => {
    let calls = 0;
    const { session } = await open({
      meta_set: () => {
        calls += 1;
        if (calls === 1) throw { code: 'invalid_argument', message: 'nope' };
        return null;
      },
    });
    const [first, second] = await Promise.allSettled([
      session.setMeta('title', Uint8Array.of(1)),
      session.setMeta('title', Uint8Array.of(2)),
    ]);
    expect(first.status).toBe('rejected');
    expect(second.status).toBe('fulfilled');
  });

  it('close waits for pending work, then rejects new work without calling the shell', async () => {
    const events: string[] = [];
    const { session, calls } = await open({
      session_append_ops: async () => {
        await sleep(20);
        events.push('append done');
        return null;
      },
      session_close: () => {
        events.push('closed');
        return null;
      },
    });
    const batch = [{ txId: 't', actor: 'a', hlc: 'h', ts: 1, data: Uint8Array.of(1) }];
    const pending = session.appendOps(batch);
    const closing = session.close();
    expect(await codeOf(session.appendOps(batch))).toBe('invalid_session');
    expect(await codeOf(session.loadState())).toBe('invalid_session');
    await Promise.all([pending, closing]);
    expect(events).toEqual(['append done', 'closed']);
    await session.close();
    expect(calls.filter((c) => c.command === 'session_close')).toHaveLength(1);
    expect(calls.filter((c) => c.command === 'session_append_ops')).toHaveLength(1);
  });
});

describe('SettingsPort', () => {
  it('loads {} before the first save', async () => {
    const { platform } = await platformWith({ settings_read: () => asResponse(Uint8Array.of(0)) });
    await expect(platform.settings.load()).resolves.toEqual({});
  });

  it('round-trips JSON through opaque bytes', async () => {
    let stored: Uint8Array | null = null;
    const { platform } = await platformWith({
      settings_write: (call) => {
        stored = call.args as Uint8Array;
        return null;
      },
      settings_read: () => asResponse(Uint8Array.of(1, ...(stored ?? []))),
    });
    const settings = { theme: 'dark', pen: { width: 2.5, color: ['#000', 1] }, name: 'Тест 🧮' };
    await platform.settings.save(settings);
    expect(JSON.parse(new TextDecoder().decode(stored ?? new Uint8Array(0)))).toEqual(settings);
    await expect(platform.settings.load()).resolves.toEqual(settings);
  });

  it('reports a damaged file as corrupt rather than guessing', async () => {
    const encoded = (text: string) =>
      asResponse(Uint8Array.of(1, ...new TextEncoder().encode(text)));
    for (const text of ['{broken', '[]', '"s"', 'null', '5']) {
      const { platform } = await platformWith({ settings_read: () => encoded(text) });
      expect(await codeOf(platform.settings.load()), text).toBe('corrupt');
    }
    const invalidUtf8 = asResponse(Uint8Array.of(1, 0xff, 0xfe));
    const { platform } = await platformWith({ settings_read: () => invalidUtf8 });
    expect(await codeOf(platform.settings.load())).toBe('corrupt');
  });
});

describe('FilePort', () => {
  it('returns null when the user cancels and a handle otherwise', async () => {
    const answers: unknown[] = [null, { id: 'fh:1', name: 'a.dvizh' }];
    const { platform, calls } = await platformWith({ file_pick_open: () => answers.shift() });
    await expect(platform.files.pickOpen({})).resolves.toBeNull();
    await expect(
      platform.files.pickOpen({
        title: 'Open',
        filters: [{ name: 'Boards', extensions: ['dvizh'] }],
      }),
    ).resolves.toEqual({ id: 'fh:1', name: 'a.dvizh' });
    expect(calls.at(-1)?.args).toEqual({
      options: { title: 'Open', filters: [{ name: 'Boards', extensions: ['dvizh'] }] },
    });
  });

  it('picks a save location with a default name', async () => {
    const { platform, calls } = await platformWith({
      file_pick_save: () => ({ id: 'fh:2', name: 'x.dvizh' }),
    });
    await platform.files.pickSave({ defaultName: 'x.dvizh' });
    expect(calls.at(-1)).toMatchObject({
      command: 'file_pick_save',
      args: { options: { defaultName: 'x.dvizh' } },
    });
  });

  it('rejects a malformed handle', async () => {
    for (const answer of [{ id: 1, name: 'a' }, { id: 'fh:1' }, 'fh:1', [], 5]) {
      const { platform } = await platformWith({ file_pick_open: () => answer });
      expect(await codeOf(platform.files.pickOpen({}))).toBe('invalid_response');
    }
  });

  it('reads and writes through handle ids only', async () => {
    const { platform, calls } = await platformWith({
      file_read: () => asResponse(Uint8Array.of(1, 2, 3)),
      file_write: () => null,
    });
    const handle = { id: 'fh:9', name: 'C-secret-folder.dvizh' };
    await expect(platform.files.read(handle).then((b) => [...b])).resolves.toEqual([1, 2, 3]);
    await platform.files.write(handle, Uint8Array.of(7, 8));
    const [read, write] = calls.filter((c) => c.command.startsWith('file_'));
    expect(read?.args).toEqual({ handle: 'fh:9' });
    expect(write?.headers).toEqual({ 'x-dvizh-handle': 'fh:9' });
    expect([...(write?.args as Uint8Array)]).toEqual([7, 8]);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('ShellPort', () => {
  it('sets the window title', async () => {
    const { platform, calls } = await platformWith({ shell_set_title: () => null });
    await platform.shell.setTitle('Доска');
    expect(calls.at(-1)).toMatchObject({ command: 'shell_set_title', args: { title: 'Доска' } });
  });
});

describe('WorkerPort', () => {
  it('hands out the workers the app supplies and reports the missing ones', async () => {
    const made: string[] = [];
    const fake =
      (name: string): (() => PlatformWorker) =>
      () => {
        made.push(name);
        return {
          postMessage() {},
          terminate() {},
          addEventListener() {},
          removeEventListener() {},
        };
      };
    const shell = scriptedShell({ app_info: APP_INFO });
    const platform = await createTauriPlatform({
      transport: shell.transport,
      workers: { plot: fake('plot'), tex: fake('tex') },
    });
    platform.workers.plot();
    platform.workers.tex();
    expect(made).toEqual(['plot', 'tex']);
    expect(() => platform.workers.cas()).toThrowError(/No cas worker/);
    try {
      platform.workers.cas();
    } catch (error) {
      expect((error as { code?: string }).code).toBe('unsupported');
    }
  });

  it('resolves bundled resources against the page URL and nothing else', async () => {
    const { platform } = await platformWith({});
    const url = (path: string) => platform.workers.resourceUrl(path);
    expect(url('pyodide/pyodide.js')).toBe('https://tauri.localhost/pyodide/pyodide.js');
    expect(url('/fonts/STIX.woff2')).toBe('https://tauri.localhost/fonts/STIX.woff2');
    expect(url('a/./b')).toBe('https://tauri.localhost/a/b');
    for (const bad of [
      '',
      '../secret',
      'a/../../secret',
      'a/%2e%2e/%2e%2e/secret',
      '%2e%2e/secret',
      'https://evil.example/x.js',
      '//evil.example/x.js',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'a\\b',
      'data:text/plain,hi',
    ]) {
      expect(() => url(bad), bad).toThrowError();
    }
  });

  it('keeps resources inside a sub-directory base', async () => {
    const shell = scriptedShell({ app_info: APP_INFO });
    const platform = await createTauriPlatform({
      transport: shell.transport,
      resourceBase: 'http://127.0.0.1:1420/app/index.html',
    });
    expect(platform.workers.resourceUrl('x.js')).toBe('http://127.0.0.1:1420/app/x.js');
    expect(() => platform.workers.resourceUrl('../x.js')).toThrowError();
  });

  it('structurally accepts a DOM Worker as a PlatformWorker', () => {
    const accepts = (worker: PlatformWorker): PlatformWorker => worker;
    // Type-level only: `Worker` has no constructor to call under Node.
    const dom = null as unknown as Worker;
    expect(accepts(dom)).toBeNull();
  });
});
