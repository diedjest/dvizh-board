/**
 * The hybrid logical clock (HLC) that stamps every op (ARCHITECTURE.md section 7.2).
 *
 * A stamp is `${wallMs}-${counter}-${actorId}`. The wall part is zero-padded to 15 digits and the
 * counter to 6, so comparing two stamps as plain strings orders them by wall time, then counter,
 * then actor. Two replicas never produce the same stamp because the actor id is unique.
 *
 * Guarantees:
 * - `next()` is strictly increasing for one clock, even when the wall clock stands still, runs
 *   backwards, or returns garbage (NaN, negative, infinite).
 * - `receive(remote)` moves the clock past a stamp seen from another replica, so a later local op
 *   always orders after everything this replica has observed (the usual HLC rule), unless the remote
 *   stamp is implausibly far in the future; such a stamp is ignored instead of poisoning the clock.
 * - `after` seeds the clock from the last persisted stamp, so a restart with a slow wall clock still
 *   stamps above what is already in the log.
 *
 * The wall part is clamped to 15 digits (about year 33658). The counter borrows from the next
 * millisecond when more than a million stamps are needed in one.
 */
import type { Hlc } from './types';

export const HLC_WALL_DIGITS = 15;
export const HLC_COUNTER_DIGITS = 6;

const MAX_WALL = 10 ** HLC_WALL_DIGITS - 1;
const COUNTER_LIMIT = 10 ** HLC_COUNTER_DIGITS;
const DEFAULT_MAX_DRIFT_MS = 24 * 60 * 60 * 1000;
const HLC_RE = /^(\d{15})-(\d{6})-(.+)$/;
const ACTOR_RE = /^[A-Za-z0-9_.:@~+-]{1,128}$/;

/** Throws `RangeError` unless `actorId` is usable inside a stamp. */
export function assertActorId(actorId: string): void {
  if (typeof actorId !== 'string' || actorId === '')
    throw new RangeError('actorId cannot be empty');
  if (!ACTOR_RE.test(actorId)) {
    throw new RangeError(
      'actorId may only use letters, digits and _ . : @ ~ + - (1 to 128 characters)',
    );
  }
}

export interface ParsedHlc {
  readonly wall: number;
  readonly counter: number;
  readonly actor: string;
}

export function formatHlc(wall: number, counter: number, actor: string): Hlc {
  return `${String(wall).padStart(HLC_WALL_DIGITS, '0')}-${String(counter).padStart(HLC_COUNTER_DIGITS, '0')}-${actor}`;
}

/** The parts of a stamp, or `null` when `value` is not a well-formed stamp. */
export function parseHlc(value: unknown): ParsedHlc | null {
  if (typeof value !== 'string') return null;
  const m = HLC_RE.exec(value);
  if (m === null) return null;
  return { wall: Number(m[1]), counter: Number(m[2]), actor: m[3] as string };
}

export function isHlc(value: unknown): value is Hlc {
  return parseHlc(value) !== null;
}

/** Orders two stamps; negative when `a` is older. Plain string comparison, by design. */
export function compareHlc(a: Hlc, b: Hlc): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface HlcClockOptions {
  /** Identifies this replica. Must stay the same for the life of the board file. */
  actorId: string;
  /** Millisecond wall clock. Defaults to `Date.now`. */
  now?: () => number;
  /** Seeds the clock so new stamps order after this one (the last stamp in the persisted log). */
  after?: Hlc;
  /**
   * How far ahead of the local wall clock a received stamp may be before `receive` ignores it.
   * Defaults to 24 hours; `Infinity` accepts everything.
   */
  maxDriftMs?: number;
}

export class HlcClock {
  readonly actorId: string;
  readonly #now: () => number;
  readonly #maxDriftMs: number;
  #wall = 0;
  #counter = 0;

  constructor(options: HlcClockOptions) {
    assertActorId(options.actorId);
    this.actorId = options.actorId;
    this.#now = options.now ?? Date.now;
    const drift = options.maxDriftMs ?? DEFAULT_MAX_DRIFT_MS;
    if (typeof drift !== 'number' || Number.isNaN(drift) || drift < 0) {
      throw new RangeError('maxDriftMs must be zero or more');
    }
    this.#maxDriftMs = drift;
    if (options.after !== undefined) {
      const seed = parseHlc(options.after);
      if (seed === null) throw new RangeError(`Not a valid HLC stamp: ${String(options.after)}`);
      this.#wall = seed.wall;
      this.#counter = seed.counter;
    }
  }

  /** The newest stamp this clock has issued or absorbed; `null` before the first. */
  get latest(): Hlc | null {
    return this.#wall === 0 && this.#counter === 0
      ? null
      : formatHlc(this.#wall, this.#counter, this.actorId);
  }

  /** A stamp strictly greater than every earlier stamp from, or received by, this clock. */
  next(): Hlc {
    const t = this.#reading();
    if (t > this.#wall) {
      this.#wall = t;
      this.#counter = 0;
    } else if (this.#counter + 1 >= COUNTER_LIMIT) {
      // More stamps in one millisecond than the counter can order: borrow the next one.
      if (this.#wall >= MAX_WALL) throw new RangeError('The HLC wall clock is exhausted');
      this.#wall += 1;
      this.#counter = 0;
    } else {
      this.#counter += 1;
    }
    return formatHlc(this.#wall, this.#counter, this.actorId);
  }

  /**
   * Absorbs a stamp from another replica. Returns `false`, leaving the clock untouched, when the
   * stamp is malformed or further ahead of the local wall clock than `maxDriftMs`.
   */
  receive(remote: unknown): boolean {
    const r = parseHlc(remote);
    if (r === null) return false;
    const physical = this.#reading();
    if (r.wall - physical > this.#maxDriftMs) return false;

    const wall = Math.max(this.#wall, r.wall, physical);
    let counter: number;
    if (wall === this.#wall && wall === r.wall) counter = Math.max(this.#counter, r.counter) + 1;
    else if (wall === this.#wall) counter = this.#counter + 1;
    else if (wall === r.wall) counter = r.counter + 1;
    else counter = 0;

    if (counter >= COUNTER_LIMIT) {
      if (wall >= MAX_WALL) return false;
      this.#wall = wall + 1;
      this.#counter = 0;
    } else {
      this.#wall = wall;
      this.#counter = counter;
    }
    return true;
  }

  #reading(): number {
    const reading = this.#now();
    if (!Number.isFinite(reading) || reading <= 0) return 0;
    return Math.min(Math.floor(reading), MAX_WALL);
  }
}

/** The minimal clock the store needs to stamp its ops. */
export type OpClock = Pick<HlcClock, 'next' | 'receive' | 'latest' | 'actorId'>;

/** Creates the clock for a replica. Kept as a function so callers need not know the class. */
export function createOpClock(actorId: string, now: () => number = Date.now): HlcClock {
  return new HlcClock({ actorId, now });
}
