import type { PriceSettings, PricesSnapshot } from '../types/mtg';
import {
  DEFAULT_PRICE_SETTINGS,
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallPriceEur,
  resolveScryfallEntriesBatch,
  findResolvedCard,
  throttledScryfallFetch,
  type ScryfallCard,
} from './scryfall';
import { computePriceFromSnapshot, sanitizePricesSnapshot } from './priceUtils';
import { createTimeoutSignal, normalizeCardName, sanitizeScryfallImageUrl } from './mtgUtils';

export interface DailyCardItem {
  id: string;
  name: string;
  printedName?: string;
  setCode: string;
  setName: string;
  typeLine: string;
  manaCost: string;
  oracleText: string;
  strategyTag?: string;
  reasonIt?: string;
  priceEur: number;
  pricesSnapshot?: PricesSnapshot;
  image: string;
  imageBack?: string;
  edhrecRank?: number;
  scryfallUrl?: string;
  rawScryfall?: ScryfallCard;
}

export interface DailyComboCardInfo {
  name: string;
  image?: string;
  priceEur?: number;
  scryfallId?: string;
}

export interface DailyComboItem {
  id: string;
  cards: DailyComboCardInfo[];
  identity: string[];
  results: string[];
  steps: string;
  prerequisites?: string;
  manaNeeded?: string;
  popularity?: number;
  source: 'Commander Spellbook / EDHREC' | 'Curata Arcane Vault';
  url?: string;
}

const CURATED_IT_COMMENTARY: Record<string, { tag: string; reason: string }> = {
  'rhystic study': {
    tag: 'Motore di Pescata',
    reason: 'La tassa più iconica del Commander: genera un vantaggio carte costante in ogni tavolo multiplayer.',
  },
  'smothering tithe': {
    tag: 'Motore di Tesori',
    reason: 'Trasforma le pescate avversarie in un’esplosione di mana tramite pedine Tesoro.',
  },
  'cyclonic rift': {
    tag: 'Board Wipe Asimmetrico',
    reason: 'Lanciata in Sovraccarico alla fine del turno avversario ribalta all’istante qualsiasi partita.',
  },
  'heroic intervention': {
    tag: 'Protezione Globale',
    reason: 'Salva l’intero board da ira di dio e rimozioni mirate con soli 2 mana.',
  },
  "jeska's will": {
    tag: 'Esplosione di Mana + Impulso',
    reason: 'Con il Comandante in campo fa sia da rituale rosso che da pescata impulsiva da 3 carte.',
  },
  'black market connections': {
    tag: 'Valore Multi-Modale',
    reason: 'Ogni turno offre Tesori, carte extra e mutaforma per soli punti vita.',
  },
  'esper sentinel': {
    tag: 'Tassa Turno 1',
    reason: 'Un mini Rhystic Study bianco a costo 1, eccellente in ogni mazzo aggressivo o midrange.',
  },
  "teferi's protection": {
    tag: 'Salvezza Totale',
    reason: 'Ti rende praticamente intoccabile fino al tuo turno successivo evitando combo e board wipe.',
  },
  'the one ring': {
    tag: 'Protezione + Card Advantage',
    reason: 'Offre un turno di immunità e un motore di pescata esponenziale incolore.',
  },
  'sylvan library': {
    tag: 'Selezione + Pescata',
    reason: 'Filtra le prime 3 carte del mazzo ogni turno con la possibilità di tenerle pagando vite.',
  },
  'demonic tutor': {
    tag: 'Tutore Universale',
    reason: 'Trova qualsiasi risposta, pezzo combo o terra a costo 2 senza rivelarla.',
  },
  'farewell': {
    tag: 'Reset Flessibile',
    reason: 'Esilia selettivamente artefatti, creature, incantesimi e cimiteri aggirando indistruttibile.',
  },
  'orcish bowmasters': {
    tag: 'Punisher + Flash',
    reason: 'Punisce pesantemente le pescate extra avversarie costruendo pressione sul board.',
  },
};

