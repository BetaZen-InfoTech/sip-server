import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Dev server proxies the admin API on loopback; production is served by Nginx (same origin).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // The Documentation Center bundles ../../docs/*.md; the dev server must be allowed to read them.
    fs: { allow: ['../..'] },
    proxy: { '/admin/v1': { target: 'http://127.0.0.1:3001', changeOrigin: false } },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // No inline scripts/styles so the strict CSP (script-src 'self') holds.
    assetsInlineLimit: 0,
  },
});
