const CHUNK_RELOAD_GUARD_KEY = 'av2_chunk_reload_ts';
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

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
 * preventing infinite reload loops via a 30s sessionStorage cooldown.
 */
export function attemptSafeChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY) || '0');
    if (!Number.isFinite(last) || Date.now() - last > CHUNK_RELOAD_COOLDOWN_MS) {
      sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(Date.now()));
      window.location.reload();
      return true;
    }
  } catch {
    // Avoid infinite reload loops when sessionStorage is unavailable (Safari Private / restricted webviews)
  }
  return false;
}
