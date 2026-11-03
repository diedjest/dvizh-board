/**
 * Error vocabulary shared by every platform adapter (ARCHITECTURE.md section 16.2: "All errors map
 * to a typed enum serialized as `{ code, message }`").
 *
 * The first block of codes mirrors `apps/desktop/src-tauri/src/errors.rs`; a contract test in
 * `scripts/` fails when the two lists drift. The second block is raised by adapters themselves.
 */
export const PLATFORM_ERROR_CODES = [
  // Produced by the native shell.
  'not_found',
  'already_exists',
  'invalid_argument',
  'invalid_session',
  'invalid_handle',
  'not_a_board',
  'unsupported_version',
  'corrupt',
  'too_large',
  'busy',
  'disk_full',
  'read_only',
  'permission_denied',
  'io',
  'database',
  'internal',
  // Produced by adapters.
  'unsupported',
  'invalid_response',
] as const;

export type PlatformErrorCode = (typeof PLATFORM_ERROR_CODES)[number];

/** What a failed port call carries. Adapters throw an `Error` that also has these fields. */
export interface PlatformErrorInfo {
  readonly code: PlatformErrorCode;
  /** Human-readable, English, for logs and developer messages. UI text goes through `t()`. */
  readonly message: string;
}

/** True for a string that is one of {@link PLATFORM_ERROR_CODES}. */
export function isPlatformErrorCode(value: unknown): value is PlatformErrorCode {
  return typeof value === 'string' && (PLATFORM_ERROR_CODES as readonly string[]).includes(value);
}
