/**
 * A 2D affine transform in the order of `CanvasRenderingContext2D.transform(a, b, c, d, e, f)`:
 *
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 */
export type Mat2D = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export const MAT2D_IDENTITY: Mat2D = Object.freeze([1, 0, 0, 1, 0, 0] as const);
