/**
 * The binary frame shared with the native shell (`apps/desktop/src-tauri/src/frame.rs`):
 *
 * ```text
 * frame := count:u32le  part*count
 * part  := length:u32le  bytes*length
 * ```
 *
 * Part 0 of every frame the shell uses is a small UTF-8 JSON header; the other parts are document
 * bytes that this adapter passes through untouched.
 */
import { invalidResponse } from './errors';

/** Mirrors `MAX_PARTS` in `frame.rs`. */
export const MAX_FRAME_PARTS = 1 << 20;

const U32_MAX = 0xffff_ffff;

/** Encodes parts into one buffer. */
export function encodeFrame(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length > MAX_FRAME_PARTS) throw new RangeError('too many parts in one frame');
  let total = 4 + 4 * parts.length;
  for (const part of parts) {
    if (part.length > U32_MAX) throw new RangeError('a frame part exceeds 4 GiB');
    total += part.length;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, parts.length, true);
  let offset = 4;
  for (const part of parts) {
    view.setUint32(offset, part.length, true);
    out.set(part, offset + 4);
    offset += 4 + part.length;
  }
  return out;
}

/**
 * Splits a frame into its parts. The parts are views into `bytes`, not copies.
 *
 * @throws TauriPlatformError `invalid_response` for a truncated frame, trailing bytes, or absurd
 *   sizes.
 */
export function decodeFrame(bytes: Uint8Array): Uint8Array[] {
  const malformed = (): Error => invalidResponse('a malformed binary frame');
  if (bytes.length < 4) throw malformed();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  if (count > MAX_FRAME_PARTS || count > (bytes.length - 4) / 4) throw malformed();
  const parts: Uint8Array[] = [];
  let offset = 4;
  for (let index = 0; index < count; index += 1) {
    if (offset + 4 > bytes.length) throw malformed();
    const length = view.getUint32(offset, true);
    offset += 4;
    if (length > bytes.length - offset) throw malformed();
    parts.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  if (offset !== bytes.length) throw malformed();
  return parts;
}