const FALLBACK_CARDS: DailyCardItem[] = [
  {
    id: 'fallback_rhystic',
    name: 'Rhystic Study',
    printedName: 'Studio Ristico',
    setCode: 'WOT',
    setName: 'Wilds of Eldraine: Enchanting Tales',
    typeLine: 'Enchantment',
    manaCost: '{2}{U}',
    oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
    strategyTag: 'Motore di Pescata',
    reasonIt: CURATED_IT_COMMENTARY['rhystic study'].reason,
    priceEur: 42.9,
    image: 'https://api.scryfall.com/cards/d6914dba-0d27-4055-ac34-b3ebf5802221?format=image&version=grid',
    edhrecRank: 6,
  },
  {
    id: 'fallback_smothering',
    name: 'Smothering Tithe',
    printedName: 'Decima Soffocante',
    setCode: 'CMM',
    setName: 'Commander Masters',
    typeLine: 'Enchantment',
    manaCost: '{3}{W}',
    oracleText: 'Whenever an opponent draws a card, that player may pay {2}. If the player doesn’t, you create a Treasure token.',
    strategyTag: 'Motore di Tesori',
    reasonIt: CURATED_IT_COMMENTARY['smothering tithe'].reason,
    priceEur: 24.5,
    image: 'https://api.scryfall.com/cards/861b5889-0183-4bee-afeb-a4b2aa700a8e?format=image&version=grid',
    edhrecRank: 11,
  },
  {
    id: 'fallback_heroic',
    name: 'Heroic Intervention',
    printedName: 'Intervento Eroico',
    setCode: 'CMM',
    setName: 'Commander Masters',
    typeLine: 'Instant',
    manaCost: '{1}{G}',
    oracleText: 'Permanents you control gain hexproof and indestructible until end of turn.',
    strategyTag: 'Protezione Globale',
    reasonIt: CURATED_IT_COMMENTARY['heroic intervention'].reason,
    priceEur: 10.2,
    image: 'https://api.scryfall.com/cards/e32c67d1-187f-40df-b3b3-6036f5c92834?format=image&version=grid',
    edhrecRank: 19,
  },
  {
    id: 'fallback_jeskas',
    name: "Jeska's Will",
    printedName: 'Volontà di Jeska',
    setCode: 'MKC',
    setName: 'Murders at Karlov Manor Commander',
    typeLine: 'Sorcery',
    manaCost: '{2}{R}',
    oracleText: 'Choose one (or both if you control a commander): Add {R} for each card in target opponent’s hand; Exile the top three cards of your library, you may play them this turn.',
    strategyTag: 'Esplosione di Mana',
    reasonIt: CURATED_IT_COMMENTARY["jeska's will"].reason,
    priceEur: 18.8,
    image: 'https://api.scryfall.com/cards/99e0c371-1024-4432-9fd9-3bc29c8d38e4?format=image&version=grid',
    edhrecRank: 24,
  },
  {
    id: 'fallback_black_market',
    name: 'Black Market Connections',
    setCode: 'LCC',
    setName: 'The Lost Caverns of Ixalan Commander',
    typeLine: 'Enchantment',
    manaCost: '{2}{B}',
    oracleText: 'At the beginning of your precombat main phase, choose one or more — Sell Contraband (Treasure, -1 life), Buy Information (Draw, -2 life), Hire a Mercenary (3/2 Shapeshifter, -3 life).',
    strategyTag: 'Valore Multi-Modale',
    reasonIt: CURATED_IT_COMMENTARY['black market connections'].reason,
    priceEur: 14.5,
    image: 'https://api.scryfall.com/cards/b8c66fab-7494-42b1-bc4e-dae85a48fa41?format=image&version=grid',
    edhrecRank: 31,
  },
];

