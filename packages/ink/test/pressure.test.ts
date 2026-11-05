import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  NEUTRAL_PRESSURE,
  PEN_WIDTH_PRESETS,
  PressureModel,
  SMOOTHING_LEVELS,
  VELOCITY_PRESSURE_FAST,
  VELOCITY_PRESSURE_SLOW,
  isMouseThinning,
  isPenWidthPreset,
  isSmoothingLevel,
  penWidth,
  smoothingParams,
  velocityPressure,
} from '../src/index';

describe('velocityPressure', () => {
  it('is the slow end at rest and falls toward the fast end', () => {
    expect(velocityPressure(0)).toBeCloseTo(VELOCITY_PRESSURE_SLOW, 12);
    expect(velocityPressure(1e9)).toBeCloseTo(VELOCITY_PRESSURE_FAST, 6);
  });

  it('is monotonically non-increasing and stays within the two ends', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 50, noNaN: true }),
        fc.double({ min: 0, max: 50, noNaN: true }),
        (a, b) => {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          expect(velocityPressure(hi)).toBeLessThanOrEqual(velocityPressure(lo));
          expect(velocityPressure(lo)).toBeLessThanOrEqual(VELOCITY_PRESSURE_SLOW);
          expect(velocityPressure(hi)).toBeGreaterThanOrEqual(VELOCITY_PRESSURE_FAST);
        },
      ),
    );
  });

  it('treats a speed that is not a positive number as rest', () => {
    expect(velocityPressure(Number.NaN)).toBe(velocityPressure(0));
    expect(velocityPressure(-4)).toBe(velocityPressure(0));
    expect(velocityPressure(Infinity)).toBe(velocityPressure(0));
  });
});

describe('PressureModel', () => {
  const at = (x: number, y: number, time: number, pressure = 0.5) => ({ x, y, time, pressure });

  it('constant always stores the neutral pressure and the record says pressure is off', () => {
    const model = new PressureModel('constant');
    expect(model.enabled).toBe(false);
    expect(model.next(at(0, 0, 0, 0.9))).toBe(NEUTRAL_PRESSURE);
    expect(model.next(at(100, 0, 1, 0.1))).toBe(NEUTRAL_PRESSURE);
  });

  it('device passes the pen pressure through, clamped', () => {
    const model = new PressureModel('device');
    expect(model.enabled).toBe(true);
    expect(model.next(at(0, 0, 0, 0.37))).toBe(0.37);
    expect(model.next(at(0, 0, 0, 7))).toBe(1);
    expect(model.next(at(0, 0, 0, -3))).toBe(0);
    expect(model.next(at(0, 0, 0, Number.NaN))).toBe(NEUTRAL_PRESSURE);
  });

  it('velocity starts neutral, then gets thinner the faster the pointer goes', () => {
    const slow = new PressureModel('velocity');
    const fast = new PressureModel('velocity');
    expect(slow.enabled).toBe(true);
    expect(slow.next(at(0, 0, 0))).toBe(NEUTRAL_PRESSURE);
    expect(fast.next(at(0, 0, 0))).toBe(NEUTRAL_PRESSURE);
    let slowLast = 0;
    let fastLast = 0;
    for (let i = 1; i <= 40; i += 1) {
      slowLast = slow.next(at(i * 0.1, 0, i * 8)); // 0.0125 px/ms
      fastLast = fast.next(at(i * 24, 0, i * 8)); // 3 px/ms
    }
    expect(slowLast).toBeGreaterThan(0.85);
    expect(fastLast).toBeLessThan(0.3);
    expect(slowLast).toBeGreaterThan(fastLast);
  });

  it('velocity settles on the pressure of a steady speed, whatever the sample rate', () => {
    const settle = (dt: number): number => {
      const model = new PressureModel('velocity');
      let p = 0;
      for (let i = 0; i < 4000 / dt; i += 1) p = model.next(at(i * dt * 0.8, 0, i * dt));
      return p;
    };
    const expected = velocityPressure(0.8);
    expect(settle(1)).toBeCloseTo(expected, 2);
    expect(settle(8)).toBeCloseTo(expected, 2);
    expect(settle(16)).toBeCloseTo(expected, 2);
  });

  it('a sample with the same or an earlier time does not divide by zero or jump', () => {
    const model = new PressureModel('velocity');
    model.next(at(0, 0, 100));
    const a = model.next(at(10, 0, 110));
    const same = model.next(at(500, 0, 110));
    const back = model.next(at(900, 0, 50));
    expect(same).toBe(a);
    expect(back).toBe(a);
    expect(Number.isFinite(model.next(at(901, 0, 120)))).toBe(true);
  });

  it('property: velocity pressure is always within the two ends, whatever the input', () => {
    const sample = fc.record({
      x: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
      y: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
      time: fc.double({ min: -10, max: 1e5, noNaN: true }),
    });
    fc.assert(
      fc.property(fc.array(sample, { maxLength: 60 }), (samples) => {
        const model = new PressureModel('velocity');
        for (const s of samples) {
          const p = model.next({ ...s, pressure: 0.5 });
          expect(p).toBeGreaterThanOrEqual(VELOCITY_PRESSURE_FAST - 1e-12);
          expect(p).toBeLessThanOrEqual(Math.max(VELOCITY_PRESSURE_SLOW, NEUTRAL_PRESSURE));
        }
      }),
    );
  });
});

describe('settings vocabularies', () => {
  it('width presets are increasing positive sizes', () => {
    const widths = PEN_WIDTH_PRESETS.map(penWidth);
    expect(widths.every((w) => w > 0)).toBe(true);
    expect([...widths].sort((a, b) => a - b)).toEqual(widths);
    expect(new Set(widths).size).toBe(widths.length);
  });

  it('smoothing increases with the level', () => {
    const params = SMOOTHING_LEVELS.map(smoothingParams);
    expect(params[0]).toEqual({ streamline: 0, smoothing: 0 });
    for (let i = 1; i < params.length; i += 1) {
      expect((params[i] as { streamline: number }).streamline).toBeGreaterThan(
        (params[i - 1] as { streamline: number }).streamline,
      );
    }
  });

  it('type guards accept their values only', () => {
    expect(isPenWidthPreset('bold')).toBe(true);
    expect(isPenWidthPreset('huge')).toBe(false);
    expect(isPenWidthPreset('__proto__')).toBe(false);
    expect(isSmoothingLevel('high')).toBe(true);
    expect(isSmoothingLevel('toString')).toBe(false);
    expect(isMouseThinning('velocity')).toBe(true);
    expect(isMouseThinning(3)).toBe(false);
  });
});
