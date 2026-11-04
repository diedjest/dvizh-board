import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemId, PageId } from '@dvizh/schema';
import {
  DEFAULT_SESSION_DEBOUNCE_MS,
  DEFAULT_SESSION_MAX_WAIT_MS,
  SESSION_FORMAT_VERSION,
  SessionPersistence,
  SessionStore,
  decodeSession,
  encodeSession,
  initialSessionState,
  type SessionState,
} from '../src/index';

const P1 = 'page:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B' as PageId;
const P2 = 'page:01JC8Z3Q5R7T9V1W2X3Y4Z5A6C' as PageId;
const I1 = 'item:01JC8Z3Q5R7T9V1W2X3Y4Z5A6D' as ItemId;
const I2 = 'item:01JC8Z3Q5R7T9V1W2X3Y4Z5A6E' as ItemId;

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

describe('session encoding', () => {
  it('round-trips the saved fields and leaves out the replay step', () => {
    const state: SessionState = {
      currentPageId: P2,
      cameras: { [P1]: { x: 1, y: 2, zoom: 3 }, [P2]: { x: -5.5, y: 0, zoom: 0.25 } },
      selection: [I1, I2],
      activeTool: 'hand',
      snapEnabled: false,
      precision: true,
      focusedPlaneId: I2,
      replayStep: 17,
    };
    const decoded = decodeSession(encodeSession(state));
    expect(decoded).toEqual({
      currentPageId: P2,
      cameras: state.cameras,
      selection: [I1, I2],
      activeTool: 'hand',
      snapEnabled: false,
      precision: true,
      focusedPlaneId: I2,
    });
    expect(JSON.parse(new TextDecoder().decode(encodeSession(state))).replayStep).toBeUndefined();
  });

  it('reads nothing from absent, empty, unreadable or foreign data', () => {
    expect(decodeSession(null)).toEqual({});
    expect(decodeSession(new Uint8Array())).toEqual({});
    expect(decodeSession(new Uint8Array([0xff, 0xfe, 0x00]))).toEqual({});
    expect(decodeSession(new TextEncoder().encode('{not json'))).toEqual({});
    expect(decodeSession(encode([1, 2, 3]))).toEqual({});
    expect(decodeSession(encode('text'))).toEqual({});
    expect(decodeSession(encode({ v: 99, activeTool: 'hand' }))).toEqual({});
    expect(decodeSession(encode({ activeTool: 'hand' }))).toEqual({});
  });

  it('keeps each valid field and drops each invalid one', () => {
    const decoded = decodeSession(
      encode({
        v: SESSION_FORMAT_VERSION,
        currentPageId: 'item:wrong-kind',
        cameras: {
          [P1]: { x: 1, y: 2, zoom: 2 },
          [P2]: { x: 'a', y: 2, zoom: 2 },
          'page:zero': { x: 0, y: 0, zoom: 0 },
          'page:neg': { x: 0, y: 0, zoom: -1 },
          'not-a-page': { x: 0, y: 0, zoom: 1 },
          __proto__: { x: 0, y: 0, zoom: 1 },
          'page:null': null,
        },
        selection: [I1, I1, 'page:nope', 7, I2],
        activeTool: 'x'.repeat(100),
        snapEnabled: 'yes',
        precision: false,
        focusedPlaneId: 12,
      }),
    );
    expect(decoded.currentPageId).toBeUndefined();
    expect(decoded.cameras).toEqual({ [P1]: { x: 1, y: 2, zoom: 2 } });
    expect(decoded.selection).toEqual([I1, I2]);
    expect(decoded.activeTool).toBeUndefined();
    expect(decoded.snapEnabled).toBeUndefined();
    expect(decoded.precision).toBe(false);
    expect(decoded.focusedPlaneId).toBeUndefined();
  });

  it('never throws and never returns a polluted prototype, whatever the bytes (property)', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.jsonValue(),
          fc.constant({ v: 1, cameras: JSON.parse('{"__proto__":{"zoom":1}}') }),
        ),
        (value) => {
          const wrapped =
            typeof value === 'object' && value !== null && !Array.isArray(value)
              ? { v: 1, ...(value as Record<string, unknown>) }
              : value;
          const decoded = decodeSession(encode(wrapped));
          expect(typeof decoded).toBe('object');
          expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
          for (const camera of Object.values(decoded.cameras ?? {})) {
            expect(Number.isFinite(camera.zoom) && camera.zoom > 0).toBe(true);
          }
          expect(({} as { zoom?: number }).zoom).toBeUndefined();
        },
      ),
      { numRuns: 500 },
    );
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
        expect(() => decodeSession(bytes)).not.toThrow();
      }),
      { numRuns: 300 },
    );
  });
});