const FALLBACK_COMBOS: DailyComboItem[] = [
  {
    id: 'fb_combo_1',
    cards: [
      { name: 'Heliod, Sun-Crowned', image: 'https://api.scryfall.com/cards/3245ff74-1f9c-4518-a23f-1579f338f232?format=image&version=grid', priceEur: 12.5 },
      { name: 'Walking Ballista', image: 'https://api.scryfall.com/cards/5272436e-74f0-44c4-a291-ea8ebc3f1525?format=image&version=grid', priceEur: 14.0 },
    ],
    identity: ['W'],
    manaNeeded: '{1}{W}',
    prerequisites: 'Entrambi i permanenti sul campo, Walking Ballista con almeno 2 segnalini +1/+1.',
    results: ['Danni infiniti agli avversari', 'Punti vita infiniti'],
    steps: 'Dai Legame Vitale a Walking Ballista tramite Heliod. Rimuovi un segnalino per infliggere 1 danno: guadagni 1 vita e Heliod rimette un segnalino +1/+1 sulla Ballista in loop infinito.',
    source: 'Curata Arcane Vault',
  },
  {
    id: 'fb_combo_2',
    cards: [
      { name: 'Exquisite Blood', image: 'https://api.scryfall.com/cards/0e8ccfa7-4178-476a-a155-0ca1c98556c9?format=image&version=grid', priceEur: 22.0 },
      { name: 'Sanguine Bond', image: 'https://api.scryfall.com/cards/ad4de9f1-7a39-45af-828e-c59234d9e9b9?format=image&version=grid', priceEur: 2.5 },
    ],
    identity: ['B'],
    prerequisites: 'Entrambi gli incantesimi in gioco + un qualsiasi danno o guadagno vita.',
    results: ['Perdita infinita di punti vita per gli avversari', 'Punti vita infiniti'],
    steps: 'Appena un avversario perde almeno 1 punto vita (o tu ne guadagni 1), i due incantesimi si innescano a vicenda in catena fino a ridurre a 0 tutti gli avversari.',
    source: 'Curata Arcane Vault',
  },
  {
    id: 'fb_combo_3',
    cards: [
      { name: 'Isochron Scepter', image: 'https://api.scryfall.com/cards/2aa24fe0-e275-4307-b26c-2a656068a451?format=image&version=grid', priceEur: 11.0 },
      { name: 'Dramatic Reversal', image: 'https://api.scryfall.com/cards/30de9083-8702-471c-92e7-5cf89936a208?format=image&version=grid', priceEur: 0.8 },
    ],
    identity: ['U'],
    manaNeeded: '{2}',
    prerequisites: 'Dramatic Reversal impresso su Isochron Scepter; permanenti non-terra che producono almeno 3 mana.',
    results: ['Mana infinito', 'Storm infinito', 'Stappaggi infiniti'],
    steps: 'Attiva Isochron Scepter pagando {2}: lanci una copia di Dramatic Reversal che stappa Scettro e tutte le rocce di mana in loop infinito.',
    source: 'Curata Arcane Vault',
  },
  {
    id: 'fb_combo_4',
    cards: [
      { name: 'Niv-Mizzet, Parun', image: 'https://api.scryfall.com/cards/86c5c337-d25f-4c3e-9762-09ed0c2d36d7?format=image&version=grid', priceEur: 1.8 },
      { name: 'Curiosity', image: 'https://api.scryfall.com/cards/c5a0be10-c20f-4ac0-89a5-1770ecf48aad?format=image&version=grid', priceEur: 0.5 },
    ],
    identity: ['U', 'R'],
    prerequisites: 'Niv-Mizzet incantato da Curiosity + almeno 1 pescata o istantaneo/stregoneria.',
    results: ['Danni pari alle carte nel mazzo', 'Pesca l’intero grimorio'],
    steps: 'Quando peschi una carta infliggi 1 danno a un avversario; Curiosity si innesca facendoti pescare un’altra carta, ripetendo fino a chiudere il tavolo.',
    source: 'Curata Arcane Vault',
  },
  {
    id: 'fb_combo_5',
    cards: [
      { name: "Thassa's Oracle", image: 'https://api.scryfall.com/cards/726e8b29-13e9-4138-b6a9-d2a0d8188d1c?format=image&version=grid', priceEur: 14.5 },
      { name: 'Demonic Consultation', image: 'https://api.scryfall.com/cards/1d779f19-3068-4976-b96b-8f93d156900b?format=image&version=grid', priceEur: 9.5 },
    ],
    identity: ['U', 'B'],
    manaNeeded: '{U}{U}{B}',
    prerequisites: 'Entrambe le carte in mano.',
    results: ['Vittoria immediata della partita'],
    steps: 'Lancia Thassa’s Oracle. Con la sua abilità ETB in pila, lancia Demonic Consultation nominando una carta non presente nel mazzo per esiliare l’intero grimorio e vincere subito.',
    source: 'Curata Arcane Vault',
  },
  {
    id: 'fb_combo_6',
    cards: [
      { name: 'Kiki-Jiki, Mirror Breaker', image: 'https://api.scryfall.com/cards/a2ff0ee3-9600-4c7d-acec-6ec90595384e?format=image&version=grid', priceEur: 7.5 },
      { name: 'Zealous Conscripts', image: 'https://api.scryfall.com/cards/df3784d4-80cd-4f78-afb3-d61f3bab5b2c?format=image&version=grid', priceEur: 0.6 },
    ],
    identity: ['R'],
    prerequisites: 'Kiki-Jiki stappato in campo, Zealous Conscripts in campo.',
    results: ['Pedine 3/3 con Rapidità infinite'],
    steps: 'Tappa Kiki-Jiki per creare una copia di Zealous Conscripts; la copia entra e stappa Kiki-Jiki. Ripeti all’infinito e attacca per la vittoria.',
    source: 'Curata Arcane Vault',
  },
];

