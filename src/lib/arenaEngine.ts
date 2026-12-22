import type { ArenaKeyword } from '../types/arena';
import type { MatchHistoryEntry } from '../types/mtg';
import {
  ARENA_ROOM_CODE_RE,
  isValidArenaRoomCode,
  normalizeArenaRoomCode,
} from '../../shared/arenaEngine.js';

export * from '../../shared/arenaEngine.js';

export const ARENA_KEYWORD_LABELS: Record<ArenaKeyword, string> = {
  flying: 'Volare',
  reach: 'Raggiungere',
  first_strike: 'Att. Improvviso',
  double_strike: 'Doppio Att.',
  deathtouch: 'Tocco Letale',
  lifelink: 'Legame Vitale',
  trample: 'Travolgere',
  vigilance: 'Cautela',
  haste: 'Rapidità',
  indestructible: 'Indistruttibile',
  menace: 'Minaccia',
  defender: 'Difensore',
  hexproof: 'Anti-Malocchio',
  ward: 'Egida',
  flash: 'Lampo',
};

export interface ArenaTokenPreset {
  id: string;
  name: string;
  typeLine: string;
  power?: string;
  toughness?: string;
  colors: string[];
  oracleText?: string;
  badge: string;
}

export const ARENA_TOKEN_PRESETS: ArenaTokenPreset[] = [
  {
    id: 'treasure',
    name: 'Tesoro',
    typeLine: 'Token Artifact — Treasure',
    colors: [],
    oracleText: '{T}, Sacrifica questo artefatto: Aggiungi un mana di un qualsiasi colore.',
    badge: '🪙',
  },
  {
    id: 'clue',
    name: 'Indizio',
    typeLine: 'Token Artifact — Clue',
    colors: [],
    oracleText: '{2}, Sacrifica questo artefatto: Pesca una carta.',
    badge: '🔎',
  },
  {
    id: 'food',
    name: 'Cibo',
    typeLine: 'Token Artifact — Food',
    colors: [],
    oracleText: '{2}, {T}, Sacrifica questo artefatto: Guadagni 3 punti vita.',
    badge: '🍖',
  },
  {
    id: 'blood',
    name: 'Sangue',
    typeLine: 'Token Artifact — Blood',
    colors: [],
    oracleText: '{1}, {T}, Scarta una carta, Sacrifica questo artefatto: Pesca una carta.',
    badge: '🩸',
  },
  {
    id: 'soldier',
    name: 'Soldato',
    typeLine: 'Token Creature — Soldier',
    power: '1',
    toughness: '1',
    colors: ['W'],
    badge: '🛡️',
  },
  {
    id: 'goblin',
    name: 'Goblin',
    typeLine: 'Token Creature — Goblin',
    power: '1',
    toughness: '1',
    colors: ['R'],
    badge: '🔥',
  },
  {
    id: 'zombie',
    name: 'Zombie',
    typeLine: 'Token Creature — Zombie',
    power: '2',
    toughness: '2',
    colors: ['B'],
    badge: '🧟',
  },
  {
    id: 'spirit',
    name: 'Spirito',
    typeLine: 'Token Creature — Spirit',
    power: '1',
    toughness: '1',
    colors: ['W'],
    oracleText: 'Flying',
    badge: '👻',
  },
  {
    id: 'saproling',
    name: 'Saprolingio',
    typeLine: 'Token Creature — Saproling',
    power: '1',
    toughness: '1',
    colors: ['G'],
    badge: '🌿',
  },
  {
    id: 'beast',
    name: 'Bestia',
    typeLine: 'Token Creature — Beast',
    power: '3',
    toughness: '3',
    colors: ['G'],
    badge: '🐾',
  },
  {
    id: 'angel',
    name: 'Angelo',
    typeLine: 'Token Creature — Angel',
    power: '4',
    toughness: '4',
    colors: ['W'],
    oracleText: 'Flying, Vigilance',
    badge: '🪽',
  },
  {
    id: 'dragon',
    name: 'Drago',
    typeLine: 'Token Creature — Dragon',
    power: '5',
    toughness: '5',
    colors: ['R'],
    oracleText: 'Flying',
    badge: '🐉',
  },
];

