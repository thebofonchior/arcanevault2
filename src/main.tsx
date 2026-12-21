import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { attemptSafeChunkReload } from './lib/chunkRecovery';

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (ev) => {
    ev.preventDefault();
    attemptSafeChunkReload();
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

const SW_RELOAD_GUARD_KEY = 'av2_sw_ctrl_reload_ts';
const SW_RELOAD_COOLDOWN_MS = 30_000;

if (import.meta.env.PROD && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let pendingWaitingWorker: ServiceWorker | null = null;
  let userApprovedReload = false;

  const notifyUpdateAvailable = (worker: ServiceWorker | null) => {
    if (!worker) return;
    pendingWaitingWorker = worker;
    window.dispatchEvent(
      new CustomEvent('av2:sw-update-available', {
        detail: {
          applyUpdate: () => {
            if (!pendingWaitingWorker) {
              window.location.reload();
              return;
            }
            const target = pendingWaitingWorker;
            pendingWaitingWorker = null;
            userApprovedReload = true;
            try {
              target.postMessage({ type: 'SKIP_WAITING' });
            } catch {
              window.location.reload();
            }
          },
        },
      })
    );
  };

  let controllerChangeHandled = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controllerChangeHandled) return;
    controllerChangeHandled = true;
    if (navigator.onLine === false) return;
    // Only reload automatically when the user explicitly clicked "Aggiorna", never mid-session!
    if (!userApprovedReload) {
      window.dispatchEvent(
        new CustomEvent('av2:sw-update-available', {
          detail: { applyUpdate: () => window.location.reload() },
        })
      );
      return;
    }
    try {
      const now = Date.now();
      const last = Number(sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
      if (Number.isFinite(last) && last > 0 && Math.abs(now - last) < SW_RELOAD_COOLDOWN_MS) {
        return;
      }
      sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(now));
      window.location.reload();
    } catch {
      window.location.reload();
    }
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          notifyUpdateAvailable(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              notifyUpdateAvailable(reg.waiting || installing);
            }
          });
        });
      })
      .catch(() => {
        // Non-fatal: app works fully without Service Worker
      });
  });
}
