/**
 * A `DrawContext` that remembers what was drawn, with the transform in force, for the item tests.
 */
import type {
  DrawContext,
  ImageRef,
  Mat2D,
  PathData,
  ResolvedFill,
  ResolvedStroke,
} from '@dvizh/draw';
import { PATH_CMD } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';

export interface Drawn<S> {
  readonly path: PathData;
  readonly style: S;
  readonly matrix: Mat2D;
  readonly alpha: number;
  readonly blend: string;
}

export class Recorder implements DrawContext {
  readonly fills: Drawn<ResolvedFill>[] = [];
  readonly strokes: Drawn<ResolvedStroke>[] = [];
  readonly images: { ref: ImageRef; dst: Rect; crop?: Rect }[] = [];
  #stack: { m: Mat2D; alpha: number; blend: string }[] = [
    { m: [1, 0, 0, 1, 0, 0], alpha: 1, blend: 'normal' },
  ];

  get #top() {
    return this.#stack[this.#stack.length - 1]!;
  }
  get depth(): number {
    return this.#stack.length - 1;
  }

  save(): void {
    this.#stack.push({ ...this.#top });
  }
  restore(): void {
    if (this.#stack.length === 1) throw new Error('restore without save');
    this.#stack.pop();
  }
  transform(m: Mat2D): void {
    const [a, b, c, d, e, f] = this.#top.m;
    const [a2, b2, c2, d2, e2, f2] = m;
    this.#top.m = [
      a * a2 + c * b2,
      b * a2 + d * b2,
      a * c2 + c * d2,
      b * c2 + d * d2,
      a * e2 + c * f2 + e,
      b * e2 + d * f2 + f,
    ];
  }
  clipRect(): void {}
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.fills.push({
      path,
      style: fill,
      matrix: this.#top.m,
      alpha: this.#top.alpha,
      blend: this.#top.blend,
    });
  }
  strokePath(path: PathData, stroke: ResolvedStroke): void {
    this.strokes.push({
      path,
      style: stroke,
      matrix: this.#top.m,
      alpha: this.#top.alpha,
      blend: this.#top.blend,
    });
  }
  text(): void {}
  glyphs(): void {}
  image(src: ImageRef, dst: Rect, crop?: Rect): void {
    this.images.push({ ref: src, dst, ...(crop === undefined ? {} : { crop }) });
  }
  setBlend(mode: 'normal' | 'multiply'): void {
    this.#top.blend = mode;
  }
  setAlpha(a: number): void {
    this.#top.alpha = a;
  }
}

/** Every coordinate pair of a path, mapped through `m` to world space (control points included). */
export function worldPoints(path: PathData, m: Mat2D): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i + 1 < path.coords.length; i += 2) {
    const x = path.coords[i]!;
    const y = path.coords[i + 1]!;
    out.push({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
  }
  return out;
}

/** The `moveTo`/`lineTo` points of a path (no curve control points), local space. */
export function anchorPoints(path: PathData): Vec2[] {
  const out: Vec2[] = [];
  let k = 0;
  for (const cmd of path.cmds) {
    if (cmd === PATH_CMD.moveTo || cmd === PATH_CMD.lineTo) {
      out.push({ x: path.coords[k]!, y: path.coords[k + 1]! });
      k += 2;
    } else if (cmd === PATH_CMD.quadTo) k += 4;
    else if (cmd === PATH_CMD.cubicTo) k += 6;
  }
  return out;
}
