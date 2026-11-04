import { describe, expect, it } from 'vitest';
import {
  EventNormalizer,
  WHEEL_LINE_PX,
  WHEEL_PAGE_PX,
  type NormalizerOptions,
} from '../src/index';
import { key, raw, wheel } from './synthetic';

function normalizer(over: Partial<NormalizerOptions> = {}): EventNormalizer {
  return new EventNormalizer({
    origin: () => ({ x: 100, y: 50 }),
    toWorld: (p) => ({ x: p.x * 2, y: p.y * 2 }),
    ...over,
  });
}

describe('EventNormalizer: coordinates', () => {
  it('makes screen coordinates host-relative and asks the camera for world coordinates', () => {
    const e = normalizer().pointer(raw('down', { x: 130, y: 80, t: 5 }));
    expect(e.screen).toEqual({ x: 30, y: 30 });
    expect(e.world).toEqual({ x: 60, y: 60 });
    expect(e.time).toBe(5);
    expect(e.samples).toHaveLength(1);
    expect(e.samples[0]?.screen).toEqual({ x: 30, y: 30 });
  });

  it('replaces non-finite coordinates instead of leaking NaN into the camera', () => {
    const e = normalizer({ origin: () => ({ x: 0, y: 0 }) }).pointer(
      raw('move', { x: Number.NaN, y: Number.POSITIVE_INFINITY }),
    );
    expect(e.screen).toEqual({ x: 0, y: 0 });
  });

  it('treats an unknown pointer type as a mouse', () => {
    expect(normalizer().pointer(raw('down', { kind: 'laser-pointer' })).pointerType).toBe('mouse');
  });

  it('clamps pressure and tilt and reports pressure only for a pen', () => {
    const n = normalizer();
    const pen = n.pointer(raw('move', { kind: 'pen', pressure: 3, tiltX: 200, tiltY: -200 }));
    expect(pen.pressure).toBe(1);
    expect(pen.tiltX).toBe(90);
    expect(pen.tiltY).toBe(-90);
    expect(pen.hasPressure).toBe(true);
    expect(n.pointer(raw('move', { kind: 'mouse', pressure: 0.5 })).hasPressure).toBe(false);
    expect(n.pointer(raw('move', { kind: 'touch', pressure: 0.5 })).hasPressure).toBe(false);
    expect(n.pointer(raw('move', { kind: 'pen', pressure: Number.NaN })).pressure).toBe(0);
  });
});

describe('EventNormalizer: coalesced samples', () => {
  it('delivers every coalesced sample in order, ending with the event itself', () => {
    const e = normalizer({ origin: () => ({ x: 0, y: 0 }) }).pointer(
      raw('move', {
        x: 14,
        y: 14,
        t: 40,
        coalesced: [
          [11, 11, 10],
          [12, 12, 20],
          [13, 13, 30],
          [14, 14, 40],
        ],
      }),
    );
    expect(e.samples.map((s) => [s.screen.x, s.time])).toEqual([
      [11, 10],
      [12, 20],
      [13, 30],
      [14, 40],
    ]);
  });

  it('appends the event itself when the coalesced list stops short of it', () => {
    const e = normalizer({ origin: () => ({ x: 0, y: 0 }) }).pointer(
      raw('move', {
        x: 20,
        y: 20,
        t: 50,
        coalesced: [
          [11, 11, 10],
          [12, 12, 20],
        ],
      }),
    );
    expect(e.samples.map((s) => s.screen.x)).toEqual([11, 12, 20]);
  });

  it('falls back to the single event when the browser has no coalesced events, or returns none', () => {
    const n = normalizer({ origin: () => ({ x: 0, y: 0 }) });
    const none = n.pointer(raw('move', { x: 5, y: 5, coalesced: [], t: 3 }));
    expect(none.samples).toHaveLength(1);
    const unsupported = n.pointer(
      raw('move', { x: 5, y: 5, coalesced: [[1, 1, 1]], coalescedSupported: false }),
    );
    expect(unsupported.samples).toHaveLength(1);
    expect(unsupported.samples[0]?.screen.x).toBe(5);
  });

  it('uses coalesced events only on moves', () => {
    const e = normalizer({ origin: () => ({ x: 0, y: 0 }) }).pointer(
      raw('up', {
        x: 9,
        y: 9,
        coalesced: [
          [1, 1, 1],
          [9, 9, 2],
        ],
      }),
    );
    expect(e.samples).toHaveLength(1);
  });
});

