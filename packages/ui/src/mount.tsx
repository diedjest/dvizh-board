import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Platform } from '@dvizh/platform';
import { App } from './App';
import { applyInitialTheme } from './appearance';
import './ui.css';

export interface MountedApp {
  unmount(): void;
}

export interface MountOptions {
  /** The host's platform, or a promise of it (the desktop builds its platform asynchronously). */
  readonly platform: Platform | Promise<Platform>;
  /** A development build: the engine exposes itself as `window.__dvizh` for tests. */
  readonly dev?: boolean;
}

/**
 * Mounts the React application into `container`. Composition roots (`apps/*`) call this
 * instead of importing React themselves (§5.1 rule 4: only `ui` imports `react`).
 */
export function mountApp(container: HTMLElement, options: MountOptions): MountedApp {
  applyInitialTheme(document.documentElement);
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <App
        platform={options.platform}
        lifecycle={{ window, document }}
        dev={options.dev === true}
      />
    </StrictMode>,
  );
  return { unmount: () => root.unmount() };
}
