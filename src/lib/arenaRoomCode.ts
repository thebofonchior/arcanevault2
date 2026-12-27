/**
 * Lightweight Arena room-code & format validation helpers kept separate from
 * `shared/arenaEngine.js` (113 KB) so global nav/invite bundles stay minimal.
 */

export const ARENA_ROOM_CODE_RE = /^AR-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/;

export const ARENA_ALLOWED_FORMATS = new Set([
  'Commander',
  'Historic Brawl',
  'Duel Commander',
  'Pauper Commander',
  'Standard',
  'Modern',
  'Pioneer',
  'Pauper',
  'Legacy',
  'Vintage',
  'Premodern',
  'Brawl',
  'Oathbreaker',
  'Casual',
]);

export function normalizeArenaRoomCode(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const body = cleaned.startsWith('AR') ? cleaned.slice(2) : cleaned;
  if (body.length !== 8) return String(raw || '').trim().toUpperCase();
  return `AR-${body.slice(0, 4)}-${body.slice(4, 8)}`;
}

export function isValidArenaRoomCode(raw: string): boolean {
  return ARENA_ROOM_CODE_RE.test(normalizeArenaRoomCode(raw));
}
