import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api/spellbook': {
        target: 'https://backend.commanderspellbook.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/spellbook/, ''),
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (!norm.includes('/node_modules/')) return undefined;
          if (norm.includes('/@firebase/firestore') || norm.includes('/firebase/firestore')) {
            return 'firebase-firestore';
          }
          if (norm.includes('/@firebase/') || norm.includes('/firebase/')) {
            return 'firebase-auth';
          }
          if (norm.includes('/lucide-react/')) {
            return 'icons';
          }
          if (
            norm.includes('/react/') ||
            norm.includes('/react-dom/') ||
            norm.includes('/scheduler/') ||
            norm.includes('/react-router') ||
            norm.includes('/zustand/')
          ) {
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
});
