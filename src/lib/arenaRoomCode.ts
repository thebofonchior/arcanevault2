/**
 * Lightweight Arena room-code & format validation helpers kept separate from
 * `shared/arenaEngine.js` (113 KB) so global nav/invite bundles stay minimal.
 */

export const ARENA_ROOM_CODE_RE = /^[A-Z2-9]{6}$/;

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
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function isValidArenaRoomCode(raw: string): boolean {
  return ARENA_ROOM_CODE_RE.test(normalizeArenaRoomCode(raw));
}
