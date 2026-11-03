import { PathBuilder, type GlyphRun, type ImageRef, type PathData } from '@dvizh/draw';
import { describe, expect, it } from 'vitest';
import { Canvas2DBackend } from '../src/index';
import { createRecordingContext, type Call } from './fakes';

/** A Path2D stand-in that records its construction. */
class FakePath {
  readonly ops: string[] = [];
  constructor(readonly d?: string) {}
  moveTo(x: number, y: number): void {
    this.ops.push(`M${x},${y}`);
  }
  lineTo(x: number, y: number): void {
    this.ops.push(`L${x},${y}`);
  }
  quadraticCurveTo(a: number, b: number, c: number, d: number): void {
    this.ops.push(`Q${a},${b},${c},${d}`);
  }
  bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.ops.push(`C${a},${b},${c},${d},${e},${f}`);
  }
  closePath(): void {
    this.ops.push('Z');
  }
}

function setup() {
  const rec = createRecordingContext();
  const paths: FakePath[] = [];
  const backend = new Canvas2DBackend(rec.ctx, {
    createPath2D: (d?: string) => {
      const p = new FakePath(d);
      paths.push(p);
      return p as unknown as Path2D;
    },
  });
  return { rec, backend, paths };
}

function last(calls: Call[], name: string): Call | undefined {
  return [...calls].reverse().find((c) => c.name === name);
}

const square: PathData = new PathBuilder().rect(0, 0, 10, 10).build();

describe('Canvas2DBackend paths', () => {
  it('fills with the resolved color and combined alpha', () => {
    const { rec, backend, paths } = setup();
    backend.setAlpha(0.5);
    backend.fillPath(square, { color: '#112233FF', opacity: 0.5 });
    expect(rec.props['fillStyle']).toBe('#112233FF');
    expect(rec.props['globalAlpha']).toBe(0.25);
    expect(last(rec.calls, 'fill')?.args[0]).toBe(paths[0]);
    expect(paths[0]?.ops).toEqual(['M0,0', 'L10,0', 'L10,10', 'L0,10', 'Z']);
  });

  it('translates every command kind', () => {
    const { backend, paths } = setup();
    const p = new PathBuilder()
      .moveTo(1, 2)
      .quadTo(3, 4, 5, 6)
      .cubicTo(7, 8, 9, 10, 11, 12)
      .close()
      .build();
    backend.fillPath(p, { color: '#000000FF', opacity: 1 });
    expect(paths[0]?.ops).toEqual(['M1,2', 'Q3,4,5,6', 'C7,8,9,10,11,12', 'Z']);
  });

  it('caches the native path on the PathData so it is built once', () => {
    const { backend, paths } = setup();
    const p = new PathBuilder().rect(0, 0, 1, 1).build();
    backend.fillPath(p, { color: '#000000FF', opacity: 1 });
    backend.strokePath(p, { color: '#000000FF', width: 1, dash: 'solid', opacity: 1 });
    backend.fillPath(p, { color: '#000000FF', opacity: 1 });
    expect(paths).toHaveLength(1);
    expect(p._native).toBe(paths[0]);
  });

  it('rejects malformed path data instead of drawing garbage', () => {
    const { backend } = setup();
    const bad: PathData = { cmds: Uint8Array.from([0, 1]), coords: new Float32Array(3) };
    expect(() => backend.fillPath(bad, { color: '#000000FF', opacity: 1 })).toThrow(RangeError);
    const unknown: PathData = { cmds: Uint8Array.from([42]), coords: new Float32Array(0) };
    expect(() => backend.fillPath(unknown, { color: '#000000FF', opacity: 1 })).toThrow(RangeError);
  });

  it('strokes with width, caps, joins and the shared dash array', () => {
    const { rec, backend } = setup();
    backend.strokePath(square, { color: '#FF0000FF', width: 3, dash: 'dashed', opacity: 1 });
    expect(rec.props['strokeStyle']).toBe('#FF0000FF');
    expect(rec.props['lineWidth']).toBe(3);
    expect(rec.props['lineCap']).toBe('round');
    expect(rec.props['lineJoin']).toBe('round');
    expect(last(rec.calls, 'setLineDash')?.args[0]).toEqual([18, 12]);
    backend.strokePath(square, {
      color: '#FF0000FF',
      width: 3,
      dash: 'solid',
      opacity: 1,
      cap: 'butt',
      join: 'miter',
    });
    expect(rec.props['lineCap']).toBe('butt');
    expect(rec.props['lineJoin']).toBe('miter');
    expect(last(rec.calls, 'setLineDash')?.args[0]).toEqual([]);
  });

  it('skips strokes that cannot be seen', () => {
    const { rec, backend } = setup();
    for (const width of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      backend.strokePath(square, { color: '#000000FF', width, dash: 'solid', opacity: 1 });
    }
    expect(rec.names()).not.toContain('stroke');
  });
});

