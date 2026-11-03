import type { BoardId } from '@dvizh/platform';
import type { IpcTransport } from '../src/ipc';

export const BOARD: BoardId = 'board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B';

export interface Call {
  readonly command: string;
  readonly args: Readonly<Record<string, unknown>> | Uint8Array | undefined;
  readonly headers: Readonly<Record<string, string>> | undefined;
}

export type Handler = (call: Call) => unknown;

/** A scripted shell: records every call and answers from `handlers` (by command name). */
export function scriptedShell(handlers: Record<string, Handler>): {
  transport: IpcTransport;
  calls: Call[];
} {
  const calls: Call[] = [];
  const transport: IpcTransport = {
    async invoke(command, args, headers) {
      const call: Call = { command, args, headers };
      calls.push(call);
      const handler = handlers[command];
      if (handler === undefined) throw { code: 'internal', message: `no handler for ${command}` };
      return handler(call);
    },
  };
  return { transport, calls };
}

export function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Resolves an `ArrayBuffer` the way Tauri does for a raw response. */
export function asResponse(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}
