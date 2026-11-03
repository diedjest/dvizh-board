import type { SettingsPort } from '@dvizh/platform';
import { WebPlatformError } from './errors';
import { result, STORES, transaction, type SettingsRow } from './idb';

const KEY = 'preferences';
const MAX_SETTINGS_CHARS = 1024 * 1024;

/** Preferences kept as one JSON text in IndexedDB, as the desktop keeps one JSON file. */
export class WebSettingsPort implements SettingsPort {
  readonly #open: () => Promise<IDBDatabase>;

  constructor(open: () => Promise<IDBDatabase>) {
    this.#open = open;
  }

  async load(): Promise<Readonly<Record<string, unknown>>> {
    const db = await this.#open();
    const row = await transaction(db, [STORES.settings], 'readonly', async (tx) => {
      return (await result(tx.objectStore(STORES.settings).get(KEY))) as SettingsRow | undefined;
    });
    if (row === undefined) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.json);
    } catch {
      throw new WebPlatformError('corrupt', 'The saved preferences are not valid JSON.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new WebPlatformError('corrupt', 'The saved preferences are not a JSON object.');
    }
    return parsed as Record<string, unknown>;
  }

  async save(settings: Readonly<Record<string, unknown>>): Promise<void> {
    const json = JSON.stringify(settings);
    if (json === undefined) {
      throw new WebPlatformError('invalid_argument', 'The preferences cannot be serialised.');
    }
    if (json.length > MAX_SETTINGS_CHARS) {
      throw new WebPlatformError('too_large', 'The preferences are too large.');
    }
    const db = await this.#open();
    await transaction(db, [STORES.settings], 'readwrite', async (tx) => {
      const row: SettingsRow = { key: KEY, json };
      await result(tx.objectStore(STORES.settings).put(row));
    });
  }
}
