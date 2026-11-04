import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PalmRejector, type BoardPointerEvent } from '../src/index';
import { board } from './synthetic';

const pen = (type: BoardPointerEvent['type'], time: number, id = 1) =>
  board(type, { pointerType: 'pen', pointerId: id, time, hasPressure: true });
const touch = (type: BoardPointerEvent['type'], time: number, id = 10) =>
  board(type, { pointerType: 'touch', pointerId: id, time });
const mouse = (type: BoardPointerEvent['type'], time: number) =>
  board(type, { pointerType: 'mouse', pointerId: 99, time });

describe('PalmRejector', () => {
  it('ignores touch contacts while a pen is down', () => {
    const palm = new PalmRejector();
    expect(palm.process(pen('down', 0))).toHaveLength(1);
    expect(palm.penActive).toBe(true);
    expect(palm.process(touch('down', 10))).toEqual([]);
    expect(palm.process(touch('move', 20))).toEqual([]);
    expect(palm.process(touch('up', 30))).toEqual([]);
    expect(palm.process(pen('move', 40))).toHaveLength(1);
    expect(palm.process(pen('up', 50))).toHaveLength(1);
  });

  it('keeps ignoring touch while the pen hovers in range, until it leaves', () => {
    const palm = new PalmRejector();
    palm.process(pen('move', 0));
    palm.process(pen('down', 10));
    palm.process(pen('up', 20));
    expect(palm.penActive).toBe(true);
    expect(palm.process(touch('down', 100))).toEqual([]);
    expect(palm.process(touch('up', 110))).toEqual([]);
    palm.process(pen('leave', 200));
    expect(palm.penActive).toBe(false);
    expect(palm.process(touch('down', 300, 11))).toHaveLength(1);
    expect(palm.process(touch('up', 310, 11))).toHaveLength(1);
  });

  it('treats a pen that went silent for the hover timeout as out of range', () => {
    const palm = new PalmRejector({ hoverTimeoutMs: 1000 });
    palm.process(pen('move', 0));
    expect(palm.process(touch('down', 900, 1))).toEqual([]);
    palm.process(touch('up', 950, 1));
    // The pen has said nothing for 1.5 s and never sent `leave`.
    expect(palm.process(touch('down', 1500, 2))).toHaveLength(1);
  });

  it('a touch contact rejected at its start stays rejected after the pen is gone', () => {
    const palm = new PalmRejector();
    palm.process(pen('down', 0));
    expect(palm.process(touch('down', 5))).toEqual([]);
    palm.process(pen('up', 10));
    palm.process(pen('leave', 11));
    // The palm is still on the glass: its later events must not start a stroke mid-way.
    expect(palm.process(touch('move', 20))).toEqual([]);
    expect(palm.process(touch('up', 30))).toEqual([]);
    // A fresh contact afterwards is fine.
    expect(palm.process(touch('down', 40))).toHaveLength(1);
  });

  it('cancels a touch that is in progress when the pen arrives, so nothing is left dangling', () => {
    const palm = new PalmRejector();
    expect(palm.process(touch('down', 0))).toHaveLength(1);
    expect(palm.process(touch('move', 5))).toHaveLength(1);
    const out = palm.process(pen('move', 10));
    expect(out.map((e) => `${e.pointerType}:${e.type}`)).toEqual(['touch:cancel', 'pen:move']);
    expect(palm.process(touch('move', 20))).toEqual([]);
    expect(palm.process(touch('up', 30))).toEqual([]);
  });

  it('never touches mouse events', () => {
    const palm = new PalmRejector();
    palm.process(pen('down', 0));
    expect(palm.process(mouse('down', 1))).toHaveLength(1);
    expect(palm.process(mouse('up', 2))).toHaveLength(1);
  });

  it('drops a touch event whose contact it never saw start', () => {
    const palm = new PalmRejector();
    expect(palm.process(touch('move', 0))).toEqual([]);
    expect(palm.process(touch('up', 1))).toEqual([]);
  });

  it('is unaffected by touch alone', () => {
    const palm = new PalmRejector();
    for (const e of [touch('down', 0), touch('move', 1), touch('up', 2)]) {
      expect(palm.process(e)).toHaveLength(1);
    }
  });

  it('reset forgets the pen', () => {
    const palm = new PalmRejector();
    palm.process(pen('down', 0));
    palm.reset();
    expect(palm.penActive).toBe(false);
    expect(palm.process(touch('down', 1))).toHaveLength(1);
  });
});

