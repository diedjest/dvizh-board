/**
 * Vector paths as flat typed arrays (ARCHITECTURE.md section 10.5).
 *
 * `cmds` holds one command byte per segment; `coords` holds the operands in order. A backend may
 * cache a native object (for Canvas 2D, a `Path2D`) in `_native`. A `PathData` is therefore
 * IMMUTABLE once built: changing `cmds` or `coords` afterwards leaves the cache stale.
 */

export const PATH_CMD = {
  /** x y */
  moveTo: 0,
  /** x y */
  lineTo: 1,
  /** cx cy x y */
  quadTo: 2,
  /** c1x c1y c2x c2y x y */
  cubicTo: 3,
  /** no operands */
  close: 4,
} as const;
export type PathCmd = (typeof PATH_CMD)[keyof typeof PATH_CMD];

/** Operand count per command, indexed by command byte. */
export const PATH_CMD_ARITY: readonly number[] = [2, 2, 4, 6, 0];

export interface PathData {
  readonly cmds: Uint8Array;
  readonly coords: Float32Array;
  /** Backend cache. Never read or write this outside a backend. */
  _native?: unknown;
}

/**
 * Number of coordinates the commands consume, or -1 when a command byte is unknown.
 * A path is well formed when this equals `coords.length`.
 */
export function pathCoordCount(cmds: Uint8Array): number {
  let n = 0;
  for (const cmd of cmds) {
    const arity = PATH_CMD_ARITY[cmd];
    if (arity === undefined) return -1;
    n += arity;
  }
  return n;
}

export function isPathWellFormed(p: PathData): boolean {
  return pathCoordCount(p.cmds) === p.coords.length;
}

const HALF_PI = Math.PI / 2;
const TWO_PI = 2 * Math.PI;

/**
 * Builds a `PathData`. Coordinates are stored as float32 (the contract of `PathData`), so a path in
 * very large world coordinates loses precision; drawers should build paths in a local frame and
 * position them with `DrawContext.transform`.
 */
export class PathBuilder {
  readonly #cmds: number[] = [];
  readonly #coords: number[] = [];
  #hasCurrent = false;
  #cx = 0;
  #cy = 0;
  #startX = 0;
  #startY = 0;

  moveTo(x: number, y: number): this {
    this.#cmds.push(PATH_CMD.moveTo);
    this.#coords.push(x, y);
    this.#hasCurrent = true;
    this.#cx = this.#startX = x;
    this.#cy = this.#startY = y;
    return this;
  }

  lineTo(x: number, y: number): this {
    if (!this.#hasCurrent) return this.moveTo(x, y);
    this.#cmds.push(PATH_CMD.lineTo);
    this.#coords.push(x, y);
    this.#cx = x;
    this.#cy = y;
    return this;
  }

  quadTo(cx: number, cy: number, x: number, y: number): this {
    if (!this.#hasCurrent) this.moveTo(cx, cy);
    this.#cmds.push(PATH_CMD.quadTo);
    this.#coords.push(cx, cy, x, y);
    this.#cx = x;
    this.#cy = y;
    return this;
  }

  cubicTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): this {
    if (!this.#hasCurrent) this.moveTo(c1x, c1y);
    this.#cmds.push(PATH_CMD.cubicTo);
    this.#coords.push(c1x, c1y, c2x, c2y, x, y);
    this.#cx = x;
    this.#cy = y;
    return this;
  }

  close(): this {
    if (!this.#hasCurrent) return this;
    this.#cmds.push(PATH_CMD.close);
    this.#cx = this.#startX;
    this.#cy = this.#startY;
    return this;
  }

  rect(x: number, y: number, w: number, h: number): this {
    return this.moveTo(x, y)
      .lineTo(x + w, y)
      .lineTo(x + w, y + h)
      .lineTo(x, y + h)
      .close();
  }

  /**
   * Circular arc around `(cx, cy)` from angle `a0` to `a1` in radians. The sweep direction is the
   * sign of `a1 - a0` and is capped at one full turn. Approximated by cubic segments of at most
   * 90 degrees (error below 3e-4 of the radius). Joins the current point with a line, or starts a
   * new subpath when there is none.
   */
  arc(cx: number, cy: number, r: number, a0: number, a1: number): this {
    let sweep = a1 - a0;
    if (sweep > TWO_PI) sweep = TWO_PI;
    else if (sweep < -TWO_PI) sweep = -TWO_PI;
    this.lineTo(cx + r * Math.cos(a0), cy + r * Math.sin(a0));
    if (Math.abs(sweep) < Number.EPSILON) return this;
    const segments = Math.max(1, Math.ceil(Math.abs(sweep) / HALF_PI - 1e-9));
    const delta = sweep / segments;
    const k = (4 / 3) * Math.tan(delta / 4);
    let a = a0;
    for (let i = 0; i < segments; i += 1) {
      const b = a + delta;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const cb = Math.cos(b);
      const sb = Math.sin(b);
      this.cubicTo(
        cx + r * (ca - k * sa),
        cy + r * (sa + k * ca),
        cx + r * (cb + k * sb),
        cy + r * (sb - k * cb),
        cx + r * cb,
        cy + r * sb,
      );
      a = b;
    }
    return this;
  }

  circle(cx: number, cy: number, r: number): this {
    return this.moveTo(cx + r, cy)
      .arc(cx, cy, r, 0, TWO_PI)
      .close();
  }

  build(): PathData {
    return { cmds: Uint8Array.from(this.#cmds), coords: Float32Array.from(this.#coords) };
  }

  /** The current point, or `undefined` before the first `moveTo`. */
  get current(): { readonly x: number; readonly y: number } | undefined {
    return this.#hasCurrent ? { x: this.#cx, y: this.#cy } : undefined;
  }
}
