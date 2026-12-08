import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:7000',
      '/live': 'http://127.0.0.1:7000',
      '/movie': 'http://127.0.0.1:7000',
      '/series': 'http://127.0.0.1:7000',
      '/play': 'http://127.0.0.1:7000',
      '/manifest.json': 'http://127.0.0.1:7000'
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          echarts: ['echarts'],
          hls: ['hls.js']
        }
      }
    }
  }
});