export const ARENA_QUICK_EMOTES = [
  '👋 Ciao! Buona partita!',
  '⏳ In risposta!',
  '✅ Passo / Si risolve',
  '🔥 Bella giocata!',
  '🤔 Fammi leggere un attimo...',
  '🤝 GG! Gran partita!',
] as const;

export const ARENA_COUNTER_PRESETS = [
  { key: '+1/+1', label: '+1/+1', tone: 'emerald' },
  { key: '-1/-1', label: '-1/-1', tone: 'rose' },
  { key: 'loyalty', label: 'Fedeltà', tone: 'amber' },
  { key: 'charge', label: 'Carica', tone: 'sky' },
  { key: 'shield', label: 'Scudo', tone: 'indigo' },
  { key: 'stun', label: 'Stordim.', tone: 'purple' },
  { key: 'lore', label: 'Storia', tone: 'amber' },
] as const;

export function buildArenaRoomInviteUrl(roomCode: string): string {
  const norm = normalizeArenaRoomCode(roomCode);
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://arcanevault2.arcanevault-app.workers.dev';
  return `${origin}/arena/${encodeURIComponent(norm)}`;
}

export function extractArenaRoomCodeFromInput(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const match = trimmed.toUpperCase().match(/AR-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}/);
  if (match && ARENA_ROOM_CODE_RE.test(match[0])) {
    return match[0];
  }
  const norm = normalizeArenaRoomCode(trimmed);
  return isValidArenaRoomCode(norm) ? norm : '';
}

export interface HeadToHeadRecord {
  opponentName: string;
  played: number;
  wins: number;
  losses: number;
  onlinePlayed: number;
  lastPlayedAt: number;
}

/**
 * Computes head-to-head statistics vs friends/opponents from `meta.matchHistory`.
 */
export function computeArenaHeadToHeadStats(
  matchHistory: MatchHistoryEntry[],
  myDisplayName: string
): {
  totalMatches: number;
  onlineMatches: number;
  myWins: number;
  opponents: HeadToHeadRecord[];
} {
  const myNorm = String(myDisplayName || '').trim().toLowerCase();
  const map = new Map<string, HeadToHeadRecord>();
  let totalMatches = 0;
  let onlineMatches = 0;
  let myWins = 0;

  for (const m of matchHistory || []) {
    if (!m || !Array.isArray(m.players) || m.players.length < 2) continue;
    totalMatches += 1;
    const isOnline =
      String(m.notes || '').includes('[Arena Online') ||
      String(m.format || '').toLowerCase().includes('arena');
    if (isOnline) onlineMatches += 1;

    const winnerNorm = String(m.winnerName || '').trim().toLowerCase();
    const iWon = Boolean(myNorm && winnerNorm === myNorm);
    if (iWon) myWins += 1;

    for (const p of m.players) {
      const pName = String(p?.name || '').trim();
      if (!pName) continue;
      const pNorm = pName.toLowerCase();
      if (myNorm && pNorm === myNorm) continue;

      const cur = map.get(pNorm) || {
        opponentName: pName,
        played: 0,
        wins: 0,
        losses: 0,
        onlinePlayed: 0,
        lastPlayedAt: 0,
      };
      cur.played += 1;
      if (isOnline) cur.onlinePlayed += 1;
      if (iWon) cur.wins += 1;
      else if (winnerNorm === pNorm) cur.losses += 1;
      if ((m.date || 0) > cur.lastPlayedAt) cur.lastPlayedAt = m.date || 0;
      map.set(pNorm, cur);
    }
  }

  const opponents = Array.from(map.values()).sort(
    (a, b) => b.played - a.played || b.lastPlayedAt - a.lastPlayedAt
  );

  return { totalMatches, onlineMatches, myWins, opponents };
}
