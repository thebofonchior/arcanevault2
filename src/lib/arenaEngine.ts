import type { ArenaKeyword } from '../types/arena';
import type { MatchHistoryEntry } from '../types/mtg';
import {
  ARENA_ROOM_CODE_RE,
  isValidArenaRoomCode,
  normalizeArenaRoomCode,
  sanitizeArenaImageUrl,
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
  scryfallId: string;
  image: string;
}

function buildTokenGridImageUrl(scryfallId: string): string {
  return `https://api.scryfall.com/cards/${encodeURIComponent(scryfallId)}?format=image&version=grid`;
}

export const ARENA_TOKEN_PRESETS: ArenaTokenPreset[] = [
  {
    id: 'treasure',
    name: 'Tesoro',
    typeLine: 'Token Artifact — Treasure',
    colors: [],
    oracleText: '{T}, Sacrifica questo artefatto: Aggiungi un mana di un qualsiasi colore.',
    badge: '🪙',
    scryfallId: 'b8e8c3b4-3b8d-48a4-b427-a2b8ac3e2f8b',
    image: buildTokenGridImageUrl('b8e8c3b4-3b8d-48a4-b427-a2b8ac3e2f8b'),
  },
  {
    id: 'clue',
    name: 'Indizio',
    typeLine: 'Token Artifact — Clue',
    colors: [],
    oracleText: '{2}, Sacrifica questo artefatto: Pesca una carta.',
    badge: '🔎',
    scryfallId: '306c8271-ddfc-45a4-bd23-bf31212f813d',
    image: buildTokenGridImageUrl('306c8271-ddfc-45a4-bd23-bf31212f813d'),
  },
  {
    id: 'food',
    name: 'Cibo',
    typeLine: 'Token Artifact — Food',
    colors: [],
    oracleText: '{2}, {T}, Sacrifica questo artefatto: Guadagni 3 punti vita.',
    badge: '🍖',
    scryfallId: 'dd703147-f546-45af-8511-2d108afd0ad2',
    image: buildTokenGridImageUrl('dd703147-f546-45af-8511-2d108afd0ad2'),
  },
  {
    id: 'blood',
    name: 'Sangue',
    typeLine: 'Token Artifact — Blood',
    colors: [],
    oracleText: '{1}, {T}, Scarta una carta, Sacrifica questo artefatto: Pesca una carta.',
    badge: '🩸',
    scryfallId: '92a3afe7-bd9f-43f9-adc3-4819e60dc7a5',
    image: buildTokenGridImageUrl('92a3afe7-bd9f-43f9-adc3-4819e60dc7a5'),
  },
  {
    id: 'soldier',
    name: 'Soldato',
    typeLine: 'Token Creature — Soldier',
    power: '1',
    toughness: '1',
    colors: ['W'],
    badge: '🛡️',
    scryfallId: 'a58c2fc3-c07f-4f06-a9d5-1d0fe3dbde1f',
    image: buildTokenGridImageUrl('a58c2fc3-c07f-4f06-a9d5-1d0fe3dbde1f'),
  },
  {
    id: 'goblin',
    name: 'Goblin',
    typeLine: 'Token Creature — Goblin',
    power: '1',
    toughness: '1',
    colors: ['R'],
    badge: '🔥',
    scryfallId: '0c7f299e-4774-4e8b-bb0e-db27d57d2621',
    image: buildTokenGridImageUrl('0c7f299e-4774-4e8b-bb0e-db27d57d2621'),
  },
  {
    id: 'zombie',
    name: 'Zombie',
    typeLine: 'Token Creature — Zombie',
    power: '2',
    toughness: '2',
    colors: ['B'],
    badge: '🧟',
    scryfallId: '5e16386a-d478-475b-8e9b-edef62cae02b',
    image: buildTokenGridImageUrl('5e16386a-d478-475b-8e9b-edef62cae02b'),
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
    scryfallId: '06a96ac2-94a4-4b1c-a3c5-add1a3112cb2',
    image: buildTokenGridImageUrl('06a96ac2-94a4-4b1c-a3c5-add1a3112cb2'),
  },
  {
    id: 'saproling',
    name: 'Saprolingio',
    typeLine: 'Token Creature — Saproling',
    power: '1',
    toughness: '1',
    colors: ['G'],
    badge: '🌿',
    scryfallId: '248ade83-ac57-42d6-985c-1e4cc3639f36',
    image: buildTokenGridImageUrl('248ade83-ac57-42d6-985c-1e4cc3639f36'),
  },
  {
    id: 'beast',
    name: 'Bestia',
    typeLine: 'Token Creature — Beast',
    power: '3',
    toughness: '3',
    colors: ['G'],
    badge: '🐾',
    scryfallId: '215c8aec-f26f-4777-aa90-252e537f5df9',
    image: buildTokenGridImageUrl('215c8aec-f26f-4777-aa90-252e537f5df9'),
  },
  {
    id: 'ape',
    name: 'Ape',
    typeLine: 'Token Creature — Ape',
    power: '3',
    toughness: '3',
    colors: ['G'],
    badge: '🦍',
    scryfallId: 'a73b0752-c59f-43de-a7c9-d952a2b59062',
    image: buildTokenGridImageUrl('a73b0752-c59f-43de-a7c9-d952a2b59062'),
  },
  {
    id: 'angel',
    name: 'Angelo',
    typeLine: 'Token Creature — Angel',
    power: '4',
    toughness: '4',
    colors: ['W'],
    oracleText: 'Flying',
    badge: '🪽',
    scryfallId: '1159d02c-0291-42de-91e6-e9a49d5ed968',
    image: buildTokenGridImageUrl('1159d02c-0291-42de-91e6-e9a49d5ed968'),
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
    scryfallId: '991a5840-adc7-45b5-8d5f-b24dae384bab',
    image: buildTokenGridImageUrl('991a5840-adc7-45b5-8d5f-b24dae384bab'),
  },
  {
    id: 'eldrazi_spawn',
    name: 'Eldrazi Spawn',
    typeLine: 'Token Creature — Eldrazi Spawn',
    power: '0',
    toughness: '1',
    colors: [],
    oracleText: 'Sacrifica questa creatura: Aggiungi {C}.',
    badge: '🐙',
    scryfallId: '96b0ffdf-351e-4b89-92f2-79b20420b3bc',
    image: buildTokenGridImageUrl('96b0ffdf-351e-4b89-92f2-79b20420b3bc'),
  },
  {
    id: 'octopus',
    name: 'Octopus',
    typeLine: 'Token Creature — Octopus',
    power: '8',
    toughness: '8',
    colors: ['U'],
    badge: '🌊',
    scryfallId: '19ac0a35-fae7-49f9-ae96-4406df992dc9',
    image: buildTokenGridImageUrl('19ac0a35-fae7-49f9-ae96-4406df992dc9'),
  },
  {
    id: 'thopter',
    name: 'Tottero',
    typeLine: 'Token Artifact Creature — Thopter',
    power: '1',
    toughness: '1',
    colors: [],
    oracleText: 'Flying',
    badge: '⚙️',
    scryfallId: 'bfd6132f-c96b-4ce0-ac4d-c46356afc767',
    image: buildTokenGridImageUrl('bfd6132f-c96b-4ce0-ac4d-c46356afc767'),
  },
];

