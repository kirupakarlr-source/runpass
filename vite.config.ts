import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

const lan = process.env.LAN === '1';
const apiPort = Number(process.env.API_PORT ?? 4000);

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(lan ? [basicSsl()] : [])],
  optimizeDeps: { exclude: ['harfbuzzjs'] }, // it loads its own .wasm file from next to it
  cacheDir: process.env.VITE_CACHE_DIR ?? 'node_modules/.vite', // phone server keeps its own cache
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    host: lan ? '0.0.0.0' : 'localhost',
    allowedHosts: lan ? ['.local'] : undefined, // iPhone: https://<mac-name>.local:5443
    proxy: { '/api': { target: `http://localhost:${apiPort}`, xfwd: true } },
  },
});
