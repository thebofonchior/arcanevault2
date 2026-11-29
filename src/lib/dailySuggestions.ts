import {
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallPriceEur,
  resolveScryfallEntriesBatch,
  findResolvedCard,
  type ScryfallCard,
} from './scryfall';
import { normalizeCardName } from './mtgUtils';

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
  'dockside extortionist': {
    tag: 'Rituale Esplosivo',
    reason: 'Genera quantità enormi di mana sfruttando artefatti e incantesimi avversari.',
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
    image: 'https://cards.scryfall.io/normal/front/d/6/d6914dba-0d27-4055-ac34-b3ebf5802221.jpg',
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
    image: 'https://cards.scryfall.io/normal/front/8/6/861b5889-0183-4bee-afeb-a4b2aa700a8e.jpg',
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
    image: 'https://cards.scryfall.io/normal/front/e/3/e32c67d1-187f-40df-b3b3-6036f5c92834.jpg',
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
    image: 'https://cards.scryfall.io/normal/front/9/9/99e0c371-1024-4432-9fd9-3bc29c8d38e4.jpg',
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
    image: 'https://cards.scryfall.io/normal/front/b/8/b8c66fab-7494-42b1-bc4e-dae85a48fa41.jpg',
    edhrecRank: 31,
  },
];

const FALLBACK_COMBOS: DailyComboItem[] = [
  {
    id: 'fb_combo_1',
    cards: [
      { name: 'Heliod, Sun-Crowned', image: 'https://cards.scryfall.io/normal/front/3/2/3245ff74-1f9c-4518-a23f-1579f338f232.jpg', priceEur: 12.5 },
      { name: 'Walking Ballista', image: 'https://cards.scryfall.io/normal/front/5/2/5272436e-74f0-44c4-a291-ea8ebc3f1525.jpg', priceEur: 14.0 },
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
      { name: 'Exquisite Blood', image: 'https://cards.scryfall.io/normal/front/0/e/0e8ccfa7-4178-476a-a155-0ca1c98556c9.jpg', priceEur: 22.0 },
      { name: 'Sanguine Bond', image: 'https://cards.scryfall.io/normal/front/a/d/ad4de9f1-7a39-45af-828e-c59234d9e9b9.jpg', priceEur: 2.5 },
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
      { name: 'Isochron Scepter', image: 'https://cards.scryfall.io/normal/front/2/a/2aa24fe0-e275-4307-b26c-2a656068a451.jpg', priceEur: 11.0 },
      { name: 'Dramatic Reversal', image: 'https://cards.scryfall.io/normal/front/3/0/30de9083-8702-471c-92e7-5cf89936a208.jpg', priceEur: 0.8 },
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
      { name: 'Niv-Mizzet, Parun', image: 'https://cards.scryfall.io/normal/front/8/6/86c5c337-d25f-4c3e-9762-09ed0c2d36d7.jpg', priceEur: 1.8 },
      { name: 'Curiosity', image: 'https://cards.scryfall.io/normal/front/c/5/c5a0be10-c20f-4ac0-89a5-1770ecf48aad.jpg', priceEur: 0.5 },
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
      { name: "Thassa's Oracle", image: 'https://cards.scryfall.io/normal/front/7/2/726e8b29-13e9-4138-b6a9-d2a0d8188d1c.jpg', priceEur: 14.5 },
      { name: 'Demonic Consultation', image: 'https://cards.scryfall.io/normal/front/1/d/1d779f19-3068-4976-b96b-8f93d156900b.jpg', priceEur: 9.5 },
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
      { name: 'Kiki-Jiki, Mirror Breaker', image: 'https://cards.scryfall.io/normal/front/a/2/a2ff0ee3-9600-4c7d-acec-6ec90595384e.jpg', priceEur: 7.5 },
      { name: 'Zealous Conscripts', image: 'https://cards.scryfall.io/normal/front/d/f/df3784d4-80cd-4f78-afb3-d61f3bab5b2c.jpg', priceEur: 0.6 },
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

const DAILY_CARD_POOL_CACHE_KEY = 'av2_daily_card_pool_v2';
const DAILY_COMBO_POOL_CACHE_KEY = 'av2_daily_combo_pool_v2';

let memoryCardPool: DailyCardItem[] = [];
let memoryComboPool: DailyComboItem[] = [];
const cardMetaCache = new Map<string, { image?: string; priceEur?: number; scryfallId?: string }>();

function scryfallToDailyCard(c: ScryfallCard): DailyCardItem | null {
  const img = extractScryfallImage(c, 'normal');
  if (!img) return null;
  const curated = CURATED_IT_COMMENTARY[normalizeCardName(c.name)];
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
    priceEur: extractScryfallPriceEur(c, false),
    image: img,
    imageBack: extractScryfallBackImage(c),
    edhrecRank: c.edhrec_rank,
    scryfallUrl: c.scryfall_uri,
    rawScryfall: c,
  };
}

export async function loadDailyCardPool(): Promise<DailyCardItem[]> {
  if (memoryCardPool.length >= 20) return memoryCardPool;

  try {
    const raw = sessionStorage.getItem(DAILY_CARD_POOL_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DailyCardItem[];
      if (Array.isArray(parsed) && parsed.length >= 20) {
        memoryCardPool = parsed;
        return memoryCardPool;
      }
    }
  } catch {
    // ignore
  }

  try {
    const collected: DailyCardItem[] = [];
    // Matches v1 filter: Commander-legal non-lands >= €0.50 sorted by EDHREC!
    for (const p of [1, 2, 3, 4, 5, 6]) {
      const res = await fetch(
        `https://api.scryfall.com/cards/search?q=game%3Apaper+f%3Acommander+-t%3Aland+eur%3E%3D0.5&order=edhrec&page=${p}`
      );
      if (!res.ok) break;
      const json = await res.json();
      if (Array.isArray(json.data)) {
        for (const sc of json.data as ScryfallCard[]) {
          const item = scryfallToDailyCard(sc);
          if (item) collected.push(item);
        }
      }
      if (!json.has_more) break;
    }
    if (collected.length >= 20) {
      memoryCardPool = collected;
      try {
        sessionStorage.setItem(
          DAILY_CARD_POOL_CACHE_KEY,
          JSON.stringify(collected.slice(0, 450).map(({ rawScryfall: _r, ...rest }) => rest))
        );
      } catch {
        // ignore quota
      }
      return memoryCardPool;
    }
  } catch {
    // fallback
  }

  memoryCardPool = FALLBACK_CARDS;
  return memoryCardPool;
}

export function pickDailyCard(pool: DailyCardItem[], offset = 0): DailyCardItem {
  const list = pool.length ? pool : FALLBACK_CARDS;
  const idx = Math.abs((getTodaySeed() * 31 + offset * 97) % list.length);
  return list[idx];
}

export async function loadDailyComboPool(): Promise<DailyComboItem[]> {
  if (memoryComboPool.length >= 20) return memoryComboPool;

  try {
    const raw = sessionStorage.getItem(DAILY_COMBO_POOL_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DailyComboItem[];
      if (Array.isArray(parsed) && parsed.length >= 20) {
        memoryComboPool = parsed;
        return memoryComboPool;
      }
    }
  } catch {
    // ignore
  }

  try {
    const offsets = [0, 100, 200, 400, 700, 1100, 1600, 2100];
    const results: DailyComboItem[] = [];
    for (const off of offsets) {
      const res = await fetch(
        `https://backend.commanderspellbook.com/variants/?limit=100&offset=${off}&ordering=-popularity&q=legal%3Acommander`
      );
      if (!res.ok) break;
      const json = await res.json();
      const rows = Array.isArray(json.results) ? json.results : [];
      for (const v of rows) {
        const uses = Array.isArray(v.uses) ? v.uses : [];
        if (uses.length < 2 || uses.length > 3) continue;
        const cards: DailyComboCardInfo[] = uses
          .map((u: { card?: { name?: string; imageUriFrontNormal?: string } }) => ({
            name: u.card?.name || '',
            image: u.card?.imageUriFrontNormal || undefined,
          }))
          .filter((c: DailyComboCardInfo) => Boolean(c.name));
        if (cards.length < 2) continue;

        const identityStr = String(v.identity || '').toUpperCase();
        const identity = ['W', 'U', 'B', 'R', 'G'].filter((c) => identityStr.includes(c));
        const produces = Array.isArray(v.produces)
          ? v.produces.map((p: { feature?: { name?: string } }) => p.feature?.name).filter(Boolean)
          : [];

        results.push({
          id: String(v.id || `csb_${results.length}`),
          cards,
          identity,
          results: produces.length ? produces.slice(0, 4) : ['Vantaggio decisivo / Loop infinito'],
          steps: String(v.description || '').trim(),
          prerequisites: String(v.otherPrerequisites || '').trim() || undefined,
          manaNeeded: String(v.manaNeeded || '').trim() || undefined,
          popularity: typeof v.popularity === 'number' ? v.popularity : undefined,
          source: 'Commander Spellbook / EDHREC',
          url: v.id ? `https://commanderspellbook.com/combo/${v.id}/` : undefined,
        });
      }
      if (results.length >= 800) break;
    }

    if (results.length >= 20) {
      memoryComboPool = results;
      try {
        sessionStorage.setItem(DAILY_COMBO_POOL_CACHE_KEY, JSON.stringify(results.slice(0, 500)));
      } catch {
        // ignore quota
      }
      return memoryComboPool;
    }
  } catch {
    // fallback
  }

  memoryComboPool = FALLBACK_COMBOS;
  return memoryComboPool;
}

export function pickDailyCombo(pool: DailyComboItem[], offset = 0): DailyComboItem {
  const list = pool.length ? pool : FALLBACK_COMBOS;
  const idx = Math.abs((getTodaySeed() * 17 + offset * 53) % list.length);
  return list[idx];
}

export function buildEdhrecCombosUrl(identity: string[]): string {
  const slug = identity.length ? identity.map((c) => c.toLowerCase()).join('') : 'colorless';
  return `https://edhrec.com/combos/${slug}`;
}

export async function hydrateComboImages(combo: DailyComboItem): Promise<DailyComboItem> {
  const missing = combo.cards.filter((c) => {
    const key = normalizeCardName(c.name);
    const cached = cardMetaCache.get(key);
    return (!c.image || c.priceEur === undefined) && !cached;
  });

  if (missing.length) {
    const lookup = await resolveScryfallEntriesBatch(missing.map((c) => ({ name: c.name })));
    for (const c of missing) {
      const sc = findResolvedCard({ name: c.name }, lookup);
      if (sc) {
        cardMetaCache.set(normalizeCardName(c.name), {
          image: extractScryfallImage(sc, 'normal'),
          priceEur: extractScryfallPriceEur(sc, false),
          scryfallId: sc.id,
        });
      }
    }
  }

  return {
    ...combo,
    cards: combo.cards.map((c) => {
      const cached = cardMetaCache.get(normalizeCardName(c.name));
      return {
        ...c,
        image: c.image || cached?.image,
        priceEur: c.priceEur ?? cached?.priceEur,
        scryfallId: c.scryfallId || cached?.scryfallId,
      };
    }),
  };
}
