import {
  PATH_CMD,
  type DrawContext,
  type PathData,
  type ResolvedFill,
  type ResolvedStroke,
} from '@dvizh/draw';
import { THEMES, type PageBackground } from '@dvizh/schema';
import { describe, expect, it } from 'vitest';
import {
  Camera,
  RenderCore,
  drawBackground,
  planBackground,
  resolvePageTheme,
  type PatternName,
} from '../src/index';
import { ManualHost, createFakeEnvironment, createInertPath2D, type FakeElement } from './fakes';

type Call =
  | { op: 'save' | 'restore' }
  | { op: 'fill'; path: PathData; fill: ResolvedFill }
  | { op: 'stroke'; path: PathData; stroke: ResolvedStroke };

/** A `DrawContext` that records what it was asked to draw. */
class RecordingDc implements DrawContext {
  readonly calls: Call[] = [];
  save(): void {
    this.calls.push({ op: 'save' });
  }
  restore(): void {
    this.calls.push({ op: 'restore' });
  }
  transform(): void {
    throw new Error('the background draws in CSS pixels and needs no transform');
  }
  clipRect(): void {
    throw new Error('the background needs no clip');
  }
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.calls.push({ op: 'fill', path, fill });
  }
  strokePath(path: PathData, stroke: ResolvedStroke): void {
    this.calls.push({ op: 'stroke', path, stroke });
  }
  text(): void {
    throw new Error('the background has no text');
  }
  glyphs(): void {
    throw new Error('the background has no glyphs');
  }
  image(): void {
    throw new Error('the background has no images');
  }
  setBlend(): void {
    throw new Error('the background uses normal blending');
  }
  setAlpha(): void {
    throw new Error('the background sets opacity per stroke');
  }
  get strokes(): Extract<Call, { op: 'stroke' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'stroke' }> => c.op === 'stroke');
  }
  get fills(): Extract<Call, { op: 'fill' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'fill' }> => c.op === 'fill');
  }
}

function background(over: Partial<PageBackground> = {}): PageBackground {
  return {
    pattern: 'grid',
    spacing: 100,
    subdivisions: 1,
    theme: 'light',
    colorOverride: null,
    patternColorOverride: null,
    ...over,
  };
}

const VIEW = { cssWidth: 800, cssHeight: 600, pixelRatio: 1 };
const CAMERA = { x: 0, y: 0, zoom: 1 };

function paint(over: Partial<PageBackground> = {}, camera = CAMERA) {
  const dc = new RecordingDc();
  const plan = drawBackground(dc, { background: background(over), camera, ...VIEW });
  return { dc, plan };
}

/** Number of `moveTo` commands, which is one per line and per arc. */
function subpaths(p: PathData): number {
  return p.cmds.filter((c) => c === PATH_CMD.moveTo).length;
}

