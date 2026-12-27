import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Stamps a deterministic SHA-256 build hash + entry JS/CSS precache list into dist/sw.js for safe PWA offline boot & cache rotation */
function stampServiceWorkerVersion(): Plugin {
  return {
    name: 'arcane-vault-sw-version',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swDist = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swDist)) return;
      const entryAssets: string[] = [];
      const indexHtmlPath = path.join(distDir, 'index.html');
      const html = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, 'utf8') : '';
      if (html) {
        const assetRe = /(?:src|href)=["'](\/assets\/[^"'?#]+\.(?:js|css))["']/gi;
        let m: RegExpExecArray | null;
        while ((m = assetRe.exec(html)) !== null) {
          if (m[1] && !entryAssets.includes(m[1])) {
            entryAssets.push(m[1]);
          }
        }
      }
      let raw = fs.readFileSync(swDist, 'utf8');
      const hash = crypto
        .createHash('sha256')
        .update(html)
        .update('\0')
        .update(raw)
        .digest('hex')
        .slice(0, 10);
      if (raw.includes('__SW_BUILD_HASH__')) {
        raw = raw.replace(/__SW_BUILD_HASH__/g, hash);
      }
      if (raw.includes('/* __SW_PRECACHE_ASSETS__ */ []')) {
        raw = raw.replace(/\/\* __SW_PRECACHE_ASSETS__ \*\/ \[\]/g, JSON.stringify(entryAssets));
      }
      fs.writeFileSync(swDist, raw, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), stampServiceWorkerVersion()],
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
    target: 'es2022',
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