function getTodaySeed(): number {
  const now = new Date();
  return now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
}

const DAILY_CARD_POOL_CACHE_PREFIX = 'av2_daily_card_pool_v3_';
const DAILY_COMBO_POOL_CACHE_PREFIX = 'av2_daily_combo_pool_v3_';

function getTodayCacheDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function pruneOldDailyStorageKeys(prefix: string, keepKey: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix) && k !== keepKey) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {
    // ignore
  }
}

/**
 * Races a shared module-level in-flight promise against an individual caller's AbortSignal
 * without aborting the shared network request (prevents AbortSignal poisoning of concurrent callers).
 */
function raceWithCallerAbort<T>(
  sharedPromise: Promise<T>,
  signal: AbortSignal | undefined,
  fallbackValue: T
): Promise<T> {
  if (!signal) return sharedPromise;
  if (signal.aborted) return Promise.resolve(fallbackValue);
  return new Promise<T>((resolve) => {
    const onAbort = () => resolve(fallbackValue);
    signal.addEventListener('abort', onAbort, { once: true });
    sharedPromise.then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve(fallbackValue);
      }
    );
  });
}

let memoryCardPool: DailyCardItem[] = [];
let memoryCardPoolDate = '';
let memoryComboPool: DailyComboItem[] = [];
let memoryComboPoolDate = '';
let inFlightCardPool: Promise<DailyCardItem[]> | null = null;
let inFlightComboPool: Promise<DailyComboItem[]> | null = null;
let lastCardPoolFailAt = 0;
let lastComboPoolFailAt = 0;
const FAIL_BACKOFF_MS = 5 * 60 * 1000;
const cardMetaCache = new Map<string, { image?: string; priceEur?: number; scryfallId?: string }>();
const inFlightComboHydrations = new Map<string, Promise<DailyComboItem>>();

function safeStep(len: number, preferred: number): number {
  if (len <= 1) return 1;
  let step = preferred;
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  while (gcd(len, step) !== 1) step++;
  return step;
}

function scryfallToDailyCard(c: ScryfallCard, priceSettings?: PriceSettings): DailyCardItem | null {
  const img = sanitizeScryfallImageUrl(extractScryfallImage(c, 'normal'));
  if (!img) return null;
  const norm = normalizeCardName(c.name);
  const curated = Object.hasOwn(CURATED_IT_COMMENTARY, norm) ? CURATED_IT_COMMENTARY[norm] : undefined;
  const pricesSnapshot = sanitizePricesSnapshot(c.prices);
  return {
    id: c.id,
    name: c.name,
    printedName: c.printed_name || c.card_faces?.[0]?.printed_name || undefined,
    setCode: (c.set || '???').toUpperCase(),
    setName: c.set_name,
    typeLine: c.type_line,
    manaCost: c.mana_cost || c.card_faces?.[0]?.mana_cost || '',
    oracleText:
      c.oracle_text ||
      c.card_faces?.map((f) => f.oracle_text).filter(Boolean).join('\n//\n') ||
      '',
    strategyTag: curated?.tag || (c.edhrec_rank ? `Top EDHREC #${c.edhrec_rank}` : undefined),
    reasonIt: curated?.reason,
    priceEur: pricesSnapshot
      ? computePriceFromSnapshot(pricesSnapshot, false, priceSettings || DEFAULT_PRICE_SETTINGS)
      : extractScryfallPriceEur(c, false, priceSettings || DEFAULT_PRICE_SETTINGS),
    pricesSnapshot,
    image: img,
    imageBack: sanitizeScryfallImageUrl(extractScryfallBackImage(c)),
    edhrecRank: c.edhrec_rank,
    scryfallUrl: c.scryfall_uri,
    rawScryfall: c,
  };
}