describe('drawBackground', () => {
  it('fills the paper first, in the theme paper color, over the whole viewport', () => {
    for (const theme of ['light', 'dark', 'chalkboard'] as const) {
      const { dc } = paint({ theme, pattern: 'blank' });
      expect(dc.calls.map((c) => c.op)).toEqual(['save', 'fill', 'restore']);
      const fill = dc.fills[0]!;
      expect(fill.fill).toEqual({ color: THEMES[theme].background.paper, opacity: 1 });
      expect(Array.from(fill.path.coords)).toEqual([0, 0, 800, 0, 800, 600, 0, 600]);
    }
  });

  it('strokes lines in the pattern color, as one path per strength, strongest first', () => {
    const { dc, plan } = paint({ pattern: 'graph', subdivisions: 5 });
    expect(dc.calls[0]).toEqual({ op: 'save' });
    expect(dc.calls[1]?.op).toBe('fill'); // paper
    expect(dc.calls.at(-1)).toEqual({ op: 'restore' });
    expect(dc.strokes).toHaveLength(2);
    expect(dc.strokes.map((c) => c.stroke.opacity)).toEqual([1, 0.5]);
    for (const { stroke } of dc.strokes) {
      expect(stroke.color).toBe(THEMES.light.background.pattern);
      expect(stroke.width).toBe(plan.lineWidth);
      expect(stroke.dash).toBe('solid');
      expect(stroke.cap).toBe('butt');
    }
    const lines = dc.strokes.reduce((sum, c) => sum + subpaths(c.path), 0);
    expect(lines).toBe(plan.lineCount);
    expect(dc.fills).toHaveLength(1);
  });

  it('keeps save and restore balanced and draws nothing but paths', () => {
    const patterns: PatternName[] = [
      'blank',
      'grid',
      'graph',
      'dots',
      'isometric',
      'isoDots',
      'lined',
      'polar',
      'hex',
    ];
    for (const pattern of patterns) {
      for (const zoom of [0.02, 0.3, 1, 8]) {
        const { dc } = paint({ pattern, subdivisions: 4 }, { x: 5, y: 5, zoom });
        const depth = dc.calls.reduce(
          (d, c) => d + (c.op === 'save' ? 1 : c.op === 'restore' ? -1 : 0),
          0,
        );
        expect(depth, `${pattern} ${zoom}`).toBe(0);
      }
    }
  });

  it('fills dots as small circles in the pattern color', () => {
    const { dc, plan } = paint({ pattern: 'dots' });
    expect(dc.strokes).toHaveLength(0);
    expect(dc.fills).toHaveLength(2); // paper, dots
    const dots = dc.fills[1]!;
    expect(dots.fill).toEqual({ color: THEMES.light.background.pattern, opacity: 1 });
    expect(subpaths(dots.path)).toBe(plan.dotCount);
    // A circle of radius 1: every coordinate stays within 1 + the control points of its center.
    const first = Array.from(dots.path.coords.slice(0, 2));
    expect(first[0]).toBeCloseTo(1, 5); // x = 0 + r, y = 0: the first dot is at the origin
    expect(first[1]).toBeCloseTo(0, 5);
  });

  it('draws a crowded dot field as equal-area squares, which are far cheaper to build', () => {
    const dc = new RecordingDc();
    const plan = drawBackground(dc, {
      background: background({ pattern: 'dots', spacing: 10 }),
      camera: CAMERA,
      ...VIEW,
    });
    expect(plan.dotCount).toBeGreaterThan(1500);
    const dots = dc.fills[1]!;
    // One moveTo and three lineTo per dot, and the square has the area of the circle.
    expect(dots.path.cmds).toHaveLength(plan.dotCount * 4);
    const c = dots.path.coords;
    const side = c[2]! - c[0]!;
    expect(side * side).toBeCloseTo(Math.PI * plan.dotRadius ** 2, 5);
    expect(c[5]! - c[3]!).toBeCloseTo(side, 6);
  });

  it('never emits close commands in the many-subpath paths (Path2D.closePath is quadratic)', () => {
    for (const pattern of ['dots', 'isoDots', 'grid', 'hex', 'polar'] as const) {
      const { dc } = paint({ pattern, spacing: 20 }, { x: -400, y: -300, zoom: 1 });
      const marks = [...dc.fills.slice(1), ...dc.strokes]; // the first fill is the paper
      expect(marks.length, pattern).toBeGreaterThan(0);
      for (const call of marks) {
        expect(call.path.cmds.includes(PATH_CMD.close), pattern).toBe(false);
      }
    }
  });

  it('draws polar circles as arcs of cubic segments no longer than 30 degrees', () => {
    const { dc, plan } = paint({ pattern: 'polar', spacing: 100 }, { x: -400, y: -300, zoom: 1 });
    const circle = dc.strokes.find((c) => c.path.cmds.includes(PATH_CMD.cubicTo))!;
    const cubics = circle.path.cmds.filter((c) => c === PATH_CMD.cubicTo).length;
    // Five full circles at 12 cubic segments each (360 / 30), plus spokes as plain lines.
    expect(plan.lineCount).toBeGreaterThanOrEqual(5);
    expect(cubics).toBe(5 * 12);
  });

  it('keeps large circles accurate to a fraction of a pixel', () => {
    // A circle of radius 3000 px around the middle of a 5000 x 4000 viewport. The cubic pieces are
    // 30 degrees at most, so the curve between their end points is within 0.05 px of the circle
    // (a single 90 degree piece would be 0.8 px off).
    const dc = new RecordingDc();
    drawBackground(dc, {
      background: background({ pattern: 'polar', spacing: 3000 }),
      camera: { x: -2500, y: -2000, zoom: 1 },
      cssWidth: 5000,
      cssHeight: 4000,
      pixelRatio: 1,
    });
    const stroke = dc.strokes.find((c) => c.path.cmds.includes(PATH_CMD.cubicTo))!;
    const { cmds, coords } = stroke.path;
    let k = 0;
    let px = 0;
    let py = 0;
    let worst = 0;
    const cx = 2500;
    const cy = 2000;
    for (const cmd of cmds) {
      if (cmd === PATH_CMD.moveTo || cmd === PATH_CMD.lineTo) {
        px = coords[k]!;
        py = coords[k + 1]!;
        k += 2;
      } else if (cmd === PATH_CMD.cubicTo) {
        const [c1x, c1y, c2x, c2y, x, y] = Array.from(coords.slice(k, k + 6)) as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        k += 6;
        for (let t = 0.1; t < 0.95; t += 0.1) {
          const u = 1 - t;
          const mx = u * u * u * px + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x;
          const my = u * u * u * py + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y;
          worst = Math.max(worst, Math.abs(Math.hypot(mx - cx, my - cy) - 3000));
        }
        px = x;
        py = y;
      }
    }
    expect(worst).toBeLessThan(0.05);
  });

  it('uses the page overrides: a custom paper and pattern color', () => {
    const { dc } = paint({
      theme: 'dark',
      colorOverride: { rgba: '#FFF8DCFF' },
      patternColorOverride: { rgba: '#11223344' },
    });
    expect(dc.fills[0]!.fill.color).toBe('#FFF8DCFF');
    expect(dc.strokes[0]!.stroke.color).toBe('#11223344');
  });

  it('accepts an already resolved theme, and matches planBackground', () => {
    const theme = resolvePageTheme(background({ theme: 'chalkboard' }));
    const dc = new RecordingDc();
    const plan = drawBackground(dc, { background: background(), camera: CAMERA, ...VIEW, theme });
    expect(dc.fills[0]!.fill.color).toBe(theme.background.paper);
    expect(dc.strokes[0]!.stroke.color).toBe(theme.background.pattern);
    const expected = planBackground({
      pattern: 'grid',
      spacing: 100,
      subdivisions: 1,
      camera: CAMERA,
      ...VIEW,
    });
    expect(plan).toEqual(expected);
  });

  it('can leave marks off the pixel grid for export', () => {
    const dc = new RecordingDc();
    drawBackground(dc, {
      background: background({ spacing: 33.3 }),
      camera: CAMERA,
      ...VIEW,
      noSnap: true,
    });
    const xs = Array.from(dc.strokes[0]!.path.coords).filter((_, i) => i % 4 === 0);
    expect(xs.some((x) => x - Math.floor(x) !== 0.5)).toBe(true);
  });

  it('does not mutate the page background record', () => {
    const record = Object.freeze({
      ...background({ colorOverride: Object.freeze({ rgba: '#FFFFFFFF' }) }),
    });
    const before = JSON.stringify(record);
    drawBackground(new RecordingDc(), { background: record, camera: CAMERA, ...VIEW });
    expect(JSON.stringify(record)).toBe(before);
  });
});

