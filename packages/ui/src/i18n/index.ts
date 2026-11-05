import i18next from 'i18next';
import { en, type MessageKey } from './en';

const instance = i18next.createInstance();

// Inline resources load synchronously with `initAsync: false`, so `t()` works from the first render.
void instance.init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: en } },
  keySeparator: false,
  nsSeparator: false,
  returnNull: false,
  interpolation: { escapeValue: false },
  initAsync: false,
});

type Params = Readonly<Record<string, string | number>>;

/** Translates a message. Every user-facing string goes through here. */
export function t(key: MessageKey, params?: Params): string {
  return instance.t(key, params);
}

/** True when `key` names a message in the catalog. */
export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(en, key);
}

/**
 * Translates a key that arrives as data, such as a command's `labelKey`. A key with no entry
 * comes back unchanged, so a missing label is visible rather than blank (a unit test keeps the
 * catalog complete for every command the app registers).
 */
export function translateKey(key: string, params?: Params): string {
  return isMessageKey(key) ? t(key, params) : key;
}

export type { MessageKey } from './en';
