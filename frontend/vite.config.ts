import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backendTarget = `http://127.0.0.1:${process.env.VITE_BACKEND_PORT || '3001'}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5188,
    strictPort: true,
    proxy: {
      '/api': {
        target: backendTarget,
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
      },
      '/downloads': {
        target: backendTarget,
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
      },
      '/socket.io': {
        target: backendTarget,
        ws: true,
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
      },
    },
  },
});
