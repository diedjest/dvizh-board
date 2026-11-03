import {
  isPlatformErrorCode,
  type PlatformErrorCode,
  type PlatformErrorInfo,
} from '@dvizh/platform';

/** The error every port of this adapter throws. */
export class TauriPlatformError extends Error implements PlatformErrorInfo {
  readonly code: PlatformErrorCode;

  constructor(code: PlatformErrorCode, message: string) {
    super(message);
    this.name = 'TauriPlatformError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Turns whatever `invoke` rejected with into a {@link TauriPlatformError}.
 *
 * The shell rejects with `{ code, message }`. Tauri itself rejects with a plain string for
 * failures it detects (an unknown command, a capability that does not allow a command), and
 * `fetch` failures are `Error`s; those become `internal`.
 */
export function toPlatformError(raw: unknown): TauriPlatformError {
  if (raw instanceof TauriPlatformError) return raw;
  if (isRecord(raw) && isPlatformErrorCode(raw['code']) && typeof raw['message'] === 'string') {
    return new TauriPlatformError(raw['code'], raw['message']);
  }
  if (typeof raw === 'string') return new TauriPlatformError('internal', raw);
  if (raw instanceof Error) return new TauriPlatformError('internal', raw.message);
  return new TauriPlatformError('internal', 'The native shell failed in an unexpected way.');
}

/** A response did not have the shape the protocol promises. */
export function invalidResponse(what: string): TauriPlatformError {
  return new TauriPlatformError('invalid_response', `The native shell returned ${what}.`);
}

/** The caller passed something the protocol cannot carry. */
export function invalidArgument(what: string): TauriPlatformError {
  return new TauriPlatformError('invalid_argument', what);
}
