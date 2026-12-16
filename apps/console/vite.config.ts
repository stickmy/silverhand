import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

const apiOrigin = process.env.CONSOLE_API_ORIGIN ?? 'http://127.0.0.1:8080';

export default defineConfig({
  base: '/console/',
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
  plugins: [react(), tailwindcss()],
  server: {
    port: 4175,
    strictPort: false,
    proxy: {
      '/console/api': {
        target: apiOrigin,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
  },
});
