import { t } from './i18n';

/** The user-facing text for a failure from the engine or a platform port. */
export function errorMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case 'busy':
      return t('error.busy');
    case 'not_found':
      return t('error.notFound');
    case 'disk_full':
      return t('error.diskFull');
    case 'snapshot-unreadable':
    case 'snapshot-rejected':
    case 'migration-failed':
    case 'migration-write-failed':
      return t('error.loadFailed');
    default:
      return t('error.generic');
  }
}