describe('RenderCore background', () => {
  function setup(bg?: PageBackground) {
    const env = createFakeEnvironment();
    env.document.defaultView.devicePixelRatio = 1;
    const container = env.container as unknown as FakeElement;
    container.clientWidth = 400;
    container.clientHeight = 300;
    const host = new ManualHost();
    const errors: unknown[] = [];
    const core = new RenderCore(env.container, {
      scheduler: { host },
      layers: { document: env.doc, createPath2D: createInertPath2D },
      ...(bg === undefined ? {} : { background: bg }),
      onError: (error) => errors.push(error),
    });
    host.flush();
    return { env, host, core, errors };
  }

  it('paints paper and pattern on L0 in the first frame', () => {
    const bg = background({ theme: 'chalkboard' });
    const { env, core, errors } = setup(bg);
    const l0 = env.document.canvases[0]!.recording;
    expect(errors).toEqual([]);
    const names = l0.names();
    expect(names).toContain('fill');
    expect(names).toContain('stroke');
    expect(core.theme).toBe(THEMES.chalkboard);
    expect(core.backgroundPlan?.pattern).toBe('grid');
    expect(core.backgroundPlan?.lineCount).toBeGreaterThan(0);
  });

  it('repaints only L0 for a spacing or pattern change', () => {
    const { host, core } = setup(background());
    const before = core.layers.paintCounts;
    core.setBackground(background({ spacing: 50 }));
    expect(core.scheduler.armed).toBe(true);
    host.flush();
    const after = core.layers.paintCounts;
    expect(after.L0).toBe(before.L0 + 1);
    expect(after.L1).toBe(before.L1);
    expect(after.L3).toBe(before.L3);
    expect(after.L5).toBe(before.L5);
  });

  it('repaints every layer for a theme change, and updates the theme', () => {
    const { host, core } = setup(background());
    const before = core.layers.paintCounts;
    core.setBackground(background({ theme: 'dark' }));
    host.flush();
    const after = core.layers.paintCounts;
    for (const layer of ['L0', 'L1', 'L3', 'L5'] as const) {
      expect(after[layer], layer).toBe(before[layer] + 1);
    }
    expect(core.theme).toBe(THEMES.dark);
    const colorChange = core.layers.paintCounts;
    core.setBackground(background({ theme: 'dark', colorOverride: { rgba: '#FFFFFFFF' } }));
    host.flush();
    expect(core.layers.paintCounts.L1).toBe(colorChange.L1 + 1);
    expect(core.theme.dark).toBe(false);
  });

  it('tells the static layer to drop its cache for a theme change, and not for a spacing change', () => {
    const { host, core } = setup(background());
    const invalidated: unknown[] = [];
    core.layers.setStaticLayer({
      draw: () => undefined,
      invalidate: (bounds) => invalidated.push(bounds),
    });
    core.setBackground(background({ spacing: 20 }));
    host.flush();
    expect(invalidated).toEqual([]);
    core.setBackground(background({ spacing: 20, theme: 'chalkboard' }));
    host.flush();
    expect(invalidated).toEqual(['all']);
  });

  it('ignores the same record and spends no frame on it', () => {
    const bg = background();
    const { host, core } = setup(bg);
    core.setBackground(bg);
    expect(core.scheduler.armed).toBe(false);
    expect(host.flush()).toBe(false);
  });

  it('never writes to the record when the theme changes', () => {
    const bg = Object.freeze(background());
    const dark = Object.freeze(background({ theme: 'dark' }));
    const before = JSON.stringify([bg, dark]);
    const { host, core } = setup(bg);
    core.setBackground(dark);
    host.flush();
    core.setBackground(bg);
    host.flush();
    expect(JSON.stringify([bg, dark])).toBe(before);
  });

  it('repaints L0 when the camera moves, with the plan following the camera', () => {
    const { host, core } = setup(background({ spacing: 100 }));
    const first = core.backgroundPlan;
    core.setCamera(new Camera({ x: 40, y: 0, zoom: 0.02 }));
    host.flush();
    const second = core.backgroundPlan;
    expect(second).not.toBe(first);
    // At 2% zoom the 100 unit grid is 2 px apart. The rule doubles it to 8 px: 400 / 8 + 300 / 8
    // lines instead of 400 / 2 + 300 / 2 = 350.
    expect(second!.lineCount).toBeLessThanOrEqual(400 / 6 + 300 / 6 + 6);
    expect(second!.lineCount).toBeGreaterThan(first!.lineCount);
  });

  it('clears the background and falls back to the plain paper', () => {
    const { host, core, env } = setup(background());
    core.setBackground(undefined);
    host.flush();
    expect(core.backgroundPlan).toBeNull();
    expect(core.theme).toBe(THEMES.light);
    core.setPaper('#123456FF');
    host.flush();
    expect(env.document.canvases[0]!.recording.props['fillStyle']).toBe('#123456FF');
  });

  it('survives an invalid background without breaking the frame', () => {
    const { host, core, errors } = setup(background());
    core.setBackground(background({ spacing: 0, pattern: 'polar' }));
    core.setBackground(background({ spacing: Number.NaN, pattern: 'hex' }));
    core.setBackground(background({ pattern: 'sepia' as unknown as PatternName }));
    host.flush();
    expect(errors).toEqual([]);
  });
});
