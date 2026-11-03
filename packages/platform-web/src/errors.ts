import { type PlatformErrorCode, type PlatformErrorInfo } from '@dvizh/platform';

/** The error every port of this adapter throws. */
export class WebPlatformError extends Error implements PlatformErrorInfo {
  readonly code: PlatformErrorCode;

  constructor(code: PlatformErrorCode, message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'WebPlatformError';
    this.code = code;
  }
}

export function invalidArgument(message: string): WebPlatformError {
  return new WebPlatformError('invalid_argument', message);
}

export function notFound(what: string): WebPlatformError {
  return new WebPlatformError('not_found', `There is no such ${what}.`);
}

export function sessionClosed(): WebPlatformError {
  return new WebPlatformError('invalid_session', 'The board session is closed.');
}

/**
 * Maps whatever IndexedDB rejected with onto the shared error vocabulary. The adapter's own errors
 * pass through unchanged.
 */
export function toPlatformError(raw: unknown): WebPlatformError {
  if (raw instanceof WebPlatformError) return raw;
  const name = typeof raw === 'object' && raw !== null ? (raw as { name?: unknown }).name : null;
  const message = raw instanceof Error ? raw.message : 'IndexedDB failed in an unexpected way.';
  switch (name) {
    case 'QuotaExceededError':
      return new WebPlatformError('disk_full', 'The browser storage is full.', { cause: raw });
    case 'ConstraintError':
      return new WebPlatformError('already_exists', message, { cause: raw });
    case 'ReadOnlyError':
      return new WebPlatformError('read_only', message, { cause: raw });
    case 'InvalidStateError':
    case 'TransactionInactiveError':
    case 'NotFoundError':
    case 'DataError':
    case 'VersionError':
    case 'AbortError':
    case 'UnknownError':
    case 'DataCloneError':
      return new WebPlatformError('database', message, { cause: raw });
    default:
      return new WebPlatformError('internal', message, { cause: raw });
  }
}
