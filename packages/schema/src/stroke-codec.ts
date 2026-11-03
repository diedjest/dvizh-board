/**
 * Stroke point codec (ARCHITECTURE.md section 6.4): little-endian Float32 triples (x, y, pressure),
 * 12 bytes per point, independent of host endianness.
 *
 * Values are stored as Float32, so a round trip yields `Math.fround(v)`.
 */

export const STROKE_POINT_BYTES = 12;
const FLOAT_BYTES = 4;
const EXPONENT_MASK = 0x7f800000;

export interface StrokePoint {
  x: number;
  y: number;
  /** Pressure; 0.5 is the conventional value for devices without pressure. */
  p: number;
}

/** Number of points in an encoded stroke. Throws `RangeError` when the length is not a multiple of 12. */
export function strokePointCount(bytes: Uint8Array): number {
  if (bytes.byteLength % STROKE_POINT_BYTES !== 0) {
    throw new RangeError(
      `Stroke buffer length ${bytes.byteLength} is not a multiple of ${STROKE_POINT_BYTES}`,
    );
  }
  return bytes.byteLength / STROKE_POINT_BYTES;
}

/**
 * True when the buffer is a whole number of points and every float is finite.
 * Inspects exponent bits only, so it does not allocate.
 */
export function isValidStrokeBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength % STROKE_POINT_BYTES !== 0) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset < bytes.byteLength; offset += FLOAT_BYTES) {
    if ((view.getUint32(offset, true) & EXPONENT_MASK) === EXPONENT_MASK) return false;
  }
  return true;
}

/**
 * Encodes a flat `[x0, y0, p0, x1, y1, p1, ...]` array. An empty array encodes to an empty buffer.
 * Throws `RangeError` for a length that is not a multiple of 3 and for any value that is not
 * finite once rounded to Float32.
 */
export function encodeStrokePoints(flat: ArrayLike<number>): Uint8Array {
  if (flat.length % 3 !== 0) {
    throw new RangeError(`Flat point array length ${flat.length} is not a multiple of 3`);
  }
  const out = new Uint8Array(flat.length * FLOAT_BYTES);
  const view = new DataView(out.buffer);
  for (let i = 0; i < flat.length; i++) {
    const value = flat[i] ?? Number.NaN;
    if (!Number.isFinite(Math.fround(value))) {
      throw new RangeError(`Stroke value at index ${i} is not representable as a finite Float32`);
    }
    view.setFloat32(i * FLOAT_BYTES, value, true);
  }
  return out;
}

/** Decodes into a new flat `Float32Array` of `[x, y, p]` triples. */
export function decodeStrokePoints(bytes: Uint8Array): Float32Array {
  const count = strokePointCount(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * FLOAT_BYTES, true);
  return out;
}

export function encodeStrokePointList(points: readonly StrokePoint[]): Uint8Array {
  const flat = new Array<number>(points.length * 3);
  points.forEach((pt, i) => {
    flat[i * 3] = pt.x;
    flat[i * 3 + 1] = pt.y;
    flat[i * 3 + 2] = pt.p;
  });
  return encodeStrokePoints(flat);
}

export function decodeStrokePointList(bytes: Uint8Array): StrokePoint[] {
  const flat = decodeStrokePoints(bytes);
  const out: StrokePoint[] = [];
  for (let i = 0; i < flat.length; i += 3) {
    out.push({ x: flat[i] ?? 0, y: flat[i + 1] ?? 0, p: flat[i + 2] ?? 0 });
  }
  return out;
}
