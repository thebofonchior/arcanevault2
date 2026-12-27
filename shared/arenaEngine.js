/**
 * Shared deterministic MTG Online Arena game engine.
 * Used identically by:
 * 1) Cloudflare Durable Object (`ArenaRoom`) for authoritative multiplayer rooms with Fog-of-War
 * 2) Frontend Solo / Practice tabletop mode (works offline & in Demo mode)
 * 3) Automated unit tests (`tests/arena.test.ts`)
 *
 * Zero external dependencies — pure standard ES2022 JS.
 */

export const ARENA_PHASES = [
  'untap',
  'upkeep',
  'draw',
  'main1',
  'combat_begin',
  'combat_attackers',
  'combat_blockers',
  'combat_damage',
  'main2',
  'end',
];

export const ARENA_PHASE_LABELS = {
  untap: 'STAP',
  upkeep: 'Mantenimento',
  draw: 'Pesca',
  main1: 'Principale 1',
  combat_begin: 'Inizio Combattimento',
  combat_attackers: 'Attaccanti',
  combat_blockers: 'Bloccanti',
  combat_damage: 'Danni',
  main2: 'Principale 2',
  end: 'Fine Turno',
};

export const ARENA_PHASE_SHORT_LABELS = {
  untap: 'STAP',
  upkeep: 'MANT',
  draw: 'PESCA',
  main1: 'MAIN 1',
  combat_begin: 'COMB',
  combat_attackers: 'ATT',
  combat_blockers: 'BLOC',
  combat_damage: 'DANNI',
  main2: 'MAIN 2',
  end: 'FINE',
};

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

export const ARENA_PLAYER_COLORS = [
  '#818cf8', // Indigo
  '#34d399', // Emerald
  '#fbbf24', // Amber
  '#f472b6', // Pink
];

