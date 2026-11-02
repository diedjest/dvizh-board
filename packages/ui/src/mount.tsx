import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Placeholder } from './Placeholder';

export interface MountedApp {
  unmount(): void;
}

/**
 * Mounts the React application into `container`. Composition roots (`apps/*`) call this
 * instead of importing React themselves (§5.1 rule 4: only `ui` imports `react`).
 */
export function mountApp(container: HTMLElement): MountedApp {
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <Placeholder />
    </StrictMode>,
  );
  return { unmount: () => root.unmount() };
}
