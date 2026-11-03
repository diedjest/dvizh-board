import { createTauriPlatform } from '@dvizh/platform-tauri';
import { mountApp } from '@dvizh/ui';
import './style.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Missing #root element');
}
// The shell answers the first call asynchronously (OS and version), so the UI takes a promise.
mountApp(container, { platform: createTauriPlatform() });

// Development only: `VITE_DVIZH_SMOKE=1 pnpm dev:desktop` runs the storage smoke path. The
// `DEV` guard makes the bundler drop this branch, and the smoke module with it, from production.
if (import.meta.env.DEV && import.meta.env['VITE_DVIZH_SMOKE'] === '1') {
  void import('./dev-smoke').then(({ startSmoke }) => startSmoke());
}

// Development only: the S4 spike and the kill-loop (`scripts/`) run jobs inside the real app. A job
// runs only when the preferences hold a `devHarness` key, which the scripts write into a throwaway
// data directory; a normal launch does nothing. Dropped from production bundles like the smoke path.
if (import.meta.env.DEV) {
  void import('./dev-harness').then(({ maybeRunHarness }) => maybeRunHarness());
}
