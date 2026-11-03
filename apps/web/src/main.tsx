import { createWebPlatform } from '@dvizh/platform-web';
import { mountApp } from '@dvizh/ui';
import './style.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Missing #root element');
}

// Development only: `/?harness=render` mounts the render core on its own, without the React app, so
// the Playwright tests can count frames and read canvases. The `DEV` guard makes the bundler drop
// this branch, and the harness module with it, from production builds.
if (
  import.meta.env.DEV &&
  new URLSearchParams(window.location.search).get('harness') === 'render'
) {
  void import('./harness/render-harness').then(({ mountRenderHarness }) =>
    mountRenderHarness(container),
  );
} else {
  mountApp(container, { platform: createWebPlatform() });
}
