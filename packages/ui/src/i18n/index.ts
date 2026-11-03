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

/** Translates a message. Every user-facing string goes through here. */
export function t(key: MessageKey, params?: Readonly<Record<string, string | number>>): string {
  return instance.t(key, params);
}

export type { MessageKey } from './en';