function applyPriceSettingsToDailyCards(
  pool: DailyCardItem[],
  priceSettings: PriceSettings
): DailyCardItem[] {
  return pool.map((item) =>
    item.pricesSnapshot
      ? { ...item, priceEur: computePriceFromSnapshot(item.pricesSnapshot, false, priceSettings) }
      : item
  );
}

export async function loadDailyCardPool(
  priceSettings?: PriceSettings,
  signal?: AbortSignal
): Promise<DailyCardItem[]> {
  const effectivePs = priceSettings || DEFAULT_PRICE_SETTINGS;
  const todayKey = getTodayCacheDateKey();
  const storageKey = `${DAILY_CARD_POOL_CACHE_PREFIX}${todayKey}`;

  if (memoryCardPool.length >= 20 && memoryCardPoolDate === todayKey) {
    return applyPriceSettingsToDailyCards(memoryCardPool, effectivePs);
  }
  if (Date.now() - lastCardPoolFailAt < FAIL_BACKOFF_MS && memoryCardPoolDate === todayKey) {
    return FALLBACK_CARDS;
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as DailyCardItem[];
        if (Array.isArray(parsed) && parsed.length >= 20) {
          memoryCardPool = parsed;
          memoryCardPoolDate = todayKey;
          return applyPriceSettingsToDailyCards(memoryCardPool, effectivePs);
        }
      }
    }
  } catch {
    // ignore storage read error
  }

  if (signal?.aborted) {
    return applyPriceSettingsToDailyCards(FALLBACK_CARDS, effectivePs);
  }

  if (!inFlightCardPool) {
    // Fetch 1 single rotated page (~175 curated EDHREC staples) using shared rate-limited Scryfall fetch.
    // Never bind the shared in-flight request to a single caller's AbortSignal (prevents Abort Poisoning).
    const pageNum = (getTodaySeed() % 3) + 1;
    const req = (async () => {
      try {
        const collected: DailyCardItem[] = [];
        const { signal: reqSignal, cleanup } = createTimeoutSignal(12000);
        let res: Response;
        try {
          res = await throttledScryfallFetch(
            `https://api.scryfall.com/cards/search?q=game%3Apaper+f%3Acommander+-t%3Aland+eur%3E%3D0.5&order=edhrec&page=${pageNum}`,
            { headers: { Accept: 'application/json' }, signal: reqSignal }
          );
        } finally {
          cleanup();
        }
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json.data)) {
            for (const sc of json.data as ScryfallCard[]) {
              const item = scryfallToDailyCard(sc, DEFAULT_PRICE_SETTINGS);
              if (item) collected.push(item);
            }
          }
        }
        if (collected.length >= 20) {
          memoryCardPool = collected;
          memoryCardPoolDate = todayKey;
          try {
            if (typeof localStorage !== 'undefined') {
              pruneOldDailyStorageKeys(DAILY_CARD_POOL_CACHE_PREFIX, storageKey);
              localStorage.setItem(
                storageKey,
                JSON.stringify(collected.slice(0, 175).map(({ rawScryfall: _r, ...rest }) => rest))
              );
            }
          } catch {
            // ignore quota
          }
          return collected;
        }
      } catch {
        // fallback
      }
      memoryCardPoolDate = todayKey;
      lastCardPoolFailAt = Date.now();
      return FALLBACK_CARDS;
    })();
    inFlightCardPool = req;
    req.finally(() => {
      if (inFlightCardPool === req) {
        inFlightCardPool = null;
      }
    });
  }

  const basePool = await raceWithCallerAbort(inFlightCardPool, signal, FALLBACK_CARDS);
  return applyPriceSettingsToDailyCards(basePool, effectivePs);
}

export function pickDailyCard(pool: DailyCardItem[], offset = 0): DailyCardItem {
  const list = pool.length ? pool : FALLBACK_CARDS;
  const step = safeStep(list.length, 97);
  const safeOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  const idx = (((getTodaySeed() * 31 + safeOffset * step) % list.length) + list.length) % list.length;
  return list[idx];
}