describe('EventNormalizer: predicted samples (feature-detected)', () => {
  it('maps predicted events when the browser offers them', () => {
    const e = normalizer({ origin: () => ({ x: 0, y: 0 }) }).pointer(
      raw('move', {
        kind: 'pen',
        x: 10,
        y: 10,
        predicted: [
          [11, 11, 16],
          [12, 12, 32],
        ],
      }),
    );
    expect(e.predicted.map((s) => s.screen.x)).toEqual([11, 12]);
    // The real samples are untouched by prediction.
    expect(e.samples.map((s) => s.screen.x)).toEqual([10]);
  });

  it('gives an empty list when the method is missing, throws, or prediction is switched off', () => {
    const origin = () => ({ x: 0, y: 0 });
    expect(
      normalizer({ origin }).pointer(
        raw('move', { predicted: [[1, 1, 1]], predictedSupported: false }),
      ).predicted,
    ).toEqual([]);
    expect(normalizer({ origin }).pointer(raw('move', { predicted: 'throws' })).predicted).toEqual(
      [],
    );
    expect(
      normalizer({ origin, predicted: false }).pointer(raw('move', { predicted: [[1, 1, 1]] }))
        .predicted,
    ).toEqual([]);
  });

  it('offers predictions only on move events', () => {
    const origin = () => ({ x: 0, y: 0 });
    const n = normalizer({ origin });
    expect(n.pointer(raw('down', { predicted: [[1, 1, 1]] })).predicted).toEqual([]);
    expect(n.pointer(raw('up', { predicted: [[1, 1, 1]] })).predicted).toEqual([]);
  });
});

describe('EventNormalizer: the eraser latch', () => {
  it('a pen press with the barrel button is an eraser stroke from start to finish', () => {
    const n = normalizer();
    const down = n.pointer(raw('down', { kind: 'pen', button: 2, buttons: 3, t: 0 }));
    expect(down.eraser).toBe(true);
    // The user lets go of the barrel button mid-stroke: the stroke stays an eraser stroke.
    expect(n.pointer(raw('move', { kind: 'pen', buttons: 1, t: 16 })).eraser).toBe(true);
    expect(n.pointer(raw('up', { kind: 'pen', buttons: 0, t: 32 })).eraser).toBe(true);
    // The next stroke is ordinary again.
    expect(n.pointer(raw('down', { kind: 'pen', button: 0, buttons: 1, t: 2000 })).eraser).toBe(
      false,
    );
  });

  it('a stroke that starts without the button is not switched by pressing it later', () => {
    const n = normalizer();
    expect(n.pointer(raw('down', { kind: 'pen', buttons: 1 })).eraser).toBe(false);
    expect(n.pointer(raw('move', { kind: 'pen', buttons: 3 })).eraser).toBe(false);
  });

  it('recognises the eraser end (button 5, buttons bit 32)', () => {
    const n = normalizer();
    expect(n.pointer(raw('down', { kind: 'pen', button: 5, buttons: 32 })).eraser).toBe(true);
    n.pointer(raw('up', { kind: 'pen', button: 5, buttons: 0 }));
    expect(n.pointer(raw('down', { kind: 'pen', button: 0, buttons: 33, id: 2 })).eraser).toBe(
      true,
    );
  });

  it('never flags a mouse or finger', () => {
    const n = normalizer();
    expect(n.pointer(raw('down', { kind: 'mouse', button: 2, buttons: 2 })).eraser).toBe(false);
    expect(n.pointer(raw('down', { kind: 'touch', button: 0, buttons: 1, id: 7 })).eraser).toBe(
      false,
    );
  });

  it('latches per pointer', () => {
    const n = normalizer();
    n.pointer(raw('down', { kind: 'pen', id: 1, button: 2, buttons: 3 }));
    expect(n.pointer(raw('down', { kind: 'touch', id: 2 })).eraser).toBe(false);
    expect(n.pointer(raw('move', { kind: 'pen', id: 1, buttons: 1 })).eraser).toBe(true);
  });
});

