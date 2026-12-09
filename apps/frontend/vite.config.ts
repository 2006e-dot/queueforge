import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwind()],
  server: {
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:4000', '/docs': 'http://127.0.0.1:4000' },
  },
});