const ITALIAN_TOKEN_SYNONYMS: Record<string, string> = {
  tesoro: 'treasure',
  indizio: 'clue',
  cibo: 'food',
  sangue: 'blood',
  soldato: 'soldier',
  spirito: 'spirit',
  saprolingio: 'saproling',
  bestia: 'beast',
  angelo: 'angel',
  drago: 'dragon',
  scimmia: 'ape',
  progenie: 'eldrazi spawn',
  piovra: 'octopus',
  polpo: 'octopus',
  tottero: 'thopter',
  costrutto: 'construct',
  vampiro: 'vampire',
  elfo: 'elf',
  fata: 'faerie',
  cavaliere: 'knight',
  lupo: 'wolf',
  ragno: 'spider',
  uccello: 'bird',
  insetto: 'insect',
  elementale: 'elemental',
  demone: 'demon',
  tritone: 'merfolk',
  scheletro: 'skeleton',
  serpente: 'snake',
  scoiattolo: 'squirrel',
  gatto: 'cat',
  cane: 'dog',
  umano: 'human',
  mago: 'wizard',
  guerriero: 'warrior',
  chierico: 'cleric',
  farabutto: 'rogue',
  pirata: 'pirate',
  dinosauro: 'dinosaur',
  draco: 'drake',
  sfinge: 'sphinx',
  idra: 'hydra',
  pianta: 'plant',
  mappa: 'map',
  rottame: 'junk',
  copia: 'copy',
  tramutante: 'sliver',
  orso: 'bear',
  elefante: 'elephant',
  gigante: 'giant',
  mostro: 'beast',
  diavolo: 'devil',
  ratto: 'rat',
  pipistrello: 'bat',
  corvo: 'bird',
  fenice: 'phoenix',
  unicorno: 'unicorn',
  pegaso: 'pegasus',
};

