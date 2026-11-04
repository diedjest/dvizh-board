import { createWebPlatform } from '@dvizh/platform-web';
import { mountApp } from '@dvizh/ui';
import './style.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Missing #root element');
}

// Development only: `/?harness=render` or `/?harness=background` mounts the render core on its own,
// without the React app, so the Playwright tests can count frames, take screenshots and read canvases.
// The `DEV` guard makes the bundler drop this branch, and the harness modules with it, from
// production builds.
const harness = import.meta.env.DEV
  ? new URLSearchParams(window.location.search).get('harness')
  : null;
if (harness === 'render') {
  void import('./harness/render-harness').then(({ mountRenderHarness }) =>
    mountRenderHarness(container),
  );
} else if (harness === 'background') {
  void import('./harness/background-harness').then(({ mountBackgroundHarness }) =>
    mountBackgroundHarness(container),
  );
} else {
  mountApp(container, { platform: createWebPlatform() });
}
