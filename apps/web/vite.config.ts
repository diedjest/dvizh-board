import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { resolveReactThroughUi } from '../../scripts/vite-react-through-ui';

export default defineConfig({
  plugins: [react(), resolveReactThroughUi()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
});
