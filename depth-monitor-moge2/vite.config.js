import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5176,
    allowedHosts: ['.loca.lt'],
    proxy: {
      '/relay': {
        target: 'http://127.0.0.1:7861',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/relay/, ''),
      },
    },
  },
});