function getVariantsProxyBases(): string[] {
  const envProxy = (import.meta.env.VITE_SPELLBOOK_PROXY_URL as string | undefined)?.trim();
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const bases: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    let key = raw.replace(/\/+$/, '');
    try {
      const u = origin ? new URL(raw, origin) : new URL(raw);
      key = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
      // keep raw key
    }
    if (!seen.has(key)) {
      seen.add(key);
      bases.push(raw);
    }
  };
  if (envProxy) {
    try {
      const u = new URL(envProxy);
      push(`${u.origin}/api/spellbook/variants/`);
    } catch {
      // ignore
    }
  }
  const envApiBase = (import.meta.env?.VITE_API_BASE_URL as string | undefined)?.trim();
  if (envApiBase) {
    push(`${envApiBase.replace(/\/+$/, '')}/api/spellbook/variants/`);
  }
  push('/api/spellbook/variants/');
  push('https://backend.commanderspellbook.com/variants/');
  return bases;
}

export async function loadDailyComboPool(signal?: AbortSignal): Promise<DailyComboItem[]> {
  const todayKey = getTodayCacheDateKey();
  const storageKey = `${DAILY_COMBO_POOL_CACHE_PREFIX}${todayKey}`;

  if (memoryComboPool.length >= 5 && memoryComboPoolDate === todayKey) return memoryComboPool;
  if (Date.now() - lastComboPoolFailAt < FAIL_BACKOFF_MS && memoryComboPoolDate === todayKey) {
    return FALLBACK_COMBOS;
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as DailyComboItem[];
        if (Array.isArray(parsed) && parsed.length >= 5) {
          memoryComboPool = parsed;
          memoryComboPoolDate = todayKey;
          return memoryComboPool;
        }
      }
    }
  } catch {
    // ignore
  }

  if (signal?.aborted) return FALLBACK_COMBOS;

  if (!inFlightComboPool) {
    // Fetch 1 single rotated page (60-90 curated popular combos) per day without binding to caller AbortSignal
    const rotatedOffsets = [0, 100, 300, 700, 1400];
    const dailyOffset = rotatedOffsets[getTodaySeed() % rotatedOffsets.length];

    const req = (async () => {
      const bases = getVariantsProxyBases();
      for (const base of bases) {
        try {
          const results: DailyComboItem[] = [];
          const { signal: reqSignal, cleanup } = createTimeoutSignal(12000);
          let res: Response;
          try {
            res = await fetch(
              `${base}?limit=100&offset=${dailyOffset}&ordering=-popularity&q=legal%3Acommander`,
              { signal: reqSignal }
            );
          } finally {
            cleanup();
          }
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (!res.ok || !ct.includes('application/json')) continue;
          const json = await res.json();
          const rows = Array.isArray(json?.results) ? json.results : [];
          for (const v of rows) {
            if (!v || typeof v !== 'object') continue;
            const uses = Array.isArray(v.uses) ? v.uses : [];
            if (uses.length < 2 || uses.length > 3) continue;
            const cards: DailyComboCardInfo[] = uses
              .map((u: { card?: { name?: string; imageUriFrontNormal?: string } }) => ({
                name: u?.card?.name || '',
                image: sanitizeScryfallImageUrl(u?.card?.imageUriFrontNormal),
              }))
              .filter((c: DailyComboCardInfo) => Boolean(c.name));
            if (cards.length < 2) continue;

            const identityStr = String(v.identity || '').toUpperCase();
            const identity = ['W', 'U', 'B', 'R', 'G'].filter((c) => identityStr.includes(c));
            const produces = Array.isArray(v.produces)
              ? v.produces.map((p: { feature?: { name?: string } }) => p?.feature?.name).filter(Boolean)
              : [];

            const prereqParts = [
              String(v.notablePrerequisites || '').trim(),
              String(v.easyPrerequisites || '').trim(),
              String(v.otherPrerequisites || '').trim(),
            ].filter(Boolean);

            results.push({
              id: String(v.id || `csb_${results.length}`),
              cards,
              identity,
              results: produces.length ? produces.slice(0, 4) : ['Vantaggio decisivo / Loop infinito'],
              steps: String(v.description || '').trim(),
              prerequisites: prereqParts.length ? prereqParts.join('\n') : undefined,
              manaNeeded: String(v.manaNeeded || '').trim() || undefined,
              popularity: typeof v.popularity === 'number' ? v.popularity : undefined,
              source: 'Commander Spellbook / EDHREC',
              url: v.id ? `https://commanderspellbook.com/combo/${encodeURIComponent(String(v.id))}/` : undefined,
            });
          }

          if (results.length >= 5) {
            memoryComboPool = results;
            memoryComboPoolDate = todayKey;
            try {
              if (typeof localStorage !== 'undefined') {
                pruneOldDailyStorageKeys(DAILY_COMBO_POOL_CACHE_PREFIX, storageKey);
                localStorage.setItem(storageKey, JSON.stringify(results.slice(0, 120)));
              }
            } catch {
              // ignore quota
            }
            return memoryComboPool;
          }
        } catch {
          // try next base
        }
      }
      memoryComboPoolDate = todayKey;
      lastComboPoolFailAt = Date.now();
      return FALLBACK_COMBOS;
    })();
    inFlightComboPool = req;
    req.finally(() => {
      if (inFlightComboPool === req) {
        inFlightComboPool = null;
      }
    });
  }

  return raceWithCallerAbort(inFlightComboPool, signal, FALLBACK_COMBOS);
}

