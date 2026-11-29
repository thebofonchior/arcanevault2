import type { DeckRecord } from '../types/mtg';
import { getCardImageUrl, normalizeCardName } from './mtgUtils';
import { getDeckColorIdentity } from './analytics';

export interface SpellbookComboCard {
  name: string;
  image?: string;
  inDeck: boolean;
}

export interface DetectedDeckCombo {
  id: string;
  cards: SpellbookComboCard[];
  missingCards: string[];
  identity: string[];
  results: string[];
  steps: string;
  prerequisites?: string;
  manaNeeded?: string;
  bracketTag?: string;
  popularity?: number;
  url: string;
}

export interface DeckComboScanResult {
  included: DetectedDeckCombo[];
  almostIncluded: DetectedDeckCombo[];
  scannedAt: number;
  source: 'spellbook-live' | 'local-fallback';
  corsBlocked?: boolean;
  notice?: string;
}

interface CuratedLocalCombo {
  id: string;
  cards: string[];
  identity: string[];
  results: string[];
  steps: string;
  manaNeeded?: string;
}

const LOCAL_CURATED_COMBOS: CuratedLocalCombo[] = [
  { id: 'loc_thoracle_consult', cards: ["Thassa's Oracle", 'Demonic Consultation'], identity: ['U', 'B'], results: ['Vittoria istantanea'], manaNeeded: '{U}{U}{B}', steps: "Lancia Thassa's Oracle. Con il trigger ETB in pila, lancia Demonic Consultation nominando una carta non nel mazzo per esiliare il grimorio e vincere la partita." },
  { id: 'loc_thoracle_pact', cards: ["Thassa's Oracle", 'Tainted Pact'], identity: ['U', 'B'], results: ['Vittoria istantanea'], manaNeeded: '{1}{U}{U}{B}', steps: "Lancia Thassa's Oracle. In risposta al trigger ETB, lancia Tainted Pact ed esilia l'intero grimorio per vincere la partita." },
  { id: 'loc_breach_led', cards: ['Underworld Breach', "Lion's Eye Diamond", 'Brain Freeze'], identity: ['U', 'R'], results: ['Mana infinito', 'Storm infinito', 'Macina infinita'], manaNeeded: '{1}{R}', steps: "Con Underworld Breach in campo, lancia Lion's Eye Diamond dal cimitero con Escape per generare 3 mana blu, poi lancia Brain Freeze su te stesso e sugli avversari." },
  { id: 'loc_witherbloom_smog', cards: ['Witherbloom Apprentice', 'Chain of Smog'], identity: ['B', 'G'], results: ['Drain infinito di punti vita'], manaNeeded: '{1}{B}{B}{G}', steps: 'Con Witherbloom Apprentice in campo, bersaglia te stesso con Chain of Smog e continua a copiarlo all’infinito attivando Magecraft ogni volta.' },
  { id: 'loc_foodchain_squee', cards: ['Food Chain', 'Squee, the Immortal'], identity: ['R', 'G'], results: ['Mana infinito per creature', 'ETB / Cast infiniti'], manaNeeded: '{2}{G}', steps: 'Esilia Squee con Food Chain per 4 mana di un colore, rilancialo dall’esilio pagando {1}{R}{R} generando +1 mana ad ogni ciclo.' },
  { id: 'loc_foodchain_griffin', cards: ['Food Chain', 'Misthollow Griffin'], identity: ['U', 'G'], results: ['Mana infinito per creature'], manaNeeded: '{2}{G}', steps: 'Esilia Misthollow Griffin con Food Chain per 5 mana e rilancialo dall’esilio generando +1 mana per creature ad ogni iterazione.' },
  { id: 'loc_isochron_dramatic', cards: ['Isochron Scepter', 'Dramatic Reversal'], identity: ['U'], results: ['Mana infinito', 'Stappaggi infiniti', 'Storm infinito'], manaNeeded: '{2}', steps: 'Con Dramatic Reversal impresso su Isochron Scepter e mana rock/dork che producono almeno 3 mana, attiva lo Scettro per stappare tutto all’infinito.' },
  { id: 'loc_kinnan_basalt', cards: ['Kinnan, Bonder Prodigy', 'Basalt Monolith'], identity: ['U', 'G'], results: ['Mana incolore infinito'], manaNeeded: '{3}', steps: 'Tappa Basalt Monolith per 4 mana incolore (grazie a Kinnan), paga {3} per stapparlo: +1 mana incolore infinito.' },
  { id: 'loc_basalt_rings', cards: ['Basalt Monolith', 'Rings of Brighthearth'], identity: [], results: ['Mana incolore infinito'], manaNeeded: '{2}', steps: 'Tappa Basalt Monolith per {C}{C}{C}, attiva lo stappaggio e copia l’abilità con Rings of Brighthearth pagando {2}: ottieni 6 mana spendendone 5.' },
  { id: 'loc_basalt_forsaken', cards: ['Basalt Monolith', 'Forsaken Monument'], identity: [], results: ['Mana incolore infinito'], steps: 'Tappa Basalt Monolith per 4 mana incolore (grazie a Forsaken Monument) e stappalo pagando {3} all’infinito.' },
  { id: 'loc_devoted_swift', cards: ['Devoted Druid', 'Swift Reconfiguration'], identity: ['W', 'G'], results: ['Mana verde infinito'], manaNeeded: '{W}', steps: 'Incanta Devoted Druid con Swift Reconfiguration (diventa un Veicolo non creatura): puoi mettere infiniti segnalini -1/-1 per stapparlo e generare mana verde infinito.' },
  { id: 'loc_heliod_ballista', cards: ['Heliod, Sun-Crowned', 'Walking Ballista'], identity: ['W'], results: ['Danni infiniti', 'Punti vita infiniti'], manaNeeded: '{1}{W}', steps: 'Con Walking Ballista a 2+ segnalini, dagli Legame Vitale con Heliod. Rimuovi un segnalino per fare 1 danno, guadagni 1 vita e Heliod rimette un segnalino +1/+1.' },
  { id: 'loc_exquisite_sanguine', cards: ['Exquisite Blood', 'Sanguine Bond'], identity: ['B'], results: ['Drain infinito di punti vita'], steps: 'Quando un avversario perde vita (o tu guadagni vita), i due incantesimi si innescano a vicenda fino alla sconfitta degli avversari.' },
  { id: 'loc_exquisite_vito', cards: ['Exquisite Blood', 'Vito, Thorn of the Dusk Rose'], identity: ['B'], results: ['Drain infinito di punti vita'], steps: 'Ogni guadagno di vita fa perdere vita tramite Vito, innescando Exquisite Blood in loop infinito.' },
  { id: 'loc_exquisite_marauding', cards: ['Exquisite Blood', 'Marauding Blight-Priest'], identity: ['B'], results: ['Drain infinito di punti vita'], steps: 'Ogni guadagno di vita fa perdere 1 vita ad ogni avversario tramite Marauding Blight-Priest, innescando Exquisite Blood.' },
  { id: 'loc_sanguine_conqueror', cards: ['Sanguine Bond', 'Bloodthirsty Conqueror'], identity: ['B'], results: ['Drain infinito di punti vita'], steps: 'Bloodthirsty Conqueror funge da Exquisite Blood: qualsiasi danno o guadagno vita avvia il loop infinito.' },
  { id: 'loc_vito_conqueror', cards: ['Vito, Thorn of the Dusk Rose', 'Bloodthirsty Conqueror'], identity: ['B'], results: ['Drain infinito di punti vita'], steps: 'Guadagnare vita o far perdere vita a un avversario innesca il loop infinito tra Vito e Bloodthirsty Conqueror.' },
  { id: 'loc_niv_curiosity', cards: ['Niv-Mizzet, Parun', 'Curiosity'], identity: ['U', 'R'], results: ['Pesca pari al mazzo', 'Danni pari al mazzo'], steps: 'Con Curiosity assegnata a Niv-Mizzet, pescare una carta infligge 1 danno e innesca Curiosity per pescare ancora in loop.' },
  { id: 'loc_niv_ophidian', cards: ['Niv-Mizzet, Parun', 'Ophidian Eye'], identity: ['U', 'R'], results: ['Pesca pari al mazzo', 'Danni pari al mazzo'], steps: 'Con Ophidian Eye assegnata a Niv-Mizzet, ogni pescata infligge 1 danno che fa pescare un’altra carta.' },
  { id: 'loc_niv_tandem', cards: ['Niv-Mizzet, Parun', 'Tandem Lookout'], identity: ['U', 'R'], results: ['Pesca pari al mazzo', 'Danni pari al mazzo'], steps: 'Unisci con Soulbond Tandem Lookout a Niv-Mizzet per innescare il loop pescata/danno.' },
  { id: 'loc_kiki_zealous', cards: ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'], identity: ['R'], results: ['Pedine con rapidità infinite'], steps: 'Copia Zealous Conscripts con Kiki-Jiki; la copia stappa Kiki-Jiki entrando in campo, permettendo copie infinite con rapidità.' },
  { id: 'loc_kiki_felidar', cards: ['Kiki-Jiki, Mirror Breaker', 'Felidar Guardian'], identity: ['W', 'R'], results: ['Pedine con rapidità infinite'], steps: 'Copia Felidar Guardian con Kiki-Jiki; la copia esilia e rimette in campo Kiki-Jiki stappato per pedine infinite.' },
  { id: 'loc_kiki_deceiver', cards: ['Kiki-Jiki, Mirror Breaker', 'Deceiver Exarch'], identity: ['U', 'R'], results: ['Pedine con rapidità infinite'], steps: 'Copia Deceiver Exarch con Kiki-Jiki per stappare Kiki-Jiki all’infinito.' },
  { id: 'loc_splinter_deceiver', cards: ['Splinter Twin', 'Deceiver Exarch'], identity: ['U', 'R'], results: ['Pedine con rapidità infinite'], steps: 'Incanta Deceiver Exarch con Splinter Twin; tappa per creare una copia che stappa l’originale.' },
  { id: 'loc_splinter_pestermite', cards: ['Splinter Twin', 'Pestermite'], identity: ['U', 'R'], results: ['Pedine con rapidità infinite'], steps: 'Incanta Pestermite con Splinter Twin; ogni copia stappa la creatura incantata.' },
  { id: 'loc_dualcaster_twinflame', cards: ['Dualcaster Mage', 'Twinflame'], identity: ['R'], results: ['Pedine con rapidità infinite'], manaNeeded: '{2}{R}{R}{R}', steps: 'Lancia Twinflame su una tua creatura; in risposta lancia Dualcaster Mage, copia Twinflame bersagliando Dualcaster Mage in loop.' },
  { id: 'loc_dualcaster_heat', cards: ['Dualcaster Mage', 'Heat Shimmer'], identity: ['R'], results: ['Pedine con rapidità infinite'], manaNeeded: '{3}{R}{R}{R}', steps: 'Lancia Heat Shimmer e copialo in risposta con Dualcaster Mage per creare infiniti Dualcaster Mage con rapidità.' },
  { id: 'loc_dualcaster_molten', cards: ['Dualcaster Mage', 'Molten Duplication'], identity: ['R'], results: ['Pedine con rapidità infinite'], manaNeeded: '{2}{R}{R}{R}', steps: 'Lancia Molten Duplication e copialo con Dualcaster Mage per ottenere copie infinite con rapidità.' },
  { id: 'loc_mikaeus_ballista', cards: ['Mikaeus, the Unhallowed', 'Walking Ballista'], identity: ['B'], results: ['Danni infiniti', 'Death trigger infiniti'], steps: 'Con un sac outlet o rimuovendo i segnalini su se stessa, Walking Ballista rientra grazie a Undying con un segnalino +1/+1.' },
  { id: 'loc_mikaeus_triskelion', cards: ['Mikaeus, the Unhallowed', 'Triskelion'], identity: ['B'], results: ['Danni infiniti'], steps: 'Usa 1 segnalino per fare danno a un avversario e 2 su Triskelion stesso per ucciderlo: Undying lo riporta con 4 segnalini all’infinito.' },
  { id: 'loc_deadeye_drake', cards: ['Deadeye Navigator', 'Peregrine Drake'], identity: ['U'], results: ['Mana infinito', 'ETB infiniti'], manaNeeded: '{1}{U}', steps: 'Unisci con Soulbond Deadeye Navigator e Peregrine Drake: paga {1}{U} per flickerare il Drake e stappare 5 terre all’infinito.' },
  { id: 'loc_deadeye_palinchron', cards: ['Deadeye Navigator', 'Palinchron'], identity: ['U'], results: ['Mana infinito', 'ETB infiniti'], manaNeeded: '{1}{U}', steps: 'Flickera Palinchron pagando {1}{U} per stappare fino a 7 terre in loop.' },
  { id: 'loc_mindcrank_duskmantle', cards: ['Mindcrank', 'Duskmantle Guildmage'], identity: ['U', 'B'], results: ['Macina infinita', 'Perdita di vita infinita'], manaNeeded: '{1}{U}{B}', steps: 'Attiva la prima abilità di Duskmantle Guildmage; qualsiasi danno o carta macinata avvia un loop letale con Mindcrank.' },
  { id: 'loc_mindcrank_syrkonrad', cards: ['Mindcrank', 'Syr Konrad, the Grim'], identity: ['B'], results: ['Macina quasi-infinita', 'Danni quasi-infiniti'], steps: 'Ogni creatura macinata fa 1 danno tramite Syr Konrad, facendo macinare altre carte con Mindcrank.' },
  { id: 'loc_timesieve_thopter', cards: ['Time Sieve', 'Thopter Assembly'], identity: ['U', 'B'], results: ['Turni extra infiniti'], manaNeeded: '{6}', steps: 'Al mantenimento Thopter Assembly crea 5 pedine Tottero; sacrificale con Time Sieve per un turno extra e rilancia Thopter Assembly.' },
  { id: 'loc_painter_grindstone', cards: ["Painter's Servant", 'Grindstone'], identity: [], results: ['Macina istantanea del mazzo avversario'], manaNeeded: '{3}', steps: "Painter's Servant rende tutte le carte dello stesso colore, così Grindstone macina l'intero grimorio bersaglio." },
  { id: 'loc_dockside_emiel', cards: ['Emiel the Blessed', 'Peregrine Drake'], identity: ['W', 'U'], results: ['Mana infinito', 'ETB infiniti'], manaNeeded: '{3}', steps: 'Flickera Peregrine Drake con Emiel pagando {3} per stappare 5 terre generando +2 mana ogni volta.' },
  { id: 'loc_ashnod_nim', cards: ["Ashnod's Altar", 'Nim Deathmantle', 'Grave Titan'], identity: ['B'], results: ['Pedine Zombie infinite', 'Mana incolore infinito'], steps: 'Sacrifica Grave Titan e 1 Zombie per {4}, pagali con Nim Deathmantle per riportare Grave Titan e generare 2 nuovi Zombie.' },
  { id: 'loc_phyrexian_gravecrawler', cards: ['Phyrexian Altar', 'Gravecrawler', 'Blood Artist'], identity: ['B'], results: ['Drain infinito', 'Death trigger infiniti'], steps: 'Con un altro Zombie in campo, sacrifica Gravecrawler a Phyrexian Altar per {B} e rilancialo dal cimitero all’infinito drenando con Blood Artist.' },
  { id: 'loc_karmic_reveillark', cards: ['Karmic Guide', 'Reveillark', 'Viscera Seer'], identity: ['W', 'B'], results: ['ETB infiniti', 'Scry infinito'], steps: 'Sacrifica Karmic Guide e poi Reveillark: Reveillark riporta Karmic Guide, che riporta Reveillark in loop infinito.' },
  { id: 'loc_heliod_triskelion', cards: ['Heliod, Sun-Crowned', 'Triskelion'], identity: ['W'], results: ['Danni infiniti', 'Punti vita infiniti'], manaNeeded: '{1}{W}', steps: 'Dai Legame Vitale a Triskelion con Heliod: ogni segnalino rimosso per fare 1 danno fa guadagnare 1 vita e rimette un segnalino +1/+1.' },
  { id: 'loc_chatterfang_pitiless', cards: ['Chatterfang, Squirrel General', 'Pitiless Plunderer'], identity: ['B', 'G'], results: ['Tesori infiniti', 'Pedine Scoiattolo infinite', 'Rimozione infinita'], manaNeeded: '{B}', steps: 'Sacrifica uno Scoiattolo con Chatterfang: Pitiless Plunderer crea un Tesoro e Chatterfang crea un nuovo Scoiattolo.' },
  { id: 'loc_marath_ashnod', cards: ['Ghave, Guru of Spores', "Ashnod's Altar", 'Hardened Scales'], identity: ['W', 'B', 'G'], results: ['Mana infinito', 'Pedine infinite', 'Segnalini +1/+1 infiniti'], steps: 'Crea un Saproling con Ghave, sacrificalo ad Ashnod’s Altar per {2}, rimetti segnalini su Ghave potenziati da Hardened Scales.' },
  { id: 'loc_bolas_top_aetherflux', cards: ["Bolas's Citadel", "Sensei's Divining Top", 'Aetherflux Reservoir'], identity: ['B'], results: ['Pesca infinita', 'Punti vita infiniti', 'Danni infiniti'], steps: "Attiva Top per pescare e metterlo in cima al mazzo, rilancialo dalla cima con Bolas's Citadel pagando 1 vita mentre Aetherflux guadagna vita esponenziale." },
  { id: 'loc_curio_cloudstone', cards: ['Worldgorger Dragon', 'Animate Dead'], identity: ['B', 'R'], results: ['Mana infinito', 'ETB infiniti'], steps: 'Rianima Worldgorger Dragon con Animate Dead: esilia tutti gli altri permanenti incluso Animate Dead, il Drago muore e tutto rientra stappato in loop.' },
  { id: 'loc_god_helm', cards: ['Godo, Bandit Warlord', 'Helm of the Host'], identity: ['R'], results: ['Fasi di combattimento infinite'], manaNeeded: '{5}', steps: 'Equipaggia Helm of the Host su Godo: ogni combattimento crea una copia di Godo che genera una nuova fase di combattimento.' },
  { id: 'loc_aurelia_helm', cards: ['Aurelia, the Warleader', 'Helm of the Host'], identity: ['W', 'R'], results: ['Fasi di combattimento infinite'], manaNeeded: '{5}', steps: 'Ogni copia di Aurelia creata da Helm of the Host attacca per la prima volta nel turno e genera una nuova fase di combattimento.' },
];

const scanCache = new Map<string, DeckComboScanResult>();

export function getDeckComboSignature(deck: DeckRecord): string {
  const parts = [
    deck.commander ? `C:${normalizeCardName(deck.commander.name)}` : '',
    deck.partnerCommander ? `P:${normalizeCardName(deck.partnerCommander.name)}` : '',
    ...deck.mainboard.map((c) => normalizeCardName(c.name)).sort(),
  ].filter(Boolean);
  return `${deck.id}|${parts.join('|')}`;
}

const DEFAULT_CLOUDFLARE_SPELLBOOK_PROXY =
  'https://arcanevault2.ricfio90.workers.dev/api/spellbook/find-my-combos/';

function normalizeProxyEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      parsed.pathname = '/api/spellbook/find-my-combos/';
      return parsed.toString();
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function getSpellbookEndpoints(): Array<{ url: string; usingProxy: boolean }> {
  const envProxy = (import.meta.env.VITE_SPELLBOOK_PROXY_URL as string | undefined)?.trim();
  if (envProxy) {
    return [{ url: normalizeProxyEndpoint(envProxy), usingProxy: true }];
  }
  // Try same-origin /api/spellbook/find-my-combos/ first (works in Vite dev AND Cloudflare Workers via wrangler.jsonc),
  // then the configured Cloudflare Worker proxy, then direct Commander Spellbook API.
  return [
    { url: '/api/spellbook/find-my-combos/', usingProxy: true },
    { url: DEFAULT_CLOUDFLARE_SPELLBOOK_PROXY, usingProxy: true },
    { url: 'https://backend.commanderspellbook.com/find-my-combos/', usingProxy: false },
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSpellbookVariant(v: any, deckNames: Set<string>): DetectedDeckCombo | null {
  const uses = Array.isArray(v.uses) ? v.uses : [];
  if (uses.length < 2) return null;

  const cards: SpellbookComboCard[] = uses
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((u: any) => {
      const name = String(u.card?.name || '').trim();
      if (!name) return null;
      const norm = normalizeCardName(name);
      const frontNorm = name.includes('//') ? normalizeCardName(name.split('//')[0]) : norm;
      const inDeck = deckNames.has(norm) || deckNames.has(frontNorm);
      return {
        name,
        image: u.card?.imageUriFrontNormal || undefined,
        inDeck,
      };
    })
    .filter(Boolean) as SpellbookComboCard[];

  if (cards.length < 2) return null;

  const missingCards = cards.filter((c) => !c.inDeck).map((c) => c.name);
  const identityStr = String(v.identity || '').toUpperCase();
  const identity = ['W', 'U', 'B', 'R', 'G'].filter((c) => identityStr.includes(c));
  const produces = Array.isArray(v.produces)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ? v.produces.map((p: any) => p.feature?.name).filter(Boolean)
    : [];

  const prereqParts = [
    String(v.notablePrerequisites || '').trim(),
    String(v.easyPrerequisites || '').trim(),
    String(v.otherPrerequisites || '').trim(),
  ].filter(Boolean);

  return {
    id: String(v.id || `sb_${Math.random().toString(36).slice(2, 8)}`),
    cards,
    missingCards,
    identity,
    results: produces.length ? produces.slice(0, 5) : ['Interazione / Loop'],
    steps: String(v.description || '').trim(),
    prerequisites: prereqParts.length ? prereqParts.join('\n') : undefined,
    manaNeeded: String(v.manaNeeded || '').trim() || undefined,
    bracketTag: v.bracketTag ? String(v.bracketTag) : undefined,
    popularity: typeof v.popularity === 'number' ? v.popularity : undefined,
    url: `https://commanderspellbook.com/combo/${v.id}/`,
  };
}

function detectLocalFallbackCombos(
  deck: DeckRecord,
  deckNames: Set<string>,
  corsBlocked: boolean,
  notice: string
): DeckComboScanResult {
  const deckCi = new Set(getDeckColorIdentity(deck));
  const included: DetectedDeckCombo[] = [];
  const almostIncluded: DetectedDeckCombo[] = [];

  for (const combo of LOCAL_CURATED_COMBOS) {
    const cards: SpellbookComboCard[] = combo.cards.map((name) => {
      const norm = normalizeCardName(name);
      const frontNorm = name.includes('//') ? normalizeCardName(name.split('//')[0]) : norm;
      const inDeck = deckNames.has(norm) || deckNames.has(frontNorm);
      return {
        name,
        image: getCardImageUrl({ name }),
        inDeck,
      };
    });

    const missingCards = cards.filter((c) => !c.inDeck).map((c) => c.name);
    if (missingCards.length === 0) {
      included.push({
        id: combo.id,
        cards,
        missingCards,
        identity: combo.identity,
        results: combo.results,
        steps: combo.steps,
        manaNeeded: combo.manaNeeded,
        url: `https://commanderspellbook.com/search/?q=${encodeURIComponent(combo.cards.map((n) => `card:"${n}"`).join(' '))}`,
      });
    } else if (missingCards.length === 1) {
      // Only suggest almost-included combos matching the deck's color identity
      const fitsIdentity =
        deckCi.size === 0 || combo.identity.every((col) => deckCi.has(col));
      if (fitsIdentity) {
        almostIncluded.push({
          id: combo.id,
          cards,
          missingCards,
          identity: combo.identity,
          results: combo.results,
          steps: combo.steps,
          manaNeeded: combo.manaNeeded,
          url: `https://commanderspellbook.com/search/?q=${encodeURIComponent(combo.cards.map((n) => `card:"${n}"`).join(' '))}`,
        });
      }
    }
  }

  return {
    included,
    almostIncluded,
    scannedAt: Date.now(),
    source: 'local-fallback',
    corsBlocked,
    notice,
  };
}

export async function findDeckCombosSpellbook(
  deck: DeckRecord,
  forceRefresh = false
): Promise<DeckComboScanResult> {
  const sig = getDeckComboSignature(deck);
  if (!forceRefresh && scanCache.has(sig)) {
    return scanCache.get(sig)!;
  }

  const commanders: Array<{ card: string; quantity: number }> = [];
  if (deck.commander) commanders.push({ card: deck.commander.name, quantity: 1 });
  if (deck.partnerCommander) commanders.push({ card: deck.partnerCommander.name, quantity: 1 });

  const main = deck.mainboard.map((c) => ({
    card: c.name,
    quantity: c.qty || 1,
  }));

  if (commanders.length === 0 && main.length === 0) {
    return { included: [], almostIncluded: [], scannedAt: Date.now(), source: 'spellbook-live' };
  }

  const deckNames = new Set<string>();
  for (const c of [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...deck.mainboard,
  ]) {
    const n = normalizeCardName(c.name);
    deckNames.add(n);
    if (n.includes('//')) deckNames.add(n.split('//')[0].trim());
  }

  const endpoints = getSpellbookEndpoints();
  let lastError: unknown = null;
  let lastUsingProxy = false;
  let lastUrl = endpoints[0].url;

  for (const ep of endpoints) {
    lastUrl = ep.url;
    lastUsingProxy = ep.usingProxy;
    try {
      const res = await fetch(ep.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commanders, main }),
      });

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok) {
        // Same-origin SPA rewrite (404/405) or upstream error -> try next endpoint
        lastError = new Error(`HTTP_${res.status}`);
        continue;
      }
      if (!contentType.includes('application/json')) {
        // Same-origin SPA rewrite (text/html) or misconfigured Worker (e.g. default Hello World)
        lastError = new Error('INVALID_CONTENT_TYPE');
        continue;
      }

      const json = await res.json();
      const payload = json.results || json;
      const rawIncluded = Array.isArray(payload.included) ? payload.included : [];
      const rawAlmost = Array.isArray(payload.almostIncluded) ? payload.almostIncluded : [];

      const included = rawIncluded
        .map((v: unknown) => mapSpellbookVariant(v, deckNames))
        .filter((x: DetectedDeckCombo | null): x is DetectedDeckCombo => Boolean(x))
        .sort(
          (a: DetectedDeckCombo, b: DetectedDeckCombo) =>
            a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0)
        );

      const almostIncluded = rawAlmost
        .map((v: unknown) => mapSpellbookVariant(v, deckNames))
        .filter((x: DetectedDeckCombo | null): x is DetectedDeckCombo => x !== null && x.missingCards.length <= 1)
        .sort(
          (a: DetectedDeckCombo, b: DetectedDeckCombo) =>
            a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0)
        )
        .slice(0, 40);

      const result: DeckComboScanResult = {
        included,
        almostIncluded,
        scannedAt: Date.now(),
        source: 'spellbook-live',
      };
      scanCache.set(sig, result);
      return result;
    } catch (err) {
      lastError = err;
    }
  }

  const msg = (lastError as Error)?.message || '';
  const isHttpError = msg.startsWith('HTTP_');
  const isInvalidContentType = msg === 'INVALID_CONTENT_TYPE';
  const isCorsLikely = !isHttpError && !isInvalidContentType && !lastUsingProxy;
  const notice = isCorsLikely
    ? `Commander Spellbook blocca le richieste dirette da questo dominio online per policy CORS (autorizza solo localhost). Mostro le combo del database locale integrato (${LOCAL_CURATED_COMBOS.length} combo principali): assicurati che il Worker proxy /api/spellbook/find-my-combos sia attivo su Cloudflare (wrangler.jsonc).`
    : isInvalidContentType
    ? `Il proxy Commander Spellbook (${lastUrl}) non ha restituito JSON valido: verifica che sul Worker Cloudflare sia deployato il codice di proxy/spellbook-worker.js.`
    : isHttpError
    ? `Commander Spellbook ha risposto con errore (${msg.replace('HTTP_', 'HTTP ')}). Mostro intanto le combo rilevate dal database locale integrato.`
    : `Impossibile raggiungere il proxy Commander Spellbook (${lastUrl}). Mostro intanto le combo rilevate dal database locale integrato.`;

  return detectLocalFallbackCombos(deck, deckNames, isCorsLikely, notice);
}