/** An arbitrary interleaving of pen, touch and mouse events with increasing time. */
const eventStream = fc
  .array(
    fc.record({
      kind: fc.constantFrom('pen', 'touch', 'touch', 'mouse'),
      type: fc.constantFrom('down', 'move', 'move', 'up', 'cancel', 'leave'),
      id: fc.integer({ min: 1, max: 3 }),
      dt: fc.integer({ min: 0, max: 700 }),
    }),
    { minLength: 1, maxLength: 80 },
  )
  .map((items) => {
    let t = 0;
    return items.map((item) => {
      t += item.dt;
      return board(item.type, {
        pointerType: item.kind as BoardPointerEvent['pointerType'],
        pointerId: item.kind === 'pen' ? item.id : item.kind === 'touch' ? 10 + item.id : 99,
        time: t,
      });
    });
  });

/** Keeps only events a browser could send: a contact starts once and ends once. */
function wellFormed(events: readonly BoardPointerEvent[]): BoardPointerEvent[] {
  const open = new Set<string>();
  const out: BoardPointerEvent[] = [];
  for (const e of events) {
    const k = `${e.pointerType}:${e.pointerId}`;
    if (e.type === 'down') {
      if (open.has(k) || e.pointerType === 'mouse') continue;
      open.add(k);
    } else if (e.type === 'move') {
      if (e.pointerType === 'touch' && !open.has(k)) continue;
    } else if (e.type === 'up' || e.type === 'cancel') {
      if (!open.has(k)) continue;
      open.delete(k);
    } else if (e.type === 'leave') {
      open.delete(k);
    }
    out.push(e);
  }
  return out;
}

describe('PalmRejector properties', () => {
  it('forwards no touch contact event while the pen is down, and every forwarded contact is well formed', () => {
    fc.assert(
      fc.property(eventStream, (stream) => {
        const palm = new PalmRejector();
        const penDown = new Set<number>();
        const open = new Set<number>();
        for (const e of wellFormed(stream)) {
          // Track the pen as the stream defines it.
          if (e.pointerType === 'pen') {
            if (e.type === 'down') penDown.add(e.pointerId);
            if (e.type === 'up' || e.type === 'cancel' || e.type === 'leave')
              penDown.delete(e.pointerId);
          }
          for (const out of palm.process(e)) {
            if (out.pointerType !== 'touch') continue;
            // Synthetic cancels end contacts the pen displaced; they are the only touch events
            // allowed while the pen is down, and only for a contact that was open.
            if (penDown.size > 0) {
              expect(out.type).toBe('cancel');
              expect(open.has(out.pointerId)).toBe(true);
            }
            if (out.type === 'down') {
              expect(open.has(out.pointerId)).toBe(false);
              open.add(out.pointerId);
            } else if (out.type === 'move') {
              expect(open.has(out.pointerId)).toBe(true);
            } else {
              expect(open.has(out.pointerId)).toBe(true);
              open.delete(out.pointerId);
            }
          }
        }
      }),
      { numRuns: 400 },
    );
  });

  it('forwards every mouse and pen event unchanged', () => {
    fc.assert(
      fc.property(eventStream, (events) => {
        const palm = new PalmRejector();
        for (const e of events) {
          const out = palm.process(e);
          if (e.pointerType !== 'touch') expect(out.at(-1)).toBe(e);
        }
      }),
      { numRuns: 200 },
    );
  });
});
