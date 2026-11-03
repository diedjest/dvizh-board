/**
 * `Canvas2DBackend`: the `DrawContext` over a Canvas 2D context (ARCHITECTURE.md section 10.5). It
 * serves the screen layers and the tile rasteriser, and the PNG export.
 */
import {
  dashArray,
  isPathWellFormed,
  PATH_CMD,
  type BlendMode,
  type DrawContext,
  type GlyphRun,
  type ImageRef,
  type Mat2D,
  type PathData,
  type ResolvedFill,
  type ResolvedStroke,
  type TextRun,
} from '@dvizh/draw';
import type { Rect } from '@dvizh/geom2d';

export type Canvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Canvas2DBackendOptions {
  /** Builds a `Path2D`, optionally from SVG path data. Defaults to the global `Path2D`. */
  readonly createPath2D?: (d?: string) => Path2D;
}

interface SavedState {
  readonly alpha: number;
}

function defaultCreatePath2D(d?: string): Path2D {
  if (typeof Path2D === 'undefined') {
    throw new Error('Path2D is not available in this environment');
  }
  return d === undefined ? new Path2D() : new Path2D(d);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export class Canvas2DBackend implements DrawContext {
  readonly #ctx: Canvas2DContext;
  readonly #createPath2D: (d?: string) => Path2D;
  readonly #stack: SavedState[] = [];
  #alpha = 1;

  constructor(ctx: Canvas2DContext, options: Canvas2DBackendOptions = {}) {
    this.#ctx = ctx;
    this.#createPath2D = options.createPath2D ?? defaultCreatePath2D;
  }

  /** Number of unmatched `save` calls. */
  get depth(): number {
    return this.#stack.length;
  }

  /** Pops every unmatched `save` and restores the default alpha. Call between independent paints. */
  reset(): void {
    while (this.#stack.length > 0) {
      this.#stack.pop();
      this.#ctx.restore();
    }
    this.#alpha = 1;
  }

  save(): void {
    this.#stack.push({ alpha: this.#alpha });
    this.#ctx.save();
  }

  restore(): void {
    const saved = this.#stack.pop();
    if (saved === undefined) throw new RangeError('DrawContext.restore without a matching save');
    this.#alpha = saved.alpha;
    this.#ctx.restore();
  }

  transform(m: Mat2D): void {
    this.#ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  }

  clipRect(r: Rect): void {
    this.#ctx.beginPath();
    this.#ctx.rect(r.x, r.y, r.w, r.h);
    this.#ctx.clip();
  }

  fillPath(p: PathData, fill: ResolvedFill): void {
    const ctx = this.#ctx;
    ctx.globalAlpha = clamp01(this.#alpha * fill.opacity);
    ctx.fillStyle = fill.color;
    ctx.fill(this.#nativePath(p));
  }

  strokePath(p: PathData, s: ResolvedStroke): void {
    if (!(s.width > 0) || !Number.isFinite(s.width)) return;
    const ctx = this.#ctx;
    ctx.globalAlpha = clamp01(this.#alpha * s.opacity);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.lineCap = s.cap ?? 'round';
    ctx.lineJoin = s.join ?? 'round';
    ctx.setLineDash(dashArray(s.dash, s.width));
    ctx.stroke(this.#nativePath(p));
  }

  text(run: TextRun, x: number, y: number): void {
    const { font } = run;
    if (!(font.size > 0) || !Number.isFinite(font.size) || run.text.length === 0) return;
    const ctx = this.#ctx;
    ctx.globalAlpha = this.#alpha;
    ctx.font = `${font.style === 'italic' ? 'italic ' : ''}${font.weight ?? 'normal'} ${font.size}px ${font.family}`;
    ctx.fillStyle = run.color;
    ctx.textAlign = run.align ?? 'left';
    ctx.textBaseline = run.baseline ?? 'alphabetic';
    if (run.maxWidth !== undefined && run.maxWidth > 0 && Number.isFinite(run.maxWidth)) {
      ctx.fillText(run.text, x, y, run.maxWidth);
    } else {
      ctx.fillText(run.text, x, y);
    }
  }

  glyphs(run: GlyphRun, color: string, x: number, y: number, scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) return;
    const ctx = this.#ctx;
    ctx.save();
    ctx.transform(scale, 0, 0, scale, x, y);
    ctx.globalAlpha = this.#alpha;
    ctx.fillStyle = color;
    const parsed = this.#glyphPaths(run);
    run.paths.forEach((entry, i) => {
      const path = parsed[i];
      if (path === undefined) return;
      const [a, b, c, d, e, f] = entry.transform;
      ctx.save();
      ctx.transform(a, b, c, d, e, f);
      ctx.fill(path);
      ctx.restore();
    });
    for (const rect of run.rects) ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    for (const fallback of run.fallbackText) {
      ctx.font = `${fallback.size}px ${fallback.family ?? 'serif'}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(fallback.text, fallback.x, fallback.y);
    }
    ctx.restore();
  }

  image(src: ImageRef, dst: Rect, crop?: Rect): void {
    const native = src._native;
    if (native === undefined || native === null) return;
    const ctx = this.#ctx;
    ctx.globalAlpha = this.#alpha;
    const source = native as CanvasImageSource;
    if (crop === undefined) {
      ctx.drawImage(source, dst.x, dst.y, dst.w, dst.h);
    } else {
      ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, dst.x, dst.y, dst.w, dst.h);
    }
  }

  setBlend(mode: BlendMode): void {
    this.#ctx.globalCompositeOperation = mode === 'multiply' ? 'multiply' : 'source-over';
  }

  setAlpha(a: number): void {
    if (!Number.isFinite(a)) throw new RangeError(`Alpha must be finite, got ${a}`);
    this.#alpha = clamp01(a);
  }

  #nativePath(p: PathData): Path2D {
    const cached = p._native;
    if (cached !== undefined) return cached as Path2D;
    if (!isPathWellFormed(p))
      throw new RangeError('Malformed PathData: commands and coords disagree');
    const path = this.#createPath2D();
    const c = p.coords;
    let i = 0;
    for (const cmd of p.cmds) {
      switch (cmd) {
        case PATH_CMD.moveTo:
          path.moveTo(c[i] ?? 0, c[i + 1] ?? 0);
          i += 2;
          break;
        case PATH_CMD.lineTo:
          path.lineTo(c[i] ?? 0, c[i + 1] ?? 0);
          i += 2;
          break;
        case PATH_CMD.quadTo:
          path.quadraticCurveTo(c[i] ?? 0, c[i + 1] ?? 0, c[i + 2] ?? 0, c[i + 3] ?? 0);
          i += 4;
          break;
        case PATH_CMD.cubicTo:
          path.bezierCurveTo(
            c[i] ?? 0,
            c[i + 1] ?? 0,
            c[i + 2] ?? 0,
            c[i + 3] ?? 0,
            c[i + 4] ?? 0,
            c[i + 5] ?? 0,
          );
          i += 6;
          break;
        case PATH_CMD.close:
          path.closePath();
          break;
      }
    }
    p._native = path;
    return path;
  }

  #glyphPaths(run: GlyphRun): readonly (Path2D | undefined)[] {
    const cached = run._native;
    if (Array.isArray(cached)) return cached as (Path2D | undefined)[];
    const parsed = run.paths.map((entry) => this.#createPath2D(entry.d));
    run._native = parsed;
    return parsed;
  }
}