export function pickDailyCombo(pool: DailyComboItem[], offset = 0): DailyComboItem {
  const list = pool.length ? pool : FALLBACK_COMBOS;
  const step = safeStep(list.length, 53);
  const safeOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  const idx = (((getTodaySeed() * 17 + safeOffset * step) % list.length) + list.length) % list.length;
  return list[idx];
}

export function buildEdhrecCombosUrl(identity: string[]): string {
  const wubrg = ['W', 'U', 'B', 'R', 'G'];
  const valid = wubrg.filter((c) => identity.map((x) => String(x || '').toUpperCase()).includes(c));
  const slug = valid.length ? valid.map((c) => c.toLowerCase()).join('') : 'colorless';
  return `https://edhrec.com/combos/${slug}`;
}

const MAX_DAILY_META_CACHE = 400;

export async function hydrateComboImages(
  combo: DailyComboItem,
  priceSettings?: PriceSettings,
  signal?: AbortSignal
): Promise<DailyComboItem> {
  if (signal?.aborted) return combo;
  const effectiveSettings = priceSettings || DEFAULT_PRICE_SETTINGS;
  const priceKey = `${effectiveSettings.priceSource}|${effectiveSettings.usdToEurRate}`;
  const dedupKey = `${combo.id}|${priceKey}`;
  let sharedFlight = inFlightComboHydrations.get(dedupKey);

  if (!sharedFlight) {
    const missing = combo.cards.filter((c) => {
      const key = `${normalizeCardName(c.name)}|${priceKey}`;
      const cached = cardMetaCache.get(key);
      return (!c.image || c.priceEur === undefined) && !cached;
    });

    const work = (async (): Promise<DailyComboItem> => {
      if (missing.length) {
        try {
          // Never bind the shared hydration request to an individual caller's AbortSignal
          const lookup = await resolveScryfallEntriesBatch(missing.map((c) => ({ name: c.name })));
          for (const c of missing) {
            const sc = findResolvedCard({ name: c.name }, lookup);
            if (sc) {
              if (cardMetaCache.size >= MAX_DAILY_META_CACHE) {
                const oldest = cardMetaCache.keys().next().value;
                if (oldest) cardMetaCache.delete(oldest);
              }
              cardMetaCache.set(`${normalizeCardName(c.name)}|${priceKey}`, {
                image: sanitizeScryfallImageUrl(extractScryfallImage(sc, 'normal')),
                priceEur: extractScryfallPriceEur(sc, false, effectiveSettings),
                scryfallId: sc.id,
              });
            }
          }
        } catch {
          // keep existing fallback images if Scryfall is unreachable
        }
      }

      return {
        ...combo,
        cards: combo.cards.map((c) => {
          const cached = cardMetaCache.get(`${normalizeCardName(c.name)}|${priceKey}`);
          return {
            ...c,
            image: sanitizeScryfallImageUrl(c.image) || cached?.image,
            priceEur: cached?.priceEur ?? c.priceEur,
            scryfallId: c.scryfallId || cached?.scryfallId,
          };
        }),
      };
    })();

    sharedFlight = work;
    inFlightComboHydrations.set(dedupKey, work);
    work.finally(() => {
      if (inFlightComboHydrations.get(dedupKey) === work) {
        inFlightComboHydrations.delete(dedupKey);
      }
    });
  }

  return raceWithCallerAbort(sharedFlight, signal, combo);
}