describe('EventNormalizer: clicks', () => {
  it('counts a second press close in time and space as a double click', () => {
    const n = normalizer();
    expect(n.pointer(raw('down', { x: 200, y: 100, t: 0 })).clickCount).toBe(1);
    n.pointer(raw('up', { x: 200, y: 100, t: 40 }));
    const second = n.pointer(raw('down', { x: 202, y: 101, t: 200 }));
    expect(second.clickCount).toBe(2);
    expect(n.pointer(raw('up', { x: 202, y: 101, t: 240 })).clickCount).toBe(2);
    expect(n.pointer(raw('down', { x: 202, y: 101, t: 400 })).clickCount).toBe(3);
  });

  it('starts over when the second press is late, far away, or a different pointer type or button', () => {
    const n = normalizer();
    n.pointer(raw('down', { x: 200, y: 100, t: 0 }));
    n.pointer(raw('up', { t: 10 }));
    expect(n.pointer(raw('down', { x: 200, y: 100, t: 900 })).clickCount).toBe(1);
    n.pointer(raw('up', { t: 910 }));
    expect(n.pointer(raw('down', { x: 260, y: 100, t: 1000 })).clickCount).toBe(1);
    n.pointer(raw('up', { t: 1010 }));
    expect(n.pointer(raw('down', { x: 260, y: 100, kind: 'pen', t: 1100 })).clickCount).toBe(1);
    n.pointer(raw('up', { kind: 'pen', t: 1110 }));
    expect(
      n.pointer(raw('down', { x: 260, y: 100, kind: 'pen', button: 2, t: 1200 })).clickCount,
    ).toBe(1);
  });

  it('tracks how far a press travelled, counting coalesced samples', () => {
    const n = normalizer({ origin: () => ({ x: 0, y: 0 }) });
    n.pointer(raw('down', { x: 10, y: 10 }));
    const move = n.pointer(
      raw('move', {
        x: 10,
        y: 10,
        coalesced: [
          [10, 10, 1],
          [10, 40, 2],
          [10, 10, 3],
        ],
      }),
    );
    expect(move.travel).toBe(30);
    expect(n.pointer(raw('up', { x: 10, y: 10 })).travel).toBe(30);
    expect(n.pointer(raw('move', { x: 99, y: 99, buttons: 0 })).travel).toBe(0);
  });
});

describe('EventNormalizer: wheel and keys', () => {
  it('converts line and page deltas to pixels', () => {
    const n = normalizer({ pageHeight: () => 600 });
    expect(n.wheel(wheel({ deltaY: 3, deltaMode: 1 })).dy).toBe(3 * WHEEL_LINE_PX);
    expect(n.wheel(wheel({ deltaY: 1, deltaMode: 2 })).dy).toBe(600);
    expect(normalizer().wheel(wheel({ deltaY: 1, deltaMode: 2 })).dy).toBe(WHEEL_PAGE_PX);
    expect(n.wheel(wheel({ deltaX: 7, deltaY: -9, deltaMode: 0 }))).toMatchObject({
      dx: 7,
      dy: -9,
    });
  });

  it('makes wheel positions host-relative and carries modifiers', () => {
    const e = normalizer().wheel(
      wheel({ clientX: 150, clientY: 70, ctrlKey: true, shiftKey: true }),
    );
    expect(e.screen).toEqual({ x: 50, y: 20 });
    expect(e.world).toEqual({ x: 100, y: 40 });
    expect(e.modifiers).toEqual({ shift: true, ctrl: true, alt: false, meta: false });
  });

  it('passes keys through with their modifiers', () => {
    const e = normalizer().key(key('down', 'z', { ctrlKey: true, repeat: true }));
    expect(e).toMatchObject({ type: 'down', key: 'z', repeat: true });
    expect(e.modifiers.ctrl).toBe(true);
  });

  it('forgets presses on reset', () => {
    const n = normalizer();
    n.pointer(raw('down', { kind: 'pen', button: 2, buttons: 3 }));
    n.reset();
    expect(n.pointer(raw('move', { kind: 'pen', buttons: 1 })).eraser).toBe(false);
  });
});
