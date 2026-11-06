import { createWebPlatform } from '@dvizh/platform-web';
import { mountApp } from '@dvizh/ui';
import './style.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Missing #root element');
}

// Development only: `/?harness=render`, `/?harness=background`, `/?harness=engine` or `/?harness=s1`
// (the Spike S1 low-latency page) mounts the render core (or the board engine) on its own, without the React app, so the Playwright tests can
// count frames, take screenshots, read canvases and drive input.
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
} else if (harness === 'engine') {
  void import('./harness/engine-harness').then(({ mountEngineHarness }) =>
    mountEngineHarness(container),
  );
} else if (harness === 's1') {
  void import('./harness/s1-harness').then(({ mountS1Harness }) => mountS1Harness(container));
} else {
  mountApp(container, { platform: createWebPlatform(), dev: import.meta.env.DEV });
}
