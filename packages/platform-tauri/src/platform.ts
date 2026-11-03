import type { Platform } from '@dvizh/platform';
import { TauriBoardRepository } from './boards';
import { TauriFilePort, TauriSettingsPort, TauriShellPort } from './files';
import { COMMANDS, Ipc, type IpcTransport } from './ipc';
import { nativeInfo } from './validate';
import { TauriWorkerPort, type WorkerFactories } from './workers';

export interface TauriPlatformOptions {
  /** Replaces Tauri's `invoke`. Tests pass a fake shell; production leaves it unset. */
  readonly transport?: IpcTransport;
  /** Worker constructors, supplied by the app because the entry points live in higher packages. */
  readonly workers?: WorkerFactories;
  /** Base URL of the bundled resources; defaults to the page URL. */
  readonly resourceBase?: string;
}

/**
 * Builds the desktop {@link Platform}: every port backed by the native shell over Tauri IPC.
 *
 * It asks the shell for the OS and version once, so `info` is a plain synchronous property.
 */
export async function createTauriPlatform(options: TauriPlatformOptions = {}): Promise<Platform> {
  const ipc = new Ipc(options.transport);
  const native = nativeInfo(await ipc.json(COMMANDS.appInfo));
  return {
    boards: new TauriBoardRepository(ipc),
    settings: new TauriSettingsPort(ipc),
    files: new TauriFilePort(ipc),
    workers: new TauriWorkerPort(options.workers, options.resourceBase),
    shell: new TauriShellPort(ipc),
    info: {
      kind: 'desktop',
      os: native.os,
      version: native.version,
      // Probing these needs the input pipeline (a later milestone); until then, claim nothing.
      features: { lowLatencyCanvas: false, predictedEvents: false },
    },
  };
}
