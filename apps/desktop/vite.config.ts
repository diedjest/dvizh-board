import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { resolveReactThroughUi } from '../../scripts/vite-react-through-ui.ts';

// Tauri expects a fixed dev-server port (see src-tauri/tauri.conf.json `build.devUrl`).
export default defineConfig({
  plugins: [react(), resolveReactThroughUi()],
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: { target: 'es2023' },
});
