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
