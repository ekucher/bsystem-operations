import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        // Host лишається адресою браузера: API порівнює його з Origin
        // (requireSameOrigin), і з підміною вихід і підтвердження дають 403.
      },
    },
  },
});
