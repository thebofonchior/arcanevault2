const CHUNK_RELOAD_GUARD_KEY = 'av2_chunk_reload_ts';
const RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; message?: unknown };
  const name = typeof err.name === 'string' ? err.name : '';
  const msg = typeof err.message === 'string' ? err.message : '';
  return (
    name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk|Unable to preload CSS/i.test(
      msg
    )
  );
}

/**
 * Triggers a single guarded reload after a post-deploy lazy chunk mismatch,
 * preventing infinite reload loops via a 30s sessionStorage cooldown, bailing out when offline,
 * and coordinating SKIP_WAITING with any waiting Service Worker before reloading.
 */
export function attemptSafeChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY) || '0');
    if (Number.isFinite(last) && last > 0 && Math.abs(now - last) < RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));

    const doReload = () => {
      window.location.reload();
    };

    const swContainer = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (swContainer && typeof swContainer.getRegistration === 'function') {
      let reloaded = false;
      const reloadOnce = () => {
        if (reloaded) return;
        reloaded = true;
        doReload();
      };
      const fallbackTimer = window.setTimeout(reloadOnce, 600);
      swContainer
        .getRegistration()
        .then((reg) => {
          if (reg?.waiting) {
            swContainer.addEventListener(
              'controllerchange',
              () => {
                window.clearTimeout(fallbackTimer);
                reloadOnce();
              },
              { once: true }
            );
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            return;
          }
          window.clearTimeout(fallbackTimer);
          reloadOnce();
        })
        .catch(() => {
          window.clearTimeout(fallbackTimer);
          reloadOnce();
        });
      return true;
    }

    doReload();
    return true;
  } catch {
    // Avoid infinite reload loops when sessionStorage is unavailable (Safari Private / restricted webviews)
  }
  return false;
}
