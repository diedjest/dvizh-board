/**
 * The store's local op clock.
 *
 * Every op carries an `Hlc`. This is the part of a hybrid logical clock the store needs to stamp
 * its own writes: strictly increasing, even when the wall clock stands still or runs backwards.
 * Merging remote stamps, a persisted actor id and skew handling belong to the HLC generator that
 * replaces this one (M02b).
 *
 * Wall time is zero-padded to 15 digits and the counter to 6, so plain string comparison orders
 * stamps correctly.
 */
import type { Hlc } from './types';

const WALL_DIGITS = 15;
const COUNTER_DIGITS = 6;
const COUNTER_LIMIT = 10 ** COUNTER_DIGITS;

export interface OpClock {
  next(): Hlc;
}

export function createOpClock(actorId: string, now: () => number): OpClock {
  if (actorId === '') throw new RangeError('actorId cannot be empty');
  let wall = 0;
  let counter = 0;
  return {
    next(): Hlc {
      const reading = now();
      const t = Number.isFinite(reading) && reading > 0 ? Math.floor(reading) : 0;
      if (t > wall) {
        wall = t;
        counter = 0;
      } else if (++counter >= COUNTER_LIMIT) {
        // More stamps in one millisecond than the counter can order: borrow the next one.
        wall += 1;
        counter = 0;
      }
      return `${String(wall).padStart(WALL_DIGITS, '0')}-${String(counter).padStart(COUNTER_DIGITS, '0')}-${actorId}`;
    },
  };
}
