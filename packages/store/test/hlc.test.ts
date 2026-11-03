import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DocStore,
  HlcClock,
  compareHlc,
  createActorId,
  formatHlc,
  isHlc,
  parseHlc,
} from '../src/index';
import { createOpClock } from '../src/clock';
import { shape } from './helpers';

const RUNS = { numRuns: 300 };

describe('HLC format', () => {
  it('formats and parses every part', () => {
    const stamp = formatHlc(1_730_000_000_123, 42, 'device-7');
    expect(stamp).toBe('001730000000123-000042-device-7');
    expect(parseHlc(stamp)).toStrictEqual({
      wall: 1_730_000_000_123,
      counter: 42,
      actor: 'device-7',
    });
  });

  it('rejects anything that is not a stamp', () => {
    for (const bad of [
      '',
      'x',
      '1-2-a',
      '001730000000123-000042-',
      '001730000000123_000042_a',
      '01730000000123-000042-a',
      42,
      null,
      undefined,
    ]) {
      expect(isHlc(bad)).toBe(false);
    }
  });

  it('keeps an actor id that contains dashes intact', () => {
    expect(parseHlc(formatHlc(5, 1, 'a-b-c'))?.actor).toBe('a-b-c');
  });
});

describe('HLC generator', () => {
  it('rejects unusable actor ids', () => {
    for (const bad of ['', ' ', 'a b', 'a\nb', 'é', 'x'.repeat(129)]) {
      expect(() => new HlcClock({ actorId: bad })).toThrow(RangeError);
    }
    expect(() => new HlcClock({ actorId: 'x'.repeat(128) })).not.toThrow();
  });

  it('sorts correctly as plain strings under a simulated clock regression', () => {
    // 1000 ... then the wall clock jumps back an hour, stalls, and recovers.
    const readings = [
      1000,
      1001,
      1002,
      1002,
      1002,
      1000 - 3_600_000,
      5,
      5,
      0,
      -1,
      Number.NaN,
      1003,
      1003,
      999,
      1_000_000,
      1_000_000,
      10,
      1_000_001,
    ];
    let i = 0;
    const clock = createOpClock('me', () => readings[i++ % readings.length] as number);
    const stamps = Array.from({ length: 60 }, () => clock.next());
    expect([...stamps].sort()).toStrictEqual(stamps);
    expect(new Set(stamps).size).toBe(stamps.length);
    // After the jump back the wall part holds still instead of moving backwards.
    const walls = stamps.map((s) => parseHlc(s)?.wall as number);
    for (let k = 1; k < walls.length; k++)
      expect(walls[k]).toBeGreaterThanOrEqual(walls[k - 1] as number);
  });

  it('is strictly increasing and string-sortable for any wall clock behaviour', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.integer({ min: -10, max: 5_000_000_000_000 }),
            fc.constantFrom(Number.NaN, Infinity, -Infinity, 1e300, 0, -0, 1.5),
          ),
          { minLength: 1, maxLength: 80 },
        ),
        (readings) => {
          let i = 0;
          const clock = new HlcClock({
            actorId: 'a',
            now: () => readings[i++ % readings.length] as number,
          });
          const stamps = Array.from({ length: 120 }, () => clock.next());
          for (let k = 1; k < stamps.length; k++) {
            expect(compareHlc(stamps[k - 1] as string, stamps[k] as string)).toBe(-1);
          }
          expect([...stamps].sort()).toStrictEqual(stamps);
        },
      ),
      RUNS,
    );
  });

  it('breaks ties between replicas by actor id and never collides', () => {
    const a = new HlcClock({ actorId: 'alice', now: () => 100 });
    const b = new HlcClock({ actorId: 'bob', now: () => 100 });
    const sa = a.next();
    const sb = b.next();
    expect(sa).not.toBe(sb);
    expect(sa < sb).toBe(true);
  });

  it('clamps the wall part to 15 digits and fails loudly when the counter is exhausted there', () => {
    const clock = new HlcClock({ actorId: 'me', now: () => 1e16 });
    const first = clock.next();
    expect(first).toBe('999999999999999-000000-me');
    let previous = first;
    for (let k = 0; k < 1000; k++) {
      const next = clock.next();
      expect(next.length).toBe(first.length);
      expect(next > previous).toBe(true);
      previous = next;
    }
    expect(previous).toBe('999999999999999-001000-me');
  });

  it('fails loudly with RangeError once the counter is exhausted at the maximum wall', () => {
    // Seed two steps below the 6-digit counter limit instead of issuing a million stamps.
    const clock = new HlcClock({
      actorId: 'me',
      now: () => 1e16,
      after: formatHlc(999_999_999_999_999, 999_998, 'me'),
    });
    const last = clock.next();
    expect(last).toBe('999999999999999-999999-me');
    expect(() => clock.next()).toThrow(RangeError);
    // The failed call leaves the clock untouched, so it keeps failing instead of wrapping.
    expect(clock.latest).toBe(last);
    expect(() => clock.next()).toThrow(RangeError);
  });

  it('seeds from the last persisted stamp so a restart with a slow clock stays ahead', () => {
    const last = formatHlc(5_000_000, 7, 'other');
    const clock = new HlcClock({ actorId: 'me', now: () => 1, after: last });
    expect(clock.next() > last).toBe(true);
    expect(() => new HlcClock({ actorId: 'me', after: 'garbage' })).toThrow(RangeError);
  });

  it('latest is null until something is issued', () => {
    const clock = new HlcClock({ actorId: 'me', now: () => 1000 });
    expect(clock.latest).toBeNull();
    const s = clock.next();
    expect(clock.latest).toBe(s);
  });
});