describe('Canvas2DBackend state', () => {
  it('scopes alpha with save and restore', () => {
    const { rec, backend } = setup();
    backend.setAlpha(0.5);
    backend.save();
    backend.setAlpha(0.2);
    backend.fillPath(square, { color: '#000000FF', opacity: 1 });
    expect(rec.props['globalAlpha']).toBe(0.2);
    backend.restore();
    backend.fillPath(square, { color: '#000000FF', opacity: 1 });
    expect(rec.props['globalAlpha']).toBe(0.5);
  });

  it('clamps alpha and rejects NaN', () => {
    const { rec, backend } = setup();
    backend.setAlpha(7);
    backend.fillPath(square, { color: '#000000FF', opacity: 1 });
    expect(rec.props['globalAlpha']).toBe(1);
    backend.setAlpha(-3);
    backend.fillPath(square, { color: '#000000FF', opacity: 1 });
    expect(rec.props['globalAlpha']).toBe(0);
    expect(() => backend.setAlpha(Number.NaN)).toThrow(RangeError);
  });

  it('throws on an unbalanced restore and tracks depth', () => {
    const { backend } = setup();
    expect(() => backend.restore()).toThrow(RangeError);
    backend.save();
    backend.save();
    expect(backend.depth).toBe(2);
    backend.restore();
    expect(backend.depth).toBe(1);
  });

  it('reset unwinds every unmatched save on the underlying context', () => {
    const { rec, backend } = setup();
    backend.save();
    backend.save();
    backend.setAlpha(0.1);
    backend.reset();
    expect(backend.depth).toBe(0);
    expect(rec.names().filter((n) => n === 'restore')).toHaveLength(2);
    backend.fillPath(square, { color: '#000000FF', opacity: 1 });
    expect(rec.props['globalAlpha']).toBe(1);
  });

  it('maps transform, clip and blend to the context', () => {
    const { rec, backend } = setup();
    backend.transform([2, 0, 0, 3, 4, 5]);
    expect(last(rec.calls, 'transform')?.args).toEqual([2, 0, 0, 3, 4, 5]);
    backend.clipRect({ x: 1, y: 2, w: 3, h: 4 });
    expect(rec.names().slice(-3)).toEqual(['beginPath', 'rect', 'clip']);
    expect(last(rec.calls, 'rect')?.args).toEqual([1, 2, 3, 4]);
    backend.setBlend('multiply');
    expect(rec.props['globalCompositeOperation']).toBe('multiply');
    backend.setBlend('normal');
    expect(rec.props['globalCompositeOperation']).toBe('source-over');
  });
});

