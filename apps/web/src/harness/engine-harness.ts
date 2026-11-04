/**
 * Development and test harness for the board engine (M05a). Open `/?harness=engine` on the dev
 * server. It creates a throwaway board in IndexedDB, opens a `BoardEngine` on it, mounts the engine
 * over the whole page, and exposes `window.__dvizhEngineHarness`. The engine itself sets
 * `window.__dvizh` (a dev build passes `dev: true`), which is what the Playwright tests drive.
 *
 * It is imported dynamically behind `import.meta.env.DEV`, so production bundles contain neither
 * this file nor `window.__dvizh`. It shows no text.
 */
import { BoardEngine, BoardLibrary, type EngineErrorSite } from '@dvizh/engine';
import { createWebPlatform } from '@dvizh/platform-web';
import { createSchemaRegistry } from '@dvizh/schema';

export interface EngineHarness {
  readonly ready: true;
  /** Errors the engine reported, as text. */
  readonly errors: string[];
  dispose(): Promise<void>;
}

declare global {
  interface Window {
    __dvizhEngineHarness?: EngineHarness;
  }
}

export async function mountEngineHarness(container: HTMLElement): Promise<void> {
  const errors: string[] = [];
  const platform = createWebPlatform();
  const library = new BoardLibrary(platform);
  const id = await library.create('Engine harness');
  const session = await platform.boards.open(id);

  container.style.position = 'fixed';
  container.style.inset = '0';
  const host = document.createElement('div');
  host.dataset['testid'] = 'engine-host';
  host.style.position = 'absolute';
  host.style.inset = '0';
  container.append(host);

  const engine = await BoardEngine.open(
    { platform, registries: { schema: createSchemaRegistry() }, board: session },
    {
      initialPageTitle: 'Page 1',
      dev: import.meta.env.DEV,
      onError: (error: unknown, site: EngineErrorSite) => {
        errors.push(`${site}: ${error instanceof Error ? error.message : String(error)}`);
      },
    },
  );
  engine.mount(host);

  window.__dvizhEngineHarness = {
    ready: true,
    errors,
    dispose: async () => {
      await engine.dispose();
      host.remove();
      await library.delete(id);
    },
  };
}
