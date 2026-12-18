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
  let activationTriggeredInBackground = false;

  const queueWaitingActivation = (worker: ServiceWorker | null) => {
    if (!worker) return;
    pendingWaitingWorker = worker;
  };

  const activateWaitingWorker = () => {
    if (!pendingWaitingWorker) return;
    const target = pendingWaitingWorker;
    pendingWaitingWorker = null;
    activationTriggeredInBackground = true;
    try {
      target.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      // Non-fatal
    }
  };

  // Promote waiting Service Worker cleanly when tab backgrounds or closes so active sessions
  // never suffer mid-session ChunkLoadError while updates never stall indefinitely in waiting.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      activateWaitingWorker();
    }
  });
  window.addEventListener('pagehide', activateWaitingWorker);

  let controllerChangeHandled = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controllerChangeHandled) return;
    controllerChangeHandled = true;
    if (navigator.onLine === false) return;
    try {
      const now = Date.now();
      const last = Number(sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
      if (Number.isFinite(last) && last > 0 && Math.abs(now - last) < SW_RELOAD_COOLDOWN_MS) {
        return;
      }
      sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(now));
      if (activationTriggeredInBackground && document.visibilityState === 'hidden') {
        const onVisible = () => {
          if (document.visibilityState === 'visible') {
            document.removeEventListener('visibilitychange', onVisible);
            window.location.reload();
          }
        };
        document.addEventListener('visibilitychange', onVisible);
        return;
      }
      window.location.reload();
    } catch {
      // Avoid reload loops when sessionStorage is unavailable
    }
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          queueWaitingActivation(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              queueWaitingActivation(reg.waiting || installing);
            }
          });
        });
      })
      .catch(() => {
        // Non-fatal: app works fully without Service Worker
      });
  });
}