describe('SessionStore', () => {
  it('starts from the defaults and follows the getState/subscribe shape', () => {
    const session = new SessionStore();
    expect(session.getState()).toEqual(initialSessionState());
    const seen: [string, string][] = [];
    const off = session.subscribe((state, previous) =>
      seen.push([previous.activeTool, state.activeTool]),
    );
    session.setActiveTool('hand');
    expect(seen).toEqual([['select', 'hand']]);
    off();
    session.setActiveTool('select');
    expect(seen).toHaveLength(1);
  });

  it('replaces state instead of mutating it, and ignores a change that changes nothing', () => {
    const session = new SessionStore();
    const listener = vi.fn();
    session.subscribe(listener);
    const before = session.getState();
    session.setActiveTool('select');
    session.setSnapEnabled(true);
    session.setPrecision(false);
    session.setFocusedPlane(null);
    session.setSelection([]);
    session.setReplayStep(null);
    session.setCurrentPage(null);
    expect(listener).not.toHaveBeenCalled();
    expect(session.getState()).toBe(before);

    session.setSnapEnabled(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(session.getState()).not.toBe(before);
    expect(before.snapEnabled).toBe(true);
  });

  it('keeps a camera per page and notifies only when it moves', () => {
    const session = new SessionStore();
    const listener = vi.fn();
    session.setCamera(P1, { x: 1, y: 2, zoom: 3 });
    session.subscribe(listener);
    session.setCamera(P1, { x: 1, y: 2, zoom: 3 });
    expect(listener).not.toHaveBeenCalled();
    session.setCamera(P2, { x: 0, y: 0, zoom: 1 });
    session.setCamera(P1, { x: 9, y: 2, zoom: 3 });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(session.getState().cameras).toEqual({
      [P1]: { x: 9, y: 2, zoom: 3 },
      [P2]: { x: 0, y: 0, zoom: 1 },
    });
  });

  it('refuses a camera that is not finite or has no positive zoom', () => {
    const session = new SessionStore();
    for (const bad of [
      { x: Number.NaN, y: 0, zoom: 1 },
      { x: 0, y: Number.POSITIVE_INFINITY, zoom: 1 },
      { x: 0, y: 0, zoom: 0 },
      { x: 0, y: 0, zoom: -2 },
      { x: 0, y: 0, zoom: Number.NaN },
    ]) {
      expect(() => session.setCamera(P1, bad)).toThrow(RangeError);
    }
    expect(session.getState().cameras).toEqual({});
  });

  it('copies the selection it is given', () => {
    const session = new SessionStore();
    const ids = [I1];
    session.setSelection(ids);
    ids.push(I2);
    expect(session.getState().selection).toEqual([I1]);
    const same = session.getState().selection;
    session.setSelection([I1]);
    expect(session.getState().selection).toBe(same);
  });
});

describe('SessionPersistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(
    over: {
      save?: (bytes: Uint8Array) => Promise<void>;
      debounceMs?: number;
      maxWaitMs?: number;
    } = {},
  ) {
    const session = new SessionStore();
    const saved: SessionState[] = [];
    const errors: unknown[] = [];
    const save =
      over.save ??
      (async (bytes: Uint8Array) => {
        saved.push({ ...initialSessionState(), ...decodeSession(bytes) });
      });
    const persistence = new SessionPersistence(session, {
      save,
      onError: (e) => errors.push(e),
      ...(over.debounceMs === undefined ? {} : { debounceMs: over.debounceMs }),
      ...(over.maxWaitMs === undefined ? {} : { maxWaitMs: over.maxWaitMs }),
    });
    return { session, saved, errors, persistence };
  }

  it('writes once, after the quiet period, with the newest state', async () => {
    const { session, saved, persistence } = setup();
    expect(DEFAULT_SESSION_DEBOUNCE_MS).toBe(500);
    session.setActiveTool('hand');
    expect(persistence.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(499);
    expect(saved).toHaveLength(0);
    session.setSnapEnabled(false);
    await vi.advanceTimersByTimeAsync(499);
    expect(saved).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ activeTool: 'hand', snapEnabled: false });
    expect(persistence.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved).toHaveLength(1);
  });

  it('a continuous stream of changes is still written every maxWait', async () => {
    const { session, saved } = setup({ debounceMs: 500, maxWaitMs: 2000 });
    expect(DEFAULT_SESSION_MAX_WAIT_MS).toBe(5000);
    for (let i = 0; i < 100; i += 1) {
      session.setCamera(P1, { x: i, y: 0, zoom: 1 });
      await vi.advanceTimersByTimeAsync(100);
    }
    // 10 s of dragging with no pause longer than 100 ms.
    expect(saved.length).toBeGreaterThanOrEqual(4);
    expect(saved.length).toBeLessThanOrEqual(6);
  });

  it('does not write for changes that are not saved (replay step) or that change nothing', async () => {
    const { session, saved, persistence } = setup();
    session.setReplayStep(3);
    session.setActiveTool('select');
    expect(persistence.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved).toHaveLength(0);
  });

  it('flush writes now and resolves when the write is done', async () => {
    const { session, saved, persistence } = setup();
    session.setPrecision(true);
    await persistence.flush();
    expect(saved).toHaveLength(1);
    // The timer must not write the same state a second time.
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved).toHaveLength(1);
    await persistence.flush();
    expect(saved).toHaveLength(1);
  });

  it('keeps one write in flight and writes the newest state after it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: Uint8Array[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const { session, persistence } = setup({
      save: async (bytes) => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        writes.push(bytes);
        if (writes.length === 1) await gate;
        concurrent -= 1;
      },
    });
    session.setActiveTool('a');
    await vi.advanceTimersByTimeAsync(500);
    expect(writes).toHaveLength(1);
    session.setActiveTool('b');
    session.setActiveTool('c');
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes).toHaveLength(1);
    release();
    await persistence.flush();
    expect(writes).toHaveLength(2);
    expect(maxConcurrent).toBe(1);
    expect(decodeSession(writes[1]!).activeTool).toBe('c');
  });

  it('reports a failed write and tries again on the next change or flush', async () => {
    let fail = true;
    const attempts: string[] = [];
    const { session, errors, persistence } = setup({
      save: async (bytes) => {
        attempts.push(decodeSession(bytes).activeTool ?? '');
        if (fail) throw new Error('disk full');
      },
    });
    session.setActiveTool('a');
    await vi.advanceTimersByTimeAsync(500);
    expect(errors).toHaveLength(1);
    expect(persistence.pending).toBe(true);
    fail = false;
    await persistence.flush();
    expect(attempts).toEqual(['a', 'a']);
    expect(persistence.pending).toBe(false);
  });

  it('flush rejects when the write fails', async () => {
    const { session, persistence } = setup({
      save: async () => {
        throw new Error('nope');
      },
    });
    session.setActiveTool('a');
    await expect(persistence.flush()).rejects.toThrow('nope');
  });

  it('dispose stops listening and cancels the timer', async () => {
    const { session, saved, persistence } = setup();
    session.setActiveTool('a');
    persistence.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved).toHaveLength(0);
    session.setActiveTool('b');
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved).toHaveLength(0);
  });
});