export interface ScryfallTokenSearchResult {
  scryfallId: string;
  name: string;
  typeLine: string;
  power?: string;
  toughness?: string;
  colors: string[];
  oracleText?: string;
  image: string;
  setName?: string;
}

export function normalizeItalianTokenQuery(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  if (ITALIAN_TOKEN_SYNONYMS[lower]) return ITALIAN_TOKEN_SYNONYMS[lower];
  return cleaned
    .split(/\s+/)
    .map((word) => ITALIAN_TOKEN_SYNONYMS[word.toLowerCase()] || word)
    .join(' ');
}

/**
 * Searches official MTG tokens via Scryfall API (`is:token`) with Italian→English
 * synonym expansion and strict image URL domain pinning.
 */
export async function searchScryfallTokens(
  rawQuery: string,
  signal?: AbortSignal
): Promise<ScryfallTokenSearchResult[]> {
  const translated = normalizeItalianTokenQuery(rawQuery);
  if (!translated || translated.length < 2) return [];

  const q = `is:token (${translated})`;
  const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&order=released&dir=desc`;
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (res.status === 404) return [];
  if (!res.ok) {
    throw new Error(`Scryfall token search HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    data?: Array<{
      id?: string;
      name?: string;
      type_line?: string;
      power?: string;
      toughness?: string;
      colors?: string[];
      oracle_text?: string;
      set_name?: string;
      image_uris?: {
        grid?: string;
        display?: string;
        jpeg?: string;
        thumb?: string;
        normal?: string;
        large?: string;
        small?: string;
      };
      card_faces?: Array<{
        name?: string;
        type_line?: string;
        power?: string;
        toughness?: string;
        colors?: string[];
        oracle_text?: string;
        image_uris?: {
          grid?: string;
          display?: string;
          jpeg?: string;
          thumb?: string;
          normal?: string;
          large?: string;
          small?: string;
        };
      }>;
    }>;
  };

  const pickTokenImageUri = (u?: {
    grid?: string;
    display?: string;
    jpeg?: string;
    thumb?: string;
    normal?: string;
    large?: string;
    small?: string;
  }): string | undefined =>
    u?.grid || u?.display || u?.jpeg || u?.normal || u?.large || u?.thumb || u?.small;

  const results: ScryfallTokenSearchResult[] = [];
  const seenKeys = new Set<string>();
  for (const item of json.data || []) {
    const rootImg = pickTokenImageUri(item.image_uris);
    const face = rootImg ? item : item.card_faces?.[0];
    const candidateImg = rootImg || pickTokenImageUri(face?.image_uris) || (item.id ? buildTokenGridImageUrl(item.id) : undefined);
    const safeImage = sanitizeArenaImageUrl(candidateImg);
    if (!safeImage || !item.id) continue;
    const name = (face?.name || item.name || 'Token').trim();
    const typeLine = (face?.type_line || item.type_line || 'Token Creature').trim();
    const power = face?.power ?? item.power;
    const toughness = face?.toughness ?? item.toughness;
    const colors = Array.isArray(face?.colors ?? item.colors)
      ? (face?.colors ?? item.colors ?? []).filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c))
      : [];
    const oracleText = (face?.oracle_text || item.oracle_text || '').trim() || undefined;
    const dedupeKey = `${name.toLowerCase()}|${power || ''}/${toughness || ''}|${colors.join('')}|${safeImage}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    results.push({
      scryfallId: item.id,
      name,
      typeLine,
      power,
      toughness,
      colors,
      oracleText,
      image: safeImage,
      setName: item.set_name,
    });
    if (results.length >= 16) break;
  }
  return results;
}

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