describe('Canvas2DBackend text, glyphs and images', () => {
  it('sets the font, color, alignment and fits to maxWidth', () => {
    const { rec, backend } = setup();
    backend.text(
      {
        text: 'abc',
        font: { family: 'serif', size: 16, weight: 700, style: 'italic' },
        color: '#00FF00FF',
        align: 'center',
        baseline: 'middle',
        maxWidth: 50,
      },
      10,
      20,
    );
    expect(rec.props['font']).toBe('italic 700 16px serif');
    expect(rec.props['fillStyle']).toBe('#00FF00FF');
    expect(rec.props['textAlign']).toBe('center');
    expect(rec.props['textBaseline']).toBe('middle');
    expect(last(rec.calls, 'fillText')?.args).toEqual(['abc', 10, 20, 50]);
  });

  it('skips empty text and unusable sizes', () => {
    const { rec, backend } = setup();
    backend.text({ text: '', font: { family: 'serif', size: 12 }, color: '#000000FF' }, 0, 0);
    backend.text({ text: 'x', font: { family: 'serif', size: 0 }, color: '#000000FF' }, 0, 0);
    backend.text(
      { text: 'x', font: { family: 'serif', size: Number.NaN }, color: '#000000FF' },
      0,
      0,
    );
    expect(rec.names()).not.toContain('fillText');
  });

  const makeRun = (): GlyphRun => ({
    paths: [{ d: 'M0 0L1 1', transform: [1, 0, 0, 1, 3, 4], kind: 'fill' }],
    rects: [{ x: 0, y: 5, w: 10, h: 1 }],
    fallbackText: [{ text: '?', x: 2, y: 8, size: 9 }],
    width: 10,
    height: 10,
    baseline: 8,
  });

  it('paints glyph paths, rules and fallback text at a position and scale', () => {
    const { rec, backend, paths } = setup();
    backend.glyphs(makeRun(), '#0000FFFF', 100, 50, 2);
    expect(paths.map((p) => p.d)).toEqual(['M0 0L1 1']);
    const transforms = rec.calls.filter((c) => c.name === 'transform').map((c) => c.args);
    expect(transforms).toEqual([
      [2, 0, 0, 2, 100, 50],
      [1, 0, 0, 1, 3, 4],
    ]);
    expect(rec.props['fillStyle']).toBe('#0000FFFF');
    expect(last(rec.calls, 'fillRect')?.args).toEqual([0, 5, 10, 1]);
    expect(last(rec.calls, 'fillText')?.args).toEqual(['?', 2, 8]);
    // Balanced on the underlying context.
    expect(rec.names().filter((n) => n === 'save')).toHaveLength(
      rec.names().filter((n) => n === 'restore').length,
    );
    expect(backend.depth).toBe(0);
  });

  it('parses glyph paths once per run', () => {
    const { backend, paths } = setup();
    const r = makeRun();
    backend.glyphs(r, '#000000FF', 0, 0, 1);
    backend.glyphs(r, '#000000FF', 5, 5, 1);
    expect(paths).toHaveLength(1);
  });

  it('draws nothing for a non-positive or non-finite scale', () => {
    const { rec, backend } = setup();
    for (const scale of [0, -1, Number.NaN]) backend.glyphs(makeRun(), '#000000FF', 0, 0, scale);
    expect(rec.calls).toHaveLength(0);
  });

  it('draws an image through its native source, with or without a crop', () => {
    const { rec, backend } = setup();
    const native = { tag: 'bitmap' };
    const img: ImageRef = { key: 'k', width: 100, height: 50, _native: native };
    backend.image(img, { x: 1, y: 2, w: 30, h: 15 });
    expect(last(rec.calls, 'drawImage')?.args).toEqual([native, 1, 2, 30, 15]);
    backend.image(img, { x: 1, y: 2, w: 30, h: 15 }, { x: 10, y: 20, w: 40, h: 20 });
    expect(last(rec.calls, 'drawImage')?.args).toEqual([native, 10, 20, 40, 20, 1, 2, 30, 15]);
  });

  it('draws nothing for an image that has not loaded', () => {
    const { rec, backend } = setup();
    backend.image({ key: 'k', width: 1, height: 1 }, { x: 0, y: 0, w: 1, h: 1 });
    expect(rec.names()).not.toContain('drawImage');
  });
});