export const ARENA_ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ARENA_ROOM_CODE_RE = /^AR-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/;
const SCRYFALL_IMAGE_RE =
  /^https:\/\/(cards\.scryfall\.io|api\.scryfall\.com|c1\.scryfall\.com|c2\.scryfall\.com)\/[A-Za-z0-9._~:/?#!$&'()*+,;=%|-]+$/;

const MAX_LOG_ENTRIES = 160;
const MAX_PINGS = 12;
const PING_TTL_MS = 4500;
const MAX_DECK_CARDS = 250;
const MAX_BATTLEFIELD_PER_PLAYER = 150;
const MAX_STACK_ITEMS = 40;
const MANA_COLORS = ['W', 'U', 'B', 'R', 'G', 'C'];

export function createEmptyManaPool() {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function normalizeArenaRoomCode(raw) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const body = cleaned.startsWith('AR') ? cleaned.slice(2) : cleaned;
  if (body.length !== 8) return String(raw || '').trim().toUpperCase();
  return `AR-${body.slice(0, 4)}-${body.slice(4, 8)}`;
}

export function isValidArenaRoomCode(raw) {
  return ARENA_ROOM_CODE_RE.test(normalizeArenaRoomCode(raw));
}

export function generateArenaRoomCode(rng) {
  let out = '';
  const alphabetLen = ARENA_ROOM_CODE_ALPHABET.length;
  if (typeof rng === 'function') {
    for (let i = 0; i < 8; i++) {
      const idx = Math.floor(Math.max(0, Math.min(0.999999, Number(rng()) || 0)) * alphabetLen);
      out += ARENA_ROOM_CODE_ALPHABET[idx];
    }
  } else {
    if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
      throw new Error('CSPRNG crypto.getRandomValues unavailable');
    }
    // Unbiased rejection sampling using randomInt (eliminates modulo bias on 31-char alphabet)
    for (let i = 0; i < 8; i++) {
      out += ARENA_ROOM_CODE_ALPHABET[randomInt(alphabetLen)];
    }
  }
  return `AR-${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

const DANGEROUS_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);
const MAX_PERMANENT_COUNTER_TYPES = 16;
const MAX_COMMANDER_DAMAGE_KEYS = 12;
const ELIMINATED_ALLOWED_ACTIONS = new Set([
  'send_chat',
  'ping_target',
  'leave_room',
  'roll_dice',
  'flip_coin',
  'rematch',
  'declare_winner',
  'cancel_library_modal',
]);

function clampStr(v, maxLen, fallback = '') {
  const s = typeof v === 'string' ? v.trim() : '';
  return (s || fallback).slice(0, maxLen);
}

function clampInt(v, min, max, fallback = 0) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampPos(v, min, max, fallback = 50) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(min, Math.min(max, n)) * 10) / 10;
}

function nextPermanentZIndex(player) {
  let maxZ = 0;
  for (const b of player.battlefield || []) {
    if (typeof b.zIndex === 'number' && b.zIndex > maxZ) maxZ = b.zIndex;
  }
  return maxZ + 1;
}

function normalizeBattlefieldZIndices(player) {
  const ordered = [...(player.battlefield || [])].sort(
    (a, b) => (Number(a.zIndex) || 0) - (Number(b.zIndex) || 0)
  );
  ordered.forEach((p, idx) => {
    p.zIndex = idx + 1;
  });
}

function computeNextPermanentPosition(player, row, cardName, isToken = false) {
  const bf = player.battlefield || [];
  if (row === 'lands' || isToken) {
    const normName = String(cardName || '').trim().toLowerCase();
    if (normName) {
      let lastMatch = null;
      for (let i = bf.length - 1; i >= 0; i--) {
        const b = bf[i];
        if (
          b.row === row &&
          !b.faceDown &&
          String(b.card?.name || '').trim().toLowerCase() === normName &&
          typeof b.posX === 'number' &&
          typeof b.posY === 'number'
        ) {
          lastMatch = b;
          break;
        }
      }
      if (lastMatch) {
        return {
          posX: clampPos(lastMatch.posX + 2.0, 6, 94, 12),
          posY: clampPos(lastMatch.posY + 2.3, 12, 88, row === 'lands' ? 80 : 24),
        };
      }
    }
  }

  const bandRows =
    row === 'lands'
      ? [80, 68, 86]
      : row === 'other'
        ? [51, 36, 64]
        : [21, 38, 14];
  const cols = [9, 20.5, 32, 43.5, 55, 66.5, 78, 89.5];

  for (const y of bandRows) {
    for (const x of cols) {
      const occupied = bf.some(
        (b) =>
          typeof b.posX === 'number' &&
          typeof b.posY === 'number' &&
          Math.abs(b.posX - x) < 7.5 &&
          Math.abs(b.posY - y) < 11
      );
      if (!occupied) {
        return { posX: x, posY: y };
      }
    }
  }

  const idx = bf.length;
  return {
    posX: clampPos(10 + ((idx * 9.5) % 80), 6, 94, 50),
    posY: clampPos(bandRows[0] + ((idx % 3) - 1) * 5, 12, 88, 50),
  };
}

export function arrangePlayerBattlefield(player, mode = 'auto') {
  const bf = player?.battlefield || [];
  if (bf.length === 0) return;

  const groups = {
    creatures: bf.filter((p) => p.row === 'creatures'),
    other: bf.filter((p) => p.row === 'other'),
    lands: bf.filter((p) => p.row === 'lands'),
  };

  const placeRow = (items, yPrimary, yOverflow, stackByName) => {
    if (items.length === 0) return;
    if (stackByName) {
      const buckets = new Map();
      for (const p of items) {
        const key = p.faceDown ? `fd_${p.uid}` : String(p.card?.name || p.uid).trim().toLowerCase();
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(p);
      }
      const bucketList = Array.from(buckets.values());
      const perRow = Math.min(8, Math.max(1, bucketList.length));
      const stepX = perRow <= 1 ? 0 : Math.min(12, 80 / Math.max(1, perRow - 1));
      bucketList.forEach((stack, bIdx) => {
        const rowNum = Math.floor(bIdx / 8);
        const colIdx = bIdx % 8;
        const baseX = clampPos(10 + colIdx * (stepX || 12), 8, 90, 10);
        const baseY = rowNum === 0 ? yPrimary : yOverflow;
        stack.forEach((perm, sIdx) => {
          perm.posX = clampPos(baseX + sIdx * 1.8, 6, 94, baseX);
          perm.posY = clampPos(baseY + sIdx * 2.2, 12, 89, baseY);
        });
      });
      return;
    }

    const maxPerRow = 8;
    items.forEach((perm, idx) => {
      const rowNum = Math.floor(idx / maxPerRow);
      const colIdx = idx % maxPerRow;
      const countInThisRow = Math.min(maxPerRow, items.length - rowNum * maxPerRow);
      const stepX = countInThisRow <= 1 ? 0 : Math.min(11.5, 82 / (countInThisRow - 1));
      perm.posX = clampPos(9 + colIdx * (stepX || 11.5), 7, 93, 9);
      perm.posY = rowNum === 0 ? yPrimary : clampPos(yOverflow + (rowNum - 1) * 8, 12, 88, yOverflow);
    });
  };

  const stackSame = mode === 'stack_same';
  const hasOther = groups.other.length > 0;
  placeRow(groups.creatures, hasOther ? 21 : 28, hasOther ? 36 : 46, stackSame);
  placeRow(groups.other, 51, 38, stackSame);
  placeRow(groups.lands, 81, 69, stackSame);
  normalizeBattlefieldZIndices(player);
}

export function sanitizeArenaImageUrl(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600 || trimmed.includes('@')) return undefined;
  if (!SCRYFALL_IMAGE_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function getFormatRuleDefaults(format) {
  const safeFormat = ARENA_ALLOWED_FORMATS.has(format) ? format : 'Commander';
  switch (safeFormat) {
    case 'Commander':
      return {
        format: safeFormat,
        startingLife: 40,
        maxPlayers: 4,
        cmdDamageReducesLife: true,
        hasCommanderDamage: true,
        cmdDamageLethal: 21,
        poisonLethal: 10,
        freeFirstMulligan: true,
      };
    case 'Pauper Commander':
      return {
        format: safeFormat,
        startingLife: 30,
        maxPlayers: 4,
        cmdDamageReducesLife: true,
        hasCommanderDamage: true,
        cmdDamageLethal: 16,
        poisonLethal: 10,
        freeFirstMulligan: true,
      };
    case 'Oathbreaker':
      return {
        format: safeFormat,
        startingLife: 20,
        maxPlayers: 4,
        cmdDamageReducesLife: false,
        hasCommanderDamage: false,
        cmdDamageLethal: 21,
        poisonLethal: 10,
        freeFirstMulligan: true,
      };
    case 'Brawl':
    case 'Historic Brawl':
      return {
        format: safeFormat,
        startingLife: 25,
        maxPlayers: 2,
        cmdDamageReducesLife: false,
        hasCommanderDamage: false,
        cmdDamageLethal: 21,
        poisonLethal: 10,
        freeFirstMulligan: true,
      };
    case 'Duel Commander':
      return {
        format: safeFormat,
        startingLife: 20,
        maxPlayers: 2,
        cmdDamageReducesLife: true,
        hasCommanderDamage: true,
        cmdDamageLethal: 21,
        poisonLethal: 10,
        freeFirstMulligan: false,
      };
    default:
      return {
        format: safeFormat,
        startingLife: 20,
        maxPlayers: 2,
        cmdDamageReducesLife: false,
        hasCommanderDamage: false,
        cmdDamageLethal: 21,
        poisonLethal: 10,
        freeFirstMulligan: false,
      };
  }
}

let uidSeq = 0;
function makeUid(prefix, nowMs = Date.now()) {
  uidSeq = (uidSeq + 1) % 1000000;
  let rand = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    rand = arr[0].toString(36).slice(0, 5);
  } else {
    rand = Math.random().toString(36).slice(2, 7);
  }
  return `${prefix}_${nowMs.toString(36)}_${uidSeq.toString(36)}_${rand}`;
}

function randomInt(maxExclusive) {
  if (maxExclusive <= 1) return 0;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let val = 0;
    do {
      crypto.getRandomValues(arr);
      val = arr[0];
    } while (val >= limit);
    return val % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function isLandTypeLine(typeLine) {
  const tl = String(typeLine || '').toLowerCase();
  const front = tl.includes('//') ? tl.split('//')[0] : tl;
  return /\b(land|terra|terre)\b/.test(front);
}

export function isCreatureTypeLine(typeLine) {
  const tl = String(typeLine || '').toLowerCase();
  const front = tl.includes('//') ? tl.split('//')[0] : tl;
  return /\b(creature|creatura|creatures)\b/.test(front);
}

export function isInstantOrSorceryTypeLine(typeLine) {
  const tl = String(typeLine || '').toLowerCase();
  const front = tl.includes('//') ? tl.split('//')[0] : tl;
  return /\b(instant|sorcery|istantaneo|stregoneria)\b/.test(front);
}

export function isPlaneswalkerTypeLine(typeLine) {
  const tl = String(typeLine || '').toLowerCase();
  const front = tl.includes('//') ? tl.split('//')[0] : tl;
  return /\bplaneswalker\b/.test(front);
}

export function isMdfcLandCard(card) {
  if (!card) return false;
  const tl = String(card.typeLine || '').toLowerCase();
  if (!tl.includes('//')) return false;
  const parts = tl.split('//');
  return !/\b(land|terra)\b/.test(parts[0]) && /\b(land|terra)\b/.test(parts[1] || '');
}

export function classifyPermanentRow(card, playedAsLand, faceDown) {
  if (faceDown) return 'creatures';
  if (playedAsLand || isLandTypeLine(card?.typeLine)) return 'lands';
  if (isCreatureTypeLine(card?.typeLine)) return 'creatures';
  return 'other';
}

const KEYWORD_PATTERNS = [
  ['flying', /^(flying|volare)$/i],
  ['reach', /^(reach|raggiungere)$/i],
  ['double_strike', /^(double strike|doppio attacco)$/i],
  ['first_strike', /^(first strike|attacco improvviso)$/i],
  ['deathtouch', /^(deathtouch|tocco letale)$/i],
  ['lifelink', /^(lifelink|legame vitale)$/i],
  ['trample', /^(trample|travolgere)$/i],
  ['vigilance', /^(vigilance|cautela)$/i],
  ['haste', /^(haste|rapidit[àa])$/i],
  ['indestructible', /^(indestructible|indistruttibile)$/i],
  ['menace', /^(menace|minaccia)$/i],
  ['defender', /^(defender|difensore)$/i],
  ['hexproof', /^(hexproof|anti-malocchio)(\s+from\b.*)?$/i],
  ['ward', /^(ward|egida)(\s*[\{—–-].*|\s+\d+.*)?$/i],
  ['flash', /^(flash|lampo)$/i],
];

/**
 * Extracts standalone MTG keyword abilities from oracle text only (ignoring reminder text
 * and mid-sentence references like "Each creature you control with defender..." or
 * "loses indestructible", and never trusting arbitrary user notes for combat rules).
 */
export function extractCardKeywords(card, faceDown = false, _note = '') {
  if (faceDown) return [];
  const raw = String(card?.oracleText || '').replace(/\([^)]*\)/g, '');
  const found = new Set();
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.length > 140) continue;
    // Split standalone keyword lines on commas/semicolons (e.g. "Flying, first strike, lifelink")
    const segments = line.split(/[,;]+/).map((s) => s.trim().replace(/\.$/, '')).filter(Boolean);
    if (segments.length === 0) continue;
    for (const seg of segments) {
      for (const [kw, re] of KEYWORD_PATTERNS) {
        if (re.test(seg)) found.add(kw);
      }
    }
  }
  return Array.from(found);
}

export function parseNumericStat(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) ? n : 0;
}

export function getPermanentEffectiveStats(perm) {
  const plus = clampInt(perm?.counters?.['+1/+1'] || 0, 0, 999, 0);
  const minus = clampInt(perm?.counters?.['-1/-1'] || 0, 0, 999, 0);
  const delta = plus - minus;
  if (perm.faceDown) {
    return {
      isCreature: true,
      power: Math.max(0, 2 + delta),
      toughness: 2 + delta,
    };
  }
  const hasStats =
    isCreatureTypeLine(perm.card?.typeLine) ||
    perm.row === 'creatures' ||
    (perm.card?.power !== undefined && perm.card?.power !== '');
  if (!hasStats) {
    return { isCreature: false, power: 0, toughness: 0 };
  }
  const baseP = parseNumericStat(perm.card?.power);
  const baseT = parseNumericStat(perm.card?.toughness);
  return {
    isCreature: true,
    power: Math.max(0, baseP + delta),
    toughness: baseT + delta,
  };
}

export function sanitizeArenaCardSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = clampStr(raw.name, 180);
  if (!name) return null;
  const colors = Array.isArray(raw.colors)
    ? raw.colors.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(String(c))).slice(0, 5)
    : [];
  const colorIdentity = Array.isArray(raw.colorIdentity)
    ? raw.colorIdentity.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(String(c))).slice(0, 5)
    : colors;
  return {
    id: clampStr(raw.id, 128, makeUid('c')),
    scryfallId: raw.scryfallId ? clampStr(raw.scryfallId, 64) : undefined,
    name,
    printedName: raw.printedName ? clampStr(raw.printedName, 180) : undefined,
    typeLine: clampStr(raw.typeLine, 220, 'Card'),
    manaCost: raw.manaCost ? clampStr(raw.manaCost, 80) : undefined,
    cmc: clampInt(raw.cmc, 0, 30, 0),
    colors,
    colorIdentity,
    oracleText: raw.oracleText ? clampStr(raw.oracleText, 2400) : undefined,
    power: raw.power !== undefined && raw.power !== null ? clampStr(String(raw.power), 12) : undefined,
    toughness:
      raw.toughness !== undefined && raw.toughness !== null ? clampStr(String(raw.toughness), 12) : undefined,
    loyalty: raw.loyalty !== undefined && raw.loyalty !== null ? clampStr(String(raw.loyalty), 12) : undefined,
    image: sanitizeArenaImageUrl(raw.image),
    imageBack: sanitizeArenaImageUrl(raw.imageBack),
    layout: raw.layout ? clampStr(raw.layout, 40) : undefined,
    isCommander: Boolean(raw.isCommander),
    isToken: Boolean(raw.isToken),
  };
}

export function sanitizeArenaDeckInput(rawDeck) {
  if (!rawDeck || typeof rawDeck !== 'object') return null;
  const name = clampStr(rawDeck.name, 140, 'Mazzo');
  const format = ARENA_ALLOWED_FORMATS.has(rawDeck.format) ? rawDeck.format : 'Casual';
  const commander = rawDeck.commander ? sanitizeArenaCardSnapshot({ ...rawDeck.commander, isCommander: true }) : null;
  const partnerCommander = rawDeck.partnerCommander
    ? sanitizeArenaCardSnapshot({ ...rawDeck.partnerCommander, isCommander: true })
    : null;
  const mainboard = [];
  let totalCopies = (commander ? 1 : 0) + (partnerCommander ? 1 : 0);
  const rawMain = Array.isArray(rawDeck.mainboard) ? rawDeck.mainboard : [];
  for (const entry of rawMain) {
    if (totalCopies >= MAX_DECK_CARDS) break;
    const snap = sanitizeArenaCardSnapshot(entry);
    if (!snap) continue;
    const qty = clampInt(entry?.qty ?? 1, 1, 100, 1);
    const allowedQty = Math.min(qty, MAX_DECK_CARDS - totalCopies);
    if (allowedQty <= 0) continue;
    mainboard.push({ ...snap, qty: allowedQty });
    totalCopies += allowedQty;
  }
  return {
    id: clampStr(rawDeck.id, 128, makeUid('deck')),
    name,
    format,
    commander,
    partnerCommander,
    mainboard,
  };
}

export function convertDeckRecordToArenaDeck(deck) {
  if (!deck || typeof deck !== 'object') return null;
  return sanitizeArenaDeckInput({
    id: deck.id,
    name: deck.name,
    format: deck.format,
    commander: deck.commander || null,
    partnerCommander: deck.partnerCommander || null,
    mainboard: Array.isArray(deck.mainboard) ? deck.mainboard : [],
  });
}

function appendLog(state, entry, nowMs) {
  state.log.push({
    id: makeUid('log', nowMs),
    ts: nowMs,
    kind: entry.kind || 'action',
    actorUid: entry.actorUid,
    actorName: entry.actorName,
    actorColor: entry.actorColor,
    text: clampStr(entry.text, 280),
  });
  if (state.log.length > MAX_LOG_ENTRIES) {
    state.log = state.log.slice(state.log.length - MAX_LOG_ENTRIES);
  }
}

function createEmptyPlayer(uid, name, seatIndex, startingLife, isDummy = false) {
  return {
    uid: clampStr(uid, 128),
    name: clampStr(name, 80, `Giocatore ${seatIndex + 1}`),
    seatIndex,
    color: ARENA_PLAYER_COLORS[seatIndex % ARENA_PLAYER_COLORS.length],
    connected: true,
    ready: isDummy,
    isDummy: Boolean(isDummy),
    deckId: undefined,
    deckName: isDummy ? 'Tavolo Bersaglio (Bot)' : undefined,
    deckFormat: undefined,
    commanderName: undefined,
    commanderImage: undefined,
    deckCardCount: 0,
    deckSnapshot: null,
    life: startingLife,
    poison: 0,
    energy: 0,
    experience: 0,
    rad: 0,
    storm: 0,
    manaPool: createEmptyManaPool(),
    commanderDamage: {},
    commandCastCounts: {},
    mulligans: 0,
    mulliganDone: isDummy,
    pendingBottomCount: 0,
    landPlayedThisTurn: 0,
    revealTopLibrary: false,
    eliminated: false,
    conceded: false,
    eliminationReason: undefined,
    library: [],
    hand: [],
    battlefield: [],
    graveyard: [],
    exile: [],
    commandZone: [],
    pendingReveal: null,
  };
}

export function createArenaRoomState(options = {}, nowMs = Date.now()) {
  const formatDefaults = getFormatRuleDefaults(options.format || 'Commander');
  const maxPlayers = clampInt(options.maxPlayers ?? formatDefaults.maxPlayers, 2, 4, formatDefaults.maxPlayers);
  const startingLife = clampInt(
    options.startingLife ?? formatDefaults.startingLife,
    1,
    1000,
    formatDefaults.startingLife
  );
  const roomCode =
    options.roomCode && isValidArenaRoomCode(options.roomCode)
      ? normalizeArenaRoomCode(options.roomCode)
      : generateArenaRoomCode();

  const hostUid = clampStr(options.hostUid, 128, 'solo_host');
  const hostName = clampStr(options.hostName, 80, 'Giocatore 1');
  const hostPlayer = createEmptyPlayer(hostUid, hostName, 0, startingLife, false);
  if (options.hostDeck) {
    const cleanDeck = sanitizeArenaDeckInput(options.hostDeck);
    if (cleanDeck) {
      applyDeckToPlayer(hostPlayer, cleanDeck);
    }
  }

  const state = {
    roomCode,
    status: 'lobby',
    soloMode: Boolean(options.soloMode),
    hostUid,
    createdAt: nowMs,
    startedAt: null,
    finishedAt: null,
    turnStartedAt: null,
    updatedAt: nowMs,
    revision: 1,
    settings: {
      ...formatDefaults,
      startingLife,
      maxPlayers,
      cmdDamageReducesLife:
        options.cmdDamageReducesLife !== undefined
          ? Boolean(options.cmdDamageReducesLife)
          : formatDefaults.cmdDamageReducesLife,
    },
    turnNumber: 0,
    firstSeatIndex: 0,
    activeSeatIndex: 0,
    prioritySeatIndex: 0,
    phase: 'main1',
    monarchUid: null,
    initiativeUid: null,
    dayNight: null,
    winnerUid: null,
    winnerName: null,
    players: [hostPlayer],
    stack: [],
    combat: {
      attackers: [],
      blockers: [],
      damageApplied: false,
    },
    pings: [],
    log: [],
  };

  appendLog(
    state,
    {
      kind: 'system',
      actorUid: hostUid,
      actorName: hostName,
      actorColor: hostPlayer.color,
      text: `${hostName} ha creato il tavolo ${state.settings.format} (${roomCode}).`,
    },
    nowMs
  );

  return state;
}

function applyDeckToPlayer(player, cleanDeck) {
  player.deckSnapshot = cleanDeck;
  player.deckId = cleanDeck.id;
  player.deckName = cleanDeck.name;
  player.deckFormat = cleanDeck.format;
  player.commanderName = cleanDeck.commander?.name || undefined;
  // Never expose mainboard[0] artwork in Constructed formats (Fog-of-War!)
  player.commanderImage = cleanDeck.commander?.image || undefined;
  player.deckCardCount =
    (cleanDeck.commander ? 1 : 0) +
    (cleanDeck.partnerCommander ? 1 : 0) +
    cleanDeck.mainboard.reduce((sum, c) => sum + (c.qty || 1), 0);
}

function findPlayer(state, uid) {
  return state.players.find((p) => p.uid === uid) || null;
}

function findPermanentAnywhere(state, permanentUid) {
  for (const p of state.players) {
    const idx = p.battlefield.findIndex((b) => b.uid === permanentUid);
    if (idx !== -1) {
      return { player: p, perm: p.battlefield[idx], index: idx };
    }
  }
  return null;
}

function buildLibraryAndDealForPlayer(player, settings, mullCount, nowMs) {
  const deck = player.deckSnapshot;
  const expanded = [];
  if (deck && Array.isArray(deck.mainboard)) {
    for (const c of deck.mainboard) {
      const copies = clampInt(c.qty ?? 1, 1, 100, 1);
      for (let i = 0; i < copies; i++) {
        if (expanded.length >= MAX_DECK_CARDS) break;
        const { qty: _qty, ...cardOnly } = c;
        expanded.push({
          uid: makeUid('card', nowMs),
          ownerUid: player.uid,
          card: cardOnly,
        });
      }
      if (expanded.length >= MAX_DECK_CARDS) break;
    }
  }
  shuffleInPlace(expanded);

  const commandZone = [];
  if (deck?.commander) {
    commandZone.push({
      uid: makeUid('cmd', nowMs),
      ownerUid: player.uid,
      card: { ...deck.commander, isCommander: true },
      isCommander: true,
    });
  }
  if (deck?.partnerCommander) {
    commandZone.push({
      uid: makeUid('cmdp', nowMs),
      ownerUid: player.uid,
      card: { ...deck.partnerCommander, isCommander: true },
      isCommander: true,
    });
  }

  const freeFirst = Boolean(settings.freeFirstMulligan);
  const safeMull = clampInt(mullCount, 0, freeFirst ? 7 : 6, 0);
  const effectivePenalty = freeFirst ? Math.max(0, safeMull - 1) : safeMull;
  const drawSize = Math.min(expanded.length, 7);
  const pendingBottomCount = Math.min(Math.max(0, drawSize - 1), effectivePenalty);

  player.hand = expanded.slice(0, drawSize);
  player.library = expanded.slice(drawSize);
  player.battlefield = [];
  player.graveyard = [];
  player.exile = [];
  player.commandZone = commandZone;
  player.commandCastCounts = {};
  player.commanderDamage = {};
  player.life = settings.startingLife;
  player.poison = 0;
  player.energy = 0;
  player.experience = 0;
  player.rad = 0;
  player.storm = 0;
  player.manaPool = createEmptyManaPool();
  player.mulligans = safeMull;
  player.mulliganDone = Boolean(player.isDummy) || expanded.length === 0;
  player.pendingBottomCount = pendingBottomCount;
  player.landPlayedThisTurn = 0;
  player.revealTopLibrary = false;
  player.eliminated = false;
  player.conceded = false;
  player.eliminationReason = undefined;
  player.pendingReveal = null;

  // Give dummy practice opponent a couple of training creatures so combat/blocking can be tested solo
  if (player.isDummy) {
    player.battlefield = [
      {
        uid: makeUid('dummy', nowMs),
        ownerUid: player.uid,
        controllerUid: player.uid,
        card: {
          id: 'dummy_guard',
          name: 'Sentinella da Allenamento',
          typeLine: 'Creature — Construct',
          manaCost: '{2}',
          cmc: 2,
          colors: [],
          colorIdentity: [],
          oracleText: 'Reach (Può bloccare creature con Volare).',
          power: '2',
          toughness: '3',
          isToken: true,
        },
        isToken: true,
        tapped: false,
        summoningSick: false,
        flipped: false,
        faceDown: false,
        playedAsLand: false,
        row: 'creatures',
        counters: {},
        posX: 32,
        posY: 46,
        zIndex: 1,
        enteredTurn: 0,
      },
      {
        uid: makeUid('dummy', nowMs),
        ownerUid: player.uid,
        controllerUid: player.uid,
        card: {
          id: 'dummy_golem',
          name: 'Golem Bersaglio',
          typeLine: 'Artifact Creature — Golem',
          manaCost: '{4}',
          cmc: 4,
          colors: [],
          colorIdentity: [],
          oracleText: 'Vigilance',
          power: '3',
          toughness: '4',
          isToken: true,
        },
        isToken: true,
        tapped: false,
        summoningSick: false,
        flipped: false,
        faceDown: false,
        playedAsLand: false,
        row: 'creatures',
        counters: {},
        posX: 52,
        posY: 46,
        zIndex: 2,
        enteredTurn: 0,
      },
    ];
  }
}

function checkStateBasedEliminations(state, nowMs) {
  if (state.status !== 'playing') return;
  for (const p of state.players) {
    if (p.eliminated) continue;
    let reason = null;
    if (p.life <= 0) {
      reason = 'Punti vita esauriti (0)';
    } else if (p.poison >= state.settings.poisonLethal) {
      reason = `Veleno letale (${p.poison}/${state.settings.poisonLethal})`;
    } else if (state.settings.hasCommanderDamage) {
      for (const dmg of Object.values(p.commanderDamage || {})) {
        if (Number(dmg) >= state.settings.cmdDamageLethal) {
          reason = `Danno da Comandante letale (${dmg}/${state.settings.cmdDamageLethal})`;
          break;
        }
      }
    }
    if (reason) {
      p.eliminated = true;
      p.eliminationReason = reason;
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: p.uid,
          actorName: p.name,
          actorColor: p.color,
          text: `💀 ${p.name} è stato eliminato: ${reason}.`,
        },
        nowMs
      );
    }
  }

  if (state.players.length >= 2) {
    const alive = state.players.filter((p) => !p.eliminated);
    if (alive.length === 1) {
      state.status = 'finished';
      state.winnerUid = alive[0].uid;
      state.winnerName = alive[0].name;
      state.finishedAt = nowMs;
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: alive[0].uid,
          actorName: alive[0].name,
          actorColor: alive[0].color,
          text: `🏆 ${alive[0].name} vince la partita!`,
        },
        nowMs
      );
    } else if (alive.length === 0) {
      state.status = 'finished';
      state.winnerUid = null;
      state.winnerName = 'Pareggio';
      state.finishedAt = nowMs;
      appendLog(state, { kind: 'system', text: '🤝 Partita terminata in pareggio!' }, nowMs);
    }
  }
}

export function computeCombatOutcome(state) {
  const lifeDeltas = {};
  const commanderDamageMap = new Map();
  const dyingSet = new Set();
  const summaryLines = [];

  const permByUid = new Map();
  const playerByUid = new Map();
  for (const p of state.players) {
    playerByUid.set(p.uid, p);
    for (const perm of p.battlefield) {
      permByUid.set(perm.uid, perm);
    }
  }

  const addLife = (uid, delta) => {
    if (!delta) return;
    lifeDeltas[uid] = (lifeDeltas[uid] || 0) + delta;
  };

  const addCmdDmg = (targetUid, perm, amount) => {
    if (!amount || !perm.isCommander || !state.settings.hasCommanderDamage) return;
    const key = `${perm.ownerUid}:${perm.card.name}`;
    const prev = commanderDamageMap.get(`${targetUid}|${key}`);
    if (prev) {
      prev.amount += amount;
    } else {
      commanderDamageMap.set(`${targetUid}|${key}`, {
        targetUid,
        sourceKey: key,
        sourceName: perm.card.name,
        amount,
      });
    }
  };

  const blockersByAttacker = new Map();
  for (const b of state.combat.blockers) {
    const list = blockersByAttacker.get(b.attackerUid) || [];
    list.push(b);
    blockersByAttacker.set(b.attackerUid, list);
  }
  for (const list of blockersByAttacker.values()) {
    list.sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  for (const atkEntry of state.combat.attackers) {
    const attacker = permByUid.get(atkEntry.attackerUid);
    const defender = playerByUid.get(atkEntry.defenderUid);
    if (!attacker || !defender) continue;
    const atkStats = getPermanentEffectiveStats(attacker);
    if (!atkStats.isCreature) continue;
    const atkKws = new Set(extractCardKeywords(attacker.card, attacker.faceDown, attacker.note));
    const atkName = attacker.faceDown ? 'Creatura a faccia in giù (2/2)' : attacker.card.name;
    const blockerEntries = (blockersByAttacker.get(attacker.uid) || [])
      .map((be) => permByUid.get(be.blockerUid))
      .filter(Boolean);

    if (blockerEntries.length === 0) {
      if (atkStats.toughness <= 0) {
        dyingSet.add(attacker.uid);
      }
      const hits = atkKws.has('double_strike') ? 2 : 1;
      const totalDmg = atkStats.power * hits;
      if (totalDmg > 0) {
        addLife(defender.uid, -totalDmg);
        addCmdDmg(defender.uid, attacker, totalDmg);
        if (atkKws.has('lifelink')) {
          addLife(attacker.controllerUid, totalDmg);
        }
        summaryLines.push(
          `${atkName} non bloccata infligge ${totalDmg} danni a ${defender.name}${
            atkKws.has('lifelink') ? ` (+${totalDmg} vita)` : ''
          }${attacker.isCommander && state.settings.hasCommanderDamage ? ' [Comandante]' : ''}.`
        );
      }
      continue;
    }

    // Blocked combat: First Strike step, then Normal Strike step
    const blockerStates = blockerEntries.map((blk) => ({
      perm: blk,
      stats: getPermanentEffectiveStats(blk),
      kws: new Set(extractCardKeywords(blk.card, blk.faceDown, blk.note)),
      name: blk.faceDown ? 'Creatura a faccia in giù (2/2)' : blk.card.name,
      damageTaken: 0,
      deathtouchHit: false,
      dead: false,
    }));

    let atkDamageTaken = 0;
    let atkDeathtouchHit = false;
    let atkDead = false;

    const runStrikeStep = (isFirstStep) => {
      const attackerStrikes = isFirstStep
        ? atkKws.has('first_strike') || atkKws.has('double_strike')
        : !atkKws.has('first_strike') || atkKws.has('double_strike');

      let attackerPool = !atkDead && attackerStrikes ? atkStats.power : 0;
      let trampleToPlayer = 0;
      let actualDamageDealt = 0;

      if (attackerPool > 0) {
        const aliveBlockers = blockerStates.filter((bs) => !bs.dead);
        for (const bs of aliveBlockers) {
          if (attackerPool <= 0) continue;
          const remainingTough = Math.max(0, bs.stats.toughness - bs.damageTaken);
          const lethalNeeded = atkKws.has('deathtouch') ? 1 : remainingTough;
          const assign = Math.min(attackerPool, Math.max(lethalNeeded, 0));
          bs.damageTaken += assign;
          actualDamageDealt += assign;
          if (assign > 0 && atkKws.has('deathtouch')) bs.deathtouchHit = true;
          attackerPool -= assign;
        }
        if (attackerPool > 0) {
          if (atkKws.has('trample')) {
            trampleToPlayer += attackerPool;
            actualDamageDealt += attackerPool;
          } else if (aliveBlockers.length > 0) {
            // CR 510.1c / 702.4b: Only assign leftover damage if a blocker is still alive;
            // if all blockers died in First Strike and attacker lacks Trample, 0 damage is dealt!
            const lastAlive = aliveBlockers[aliveBlockers.length - 1];
            lastAlive.damageTaken += attackerPool;
            actualDamageDealt += attackerPool;
            if (atkKws.has('deathtouch')) lastAlive.deathtouchHit = true;
          }
        }
        if (atkKws.has('lifelink') && actualDamageDealt > 0) {
          addLife(attacker.controllerUid, actualDamageDealt);
        }
        if (trampleToPlayer > 0) {
          addLife(defender.uid, -trampleToPlayer);
          addCmdDmg(defender.uid, attacker, trampleToPlayer);
          summaryLines.push(`${atkName} travolge infliggendo ${trampleToPlayer} danni a ${defender.name}.`);
        }
      }

      // Blockers strike back
      for (const bs of blockerStates) {
        if (bs.dead) continue;
        const blkStrikes = isFirstStep
          ? bs.kws.has('first_strike') || bs.kws.has('double_strike')
          : !bs.kws.has('first_strike') || bs.kws.has('double_strike');
        if (!blkStrikes || bs.stats.power <= 0) continue;
        atkDamageTaken += bs.stats.power;
        if (bs.kws.has('deathtouch')) atkDeathtouchHit = true;
        if (bs.kws.has('lifelink')) {
          addLife(bs.perm.controllerUid, bs.stats.power);
        }
      }

      // Evaluate deaths at end of strike step (CR 704.5f: <= 0 toughness dies even with Indestructible)
      if (!atkDead) {
        const zeroToughness = atkStats.toughness <= 0;
        const lethalDamage =
          !atkKws.has('indestructible') &&
          ((atkDamageTaken >= atkStats.toughness && atkStats.toughness > 0) || atkDeathtouchHit);
        if (zeroToughness || lethalDamage) {
          atkDead = true;
          dyingSet.add(attacker.uid);
        }
      }
      for (const bs of blockerStates) {
        if (!bs.dead) {
          const zeroToughness = bs.stats.toughness <= 0;
          const lethalDamage =
            !bs.kws.has('indestructible') &&
            ((bs.damageTaken >= bs.stats.toughness && bs.stats.toughness > 0) || bs.deathtouchHit);
          if (zeroToughness || lethalDamage) {
            bs.dead = true;
            dyingSet.add(bs.perm.uid);
          }
        }
      }
    };

    const anyFirstStrike =
      atkKws.has('first_strike') ||
      atkKws.has('double_strike') ||
      blockerStates.some((bs) => bs.kws.has('first_strike') || bs.kws.has('double_strike'));

    if (anyFirstStrike) runStrikeStep(true);
    runStrikeStep(false);

    const deadNames = [];
    if (atkDead) deadNames.push(`${atkName} muore`);
    for (const bs of blockerStates) {
      if (bs.dead) deadNames.push(`${bs.name} muore`);
    }
    const blkListStr = blockerStates.map((bs) => bs.name).join(' + ');
    summaryLines.push(
      `${atkName} bloccata da ${blkListStr}${deadNames.length ? ` → ${deadNames.join(', ')}` : ' (nessuna creatura muore)'}.`
    );
  }

  return {
    lifeDeltas,
    commanderDamageDeltas: Array.from(commanderDamageMap.values()),
    dyingPermanentUids: Array.from(dyingSet),
    summaryLines,
  };
}

function sendPermanentToZone(state, perm, destZone) {
  const controller = findPlayer(state, perm.controllerUid);
  const owner = findPlayer(state, perm.ownerUid) || controller;
  if (controller) {
    controller.battlefield = controller.battlefield.filter((b) => b.uid !== perm.uid);
    // Detach any auras/equipment attached to this permanent
    for (const pl of state.players) {
      for (const b of pl.battlefield) {
        if (b.attachedTo === perm.uid) b.attachedTo = null;
      }
    }
  }
  // Tokens cease to exist when leaving the battlefield (CR 111.7)
  if (perm.isToken || !owner) return;

  const instance = {
    uid: perm.uid,
    ownerUid: perm.ownerUid,
    card: perm.card,
    isCommander: perm.isCommander,
    revealed: false,
    faceDown: destZone === 'exile_face_down',
  };

  if (destZone === 'command') {
    owner.commandZone.push(instance);
  } else if (destZone === 'hand') {
    owner.hand.push(instance);
  } else if (destZone === 'exile' || destZone === 'exile_face_down') {
    owner.exile.unshift(instance);
  } else if (destZone === 'library_top') {
    owner.library.unshift(instance);
  } else if (destZone === 'library_bottom') {
    owner.library.push(instance);
  } else {
    owner.graveyard.unshift(instance);
  }
}

function clearCombat(state) {
  state.combat = { attackers: [], blockers: [], damageApplied: false };
}

function advanceToNextActivePlayer(state, nowMs) {
  const n = state.players.length;
  if (n === 0) return;
  let nextIdx = state.activeSeatIndex;
  for (let i = 1; i <= n; i++) {
    const candidate = (state.activeSeatIndex + i) % n;
    if (!state.players[candidate].eliminated) {
      nextIdx = candidate;
      break;
    }
  }
  state.activeSeatIndex = nextIdx;
  state.prioritySeatIndex = nextIdx;
  state.turnNumber += 1;
  state.turnStartedAt = nowMs;
  state.phase = 'untap';
  clearCombat(state);

  const active = state.players[nextIdx];
  // Untap step automatic actions (CR 122.1d: Stun counters prevent untap and remove 1 stun counter instead)
  for (const perm of active.battlefield) {
    if (perm.tapped && perm.counters && Number(perm.counters.stun) > 0) {
      const remStun = Number(perm.counters.stun) - 1;
      if (remStun <= 0) delete perm.counters.stun;
      else perm.counters.stun = remStun;
    } else {
      perm.tapped = false;
    }
    perm.summoningSick = false;
  }
  active.landPlayedThisTurn = 0;
  active.storm = 0;
  active.autoDrewThisTurn = false;
  for (const p of state.players) {
    p.manaPool = createEmptyManaPool();
  }

  appendLog(
    state,
    {
      kind: 'system',
      actorUid: active.uid,
      actorName: active.name,
      actorColor: active.color,
      text: `⏭️ Turno ${state.turnNumber} — tocca a ${active.name} (STAP automatico).`,
    },
    nowMs
  );
}

function performAutoDrawIfEligible(state, activePlayer, nowMs) {
  if (activePlayer.autoDrewThisTurn) return;
  activePlayer.autoDrewThisTurn = true;
  // CR 103.8a: Starting player skips Turn 1 draw in 1v1; multiplayer (3+ players) draws on Turn 1.
  const isSkippedFirstTurnDraw =
    state.turnNumber === 1 &&
    state.activeSeatIndex === state.firstSeatIndex &&
    state.players.length === 2;
  if (isSkippedFirstTurnDraw) {
    appendLog(
      state,
      {
        kind: 'system',
        actorUid: activePlayer.uid,
        actorName: activePlayer.name,
        actorColor: activePlayer.color,
        text: `${activePlayer.name} salta la pescata del 1° turno (regola 1v1).`,
      },
      nowMs
    );
    return;
  }
  if (activePlayer.isDummy) return;
  activePlayer.pendingReveal = null;
  if (activePlayer.library.length === 0) {
    appendLog(
      state,
      {
        kind: 'system',
        actorUid: activePlayer.uid,
        actorName: activePlayer.name,
        actorColor: activePlayer.color,
        text: `⚠️ ${activePlayer.name} tenta di pescare ma il grimorio è vuoto!`,
      },
      nowMs
    );
    return;
  }
  const drawn = activePlayer.library.shift();
  activePlayer.hand.push(drawn);
  appendLog(
    state,
    {
      kind: 'action',
      actorUid: activePlayer.uid,
      actorName: activePlayer.name,
      actorColor: activePlayer.color,
      text: `${activePlayer.name} pesca una carta (Fase di Pesca).`,
    },
    nowMs
  );
}

function enterPhase(state, targetPhase, nowMs) {
  const prevPhase = state.phase;
  const active = state.players[state.activeSeatIndex];

  // When leaving Declare Attackers -> Declare Blockers or Combat Damage, tap non-vigilant attackers automatically
  if (
    prevPhase === 'combat_attackers' &&
    (targetPhase === 'combat_blockers' || targetPhase === 'combat_damage')
  ) {
    for (const atk of state.combat.attackers) {
      const found = findPermanentAnywhere(state, atk.attackerUid);
      if (!found) continue;
      const kws = extractCardKeywords(found.perm.card, found.perm.faceDown, found.perm.note);
      if (!kws.includes('vigilance')) {
        found.perm.tapped = true;
      }
    }
  }

  if (
    prevPhase.startsWith('combat_') &&
    !targetPhase.startsWith('combat_')
  ) {
    clearCombat(state);
  }

  state.phase = targetPhase;
  state.prioritySeatIndex = state.activeSeatIndex;

  if (targetPhase === 'draw' && active) {
    performAutoDrawIfEligible(state, active, nowMs);
  }
}

export function joinArenaRoom(state, { uid, name, deck }, nowMs = Date.now()) {
  const cleanUid = clampStr(uid, 128);
  const cleanName = clampStr(name, 80, 'Giocatore');
  if (!cleanUid) return { ok: false, error: 'UID giocatore mancante.' };

  const existing = findPlayer(state, cleanUid);
  if (existing) {
    if (cleanName) existing.name = cleanName;
    if (deck && state.status === 'lobby') {
      const cleanDeck = sanitizeArenaDeckInput(deck);
      if (cleanDeck) applyDeckToPlayer(existing, cleanDeck);
    }
    state.updatedAt = nowMs;
    state.revision += 1;
    return { ok: true, reconnected: true };
  }

  if (state.status !== 'lobby') {
    return { ok: false, error: 'La partita è già iniziata. Non è possibile unirsi ora.' };
  }
  if (state.players.length >= state.settings.maxPlayers) {
    return { ok: false, error: `Tavolo al completo (${state.settings.maxPlayers}/${state.settings.maxPlayers}).` };
  }

  const player = createEmptyPlayer(cleanUid, cleanName, state.players.length, state.settings.startingLife, false);
  // Mark connected only when an actual WebSocket upgrades in ArenaRoom.fetch (solo rooms have no WS)
  player.connected = Boolean(state.soloMode);
  if (deck) {
    const cleanDeck = sanitizeArenaDeckInput(deck);
    if (cleanDeck) applyDeckToPlayer(player, cleanDeck);
  }
  state.players.push(player);
  if (!state.hostUid || !findPlayer(state, state.hostUid)) {
    state.hostUid = cleanUid;
  }
  appendLog(
    state,
    {
      kind: 'system',
      actorUid: cleanUid,
      actorName: cleanName,
      actorColor: player.color,
      text: `${cleanName} si è seduto al tavolo.`,
    },
    nowMs
  );
  state.updatedAt = nowMs;
  state.revision += 1;
  return { ok: true, reconnected: false };
}

export function setArenaPlayerConnection(state, uid, connected, nowMs = Date.now()) {
  const player = findPlayer(state, uid);
  if (!player) return false;
  if (player.connected === Boolean(connected)) return false;
  player.connected = Boolean(connected);
  state.updatedAt = nowMs;
  state.revision += 1;
  return true;
}

export function applyArenaAction(state, actorUid, action, nowMs = Date.now()) {
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
    return { ok: false, error: 'Azione non valida.' };
  }

  const actor = findPlayer(state, actorUid);
  if (!actor) {
    return { ok: false, error: 'Non sei seduto a questo tavolo.' };
  }

  // Prune expired pings opportunistically
  if (state.pings.length > 0) {
    state.pings = state.pings.filter((p) => p.expiresAt > nowMs);
  }

  const touch = () => {
    state.updatedAt = nowMs;
    state.revision += 1;
  };

  // Eliminated players cannot mutate live gameplay state (allow chat, pings, dice, leave, host rematch/declare_winner)
  if (actor.eliminated && !ELIMINATED_ALLOWED_ACTIONS.has(action.type)) {
    return { ok: false, error: 'Sei stato eliminato dalla partita.' };
  }

  switch (action.type) {
    case 'select_deck': {
      if (state.status !== 'lobby') {
        return { ok: false, error: 'Puoi cambiare mazzo solo nella lobby prima di iniziare.' };
      }
      const cleanDeck = sanitizeArenaDeckInput(action.deck);
      if (!cleanDeck || (cleanDeck.mainboard.length === 0 && !cleanDeck.commander)) {
        return { ok: false, error: 'Il mazzo selezionato è vuoto.' };
      }
      applyDeckToPlayer(actor, cleanDeck);
      actor.ready = true;
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name} ha scelto il mazzo "${cleanDeck.name}" (${playerCardCountLabel(actor)}).`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'set_ready': {
      if (state.status !== 'lobby') return { ok: false, error: 'Partita già avviata.' };
      actor.ready = Boolean(action.ready);
      touch();
      return { ok: true };
    }

    case 'update_room_settings': {
      if (state.status !== 'lobby') return { ok: false, error: 'Impostazioni bloccate a partita iniziata.' };
      if (actor.uid !== state.hostUid) return { ok: false, error: 'Solo l’host può modificare le impostazioni.' };
      if (action.format && ARENA_ALLOWED_FORMATS.has(action.format)) {
        const defs = getFormatRuleDefaults(action.format);
        state.settings = {
          ...defs,
          maxPlayers: Math.max(state.players.length, defs.maxPlayers),
        };
      }
      if (action.startingLife !== undefined) {
        state.settings.startingLife = clampInt(action.startingLife, 1, 1000, state.settings.startingLife);
      }
      if (action.maxPlayers !== undefined) {
        state.settings.maxPlayers = clampInt(
          action.maxPlayers,
          Math.max(2, state.players.length),
          4,
          state.settings.maxPlayers
        );
      }
      if (action.cmdDamageReducesLife !== undefined) {
        state.settings.cmdDamageReducesLife = Boolean(action.cmdDamageReducesLife);
      }
      for (const p of state.players) {
        p.life = state.settings.startingLife;
      }
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `Impostazioni aggiornate: ${state.settings.format} · ${state.settings.startingLife} vite · max ${state.settings.maxPlayers} giocatori.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'kick_player': {
      if (state.status !== 'lobby') return { ok: false, error: 'Non puoi rimuovere giocatori durante la partita.' };
      if (actor.uid !== state.hostUid) return { ok: false, error: 'Solo l’host può rimuovere giocatori.' };
      if (action.targetUid === state.hostUid) return { ok: false, error: 'Non puoi rimuovere l’host.' };
      const target = findPlayer(state, action.targetUid);
      if (!target) return { ok: false, error: 'Giocatore non trovato.' };
      state.players = state.players.filter((p) => p.uid !== action.targetUid);
      state.players.forEach((p, idx) => {
        p.seatIndex = idx;
        p.color = ARENA_PLAYER_COLORS[idx % ARENA_PLAYER_COLORS.length];
      });
      appendLog(state, { kind: 'system', text: `${target.name} è stato rimosso dalla lobby.` }, nowMs);
      touch();
      return { ok: true };
    }

    case 'leave_room': {
      if (state.status === 'lobby') {
        state.players = state.players.filter((p) => p.uid !== actor.uid);
        state.players.forEach((p, idx) => {
          p.seatIndex = idx;
          p.color = ARENA_PLAYER_COLORS[idx % ARENA_PLAYER_COLORS.length];
        });
        if (state.hostUid === actor.uid) {
          state.hostUid = state.players.length > 0 ? state.players[0].uid : '';
        }
        appendLog(state, { kind: 'system', text: `${actor.name} ha lasciato la lobby.` }, nowMs);
      } else if (state.status === 'playing' && !actor.eliminated) {
        actor.connected = false;
      }
      touch();
      return { ok: true };
    }

    case 'add_dummy_opponent': {
      if (!state.soloMode) return { ok: false, error: 'Disponibile solo in Modalità Pratica / Solo.' };
      if (state.players.length >= state.settings.maxPlayers) {
        return { ok: false, error: 'Numero massimo di giocatori raggiunto.' };
      }
      const dummyId = makeUid('dummy_p', nowMs);
      const dummyName = clampStr(action.name, 60, `Bot Bersaglio ${state.players.length}`);
      const dummy = createEmptyPlayer(dummyId, dummyName, state.players.length, state.settings.startingLife, true);
      state.players.push(dummy);
      if (state.status === 'playing') {
        buildLibraryAndDealForPlayer(dummy, state.settings, 0, nowMs);
      }
      appendLog(state, { kind: 'system', text: `🤖 Aggiunto ${dummyName} al tavolo di pratica.` }, nowMs);
      touch();
      return { ok: true };
    }

    case 'remove_dummy_opponent': {
      if (!state.soloMode) return { ok: false, error: 'Disponibile solo in Modalità Pratica / Solo.' };
      const target = findPlayer(state, action.targetUid);
      if (!target || !target.isDummy) return { ok: false, error: 'Bot non trovato.' };
      state.players = state.players.filter((p) => p.uid !== target.uid);
      state.players.forEach((p, idx) => {
        p.seatIndex = idx;
        p.color = ARENA_PLAYER_COLORS[idx % ARENA_PLAYER_COLORS.length];
      });
      if (state.activeSeatIndex >= state.players.length) state.activeSeatIndex = 0;
      touch();
      return { ok: true };
    }

    case 'start_game':
    case 'rematch': {
      if (actor.uid !== state.hostUid) {
        return { ok: false, error: 'Solo l’host può avviare la partita.' };
      }
      if (!state.soloMode && state.players.length < 2) {
        return { ok: false, error: 'Servono almeno 2 giocatori seduti per iniziare la sfida online.' };
      }
      const realPlayersWithoutDeck = state.players.filter((p) => !p.isDummy && !p.deckSnapshot);
      if (realPlayersWithoutDeck.length > 0) {
        return {
          ok: false,
          error: `In attesa della scelta del mazzo di: ${realPlayersWithoutDeck.map((p) => p.name).join(', ')}.`,
        };
      }

      // High-roll among non-dummy players (or all players if solo) to pick first player
      const eligibleSeats = state.players
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => !p.isDummy);
      const rollPool = eligibleSeats.length > 0 ? eligibleSeats : state.players.map((p, idx) => ({ p, idx }));
      let bestSeat = rollPool[0].idx;
      let bestRoll = -1;
      const rollSummary = [];
      for (const item of rollPool) {
        const roll = randomInt(20) + 1;
        rollSummary.push(`${item.p.name}: ${roll}`);
        if (roll > bestRoll) {
          bestRoll = roll;
          bestSeat = item.idx;
        }
      }

      for (const p of state.players) {
        buildLibraryAndDealForPlayer(p, state.settings, 0, nowMs);
        p.autoDrewThisTurn = false;
      }

      state.status = 'playing';
      state.startedAt = nowMs;
      state.finishedAt = null;
      state.turnStartedAt = nowMs;
      state.turnNumber = 1;
      state.firstSeatIndex = bestSeat;
      state.activeSeatIndex = bestSeat;
      state.prioritySeatIndex = bestSeat;
      state.phase = 'main1';
      state.monarchUid = null;
      state.initiativeUid = null;
      state.dayNight = null;
      state.winnerUid = null;
      state.winnerName = null;
      state.stack = [];
      clearCombat(state);
      state.pings = [];

      const starter = state.players[bestSeat];
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: starter.uid,
          actorName: starter.name,
          actorColor: starter.color,
          text: `⚔️ Partita iniziata! Sorteggio d20 (${rollSummary.join(', ')}) → inizia ${starter.name}!`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'mulligan': {
      if (state.status !== 'playing') return { ok: false, error: 'La partita non è attiva.' };
      if (actor.mulliganDone) return { ok: false, error: 'Hai già tenuto la mano iniziale.' };
      const maxMulls = state.settings.freeFirstMulligan ? 7 : 6;
      if (actor.mulligans >= maxMulls) return { ok: false, error: 'Numero massimo di Mulligan raggiunto.' };
      const nextMull = actor.mulligans + 1;
      // Return hand to library, reshuffle, draw 7
      actor.pendingReveal = null;
      actor.library = shuffleInPlace([...actor.library, ...actor.hand.map((c) => ({ ...c, revealed: false }))]);
      const drawSize = Math.min(actor.library.length, 7);
      actor.hand = actor.library.slice(0, drawSize);
      actor.library = actor.library.slice(drawSize);
      actor.mulligans = nextMull;
      const effectivePenalty = state.settings.freeFirstMulligan ? Math.max(0, nextMull - 1) : nextMull;
      actor.pendingBottomCount = Math.min(Math.max(0, drawSize - 1), effectivePenalty);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name} effettua London Mulligan #${nextMull} (tiene ${Math.max(1, drawSize - actor.pendingBottomCount)} carte).`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'mulligan_bottom': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.pendingBottomCount <= 0) return { ok: false, error: 'Nessuna carta da mettere in fondo.' };
      const idx = actor.hand.findIndex((c) => c.uid === action.cardUid);
      if (idx === -1) return { ok: false, error: 'Carta non trovata in mano.' };
      const [cardInst] = actor.hand.splice(idx, 1);
      actor.library.push({ ...cardInst, revealed: false });
      actor.pendingBottomCount = Math.max(0, actor.pendingBottomCount - 1);
      if (actor.pendingBottomCount === 0) {
        actor.mulliganDone = true;
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `${actor.name} ha completato il London Mulligan e tiene ${actor.hand.length} carte.`,
          },
          nowMs
        );
        // CR 103.8c: Starting player draws on Turn 1 in multiplayer (3+ players) once mulligan resolves
        if (
          state.turnNumber === 1 &&
          state.players.length >= 3 &&
          state.players[state.activeSeatIndex]?.uid === actor.uid
        ) {
          performAutoDrawIfEligible(state, actor, nowMs);
        }
      }
      touch();
      return { ok: true };
    }

    case 'keep_hand': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.pendingBottomCount > 0) {
        return {
          ok: false,
          error: `Metti prima ${actor.pendingBottomCount} carte in fondo al grimorio (London Mulligan).`,
        };
      }
      if (!actor.mulliganDone) {
        actor.mulliganDone = true;
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `${actor.name} tiene la mano iniziale (${actor.hand.length} carte).`,
          },
          nowMs
        );
        // CR 103.8c: Starting player draws on Turn 1 in multiplayer (3+ players) once opening hand is kept
        if (
          state.turnNumber === 1 &&
          state.players.length >= 3 &&
          state.players[state.activeSeatIndex]?.uid === actor.uid
        ) {
          performAutoDrawIfEligible(state, actor, nowMs);
        }
      }
      touch();
      return { ok: true };
    }

    case 'next_phase': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const curActive = state.players[state.activeSeatIndex];
      const canControlTurn =
        curActive?.uid === actor.uid || (state.soloMode && curActive?.isDummy);
      if (!canControlTurn) {
        return { ok: false, error: 'Solo il giocatore di turno può avanzare le fasi.' };
      }
      const curIdx = ARENA_PHASES.indexOf(state.phase);
      if (curIdx === -1 || curIdx === ARENA_PHASES.length - 1) {
        advanceToNextActivePlayer(state, nowMs);
        let nextActive = state.players[state.activeSeatIndex];
        if (nextActive && nextActive.isDummy && state.soloMode) {
          appendLog(
            state,
            {
              kind: 'system',
              actorUid: nextActive.uid,
              actorName: nextActive.name,
              actorColor: nextActive.color,
              text: `🤖 ${nextActive.name} STAPpa e passa il turno.`,
            },
            nowMs
          );
          advanceToNextActivePlayer(state, nowMs);
          nextActive = state.players[state.activeSeatIndex];
        }
        if (nextActive) {
          enterPhase(state, 'draw', nowMs);
          enterPhase(state, 'main1', nowMs);
        }
      } else {
        let nextPhase = ARENA_PHASES[curIdx + 1];
        // Skip blockers & combat damage automatically if no attackers were declared
        if (state.phase === 'combat_attackers' && state.combat.attackers.length === 0) {
          nextPhase = 'main2';
        }
        enterPhase(state, nextPhase, nowMs);
      }
      touch();
      return { ok: true };
    }

    case 'set_phase': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const curActive = state.players[state.activeSeatIndex];
      const canControlTurn =
        curActive?.uid === actor.uid || (state.soloMode && curActive?.isDummy);
      if (!canControlTurn) {
        return { ok: false, error: 'Solo il giocatore di turno può cambiare fase.' };
      }
      if (!ARENA_PHASES.includes(action.phase)) return { ok: false, error: 'Fase non valida.' };
      // Prevent multiplayer blocker-skip exploit (jumping directly from combat_attackers -> combat_damage)
      if (
        !state.soloMode &&
        state.phase === 'combat_attackers' &&
        action.phase === 'combat_damage' &&
        state.combat.attackers.length > 0
      ) {
        return {
          ok: false,
          error: 'Passa prima alla fase Dichiarazione Bloccanti per consentire la difesa.',
        };
      }
      enterPhase(state, action.phase, nowMs);
      touch();
      return { ok: true };
    }

    case 'pass_turn': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const curActive = state.players[state.activeSeatIndex];
      const canControlTurn =
        curActive?.uid === actor.uid || (state.soloMode && curActive?.isDummy);
      if (!canControlTurn) {
        return { ok: false, error: 'Solo il giocatore di turno può passare il turno.' };
      }
      advanceToNextActivePlayer(state, nowMs);
      const nextActive = state.players[state.activeSeatIndex];
      if (nextActive) {
        if (nextActive.isDummy && state.soloMode) {
          // In solo mode, immediately cycle dummy opponent's turn back to player after logging
          appendLog(
            state,
            {
              kind: 'system',
              actorUid: nextActive.uid,
              actorName: nextActive.name,
              actorColor: nextActive.color,
              text: `🤖 ${nextActive.name} STAPpa e passa il turno.`,
            },
            nowMs
          );
          advanceToNextActivePlayer(state, nowMs);
        }
        const liveActive = state.players[state.activeSeatIndex];
        if (liveActive) {
          enterPhase(state, 'draw', nowMs);
          enterPhase(state, 'main1', nowMs);
        }
      }
      touch();
      return { ok: true };
    }

    case 'pass_priority': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const n = state.players.length;
      if (n > 1) {
        let nextPrio = state.prioritySeatIndex;
        for (let i = 1; i <= n; i++) {
          const cand = (state.prioritySeatIndex + i) % n;
          if (!state.players[cand].eliminated) {
            nextPrio = cand;
            break;
          }
        }
        state.prioritySeatIndex = nextPrio;
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name} cede priorità.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'cast_spell': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.pendingBottomCount > 0) {
        return { ok: false, error: 'Completa prima il London Mulligan mettendo le carte in fondo al grimorio.' };
      }
      const fromZone = action.fromZone || 'hand';
      const sourceArr =
        fromZone === 'command'
          ? actor.commandZone
          : fromZone === 'graveyard'
            ? actor.graveyard
            : fromZone === 'exile'
              ? actor.exile
              : actor.hand;
      const idx = sourceArr.findIndex((c) => c.uid === action.cardUid);
      if (idx === -1) return { ok: false, error: 'Carta non trovata nella zona selezionata.' };

      const [cardInst] = sourceArr.splice(idx, 1);
      const asLand = Boolean(action.asLand) || (!action.faceDown && isLandTypeLine(cardInst.card.typeLine));
      const faceDown = Boolean(action.faceDown);

      // Lands do not use the stack (CR 305.1); putting directly onto battlefield is not casting (CR 903.8)
      if (asLand || action.bypassStack) {
        if (actor.battlefield.length >= MAX_BATTLEFIELD_PER_PLAYER) {
          sourceArr.splice(idx, 0, cardInst);
          return { ok: false, error: 'Limite massimale di permanenti in campo raggiunto.' };
        }
        if (asLand) {
          actor.landPlayedThisTurn += 1;
        }
        const isInstantSorcery = !asLand && !faceDown && isInstantOrSorceryTypeLine(cardInst.card.typeLine);
        if (isInstantSorcery) {
          if (fromZone === 'command') {
            actor.commandCastCounts[cardInst.uid] = (actor.commandCastCounts[cardInst.uid] || 0) + 1;
          }
          actor.storm += 1;
          if (cardInst.isCommander && state.settings.format === 'Oathbreaker') {
            actor.commandZone.push(cardInst);
          } else {
            actor.graveyard.unshift({ ...cardInst, revealed: false, faceDown: false });
          }
          appendLog(
            state,
            {
              kind: 'action',
              actorUid: actor.uid,
              actorName: actor.name,
              actorColor: actor.color,
              text: `${actor.name} gioca "${cardInst.card.name}" → ${
                cardInst.isCommander && state.settings.format === 'Oathbreaker' ? 'Zona Comando' : 'Cimitero'
              }.`,
            },
            nowMs
          );
        } else {
          const row = classifyPermanentRow(cardInst.card, asLand, faceDown);
          const kws = extractCardKeywords(cardInst.card, faceDown);
          const initialCounters = {};
          if (!faceDown && isPlaneswalkerTypeLine(cardInst.card.typeLine) && cardInst.card.loyalty) {
            const loy = parseNumericStat(cardInst.card.loyalty);
            if (loy > 0) initialCounters.loyalty = loy;
          }
          const pos = computeNextPermanentPosition(actor, row, cardInst.card.name, false);
          actor.battlefield.push({
            uid: cardInst.uid,
            ownerUid: cardInst.ownerUid,
            controllerUid: actor.uid,
            card: cardInst.card,
            isCommander: cardInst.isCommander,
            tapped: false,
            summoningSick: row === 'creatures' && !kws.includes('haste'),
            flipped: asLand && isMdfcLandCard(cardInst.card),
            faceDown,
            playedAsLand: asLand,
            row,
            counters: initialCounters,
            attachedTo: null,
            posX: pos.posX,
            posY: pos.posY,
            zIndex: nextPermanentZIndex(actor),
            enteredTurn: state.turnNumber,
          });
          appendLog(
            state,
            {
              kind: 'action',
              actorUid: actor.uid,
              actorName: actor.name,
              actorColor: actor.color,
              text: faceDown
                ? `${actor.name} gioca una carta a faccia in giù (2/2).`
                : asLand
                  ? `${actor.name} gioca la terra "${cardInst.card.name}".`
                  : `${actor.name} mette in campo "${cardInst.card.name}".`,
            },
            nowMs
          );
        }
      } else {
        // Push onto the visual Stack!
        if (state.stack.length >= MAX_STACK_ITEMS) {
          sourceArr.splice(idx, 0, cardInst);
          return { ok: false, error: 'La Pila è piena (max 40 elementi).' };
        }
        if (fromZone === 'command') {
          actor.commandCastCounts[cardInst.uid] = (actor.commandCastCounts[cardInst.uid] || 0) + 1;
        }
        actor.storm += 1;
        const taxCasts = fromZone === 'command' ? (actor.commandCastCounts[cardInst.uid] || 1) - 1 : 0;
        const taxText = taxCasts > 0 ? ` (+${taxCasts * 2} tassa)` : '';
        const targetDesc = clampStr(action.targetDesc, 160) || undefined;
        state.stack.push({
          id: makeUid('stk', nowMs),
          kind: 'spell',
          controllerUid: actor.uid,
          controllerName: actor.name,
          ownerUid: cardInst.ownerUid,
          cardInstance: { ...cardInst, revealed: !faceDown, faceDown },
          label: faceDown ? 'Magia a faccia in giù (2/2)' : `${cardInst.card.name}${taxText}`,
          targetDesc,
          sourceZone: fromZone,
          faceDown,
          createdAt: nowMs,
        });
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `${actor.name} lancia in Pila ${faceDown ? 'una magia a faccia in giù' : `"${cardInst.card.name}"${taxText}`}${
              targetDesc ? ` → ${targetDesc}` : ''
            }.`,
          },
          nowMs
        );
      }

      if (!actor.mulliganDone && actor.pendingBottomCount === 0) {
        actor.mulliganDone = true;
        // CR 103.8c: Starting player draws on Turn 1 in multiplayer (3+ players) even if playing straight from hand
        // (skip if an active Scry/Surveil/Tutor reveal is open so we never wipe pendingReveal mid-inspection!)
        if (
          !actor.pendingReveal &&
          state.turnNumber === 1 &&
          state.players.length >= 3 &&
          state.players[state.activeSeatIndex]?.uid === actor.uid
        ) {
          performAutoDrawIfEligible(state, actor, nowMs);
        }
      }
      touch();
      return { ok: true };
    }

    case 'add_ability_to_stack': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (state.stack.length >= MAX_STACK_ITEMS) return { ok: false, error: 'La Pila è piena.' };
      const label = clampStr(action.label, 160);
      if (!label) return { ok: false, error: 'Descrivi l’abilità da mettere in Pila.' };
      const targetDesc = clampStr(action.targetDesc, 160) || undefined;
      state.stack.push({
        id: makeUid('stk', nowMs),
        kind: 'ability',
        controllerUid: actor.uid,
        controllerName: actor.name,
        ownerUid: actor.uid,
        cardInstance: null,
        label,
        targetDesc,
        createdAt: nowMs,
      });
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name} mette in Pila l’abilità: "${label}"${targetDesc ? ` → ${targetDesc}` : ''}.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'resolve_stack_top': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (state.stack.length === 0) return { ok: false, error: 'La Pila è vuota.' };
      const item = state.stack.pop();
      const ctrl = findPlayer(state, item.controllerUid) || actor;
      const owner = findPlayer(state, item.ownerUid) || ctrl;
      if (item.kind === 'spell' && item.cardInstance) {
        const ci = item.cardInstance;
        const faceDown = Boolean(item.faceDown);
        const isInstantSorcery = !faceDown && isInstantOrSorceryTypeLine(ci.card.typeLine);
        if (isInstantSorcery) {
          if (ci.isCommander && state.settings.format === 'Oathbreaker') {
            owner.commandZone.push({ ...ci, faceDown: false });
          } else {
            owner.graveyard.unshift({ ...ci, revealed: false, faceDown: false });
          }
        } else if (ctrl.battlefield.length < MAX_BATTLEFIELD_PER_PLAYER) {
          const row = classifyPermanentRow(ci.card, false, faceDown);
          const kws = extractCardKeywords(ci.card, faceDown);
          const initialCounters = {};
          if (!faceDown && isPlaneswalkerTypeLine(ci.card.typeLine) && ci.card.loyalty) {
            const loy = parseNumericStat(ci.card.loyalty);
            if (loy > 0) initialCounters.loyalty = loy;
          }
          const pos = computeNextPermanentPosition(ctrl, row, ci.card.name, false);
          ctrl.battlefield.push({
            uid: ci.uid,
            ownerUid: ci.ownerUid,
            controllerUid: ctrl.uid,
            card: ci.card,
            isCommander: ci.isCommander,
            tapped: false,
            summoningSick: row === 'creatures' && !kws.includes('haste'),
            flipped: false,
            faceDown,
            playedAsLand: false,
            row,
            counters: initialCounters,
            attachedTo: null,
            posX: pos.posX,
            posY: pos.posY,
            zIndex: nextPermanentZIndex(ctrl),
            enteredTurn: state.turnNumber,
          });
        }
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `✅ Si risolve "${item.label}".`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'counter_stack_item': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const idx = state.stack.findIndex((s) => s.id === action.stackId);
      if (idx === -1) return { ok: false, error: 'Elemento non trovato in Pila.' };
      const [item] = state.stack.splice(idx, 1);
      if (item.kind === 'spell' && item.cardInstance) {
        const owner = findPlayer(state, item.ownerUid);
        if (owner) {
          if (item.cardInstance.isCommander) {
            owner.commandZone.push({ ...item.cardInstance, faceDown: false });
          } else {
            owner.graveyard.unshift({ ...item.cardInstance, revealed: false, faceDown: false });
          }
        }
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🚫 ${actor.name} neutralizza "${item.label}".`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'toggle_attacker': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const curActive = state.players[state.activeSeatIndex];
      if (curActive?.uid !== actor.uid) {
        return { ok: false, error: 'Puoi dichiarare attaccanti solo durante il tuo turno.' };
      }
      const existingIdx = state.combat.attackers.findIndex((a) => a.attackerUid === action.permanentUid);
      if (existingIdx !== -1 && (!action.defenderUid || state.combat.attackers[existingIdx].defenderUid === action.defenderUid)) {
        state.combat.attackers.splice(existingIdx, 1);
        state.combat.blockers = state.combat.blockers.filter((b) => b.attackerUid !== action.permanentUid);
        touch();
        return { ok: true };
      }

      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found || found.perm.controllerUid !== actor.uid) {
        return { ok: false, error: 'Puoi dichiarare attaccanti solo le tue creature.' };
      }
      const stats = getPermanentEffectiveStats(found.perm);
      if (!stats.isCreature) {
        return { ok: false, error: 'Solo le creature possono attaccare.' };
      }
      if (found.perm.tapped) {
        return { ok: false, error: 'Una creatura TAPpata non può attaccare.' };
      }
      const kws = extractCardKeywords(found.perm.card, found.perm.faceDown, found.perm.note);
      if (found.perm.summoningSick && !kws.includes('haste')) {
        return { ok: false, error: 'Una creatura con debolezza da evocazione senza Rapidità non può attaccare.' };
      }
      if (kws.includes('defender')) {
        return { ok: false, error: 'Una creatura con Difensore non può attaccare.' };
      }

      const otherAlive = state.players.filter((p) => p.uid !== actor.uid && !p.eliminated);
      let defenderUid = action.defenderUid;
      if (!defenderUid || !otherAlive.some((p) => p.uid === defenderUid)) {
        defenderUid = otherAlive[0]?.uid || actor.uid;
      }

      if (state.phase !== 'combat_attackers') {
        state.phase = 'combat_attackers';
      }
      if (existingIdx !== -1) {
        state.combat.attackers[existingIdx].defenderUid = defenderUid;
      } else {
        state.combat.attackers.push({
          attackerUid: found.perm.uid,
          controllerUid: actor.uid,
          defenderUid,
        });
      }
      state.combat.damageApplied = false;
      const defPlayer = findPlayer(state, defenderUid);
      appendLog(
        state,
        {
          kind: 'combat',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `⚔️ ${found.perm.faceDown ? 'Creatura 2/2' : found.perm.card.name} attacca ${defPlayer?.name || 'avversario'}.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'clear_attackers': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      if (state.players[state.activeSeatIndex]?.uid !== actor.uid) {
        return { ok: false, error: 'Solo il giocatore attaccante può annullare gli attaccanti.' };
      }
      clearCombat(state);
      touch();
      return { ok: true };
    }

    case 'assign_blocker': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const found = findPermanentAnywhere(state, action.blockerUid);
      if (!found) return { ok: false, error: 'Creatura bloccante non trovata.' };
      const canControlBlocker =
        found.perm.controllerUid === actor.uid || (state.soloMode && found.player.isDummy);
      if (!canControlBlocker) {
        return { ok: false, error: 'Puoi dichiarare bloccanti solo con le tue creature.' };
      }
      state.combat.blockers = state.combat.blockers.filter((b) => b.blockerUid !== action.blockerUid);
      if (action.attackerUid) {
        const blkStats = getPermanentEffectiveStats(found.perm);
        if (!blkStats.isCreature) {
          return { ok: false, error: 'Solo le creature possono bloccare.' };
        }
        if (found.perm.tapped) {
          return { ok: false, error: 'Una creatura TAPpata non può bloccare.' };
        }
        const atk = state.combat.attackers.find((a) => a.attackerUid === action.attackerUid);
        if (!atk) return { ok: false, error: 'Attaccante non valido.' };
        if (atk.defenderUid !== found.perm.controllerUid) {
          return { ok: false, error: 'Puoi bloccare solo le creature che stanno attaccando te.' };
        }
        const atkFound = findPermanentAnywhere(state, action.attackerUid);
        if (atkFound) {
          const atkKws = extractCardKeywords(atkFound.perm.card, atkFound.perm.faceDown, atkFound.perm.note);
          const blkKws = extractCardKeywords(found.perm.card, found.perm.faceDown, found.perm.note);
          if (atkKws.includes('flying') && !blkKws.includes('flying') && !blkKws.includes('reach')) {
            return {
              ok: false,
              error: 'Una creatura senza Volare o Raggiungere non può bloccare una creatura con Volare.',
            };
          }
        }
        const existingForAtk = state.combat.blockers.filter((b) => b.attackerUid === action.attackerUid).length;
        state.combat.blockers.push({
          blockerUid: found.perm.uid,
          controllerUid: found.perm.controllerUid,
          attackerUid: action.attackerUid,
          order: existingForAtk,
        });
        appendLog(
          state,
          {
            kind: 'combat',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `🛡️ ${found.perm.faceDown ? 'Creatura 2/2' : found.perm.card.name} blocca ${
              atkFound?.perm.faceDown ? 'Creatura 2/2' : atkFound?.perm.card.name || 'attaccante'
            }.`,
          },
          nowMs
        );
      }
      touch();
      return { ok: true };
    }

    case 'apply_combat_damage': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      if (state.players[state.activeSeatIndex]?.uid !== actor.uid) {
        return { ok: false, error: 'Solo il giocatore di turno può applicare i danni da combattimento.' };
      }
      if (!state.soloMode && state.phase === 'combat_attackers') {
        return { ok: false, error: 'Passa prima alla fase Dichiarazione Bloccanti per consentire la difesa.' };
      }
      if (state.combat.attackers.length === 0) {
        enterPhase(state, 'main2', nowMs);
        touch();
        return { ok: true };
      }
      // Ensure non-vigilant attackers are tapped even in soloMode direct damage application
      if (state.phase === 'combat_attackers') {
        for (const atk of state.combat.attackers) {
          const found = findPermanentAnywhere(state, atk.attackerUid);
          if (!found) continue;
          const kws = extractCardKeywords(found.perm.card, found.perm.faceDown, found.perm.note);
          if (!kws.includes('vigilance')) found.perm.tapped = true;
        }
      }
      const outcome = computeCombatOutcome(state);
      for (const [uid, delta] of Object.entries(outcome.lifeDeltas)) {
        const pl = findPlayer(state, uid);
        if (pl) {
          pl.life = clampInt(pl.life + delta, -9999, 9999, pl.life);
        }
      }
      for (const cd of outcome.commanderDamageDeltas) {
        const pl = findPlayer(state, cd.targetUid);
        if (pl) {
          pl.commanderDamage[cd.sourceKey] = clampInt(
            (pl.commanderDamage[cd.sourceKey] || 0) + cd.amount,
            0,
            999,
            0
          );
        }
      }
      for (const deadUid of outcome.dyingPermanentUids) {
        const found = findPermanentAnywhere(state, deadUid);
        if (!found) continue;
        const dest = found.perm.isCommander ? 'command' : 'graveyard';
        sendPermanentToZone(state, found.perm, dest);
      }
      appendLog(
        state,
        {
          kind: 'combat',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `💥 Danni combattimento applicati: ${
            outcome.summaryLines.slice(0, 3).join(' ') || 'nessun danno.'
          }`,
        },
        nowMs
      );
      clearCombat(state);
      state.phase = 'main2';
      checkStateBasedEliminations(state, nowMs);
      touch();
      return { ok: true };
    }

    case 'skip_combat_damage': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      if (state.players[state.activeSeatIndex]?.uid !== actor.uid) {
        return { ok: false, error: 'Solo il giocatore di turno può saltare i danni da combattimento.' };
      }
      clearCombat(state);
      state.phase = 'main2';
      appendLog(
        state,
        {
          kind: 'combat',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name} risolve il combattimento manualmente → Principale 2.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'draw_cards': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      actor.pendingReveal = null;
      const count = clampInt(action.count ?? 1, 1, 20, 1);
      const drawnCount = Math.min(count, actor.library.length);
      for (let i = 0; i < drawnCount; i++) {
        actor.hand.push(actor.library.shift());
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text:
            drawnCount === 0
              ? `⚠️ ${actor.name} prova a pescare ma il grimorio è vuoto!`
              : `${actor.name} pesca ${drawnCount} ${drawnCount === 1 ? 'carta' : 'carte'}.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'mill_cards': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      actor.pendingReveal = null;
      const count = clampInt(action.count ?? 1, 1, 30, 1);
      const milled = [];
      for (let i = 0; i < count && actor.library.length > 0; i++) {
        const c = actor.library.shift();
        actor.graveyard.unshift({ ...c, revealed: false, faceDown: false });
        milled.push(c.card.name);
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text:
            milled.length === 0
              ? `${actor.name} macina 0 carte (grimorio vuoto).`
              : `${actor.name} macina ${milled.length} ${milled.length === 1 ? 'carta' : 'carte'} (${milled
                  .slice(0, 3)
                  .join(', ')}${milled.length > 3 ? '…' : ''}).`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'shuffle_library': {
      actor.pendingReveal = null;
      shuffleInPlace(actor.library);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🔀 ${actor.name} mescola il grimorio.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'toggle_reveal_top': {
      actor.revealTopLibrary = !actor.revealTopLibrary;
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: actor.revealTopLibrary
            ? `👁️ ${actor.name} rivela la prima carta del grimorio${
                actor.library[0] ? `: "${actor.library[0].card.name}"` : ''
              }.`
            : `${actor.name} nasconde la prima carta del grimorio.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'toggle_reveal_hand': {
      if (action.cardUid) {
        const c = actor.hand.find((x) => x.uid === action.cardUid);
        if (!c) return { ok: false, error: 'Carta non trovata in mano.' };
        c.revealed = !c.revealed;
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: c.revealed
              ? `👁️ ${actor.name} rivela "${c.card.name}" dalla mano.`
              : `${actor.name} nasconde nuovamente una carta in mano.`,
          },
          nowMs
        );
      } else {
        const allRevealed = actor.hand.length > 0 && actor.hand.every((x) => x.revealed);
        for (const c of actor.hand) c.revealed = !allRevealed;
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: !allRevealed
              ? `👁️ ${actor.name} rivela l’intera mano (${actor.hand.length} carte).`
              : `${actor.name} nasconde la mano.`,
          },
          nowMs
        );
      }
      touch();
      return { ok: true };
    }

    case 'move_card': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const { cardUid, fromZone, toZone } = action;

      const VALID_BATTLEFIELD_TO_ZONES = new Set([
        'hand',
        'graveyard',
        'exile',
        'exile_face_down',
        'command',
        'library_top',
        'library_bottom',
      ]);
      if (fromZone === 'battlefield') {
        if (!VALID_BATTLEFIELD_TO_ZONES.has(toZone)) {
          return { ok: false, error: 'Zona di destinazione non valida.' };
        }
        const found = findPermanentAnywhere(state, cardUid);
        if (!found) return { ok: false, error: 'Permanente non trovato.' };
        const canMove =
          found.perm.controllerUid === actor.uid ||
          found.perm.ownerUid === actor.uid ||
          (state.soloMode && found.player.isDummy);
        if (!canMove) return { ok: false, error: 'Non puoi spostare questo permanente.' };
        if (toZone === 'command' && !found.perm.isCommander) {
          return { ok: false, error: 'Solo il Comandante può tornare nella Zona Comando.' };
        }
        const cardLabel = found.perm.faceDown ? 'Carta a faccia in giù' : found.perm.card.name;
        // Remove from combat if present
        state.combat.attackers = state.combat.attackers.filter((a) => a.attackerUid !== cardUid);
        state.combat.blockers = state.combat.blockers.filter(
          (b) => b.blockerUid !== cardUid && b.attackerUid !== cardUid
        );
        sendPermanentToZone(state, found.perm, toZone);
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `${actor.name} sposta "${cardLabel}" → ${zoneLabelIt(toZone)}.`,
          },
          nowMs
        );
        touch();
        return { ok: true };
      }

      const sourceArr =
        fromZone === 'hand'
          ? actor.hand
          : fromZone === 'graveyard'
            ? actor.graveyard
            : fromZone === 'exile'
              ? actor.exile
              : fromZone === 'command'
                ? actor.commandZone
                : fromZone === 'library'
                  ? actor.library
                  : null;
      const VALID_TO_ZONES = new Set([
        'battlefield',
        'battlefield_tapped',
        'hand',
        'graveyard',
        'exile',
        'exile_face_down',
        'command',
        'library_top',
        'library_bottom',
      ]);
      if (!VALID_TO_ZONES.has(toZone)) {
        return { ok: false, error: 'Zona di destinazione non valida.' };
      }
      if (!sourceArr) return { ok: false, error: 'Zona di origine non valida.' };
      const idx = sourceArr.findIndex((c) => c.uid === cardUid);
      if (idx === -1) return { ok: false, error: 'Carta non trovata.' };
      const [inst] = sourceArr.splice(idx, 1);
      if (fromZone === 'library' || toZone === 'library_top' || toZone === 'library_bottom') {
        actor.pendingReveal = null;
      }

      if (toZone === 'battlefield' || toZone === 'battlefield_tapped') {
        if (actor.battlefield.length >= MAX_BATTLEFIELD_PER_PLAYER) {
          sourceArr.splice(idx, 0, inst);
          return { ok: false, error: 'Limite permanenti raggiunto.' };
        }
        const asLand = isLandTypeLine(inst.card.typeLine);
        const row = classifyPermanentRow(inst.card, asLand, false);
        const kws = extractCardKeywords(inst.card, false);
        const initialCounters = {};
        if (isPlaneswalkerTypeLine(inst.card.typeLine) && inst.card.loyalty) {
          const loy = parseNumericStat(inst.card.loyalty);
          if (loy > 0) initialCounters.loyalty = loy;
        }
        const pos = computeNextPermanentPosition(actor, row, inst.card.name, false);
        actor.battlefield.push({
          uid: inst.uid,
          ownerUid: inst.ownerUid,
          controllerUid: actor.uid,
          card: inst.card,
          isCommander: inst.isCommander,
          tapped: toZone === 'battlefield_tapped',
          summoningSick: row === 'creatures' && !kws.includes('haste'),
          flipped: asLand && isMdfcLandCard(inst.card),
          faceDown: false,
          playedAsLand: asLand,
          row,
          counters: initialCounters,
          attachedTo: null,
          posX: pos.posX,
          posY: pos.posY,
          zIndex: nextPermanentZIndex(actor),
          enteredTurn: state.turnNumber,
        });
      } else if (toZone === 'hand') {
        actor.hand.push({ ...inst, revealed: Boolean(action.revealed), faceDown: false });
      } else if (toZone === 'graveyard') {
        actor.graveyard.unshift({ ...inst, revealed: false, faceDown: false });
      } else if (toZone === 'exile' || toZone === 'exile_face_down') {
        actor.exile.unshift({ ...inst, revealed: false, faceDown: toZone === 'exile_face_down' });
      } else if (toZone === 'command') {
        if (!inst.isCommander) {
          sourceArr.splice(idx, 0, inst);
          return { ok: false, error: 'Solo il Comandante può essere spostato nella Zona Comando.' };
        }
        actor.commandZone.push({ ...inst, revealed: false, faceDown: false });
      } else if (toZone === 'library_top') {
        actor.library.unshift({ ...inst, revealed: false, faceDown: false });
      } else if (toZone === 'library_bottom') {
        actor.library.push({ ...inst, revealed: false, faceDown: false });
      }

      // Strict Fog-of-War: hide card name when moving from a secret zone/face-down exile to a non-public zone
      const fromSecret = fromZone === 'hand' || fromZone === 'library' || Boolean(inst.faceDown);
      const toSecret =
        toZone === 'hand' ||
        toZone === 'library_top' ||
        toZone === 'library_bottom' ||
        toZone === 'exile_face_down';
      const hideName = fromSecret && toSecret && !action.revealed;

      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name} sposta ${hideName ? 'una carta' : `"${inst.card.name}"`} da ${zoneLabelIt(
            fromZone
          )} → ${zoneLabelIt(toZone)}.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'tap_permanent': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found) return { ok: false, error: 'Permanente non trovato.' };
      const allowed = found.perm.controllerUid === actor.uid || (state.soloMode && found.player.isDummy);
      if (!allowed) return { ok: false, error: 'Puoi TAPpare solo i tuoi permanenti.' };
      found.perm.tapped = action.tapped !== undefined ? Boolean(action.tapped) : !found.perm.tapped;
      touch();
      return { ok: true };
    }

    case 'untap_all': {
      for (const perm of actor.battlefield) {
        if (perm.tapped && perm.counters && Number(perm.counters.stun) > 0) {
          const remStun = Number(perm.counters.stun) - 1;
          if (remStun <= 0) delete perm.counters.stun;
          else perm.counters.stun = remStun;
        } else {
          perm.tapped = false;
        }
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `↺ ${actor.name} STAPpa tutti i propri permanenti.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'modify_counter': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found) return { ok: false, error: 'Permanente non trovato.' };
      const allowed = found.perm.controllerUid === actor.uid || (state.soloMode && found.player.isDummy);
      if (!allowed) return { ok: false, error: 'Puoi modificare i segnalini solo sui tuoi permanenti.' };
      const counterType = clampStr(action.counterType, 32, '+1/+1');
      if (!counterType || DANGEROUS_OBJECT_KEYS.has(counterType)) {
        return { ok: false, error: 'Tipo di segnalino non valido.' };
      }
      const delta = clampInt(action.delta, -99, 99, 0);
      if (!delta) return { ok: true };
      const existingKeys = Object.keys(found.perm.counters || {});
      if (
        !Object.prototype.hasOwnProperty.call(found.perm.counters, counterType) &&
        existingKeys.length >= MAX_PERMANENT_COUNTER_TYPES
      ) {
        return { ok: false, error: `Massimo ${MAX_PERMANENT_COUNTER_TYPES} tipi di segnalini per permanente.` };
      }
      const prev = clampInt(found.perm.counters[counterType] || 0, 0, 999, 0);
      const next = Math.max(0, Math.min(999, prev + delta));
      if (next === 0) {
        delete found.perm.counters[counterType];
      } else {
        found.perm.counters[counterType] = next;
      }
      // CR 704.5q: +1/+1 and -1/-1 counters annihilate pairwise
      const plusCnt = Number(found.perm.counters['+1/+1']) || 0;
      const minusCnt = Number(found.perm.counters['-1/-1']) || 0;
      if (plusCnt > 0 && minusCnt > 0) {
        const cancel = Math.min(plusCnt, minusCnt);
        if (plusCnt - cancel <= 0) delete found.perm.counters['+1/+1'];
        else found.perm.counters['+1/+1'] = plusCnt - cancel;
        if (minusCnt - cancel <= 0) delete found.perm.counters['-1/-1'];
        else found.perm.counters['-1/-1'] = minusCnt - cancel;
      }
      const finalCount = Number(found.perm.counters[counterType]) || 0;
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `${actor.name}: ${delta > 0 ? '+' : ''}${delta} segnalino [${counterType}] su "${
            found.perm.faceDown ? 'Creatura 2/2' : found.perm.card.name
          }" (ora ${finalCount}).`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'set_permanent_note': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found) return { ok: false, error: 'Permanente non trovato.' };
      const allowed = found.perm.controllerUid === actor.uid || (state.soloMode && found.player.isDummy);
      if (!allowed) return { ok: false, error: 'Puoi modificare le note solo sui tuoi permanenti.' };
      found.perm.note = clampStr(action.note, 60) || undefined;
      touch();
      return { ok: true };
    }

    case 'flip_permanent': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found) return { ok: false, error: 'Permanente non trovato.' };
      if (found.perm.controllerUid !== actor.uid) return { ok: false, error: 'Puoi girare solo i tuoi permanenti.' };
      if (found.perm.faceDown) {
        return { ok: false, error: 'Scopri prima la carta a faccia in giù per trasformarla.' };
      }
      found.perm.flipped = !found.perm.flipped;
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🔄 ${actor.name} trasforma "${found.perm.card.name}".`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'toggle_face_down': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found) return { ok: false, error: 'Permanente non trovato.' };
      if (found.perm.controllerUid !== actor.uid) {
        return { ok: false, error: 'Puoi girare a faccia in giù solo i tuoi permanenti.' };
      }
      found.perm.faceDown = !found.perm.faceDown;
      found.perm.row = classifyPermanentRow(found.perm.card, found.perm.playedAsLand, found.perm.faceDown);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: found.perm.faceDown
            ? `${actor.name} gira una carta a faccia in giù (2/2).`
            : `👁️ ${actor.name} scopre "${found.perm.card.name}" a faccia in su!`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'change_controller': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const found = findPermanentAnywhere(state, action.permanentUid);
      const nextCtrl = findPlayer(state, action.newControllerUid);
      if (!found || !nextCtrl) return { ok: false, error: 'Permanente o giocatore non trovato.' };
      // Prevent Fog-of-War theft: only current controller/owner (or host in soloMode) can hand over control
      const canTransfer =
        found.perm.controllerUid === actor.uid ||
        found.perm.ownerUid === actor.uid ||
        (state.soloMode && found.player.isDummy);
      if (!canTransfer) {
        return { ok: false, error: 'Solo il controllore attuale può cedere il controllo di questo permanente.' };
      }
      if (found.perm.controllerUid === nextCtrl.uid) return { ok: true };
      // Remove from active combat on controller change (CR 506.4)
      state.combat.attackers = state.combat.attackers.filter((a) => a.attackerUid !== found.perm.uid);
      state.combat.blockers = state.combat.blockers.filter(
        (b) => b.blockerUid !== found.perm.uid && b.attackerUid !== found.perm.uid
      );
      found.player.battlefield.splice(found.index, 1);
      found.perm.controllerUid = nextCtrl.uid;
      found.perm.summoningSick = found.perm.row === 'creatures';
      const nextPos = computeNextPermanentPosition(nextCtrl, found.perm.row, found.perm.card?.name, Boolean(found.perm.isToken));
      found.perm.posX = nextPos.posX;
      found.perm.posY = nextPos.posY;
      found.perm.zIndex = nextPermanentZIndex(nextCtrl);
      nextCtrl.battlefield.push(found.perm);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🔀 ${nextCtrl.name} prende il controllo di "${
            found.perm.faceDown ? 'Carta a faccia in giù' : found.perm.card.name
          }".`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'create_token': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const count = clampInt(action.count ?? 1, 1, 20, 1);
      if (actor.battlefield.length + count > MAX_BATTLEFIELD_PER_PLAYER) {
        return { ok: false, error: 'Limite permanenti in campo raggiunto.' };
      }
      const tokenName = clampStr(action.name, 80, 'Pedina');
      const typeLine = clampStr(action.typeLine, 120, 'Token Creature');
      const power = action.power !== undefined ? clampStr(String(action.power), 10) : undefined;
      const toughness = action.toughness !== undefined ? clampStr(String(action.toughness), 10) : undefined;
      const oracleText = clampStr(action.oracleText, 400) || undefined;
      const colors = Array.isArray(action.colors)
        ? action.colors.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(String(c))).slice(0, 5)
        : [];
      const image = sanitizeArenaImageUrl(action.image);
      const scryfallId = action.scryfallId ? clampStr(action.scryfallId, 64) : undefined;
      const row = classifyPermanentRow({ typeLine }, false, false);
      const kws = extractCardKeywords({ oracleText }, false);

      for (let i = 0; i < count; i++) {
        const pos = computeNextPermanentPosition(actor, row, tokenName, true);
        actor.battlefield.push({
          uid: makeUid('tok', nowMs),
          ownerUid: actor.uid,
          controllerUid: actor.uid,
          card: {
            id: makeUid('tokc', nowMs),
            scryfallId,
            name: tokenName,
            typeLine,
            cmc: 0,
            colors,
            colorIdentity: colors,
            oracleText,
            power,
            toughness,
            image,
            isToken: true,
          },
          isToken: true,
          tapped: Boolean(action.tapped),
          summoningSick: row === 'creatures' && !kws.includes('haste'),
          flipped: false,
          faceDown: false,
          playedAsLand: false,
          row,
          counters: {},
          attachedTo: null,
          posX: pos.posX,
          posY: pos.posY,
          zIndex: nextPermanentZIndex(actor),
          enteredTurn: state.turnNumber,
        });
      }
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `✨ ${actor.name} crea ${count}× pedina "${tokenName}"${
            power && toughness ? ` (${power}/${toughness})` : ''
          }.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'delete_token': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found || !found.perm.isToken) return { ok: false, error: 'Pedina non trovata.' };
      if (found.perm.controllerUid !== actor.uid && !(state.soloMode && found.player.isDummy)) {
        return { ok: false, error: 'Puoi rimuovere solo le tue pedine.' };
      }
      state.combat.attackers = state.combat.attackers.filter((a) => a.attackerUid !== found.perm.uid);
      state.combat.blockers = state.combat.blockers.filter(
        (b) => b.blockerUid !== found.perm.uid && b.attackerUid !== found.perm.uid
      );
      sendPermanentToZone(state, found.perm, 'graveyard');
      touch();
      return { ok: true };
    }

    case 'move_permanent_pos': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found) return { ok: false, error: 'Permanente non trovato.' };
      const allowed = found.perm.controllerUid === actor.uid || (state.soloMode && found.player.isDummy);
      if (!allowed) return { ok: false, error: 'Puoi spostare solo i tuoi permanenti.' };
      found.perm.posX = clampPos(action.posX, 5, 95, found.perm.posX ?? 50);
      found.perm.posY = clampPos(action.posY, 10, 90, found.perm.posY ?? 50);
      if (action.bringToFront !== false) {
        found.perm.zIndex = nextPermanentZIndex(found.player);
        if (found.perm.zIndex > 500) {
          normalizeBattlefieldZIndices(found.player);
        }
      }
      touch();
      return { ok: true };
    }

    case 'arrange_battlefield': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const mode = action.mode === 'stack_same' ? 'stack_same' : 'auto';
      arrangePlayerBattlefield(actor, mode);
      touch();
      return { ok: true };
    }

    case 'attach_permanent': {
      const found = findPermanentAnywhere(state, action.permanentUid);
      if (!found || found.perm.controllerUid !== actor.uid) {
        return { ok: false, error: 'Permanente non controllato da te.' };
      }
      if (!action.targetPermanentUid) {
        found.perm.attachedTo = null;
      } else {
        const target = findPermanentAnywhere(state, action.targetPermanentUid);
        if (!target || target.perm.uid === found.perm.uid) {
          return { ok: false, error: 'Bersaglio non valido.' };
        }
        found.perm.attachedTo = target.perm.uid;
      }
      touch();
      return { ok: true };
    }

    case 'start_scry': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      const mode = action.mode === 'surveil' || action.mode === 'look' ? action.mode : 'scry';
      const count = clampInt(action.count ?? 1, 1, 10, 1);
      const topCards = actor.library.slice(0, count);
      if (topCards.length === 0) return { ok: false, error: 'Il grimorio è vuoto.' };
      actor.pendingReveal = {
        mode,
        cards: topCards,
        requestedCount: topCards.length,
        createdAt: nowMs,
      };
      const label = mode === 'surveil' ? 'Sorvegliare' : mode === 'look' ? 'guardare la cima del grimorio' : 'Profetizzare';
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `👁️ ${actor.name} avvia ${label} (${topCards.length} carte).`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'resolve_scry': {
      if (!actor.pendingReveal || !['scry', 'surveil', 'look'].includes(actor.pendingReveal.mode)) {
        return { ok: false, error: 'Nessuna azione Scry/Surveil attiva.' };
      }
      const mode = actor.pendingReveal.mode;
      // Only allow resolving cards that are STILL present in actor.library (prevents card cloning!)
      const liveLibByUid = new Map(actor.library.map((c) => [c.uid, c]));
      const expected = actor.pendingReveal.cards.filter((c) => liveLibByUid.has(c.uid));
      const byUid = new Map(expected.map((c) => [c.uid, liveLibByUid.get(c.uid)]));
      const topUids = Array.isArray(action.topUids) ? action.topUids : [];
      const bottomUids = Array.isArray(action.bottomUids) ? action.bottomUids : [];
      const graveyardUids = mode === 'surveil' && Array.isArray(action.graveyardUids) ? action.graveyardUids : [];

      const used = new Set();
      const topCards = [];
      const bottomCards = [];
      const gyCards = [];
      for (const id of topUids) {
        if (byUid.has(id) && !used.has(id)) {
          used.add(id);
          topCards.push(byUid.get(id));
        }
      }
      for (const id of bottomUids) {
        if (byUid.has(id) && !used.has(id)) {
          used.add(id);
          bottomCards.push(byUid.get(id));
        }
      }
      for (const id of graveyardUids) {
        if (byUid.has(id) && !used.has(id)) {
          used.add(id);
          gyCards.push(byUid.get(id));
        }
      }
      // Safety: any omitted card stays on top so cards can never be lost
      for (const c of expected) {
        if (!used.has(c.uid)) topCards.push(c);
      }

      const resolvedUidSet = new Set(expected.map((c) => c.uid));
      const restOfLib = actor.library.filter((c) => !resolvedUidSet.has(c.uid));
      actor.library = [...topCards, ...restOfLib, ...bottomCards];
      for (const c of gyCards) {
        actor.graveyard.unshift({ ...c, revealed: false, faceDown: false });
      }
      actor.pendingReveal = null;

      const label = mode === 'surveil' ? 'Sorvegliare' : mode === 'look' ? 'Guarda Cima' : 'Profetizzare';
      const parts = [];
      if (topCards.length) parts.push(`${topCards.length} in cima`);
      if (bottomCards.length) parts.push(`${bottomCards.length} in fondo`);
      if (gyCards.length) parts.push(`${gyCards.length} al cimitero`);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🔮 ${actor.name} esegue ${label} ${expected.length} (${parts.join(', ')}).`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'start_tutor': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      // Sort alphabetically so searching the library NEVER leaks future top-to-bottom draw order
      const sortedCards = [...actor.library].sort((a, b) =>
        String(a?.card?.name || '').localeCompare(String(b?.card?.name || ''))
      );
      actor.pendingReveal = {
        mode: 'tutor',
        cards: sortedCards,
        requestedCount: sortedCards.length,
        createdAt: nowMs,
      };
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🔍 ${actor.name} sta cercando nel proprio grimorio...`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'resolve_tutor': {
      if (!actor.pendingReveal || actor.pendingReveal.mode !== 'tutor') {
        return { ok: false, error: 'Nessuna ricerca grimorio attiva.' };
      }
      const dest = action.destination || 'hand';
      const reveal = Boolean(action.reveal);
      const shouldShuffle = action.shuffle !== false;
      let chosen = null;

      if (action.cardUid) {
        const idx = actor.library.findIndex((c) => c.uid === action.cardUid);
        if (idx !== -1) {
          if (
            (dest === 'battlefield' || dest === 'battlefield_tapped') &&
            actor.battlefield.length >= MAX_BATTLEFIELD_PER_PLAYER
          ) {
            return { ok: false, error: 'Limite permanenti raggiunto.' };
          }
          [chosen] = actor.library.splice(idx, 1);
        }
      }

      if (shouldShuffle) {
        shuffleInPlace(actor.library);
      }

      if (chosen) {
        if (dest === 'battlefield' || dest === 'battlefield_tapped') {
          const asLand = isLandTypeLine(chosen.card.typeLine);
          const row = classifyPermanentRow(chosen.card, asLand, false);
          const kws = extractCardKeywords(chosen.card, false);
          const initialCounters = {};
          if (isPlaneswalkerTypeLine(chosen.card.typeLine) && chosen.card.loyalty) {
            const loy = parseNumericStat(chosen.card.loyalty);
            if (loy > 0) initialCounters.loyalty = loy;
          }
          const pos = computeNextPermanentPosition(actor, row, chosen.card.name, false);
          actor.battlefield.push({
            uid: chosen.uid,
            ownerUid: chosen.ownerUid,
            controllerUid: actor.uid,
            card: chosen.card,
            isCommander: chosen.isCommander,
            tapped: dest === 'battlefield_tapped',
            summoningSick: row === 'creatures' && !kws.includes('haste'),
            flipped: asLand && isMdfcLandCard(chosen.card),
            faceDown: false,
            playedAsLand: asLand,
            row,
            counters: initialCounters,
            attachedTo: null,
            posX: pos.posX,
            posY: pos.posY,
            zIndex: nextPermanentZIndex(actor),
            enteredTurn: state.turnNumber,
          });
        } else if (dest === 'library_top') {
          actor.library.unshift({ ...chosen, revealed: false, faceDown: false });
        } else if (dest === 'graveyard') {
          actor.graveyard.unshift({ ...chosen, revealed: false, faceDown: false });
        } else {
          actor.hand.push({ ...chosen, revealed: reveal, faceDown: false });
        }
      }

      actor.pendingReveal = null;
      const showName = chosen && (reveal || dest === 'battlefield' || dest === 'battlefield_tapped' || dest === 'graveyard');
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: chosen
            ? `🔍 ${actor.name} cerca nel grimorio → ${showName ? `"${chosen.card.name}"` : '1 carta'} in ${zoneLabelIt(
                dest
              )}${shouldShuffle ? ' e mescola' : ''}.`
            : `🔍 ${actor.name} chiude la ricerca nel grimorio${shouldShuffle ? ' e mescola' : ''}.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'cancel_library_modal': {
      const prevMode = actor.pendingReveal?.mode;
      actor.pendingReveal = null;
      if (prevMode === 'tutor') {
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `🔍 ${actor.name} ha chiuso la ricerca nel grimorio senza mescolare.`,
          },
          nowMs
        );
      } else if (prevMode) {
        appendLog(
          state,
          {
            kind: 'action',
            actorUid: actor.uid,
            actorName: actor.name,
            actorColor: actor.color,
            text: `👁️ ${actor.name} ha chiuso l’anteprima cima grimorio.`,
          },
          nowMs
        );
      }
      touch();
      return { ok: true };
    }

    case 'adjust_life': {
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const target = findPlayer(state, action.targetUid || actor.uid);
      if (!target) return { ok: false, error: 'Giocatore non trovato.' };
      if (target.uid !== actor.uid && !(state.soloMode && target.isDummy)) {
        return { ok: false, error: 'Puoi modificare solo i tuoi punti vita.' };
      }
      const delta = clampInt(action.delta, -500, 500, 0);
      if (!delta) return { ok: true };
      target.life = clampInt(target.life + delta, -9999, 9999, target.life);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `❤️ ${target.name}: ${delta > 0 ? '+' : ''}${delta} vita (ora ${target.life}).`,
        },
        nowMs
      );
      checkStateBasedEliminations(state, nowMs);
      touch();
      return { ok: true };
    }

    case 'set_life': {
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const target = findPlayer(state, action.targetUid || actor.uid);
      if (!target) return { ok: false, error: 'Giocatore non trovato.' };
      if (target.uid !== actor.uid && !(state.soloMode && target.isDummy)) {
        return { ok: false, error: 'Puoi impostare solo i tuoi punti vita.' };
      }
      target.life = clampInt(action.life, -9999, 9999, target.life);
      appendLog(
        state,
        {
          kind: 'action',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `❤️ Vita di ${target.name} impostata a ${target.life}.`,
        },
        nowMs
      );
      checkStateBasedEliminations(state, nowMs);
      touch();
      return { ok: true };
    }

    case 'adjust_player_counter': {
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const target = findPlayer(state, action.targetUid || actor.uid);
      if (!target) return { ok: false, error: 'Giocatore non trovato.' };
      if (target.uid !== actor.uid && !(state.soloMode && target.isDummy)) {
        return { ok: false, error: 'Puoi modificare solo i tuoi segnalini giocatore.' };
      }
      const allowedCounters = ['poison', 'energy', 'experience', 'rad', 'storm'];
      if (!allowedCounters.includes(action.counter)) return { ok: false, error: 'Segnalino non valido.' };
      const delta = clampInt(action.delta, -99, 99, 0);
      target[action.counter] = clampInt((target[action.counter] || 0) + delta, 0, 999, 0);
      checkStateBasedEliminations(state, nowMs);
      touch();
      return { ok: true };
    }

    case 'adjust_commander_damage': {
      if (actor.eliminated) return { ok: false, error: 'Sei stato eliminato dalla partita.' };
      const target = findPlayer(state, action.targetUid || actor.uid);
      if (!target) return { ok: false, error: 'Giocatore non trovato.' };
      if (target.uid !== actor.uid && !(state.soloMode && target.isDummy)) {
        return { ok: false, error: 'Puoi modificare solo i danni da comandante subiti da te.' };
      }
      const sourceKey = clampStr(action.sourceKey, 160);
      if (!sourceKey || DANGEROUS_OBJECT_KEYS.has(sourceKey)) {
        return { ok: false, error: 'Comandante sorgente mancante o non valido.' };
      }
      if (
        !Object.prototype.hasOwnProperty.call(target.commanderDamage, sourceKey) &&
        Object.keys(target.commanderDamage || {}).length >= MAX_COMMANDER_DAMAGE_KEYS
      ) {
        return { ok: false, error: 'Limite sorgenti danno comandante raggiunto.' };
      }
      const delta = clampInt(action.delta, -99, 99, 0);
      if (!delta) return { ok: true };
      const prev = clampInt(target.commanderDamage[sourceKey] || 0, 0, 999, 0);
      const next = clampInt(prev + delta, 0, 999, 0);
      target.commanderDamage[sourceKey] = next;
      const reduceLife =
        action.alsoReduceLife !== undefined
          ? Boolean(action.alsoReduceLife)
          : state.settings.cmdDamageReducesLife;
      if (reduceLife) {
        const appliedDelta = next - prev;
        target.life = clampInt(target.life - appliedDelta, -9999, 9999, target.life);
      }
      appendLog(
        state,
        {
          kind: 'combat',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `👑 Danno Comandante (${action.sourceName || sourceKey}) su ${target.name}: ${
            delta > 0 ? '+' : ''
          }${delta} (totale ${next}/${state.settings.cmdDamageLethal}).`,
        },
        nowMs
      );
      checkStateBasedEliminations(state, nowMs);
      touch();
      return { ok: true };
    }

    case 'adjust_mana': {
      if (!MANA_COLORS.includes(action.color)) return { ok: false, error: 'Colore mana non valido.' };
      const delta = clampInt(action.delta, -50, 50, 0);
      actor.manaPool[action.color] = clampInt((actor.manaPool[action.color] || 0) + delta, 0, 999, 0);
      touch();
      return { ok: true };
    }

    case 'clear_mana': {
      actor.manaPool = createEmptyManaPool();
      touch();
      return { ok: true };
    }

    case 'set_monarch': {
      state.monarchUid = action.uid && findPlayer(state, action.uid) ? action.uid : null;
      const mon = state.monarchUid ? findPlayer(state, state.monarchUid) : null;
      appendLog(
        state,
        {
          kind: 'system',
          text: mon ? `👑 ${mon.name} diventa il Monarca!` : 'Corona del Monarca rimossa.',
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'set_initiative': {
      state.initiativeUid = action.uid && findPlayer(state, action.uid) ? action.uid : null;
      const init = state.initiativeUid ? findPlayer(state, state.initiativeUid) : null;
      appendLog(
        state,
        {
          kind: 'system',
          text: init ? `🧭 ${init.name} prende l’Iniziativa!` : 'Iniziativa rimossa.',
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'set_day_night': {
      state.dayNight = action.value === 'day' || action.value === 'night' ? action.value : null;
      touch();
      return { ok: true };
    }

    case 'ping_target': {
      const targetType = ['permanent', 'stack', 'player', 'zone'].includes(action.targetType)
        ? action.targetType
        : 'permanent';
      const targetId = clampStr(action.targetId, 128);
      if (!targetId) return { ok: false, error: 'Bersaglio ping mancante.' };
      const label = clampStr(action.label, 80) || undefined;
      state.pings.push({
        id: makeUid('ping', nowMs),
        byUid: actor.uid,
        byName: actor.name,
        byColor: actor.color,
        targetType,
        targetId,
        label,
        createdAt: nowMs,
        expiresAt: nowMs + PING_TTL_MS,
      });
      if (state.pings.length > MAX_PINGS) {
        state.pings = state.pings.slice(state.pings.length - MAX_PINGS);
      }
      appendLog(
        state,
        {
          kind: 'ping',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🎯 ${actor.name} indica ${label || 'un bersaglio'}!`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'send_chat': {
      const text = clampStr(action.text, 240);
      if (!text) return { ok: false, error: 'Messaggio vuoto.' };
      appendLog(
        state,
        {
          kind: action.isEmote ? 'emote' : 'chat',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'roll_dice': {
      const allowedSides = [4, 6, 8, 10, 12, 20, 100];
      const sides = allowedSides.includes(Number(action.sides)) ? Number(action.sides) : 20;
      const count = clampInt(action.count ?? 1, 1, 10, 1);
      const rolls = [];
      for (let i = 0; i < count; i++) rolls.push(randomInt(sides) + 1);
      const sum = rolls.reduce((a, b) => a + b, 0);
      appendLog(
        state,
        {
          kind: 'dice',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text:
            count === 1
              ? `🎲 ${actor.name} tira d${sides}: **${rolls[0]}**`
              : `🎲 ${actor.name} tira ${count}d${sides}: [${rolls.join(', ')}] (totale ${sum})`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'flip_coin': {
      const count = clampInt(action.count ?? 1, 1, 10, 1);
      const flips = [];
      for (let i = 0; i < count; i++) flips.push(randomInt(2) === 0 ? 'Testa' : 'Croce');
      appendLog(
        state,
        {
          kind: 'dice',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🪙 ${actor.name} lancia ${count === 1 ? 'una moneta' : `${count} monete`}: ${flips.join(', ')}.`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'high_roll': {
      const results = state.players.map((p) => ({ p, roll: randomInt(20) + 1 }));
      results.sort((a, b) => b.roll - a.roll);
      const summary = results.map((r) => `${r.p.name}: ${r.roll}`).join(' · ');
      appendLog(
        state,
        {
          kind: 'dice',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🎲 Sorteggio High-Roll (d20): ${summary} → Vince ${results[0]?.p.name || '—'}!`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    case 'concede': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      actor.eliminated = true;
      actor.conceded = true;
      actor.eliminationReason = 'Ha concesso';
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🏳️ ${actor.name} ha concesso la partita.`,
        },
        nowMs
      );
      if (state.players.length === 1) {
        state.status = 'finished';
        state.winnerUid = null;
        state.winnerName = 'Pratica terminata';
        state.finishedAt = nowMs;
      } else {
        checkStateBasedEliminations(state, nowMs);
      }
      touch();
      return { ok: true };
    }

    case 'declare_winner': {
      if (state.status !== 'playing') return { ok: false, error: 'Partita non attiva.' };
      if (actor.eliminated && actor.uid !== state.hostUid) {
        return { ok: false, error: 'Un giocatore eliminato non può dichiarare un vincitore.' };
      }
      const winner = findPlayer(state, action.winnerUid);
      if (!winner) return { ok: false, error: 'Vincitore non trovato.' };
      if (winner.eliminated) {
        return { ok: false, error: 'Un giocatore già eliminato non può essere dichiarato vincitore.' };
      }
      // In 3-4 player online pods, only the host can unilaterally declare a winner;
      // in 1v1, a non-host player may concede victory to their opponent (never self-declare).
      if (!state.soloMode && actor.uid !== state.hostUid) {
        if (winner.uid === actor.uid) {
          return { ok: false, error: 'Solo l’host (o gli avversari) possono dichiararti vincitore.' };
        }
        const alivePlayers = state.players.filter((p) => !p.eliminated);
        if (alivePlayers.length > 2) {
          return { ok: false, error: 'In pod multiplayer solo l’host può dichiarare il vincitore.' };
        }
      }
      state.status = 'finished';
      state.winnerUid = winner.uid;
      state.winnerName = winner.name;
      state.finishedAt = nowMs;
      appendLog(
        state,
        {
          kind: 'system',
          actorUid: actor.uid,
          actorName: actor.name,
          actorColor: actor.color,
          text: `🏆 ${winner.name} è stato dichiarato vincitore della partita!`,
        },
        nowMs
      );
      touch();
      return { ok: true };
    }

    default:
      return { ok: false, error: `Azione sconosciuta: ${action.type}` };
  }
}

function playerCardCountLabel(p) {
  return `${p.deckCardCount || 0} carte`;
}

function zoneLabelIt(zone) {
  switch (zone) {
    case 'hand':
      return 'Mano';
    case 'battlefield':
      return 'Campo di Battaglia';
    case 'battlefield_tapped':
      return 'Campo (TAPpata)';
    case 'graveyard':
      return 'Cimitero';
    case 'exile':
      return 'Esilio';
    case 'exile_face_down':
      return 'Esilio (coperta)';
    case 'command':
      return 'Zona Comando';
    case 'library':
      return 'Grimorio';
    case 'library_top':
      return 'Cima del Grimorio';
    case 'library_bottom':
      return 'Fondo del Grimorio';
    default:
      return String(zone);
  }
}

const FACE_DOWN_CARD_MASK = {
  id: 'face_down',
  name: 'Carta a faccia in giù',
  typeLine: 'Creature',
  cmc: 0,
  colors: [],
  colorIdentity: [],
  oracleText: 'Creatura 2/2 a faccia in giù (Morph / Manifest / Cloak).',
  power: '2',
  toughness: '2',
};

/**
 * Authoritative Fog-of-War projection:
 * Strips every opponent's private hand cards, private library contents, pending Scry/Tutor reveals,
 * face-down permanents, and face-down exiled cards before serializing state to a client!
 */
export function projectArenaStateForViewer(state, viewerUid, nowMs = Date.now()) {
  const activePings = (state.pings || []).filter((p) => p.expiresAt > nowMs);

  const projectedPlayers = state.players.map((p) => {
    const isSelf = p.uid === viewerUid;

    const hand = isSelf
      ? p.hand
      : p.hand.map((c) =>
          c.revealed
            ? c
            : {
                uid: c.uid,
                ownerUid: c.ownerUid,
                hidden: true,
              }
        );

    const battlefield = p.battlefield.map((perm) => {
      if (!perm.faceDown || perm.ownerUid === viewerUid || perm.controllerUid === viewerUid) {
        return perm;
      }
      return {
        ...perm,
        card: FACE_DOWN_CARD_MASK,
      };
    });

    const exile = p.exile.map((c) => {
      if (!c.faceDown || c.ownerUid === viewerUid) return c;
      return {
        uid: c.uid,
        ownerUid: c.ownerUid,
        hidden: true,
        faceDown: true,
      };
    });

    return {
      uid: p.uid,
      name: p.name,
      seatIndex: p.seatIndex,
      color: p.color,
      connected: p.connected,
      ready: p.ready,
      isDummy: p.isDummy || false,
      deckId: isSelf || state.status === 'finished' ? p.deckId : undefined,
      deckName: isSelf || state.status === 'finished' ? p.deckName : p.deckName ? 'Mazzo Segreto' : undefined,
      deckFormat: p.deckFormat,
      commanderName: p.commanderName,
      commanderImage: p.commanderImage,
      deckCardCount: p.deckCardCount,
      life: p.life,
      poison: p.poison,
      energy: p.energy,
      experience: p.experience,
      rad: p.rad,
      storm: p.storm,
      manaPool: p.manaPool,
      commanderDamage: p.commanderDamage,
      commandCastCounts: p.commandCastCounts,
      mulligans: p.mulligans,
      mulliganDone: p.mulliganDone,
      pendingBottomCount: p.pendingBottomCount,
      landPlayedThisTurn: p.landPlayedThisTurn,
      revealTopLibrary: p.revealTopLibrary,
      eliminated: p.eliminated,
      conceded: p.conceded,
      eliminationReason: p.eliminationReason,
      handCount: p.hand.length,
      libraryCount: p.library.length,
      topLibraryCard: p.revealTopLibrary ? p.library[0] || null : null,
      hand,
      battlefield,
      graveyard: p.graveyard,
      exile,
      commandZone: p.commandZone,
      pendingReveal: isSelf ? p.pendingReveal : null,
    };
  });

  const projectedStack = state.stack.map((item) => {
    if (!item.faceDown || !item.cardInstance || item.ownerUid === viewerUid || item.controllerUid === viewerUid) {
      return item;
    }
    return {
      ...item,
      cardInstance: {
        ...item.cardInstance,
        card: FACE_DOWN_CARD_MASK,
      },
    };
  });

  return {
    roomCode: state.roomCode,
    status: state.status,
    soloMode: state.soloMode,
    hostUid: state.hostUid,
    createdAt: state.createdAt,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    turnStartedAt: state.turnStartedAt,
    updatedAt: state.updatedAt,
    revision: state.revision,
    settings: state.settings,
    turnNumber: state.turnNumber,
    firstSeatIndex: state.firstSeatIndex,
    activeSeatIndex: state.activeSeatIndex,
    prioritySeatIndex: state.prioritySeatIndex,
    phase: state.phase,
    monarchUid: state.monarchUid,
    initiativeUid: state.initiativeUid,
    dayNight: state.dayNight,
    winnerUid: state.winnerUid,
    winnerName: state.winnerName,
    players: projectedPlayers,
    stack: projectedStack,
    combat: state.combat,
    pings: activePings,
    log: state.log,
    viewerUid,
  };
}