describe('HLC receive', () => {
  it('moves past a remote stamp that is ahead', () => {
    const clock = new HlcClock({ actorId: 'me', now: () => 1000 });
    const remote = formatHlc(5000, 3, 'zed');
    expect(clock.receive(remote)).toBe(true);
    expect(clock.next() > remote).toBe(true);
  });

  it('is not disturbed by a remote stamp that is behind', () => {
    const clock = new HlcClock({ actorId: 'me', now: () => 1000 });
    const before = clock.next();
    expect(clock.receive(formatHlc(10, 0, 'zed'))).toBe(true);
    const after = clock.next();
    expect(after > before).toBe(true);
    expect(parseHlc(after)?.wall).toBe(1000);
  });

  it('ignores malformed stamps and stamps beyond the drift limit, leaving the clock alone', () => {
    const clock = new HlcClock({ actorId: 'me', now: () => 1000, maxDriftMs: 60_000 });
    const before = clock.next();
    expect(clock.receive('nonsense')).toBe(false);
    expect(clock.receive(undefined)).toBe(false);
    expect(clock.receive(formatHlc(1000 + 60_001, 0, 'zed'))).toBe(false);
    expect(clock.receive(formatHlc(1000 + 60_000, 0, 'zed'))).toBe(true);
    const after = clock.next();
    expect(parseHlc(after)?.wall).toBe(61_000);
    expect(after > before).toBe(true);
    expect(() => new HlcClock({ actorId: 'me', maxDriftMs: -1 })).toThrow(RangeError);
    expect(() => new HlcClock({ actorId: 'me', maxDriftMs: Number.NaN })).toThrow(RangeError);
  });

  it('every stamp issued after receiving X orders after X (two replicas, skewed clocks)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            who: fc.boolean(),
            tickA: fc.integer({ min: 0, max: 50_000 }),
            tickB: fc.integer({ min: 0, max: 50_000 }),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        (steps) => {
          let nowA = 0;
          let nowB = 0;
          const a = new HlcClock({ actorId: 'a', now: () => nowA, maxDriftMs: Infinity });
          const b = new HlcClock({ actorId: 'b', now: () => nowB, maxDriftMs: Infinity });
          const seen: string[] = [];
          for (const step of steps) {
            nowA = step.tickA; // Each wall clock jumps freely, including backwards.
            nowB = step.tickB;
            const [from, to] = step.who ? [a, b] : [b, a];
            const stamp = from.next();
            seen.push(stamp);
            expect(to.receive(stamp)).toBe(true);
            const reply = to.next();
            expect(reply > stamp).toBe(true);
            seen.push(reply);
            expect(from.receive(reply)).toBe(true);
          }
          expect(new Set(seen).size).toBe(seen.length);
        },
      ),
      RUNS,
    );
  });

  it('stays ordered when the counter overflows during receive', () => {
    const clock = new HlcClock({ actorId: 'me', now: () => 10, maxDriftMs: Infinity });
    const remote = formatHlc(10, 999_999, 'zed');
    expect(clock.receive(remote)).toBe(true);
    expect(clock.next() > remote).toBe(true);
  });
});

describe('actor id', () => {
  it('createActorId yields distinct, usable ids', () => {
    const ids = new Set(Array.from({ length: 200 }, () => createActorId()));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(() => new HlcClock({ actorId: id })).not.toThrow();
    }
  });

  it('a store exposes its actor id and stamps every op with it', () => {
    const actorId = createActorId();
    const s = new DocStore({ actorId });
    expect(s.actorId).toBe(actorId);
    const batches: string[] = [];
    s.subscribe((b) => batches.push(...b.ops.map((op) => op.hlc)));
    s.transact((tx) => tx.put(shape('item:a')));
    expect(batches).toHaveLength(1);
    expect(batches[0]?.endsWith(`-${actorId}`)).toBe(true);
  });

  it('a store restarted with a regressed wall clock still stamps above the persisted log', () => {
    const first = new DocStore({ actorId: 'dev', now: () => 9_000 });
    let last = '';
    first.subscribe((b) => (last = b.ops[b.ops.length - 1]?.hlc ?? last));
    first.transact((tx) => tx.put(shape('item:a')));
    first.transact((tx) => tx.update('item:a', { x: 4 }));
    const second = new DocStore({ actorId: 'dev', now: () => 100, lastHlc: last });
    const stamps: string[] = [];
    second.subscribe((b) => stamps.push(...b.ops.map((op) => op.hlc)));
    second.transact((tx) => tx.put(shape('item:b')));
    expect((stamps[0] as string) > last).toBe(true);
  });
});
