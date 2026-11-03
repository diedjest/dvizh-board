import { invalidResponse } from './errors';

const BASE64_BODY = /^[A-Za-z0-9+/]*$/;

/**
 * Turns a binary IPC result into bytes. The one place that knows every shape the bytes can take.
 *
 * - Desktop: Tauri resolves a raw `tauri::ipc::Response` to an `ArrayBuffer`.
 * - Android (Phase 2): raw responses are unsupported, so bytes arrive as a JSON array of numbers
 *   or as a base64 string (ARCHITECTURE.md section 16.2).
 *
 * Views over a larger buffer are honoured (`byteOffset`/`byteLength`), and nothing is copied when
 * the input is already a `Uint8Array` or an `ArrayBuffer`.
 *
 * @throws TauriPlatformError `invalid_response` for any other shape, a number outside 0-255, or
 *   malformed base64.
 */
export function decodeBinary(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (isArrayBuffer(value)) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return fromNumberArray(value);
  if (typeof value === 'string') return fromBase64(value);
  throw invalidResponse('binary data in an unknown form');
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}

function fromNumberArray(values: readonly unknown[]): Uint8Array {
  const out = new Uint8Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index];
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item > 255) {
      throw invalidResponse('a byte array holding a non-byte value');
    }
    out[index] = item;
  }
  return out;
}

/** Standard-alphabet base64; padding is optional, whitespace is not allowed. */
function fromBase64(text: string): Uint8Array {
  const body = text.replace(/={1,2}$/, '');
  const padding = text.length - body.length;
  const paddingOk = padding === 0 || text.length % 4 === 0;
  if (!BASE64_BODY.test(body) || body.length % 4 === 1 || !paddingOk) {
    throw invalidResponse('malformed base64');
  }
  const binary = atob(body);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  // atob tolerates non-zero trailing bits; the shell never produces them.
  if (encodeBase64(out).replace(/=+$/, '') !== body) throw invalidResponse('malformed base64');
  return out;
}

/** Encodes bytes as standard base64 with padding (used by tests and by Android request bodies). */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return btoa(binary);
}

/** Reads the `[present?, ...bytes]` form that `blob_get` and `settings_read` answer with. */
export function optionalBytes(bytes: Uint8Array): Uint8Array | null {
  const flag = bytes[0];
  if (flag === 0 && bytes.length === 1) return null;
  if (flag === 1) return bytes.subarray(1);
  throw invalidResponse('a malformed presence flag');
}
