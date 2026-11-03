import { invoke } from '@tauri-apps/api/core';
import { decodeBinary } from './binary';
import { invalidArgument, toPlatformError } from './errors';

/** Command names, exactly as registered by the native shell (`commands::COMMAND_NAMES`). */
export const COMMANDS = {
  boardList: 'board_list',
  boardCreate: 'board_create',
  boardDelete: 'board_delete',
  boardDuplicate: 'board_duplicate',
  boardImport: 'board_import',
  boardExport: 'board_export',
  sessionOpen: 'session_open',
  sessionClose: 'session_close',
  sessionLoad: 'session_load',
  sessionAppendOps: 'session_append_ops',
  sessionWriteSnapshot: 'session_write_snapshot',
  sessionUnsyncedOps: 'session_unsynced_ops',
  sessionMarkSynced: 'session_mark_synced',
  blobPut: 'blob_put',
  blobGet: 'blob_get',
  metaSet: 'meta_set',
  settingsRead: 'settings_read',
  settingsWrite: 'settings_write',
  filePickOpen: 'file_pick_open',
  filePickSave: 'file_pick_save',
  fileRead: 'file_read',
  fileWrite: 'file_write',
  appInfo: 'app_info',
  shellSetTitle: 'shell_set_title',
} as const;

/** Request headers that carry the non-binary arguments of a binary command (see `payload.rs`). */
export const HEADERS = {
  session: 'x-dvizh-session',
  opSeq: 'x-dvizh-op-seq',
  key: 'x-dvizh-key',
  hash: 'x-dvizh-hash',
  mime: 'x-dvizh-mime',
  handle: 'x-dvizh-handle',
} as const;

export type CommandName = (typeof COMMANDS)[keyof typeof COMMANDS];

/** One IPC call. `args` is either a JSON-serialisable object or the raw request body. */
export interface IpcTransport {
  invoke(
    command: string,
    args?: Readonly<Record<string, unknown>> | Uint8Array,
    headers?: Readonly<Record<string, string>>,
  ): Promise<unknown>;
}

/** The production transport: Tauri's `invoke`. */
export const tauriTransport: IpcTransport = {
  invoke(command, args, headers) {
    // Tauri sends a `Uint8Array` as a raw body and an object as JSON.
    const payload = args as Record<string, unknown> | Uint8Array | undefined;
    return invoke(
      command,
      payload,
      headers === undefined ? undefined : { headers: { ...headers } },
    );
  },
};

/**
 * A transport with typed errors and typed results. Every port goes through it, so a rejected
 * `invoke` always surfaces as a `TauriPlatformError`.
 */
export class Ipc {
  readonly #transport: IpcTransport;

  constructor(transport: IpcTransport = tauriTransport) {
    this.#transport = transport;
  }

  /** Calls a command and returns its JSON result unvalidated. */
  async json(
    command: CommandName,
    args?: Readonly<Record<string, unknown>>,
    headers?: Readonly<Record<string, string>>,
  ): Promise<unknown> {
    return this.#call(command, args, headers);
  }

  /** Calls a command with a raw body. */
  async send(
    command: CommandName,
    body: Uint8Array,
    headers: Readonly<Record<string, string>>,
  ): Promise<unknown> {
    for (const value of Object.values(headers)) assertHeaderValue(value);
    return this.#call(command, body, headers);
  }

  /** Calls a command that answers with raw bytes. */
  async bytes(
    command: CommandName,
    args?: Readonly<Record<string, unknown>>,
    headers?: Readonly<Record<string, string>>,
  ): Promise<Uint8Array> {
    return decodeBinary(await this.#call(command, args, headers));
  }

  async #call(
    command: CommandName,
    args: Readonly<Record<string, unknown>> | Uint8Array | undefined,
    headers: Readonly<Record<string, string>> | undefined,
  ): Promise<unknown> {
    try {
      return await this.#transport.invoke(command, args, headers);
    } catch (error) {
      throw toPlatformError(error);
    }
  }
}

/** Header values must be visible ASCII; the shell validates the same range. */
export function assertHeaderValue(value: string): void {
  if (!/^[\x21-\x7e]{1,300}$/.test(value)) {
    throw invalidArgument(
      'A value sent in a request header must be 1-300 visible ASCII characters.',
    );
  }
}
