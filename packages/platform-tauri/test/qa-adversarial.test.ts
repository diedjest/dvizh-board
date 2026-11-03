import type { FileHandleRef } from '@dvizh/platform';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeBinary, encodeBase64 } from '../src/binary';
import { decodeFrame, encodeFrame } from '../src/frame';
import { createTauriPlatform } from '../src/index';
import { assertHeaderValue } from '../src/ipc';
import { asResponse, BOARD, codeOf, scriptedShell, sleep, type Handler } from './helpers';

const APP_INFO: Handler = () => ({ os: 'windows', version: '1.2.3' });

async function platformWith(handlers: Record<string, Handler>) {
  const shell = scriptedShell({ app_info: APP_INFO, ...handlers });
  const platform = await createTauriPlatform({ transport: shell.transport });
  return { platform, calls: shell.calls };
}

describe('QA: binary frame', () => {
  it('a mutated valid frame is either rejected with a typed error or re-encodes to the same bytes', () => {
    const partsArb = fc.array(fc.uint8Array({ maxLength: 40 }), { maxLength: 6 });
    fc.assert(
      fc.property(
        partsArb,
        fc.nat(),
        fc.integer({ min: 1, max: 255 }),
        (parts, position, delta) => {
          const frame = encodeFrame(parts);
          const mutated = frame.slice();
          const index = position % mutated.length;
          mutated[index] = ((mutated[index] ?? 0) + delta) & 0xff;
          try {
            const decoded = decodeFrame(mutated);
            // Accepting a damaged frame is only fine if it is itself a canonical frame.
            expect([...encodeFrame(decoded)]).toEqual([...mutated]);
          } catch (error) {
            expect((error as { code?: string }).code).toBe('invalid_response');
          }
        },
      ),
      { numRuns: 500 },
    );
  });

  it('every strict prefix of a valid frame is rejected', () => {
    fc.assert(
      fc.property(fc.array(fc.uint8Array({ maxLength: 20 }), { maxLength: 5 }), (parts) => {
        const frame = encodeFrame(parts);
        for (let length = 0; length < frame.length; length += 1) {
          let code: string | undefined;
          try {
            decodeFrame(frame.subarray(0, length));
          } catch (error) {
            code = (error as { code?: string }).code;
          }
          expect(code, `prefix ${length}/${frame.length}`).toBe('invalid_response');
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('QA: decodeBinary', () => {
  it('reads exactly the bytes of any typed-array view, honouring offset and length', () => {
    const buffer = new ArrayBuffer(64);
    new Uint8Array(buffer).forEach((_, i, a) => (a[i] = i));
    expect([...decodeBinary(new Int16Array(buffer, 8, 4))]).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
    expect([...decodeBinary(new DataView(buffer, 5, 3))]).toEqual([5, 6, 7]);
    expect([...decodeBinary(new Float64Array(buffer, 16, 1))]).toEqual([
      16, 17, 18, 19, 20, 21, 22, 23,
    ]);
  });

  it('rejects holes, NaN, infinities and boxed numbers in a number array', () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 3];
    const bad: unknown[] = [
      sparse,
      [Number.NaN],
      [Number.POSITIVE_INFINITY],
      [255.0000001],
      [new Number(3)],
      [3n],
      [[1]],
      [undefined],
    ];
    for (const value of bad) {
      let code: string | undefined;
      try {
        decodeBinary(value);
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      expect(code, String(value)).toBe('invalid_response');
    }
  });

  it('accepts the exact boundary numbers 0 and 255 and a negative-zero', () => {
    expect([...decodeBinary([0, 255, -0])]).toEqual([0, 255, 0]);
  });

  it('round-trips random bytes through base64 of every length, padded or not', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        const padded = encodeBase64(bytes);
        expect([...decodeBinary(padded)]).toEqual([...bytes]);
        expect([...decodeBinary(padded.replace(/=+$/, ''))]).toEqual([...bytes]);
      }),
      { numRuns: 200 },
    );
  });

  it('rejects base64 with whitespace, url-safe characters or a dangling group', () => {
    for (const text of ['Zg==\n', ' Zg==', 'Zm-v', 'Zm_v', 'Zm9vY', 'Zg==Zg==', 'Zg=\u00e9']) {
      let code: string | undefined;
      try {
        decodeBinary(text);
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      expect(code, JSON.stringify(text)).toBe('invalid_response');
    }
  });
});

describe('QA: header values', () => {
  it('accepts exactly 1-300 visible ASCII characters', () => {
    expect(() => assertHeaderValue('a')).not.toThrow();
    expect(() => assertHeaderValue('~'.repeat(300))).not.toThrow();
    expect(() => assertHeaderValue('!')).not.toThrow();
    for (const bad of [
      '',
      'a'.repeat(301),
      ' ',
      'a b',
      'a\tb',
      'a\u007fb',
      'a\nb',
      'a\r',
      '\u00e9',
    ]) {
      expect(() => assertHeaderValue(bad), JSON.stringify(bad)).toThrow();
    }
  });
});

describe('QA: file handles and errors', () => {
  it('sends only the handle id even when the ref object carries extra fields', async () => {
    const { platform, calls } = await platformWith({
      file_read: () => asResponse(Uint8Array.of(1)),
      file_write: () => null,
      board_import: () => BOARD,
      board_export: () => null,
    });
    const sneaky = {
      id: 'fh:1',
      name: 'n.dvizh',
      path: 'C:\\Windows\\win.ini',
    } as unknown as FileHandleRef;
    await platform.files.read(sneaky);
    await platform.files.write(sneaky, Uint8Array.of(1));
    await platform.boards.importFile(sneaky);
    await platform.boards.exportFile(BOARD, sneaky);
    expect(JSON.stringify(calls.map((c) => [c.command, c.headers]))).not.toContain('Windows');
    for (const call of calls.filter((c) => c.command !== 'app_info')) {
      if (!(call.args instanceof Uint8Array)) {
        expect(JSON.stringify(call.args)).not.toContain('Windows');
      }
    }
  });

  it('drops extra fields (such as a path) from a handle the shell returns', async () => {
    const { platform } = await platformWith({
      file_pick_open: () => ({ id: 'fh:2', name: 'a.dvizh', path: 'C:\\secret' }),
    });
    const handle = await platform.files.pickOpen({});
    expect(handle).toEqual({ id: 'fh:2', name: 'a.dvizh' });
    expect(JSON.stringify(handle)).not.toContain('secret');
  });

  it('maps hostile rejection payloads to typed errors', async () => {
    const payloads: unknown[] = [
      { code: 'not_found', message: 42 },
      { code: '__proto__', message: 'x' },
      { code: 'toString', message: 'x' },
      { code: 'constructor', message: 'x' },
      null,
      undefined,
      0,
      [],
    ];
    for (const payload of payloads) {
      const { platform } = await platformWith({
        board_list: () => {
          throw payload;
        },
      });
      expect(await codeOf(platform.boards.list()), JSON.stringify(payload)).toBe('internal');
    }
  });
});

describe('QA: sessions', () => {
  it('two sessions queue independently: a slow command in one does not block the other', async () => {
    let next = 0;
    const { platform } = await platformWith({
      session_open: () => (next += 1),
      session_close: () => null,
      session_mark_synced: async (call) => {
        const session = (call.args as { session: number }).session;
        if (session === 1) await sleep(120);
        return null;
      },
    });
    const a = await platform.boards.open(BOARD);
    const b = await platform.boards.open(BOARD);
    const started = Date.now();
    const slow = a.markSynced([1]);
    await b.markSynced([1]);
    expect(Date.now() - started).toBeLessThan(100);
    await slow;
  });

  it('a failed close still blocks further use without calling the shell again', async () => {
    const { platform, calls } = await platformWith({
      session_open: () => 3,
      session_close: () => {
        throw { code: 'invalid_session', message: 'gone' };
      },
      session_mark_synced: () => null,
    });
    const session = await platform.boards.open(BOARD);
    expect(await codeOf(session.close())).toBe('invalid_session');
    const before = calls.length;
    expect(await codeOf(session.markSynced([1]))).toBe('invalid_session');
    expect(calls.length).toBe(before);
    expect(await codeOf(session.close())).toBe('invalid_session');
    expect(calls.filter((c) => c.command === 'session_close')).toHaveLength(1);
  });

  it('keeps byte-exact payloads when the data is a view into a larger buffer', async () => {
    const { platform, calls } = await platformWith({
      session_open: () => 1,
      session_close: () => null,
      session_append_ops: () => null,
      session_write_snapshot: () => null,
    });
    const session = await platform.boards.open(BOARD);
    const backing = Uint8Array.from({ length: 100 }, (_, i) => i);
    const view = backing.subarray(10, 14);
    await session.appendOps([{ txId: 't', actor: 'a', hlc: 'h', ts: 1, data: view }]);
    await session.writeSnapshot(1, view);
    const append = calls.find((c) => c.command === 'session_append_ops')?.args as Uint8Array;
    const parts = decodeFrame(append);
    expect([...(parts[1] ?? [])]).toEqual([10, 11, 12, 13]);
    const snapshot = calls.find((c) => c.command === 'session_write_snapshot')?.args as Uint8Array;
    expect([...snapshot]).toEqual([10, 11, 12, 13]);
  });
});
