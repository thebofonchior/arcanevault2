import type { DeckRecord } from '../types/mtg';
import {
  createTimeoutSignal,
  getCardImageUrl,
  getFrontFaceLookupKey,
  normalizeCardName,
  sanitizeExternalUrl,
} from './mtgUtils';
import { getDeckColorIdentity, isCompanionCard, type LiveBracketComboInput } from './analytics';
import { registerSessionCleanupHook } from './sessionCleanup';

export interface SpellbookComboCard {
  name: string;
  quantity?: number;
  image?: string;
  inDeck: boolean;
}

export interface ComboBracketInfo {
  code: 'E' | 'C' | 'O' | 'P' | 'S' | 'R' | 'B';
  tagName: string;
  minBracket: 1 | 2 | 3 | 4 | null;
  allowedBrackets: Array<1 | 2 | 3 | 4 | 5>;
  allowedLabel: string;
  badgeLabel: string;
  description: string;
  tone: 'sky' | 'emerald' | 'teal' | 'amber' | 'orange' | 'rose' | 'red';
}

export interface DetectedDeckCombo {
  id: string;
  cards: SpellbookComboCard[];
  missingCards: string[];
  requiresCount?: number;
  identity: string[];
  results: string[];
  steps: string;
  prerequisites?: string;
  manaNeeded?: string;
  bracketTag?: string;
  bracketInfo: ComboBracketInfo;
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
  bracketTag: 'E' | 'C' | 'O' | 'P' | 'S' | 'R';
}

const COMBO_BRACKET_META: Record<ComboBracketInfo['code'], ComboBracketInfo> = {
  E: {
    code: 'E',
    tagName: 'Exhibition',
    minBracket: 1,
    allowedBrackets: [1, 2, 3, 4, 5],
    allowedLabel: 'Bracket 1–5',
    badgeLabel: 'Bracket 1–5 · Exhibition',
    description:
      'Permessa in tutti i Bracket (1–5): combo lenta o a 3+ carte, adatta anche a tavoli Exhibition e Battlecruiser (EDHREC / Spellbook).',
    tone: 'sky',
  },
  C: {
    code: 'C',
    tagName: 'Battlecruiser',
    minBracket: 2,
    allowedBrackets: [2, 3, 4, 5],
    allowedLabel: 'Bracket 2–5',
    badgeLabel: 'Bracket 2–5 · Battlecruiser',
    description:
      'Permessa da Bracket 2 in su (Battlecruiser, Clash, High-Power, Unlimited): sinergia o loop gestibile a ritmo classico.',
    tone: 'emerald',
  },
  O: {
    code: 'O',
    tagName: 'Oddball',
    minBracket: 2,
    allowedBrackets: [2, 3, 4, 5],
    allowedLabel: 'Bracket 2–5',
    badgeLabel: 'Bracket 2–5 · Oddball',
    description:
      'Permessa da Bracket 2–3 in su (Battlecruiser / Clash+): interazione atipica o situazionale, solitamente richiede setup o un terzo pezzo.',
    tone: 'teal',
  },
  P: {
    code: 'P',
    tagName: 'Clash',
    minBracket: 3,
    allowedBrackets: [3, 4, 5],
    allowedLabel: 'Bracket 3–5',
    badgeLabel: 'Bracket 3–5 · Clash',
    description:
      'Permessa da Bracket 3 in su (Clash, High-Power, Unlimited): combo a 3+ carte o con Game Changer (evitare in B1–B2).',
    tone: 'amber',
  },
  S: {
    code: 'S',
    tagName: 'Spicy',
    minBracket: 3,
    allowedBrackets: [3, 4, 5],
    allowedLabel: 'Bracket 3–5',
    badgeLabel: 'Bracket 3–5 · Spicy',
    description:
      'Permessa da Bracket 3 in su per combo a 3+ carte (Clash / High-Power / Unlimited); le combo a 2 carte sono Bracket 4–5.',
    tone: 'orange',
  },
  R: {
    code: 'R',
    tagName: 'High-Power',
    minBracket: 4,
    allowedBrackets: [4, 5],
    allowedLabel: 'Bracket 4–5',
    badgeLabel: 'Bracket 4–5 · High-Power / Unlimited',
    description:
      'Permessa solo in Bracket 4 e 5 (High-Power / Unlimited): combo a 2 carte, turni infiniti o chiusure rapide.',
    tone: 'rose',
  },
  B: {
    code: 'B',
    tagName: 'Banned',
    minBracket: null,
    allowedBrackets: [],
    allowedLabel: 'Non legale',
    badgeLabel: 'Non legale · Bannata',
    description:
      'Contiene una o più carte bannate in Commander: non giocabile nei Bracket ufficiali.',
    tone: 'red',
  },
};

function promoteTwoCardToBracket4(base: ComboBracketInfo): ComboBracketInfo {
  return {
    ...base,
    tagName: base.code === 'P' ? 'High-Power' : 'High-Power · Spicy',
    minBracket: 4,
    allowedBrackets: [4, 5],
    allowedLabel: 'Bracket 4–5',
    badgeLabel: `Bracket 4–5 · ${base.code === 'P' ? 'High-Power' : 'Spicy (2 carte)'}`,
    description:
      'Combo a 2 carte: con le regole WotC del 14/12/2026 è permessa solo in Bracket 4 (High-Power) e Bracket 5 (Unlimited).',
    tone: 'orange',
  };
}

export function getComboBracketInfo(bracketTag?: string, cardCount = 2): ComboBracketInfo {
  const raw = String(bracketTag || '')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '');

  if (raw === 'E' || raw === 'EXHIBITION' || raw === 'CASUAL' || raw === '1') return COMBO_BRACKET_META.E;
  if (
    raw === 'C' ||
    raw === 'CORE' ||
    raw === 'BATTLECRUISER' ||
    raw === 'PRECON' ||
    raw === 'PRECONAPPROPRIATE' ||
    raw === 'PA' ||
    raw === '2'
  ) {
    return COMBO_BRACKET_META.C;
  }
  if (raw === 'O' || raw === 'ODDBALL') return COMBO_BRACKET_META.O;
  if (raw === 'P' || raw === 'POWERFUL' || raw === 'UPGRADED' || raw === 'CLASH' || raw === '3') {
    return cardCount <= 2 ? promoteTwoCardToBracket4(COMBO_BRACKET_META.P) : COMBO_BRACKET_META.P;
  }
  if (raw === 'S' || raw === 'SPICY') {
    return cardCount <= 2 ? promoteTwoCardToBracket4(COMBO_BRACKET_META.S) : COMBO_BRACKET_META.S;
  }
  if (
    raw === 'R' ||
    raw === 'RUTHLESS' ||
    raw === 'OPTIMIZED' ||
    raw === 'HIGHPOWER' ||
    raw === 'UNLIMITED' ||
    raw === 'CEDH' ||
    raw === '4' ||
    raw === '5'
  ) {
    return COMBO_BRACKET_META.R;
  }
  if (raw === 'B' || raw === 'BANNED') return COMBO_BRACKET_META.B;

  // Fallback heuristic when an upstream record has no bracketTag (Dec 14, 2026: 2-card combos are B4–B5)
  return cardCount <= 2 ? promoteTwoCardToBracket4(COMBO_BRACKET_META.S) : COMBO_BRACKET_META.E;
}

const LOCAL_CURATED_COMBOS: CuratedLocalCombo[] = [
  { id: 'loc_thoracle_consult', cards: ["Thassa's Oracle", 'Demonic Consultation'], identity: ['U', 'B'], results: ['Vittoria istantanea'], manaNeeded: '{U}{U}{B}', bracketTag: 'R', steps: "Lancia Thassa's Oracle. Con il trigger ETB in pila, lancia Demonic Consultation nominando una carta non nel mazzo per esiliare il grimorio e vincere la partita." },
  { id: 'loc_thoracle_pact', cards: ["Thassa's Oracle", 'Tainted Pact'], identity: ['U', 'B'], results: ['Vittoria istantanea'], manaNeeded: '{1}{U}{U}{B}', bracketTag: 'R', steps: "Lancia Thassa's Oracle. In risposta al trigger ETB, lancia Tainted Pact ed esilia l'intero grimorio per vincere la partita." },
  { id: 'loc_breach_led', cards: ['Underworld Breach', "Lion's Eye Diamond", 'Brain Freeze'], identity: ['U', 'R'], results: ['Mana infinito', 'Storm infinito', 'Macina infinita'], manaNeeded: '{1}{R}', bracketTag: 'R', steps: "Con Underworld Breach in campo, lancia Lion's Eye Diamond dal cimitero con Escape per generare 3 mana blu, poi lancia Brain Freeze su te stesso e sugli avversari." },
  { id: 'loc_witherbloom_smog', cards: ['Witherbloom Apprentice', 'Chain of Smog'], identity: ['B', 'G'], results: ['Drain infinito di punti vita'], manaNeeded: '{1}{B}{B}{G}', bracketTag: 'R', steps: 'Con Witherbloom Apprentice in campo, bersaglia te stesso con Chain of Smog e continua a copiarlo all’infinito attivando Magecraft ogni volta.' },
  { id: 'loc_foodchain_squee', cards: ['Food Chain', 'Squee, the Immortal'], identity: ['R', 'G'], results: ['Mana infinito per creature', 'ETB / Cast infiniti'], manaNeeded: '{2}{G}', bracketTag: 'R', steps: 'Esilia Squee con Food Chain per 4 mana di un colore, rilancialo dall’esilio pagando {1}{R}{R} generando +1 mana ad ogni ciclo.' },
  { id: 'loc_foodchain_griffin', cards: ['Food Chain', 'Misthollow Griffin'], identity: ['U', 'G'], results: ['Mana infinito per creature'], manaNeeded: '{2}{G}', bracketTag: 'R', steps: 'Esilia Misthollow Griffin con Food Chain per 5 mana e rilancialo dall’esilio generando +1 mana per creature ad ogni iterazione.' },
  { id: 'loc_isochron_dramatic', cards: ['Isochron Scepter', 'Dramatic Reversal'], identity: ['U'], results: ['Mana infinito', 'Stappaggi infiniti', 'Storm infinito'], manaNeeded: '{2}', bracketTag: 'R', steps: 'Con Dramatic Reversal impresso su Isochron Scepter e mana rock/dork che producono almeno 3 mana, attiva lo Scettro per stappare tutto all’infinito.' },
  { id: 'loc_kinnan_basalt', cards: ['Kinnan, Bonder Prodigy', 'Basalt Monolith'], identity: ['U', 'G'], results: ['Mana incolore infinito'], manaNeeded: '{0}', bracketTag: 'R', steps: 'Tappa Basalt Monolith per 4 mana incolore (grazie a Kinnan), paga {3} per stapparlo: +1 mana incolore infinito.' },
  { id: 'loc_basalt_rings', cards: ['Basalt Monolith', 'Rings of Brighthearth'], identity: [], results: ['Mana incolore infinito'], manaNeeded: '{2}', bracketTag: 'S', steps: 'Tappa Basalt Monolith per {C}{C}{C}, attiva lo stappaggio e copia l’abilità con Rings of Brighthearth pagando {2}: ottieni 6 mana spendendone 5.' },
  { id: 'loc_basalt_forsaken', cards: ['Basalt Monolith', 'Forsaken Monument'], identity: [], results: ['Mana incolore infinito'], bracketTag: 'S', steps: 'Tappa Basalt Monolith per 4 mana incolore (grazie a Forsaken Monument) e stappalo pagando {3} all’infinito.' },
  { id: 'loc_devoted_swift', cards: ['Devoted Druid', 'Swift Reconfiguration'], identity: ['W', 'G'], results: ['Mana verde infinito'], manaNeeded: '{W}', bracketTag: 'R', steps: 'Incanta Devoted Druid con Swift Reconfiguration (diventa un Veicolo non creatura): puoi mettere infiniti segnalini -1/-1 per stapparlo e generare mana verde infinito.' },
  { id: 'loc_heliod_ballista', cards: ['Heliod, Sun-Crowned', 'Walking Ballista'], identity: ['W'], results: ['Danni infiniti', 'Punti vita infiniti'], manaNeeded: '{1}{W}', bracketTag: 'R', steps: 'Con Walking Ballista a 2+ segnalini, dagli Legame Vitale con Heliod. Rimuovi un segnalino per fare 1 danno, guadagni 1 vita e Heliod rimette un segnalino +1/+1.' },
  { id: 'loc_exquisite_sanguine', cards: ['Exquisite Blood', 'Sanguine Bond'], identity: ['B'], results: ['Drain infinito di punti vita'], bracketTag: 'S', steps: 'Quando un avversario perde vita (o tu guadagni vita), i due incantesimi si innescano a vicenda fino alla sconfitta degli avversari.' },
  { id: 'loc_exquisite_vito', cards: ['Exquisite Blood', 'Vito, Thorn of the Dusk Rose'], identity: ['B'], results: ['Drain infinito di punti vita'], bracketTag: 'S', steps: 'Ogni guadagno di vita fa perdere vita tramite Vito, innescando Exquisite Blood in loop infinito.' },
  { id: 'loc_exquisite_marauding', cards: ['Exquisite Blood', 'Marauding Blight-Priest'], identity: ['B'], results: ['Drain infinito di punti vita'], bracketTag: 'S', steps: 'Ogni guadagno di vita fa perdere 1 vita ad ogni avversario tramite Marauding Blight-Priest, innescando Exquisite Blood.' },
  { id: 'loc_sanguine_conqueror', cards: ['Sanguine Bond', 'Bloodthirsty Conqueror'], identity: ['B'], results: ['Drain infinito di punti vita'], bracketTag: 'S', steps: 'Bloodthirsty Conqueror funge da Exquisite Blood: qualsiasi danno o guadagno vita avvia il loop infinito.' },
  { id: 'loc_vito_conqueror', cards: ['Vito, Thorn of the Dusk Rose', 'Bloodthirsty Conqueror'], identity: ['B'], results: ['Drain infinito di punti vita'], bracketTag: 'S', steps: 'Guadagnare vita o far perdere vita a un avversario innesca il loop infinito tra Vito e Bloodthirsty Conqueror.' },
  { id: 'loc_niv_curiosity', cards: ['Niv-Mizzet, Parun', 'Curiosity'], identity: ['U', 'R'], results: ['Pesca pari al mazzo', 'Danni pari al mazzo'], bracketTag: 'S', steps: 'Con Curiosity assegnata a Niv-Mizzet, pescare una carta infligge 1 danno e innesca Curiosity per pescare ancora in loop.' },
  { id: 'loc_niv_ophidian', cards: ['Niv-Mizzet, Parun', 'Ophidian Eye'], identity: ['U', 'R'], results: ['Pesca pari al mazzo', 'Danni pari al mazzo'], bracketTag: 'S', steps: 'Con Ophidian Eye assegnata a Niv-Mizzet, ogni pescata infligge 1 danno che fa pescare un’altra carta.' },
  { id: 'loc_niv_tandem', cards: ['Niv-Mizzet, Parun', 'Tandem Lookout'], identity: ['U', 'R'], results: ['Pesca pari al mazzo', 'Danni pari al mazzo'], bracketTag: 'S', steps: 'Unisci con Soulbond Tandem Lookout a Niv-Mizzet per innescare il loop pescata/danno.' },
  { id: 'loc_kiki_zealous', cards: ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'], identity: ['R'], results: ['Pedine con rapidità infinite'], bracketTag: 'S', steps: 'Copia Zealous Conscripts con Kiki-Jiki; la copia stappa Kiki-Jiki entrando in campo, permettendo copie infinite con rapidità.' },
  { id: 'loc_kiki_felidar', cards: ['Kiki-Jiki, Mirror Breaker', 'Felidar Guardian'], identity: ['W', 'R'], results: ['Pedine con rapidità infinite'], bracketTag: 'S', steps: 'Copia Felidar Guardian con Kiki-Jiki; la copia esilia e rimette in campo Kiki-Jiki stappato per pedine infinite.' },
  { id: 'loc_kiki_deceiver', cards: ['Kiki-Jiki, Mirror Breaker', 'Deceiver Exarch'], identity: ['U', 'R'], results: ['Pedine con rapidità infinite'], bracketTag: 'S', steps: 'Copia Deceiver Exarch con Kiki-Jiki per stappare Kiki-Jiki all’infinito.' },
  { id: 'loc_splinter_deceiver', cards: ['Splinter Twin', 'Deceiver Exarch'], identity: ['U', 'R'], results: ['Pedine con rapidità infinite'], bracketTag: 'R', steps: 'Incanta Deceiver Exarch con Splinter Twin; tappa per creare una copia che stappa l’originale.' },
  { id: 'loc_splinter_pestermite', cards: ['Splinter Twin', 'Pestermite'], identity: ['U', 'R'], results: ['Pedine con rapidità infinite'], bracketTag: 'R', steps: 'Incanta Pestermite con Splinter Twin; ogni copia stappa la creatura incantata.' },
  { id: 'loc_dualcaster_twinflame', cards: ['Dualcaster Mage', 'Twinflame'], identity: ['R'], results: ['Pedine con rapidità infinite'], manaNeeded: '{2}{R}{R}{R}', bracketTag: 'R', steps: 'Lancia Twinflame su una tua creatura; in risposta lancia Dualcaster Mage, copia Twinflame bersagliando Dualcaster Mage in loop.' },
  { id: 'loc_dualcaster_heat', cards: ['Dualcaster Mage', 'Heat Shimmer'], identity: ['R'], results: ['Pedine con rapidità infinite'], manaNeeded: '{3}{R}{R}{R}', bracketTag: 'R', steps: 'Lancia Heat Shimmer e copialo in risposta con Dualcaster Mage per creare infiniti Dualcaster Mage con rapidità.' },
  { id: 'loc_dualcaster_molten', cards: ['Dualcaster Mage', 'Molten Duplication'], identity: ['R'], results: ['Pedine con rapidità infinite'], manaNeeded: '{2}{R}{R}{R}', bracketTag: 'R', steps: 'Lancia Molten Duplication e copialo con Dualcaster Mage per ottenere copie infinite con rapidità.' },
  { id: 'loc_mikaeus_triskelion', cards: ['Mikaeus, the Unhallowed', 'Triskelion'], identity: ['B'], results: ['Danni infiniti'], bracketTag: 'S', steps: 'Usa 1 segnalino per fare danno a un avversario e 2 su Triskelion stesso per ucciderlo: Undying lo riporta con 4 segnalini all’infinito.' },
  { id: 'loc_deadeye_drake', cards: ['Deadeye Navigator', 'Peregrine Drake'], identity: ['U'], results: ['Mana infinito', 'ETB infiniti'], manaNeeded: '{1}{U}', bracketTag: 'S', steps: 'Unisci con Soulbond Deadeye Navigator e Peregrine Drake: paga {1}{U} per flickerare il Drake e stappare 5 terre all’infinito.' },
  { id: 'loc_deadeye_palinchron', cards: ['Deadeye Navigator', 'Palinchron'], identity: ['U'], results: ['Mana infinito', 'ETB infiniti'], manaNeeded: '{1}{U}', bracketTag: 'S', steps: 'Flickera Palinchron pagando {1}{U} per stappare fino a 7 terre in loop.' },
  { id: 'loc_mindcrank_duskmantle', cards: ['Mindcrank', 'Duskmantle Guildmage'], identity: ['U', 'B'], results: ['Macina infinita', 'Perdita di vita infinita'], manaNeeded: '{1}{U}{B}', bracketTag: 'R', steps: 'Attiva la prima abilità di Duskmantle Guildmage; qualsiasi danno o carta macinata avvia un loop letale con Mindcrank.' },
  { id: 'loc_mindcrank_syrkonrad', cards: ['Mindcrank', 'Syr Konrad, the Grim'], identity: ['B'], results: ['Macina quasi-infinita', 'Danni quasi-infiniti'], bracketTag: 'S', steps: 'Ogni creatura macinata fa 1 danno tramite Syr Konrad, facendo macinare altre carte con Mindcrank.' },
  { id: 'loc_timesieve_thopter', cards: ['Time Sieve', 'Thopter Assembly'], identity: ['U', 'B'], results: ['Turni extra infiniti'], manaNeeded: '{6}', bracketTag: 'R', steps: 'Al mantenimento Thopter Assembly crea 5 pedine Tottero; sacrificale con Time Sieve per un turno extra e rilancia Thopter Assembly.' },
  { id: 'loc_painter_grindstone', cards: ["Painter's Servant", 'Grindstone'], identity: [], results: ['Macina istantanea del mazzo avversario'], manaNeeded: '{3}', bracketTag: 'R', steps: "Painter's Servant rende tutte le carte dello stesso colore, così Grindstone macina l'intero grimorio bersaglio." },
  { id: 'loc_dockside_emiel', cards: ['Emiel the Blessed', 'Peregrine Drake'], identity: ['W', 'U', 'G'], results: ['Mana infinito', 'ETB infiniti'], manaNeeded: '{3}', bracketTag: 'S', steps: 'Flickera Peregrine Drake con Emiel pagando {3} per stappare 5 terre generando +2 mana ogni volta.' },
  { id: 'loc_ashnod_nim', cards: ["Ashnod's Altar", 'Nim Deathmantle', 'Grave Titan'], identity: ['B'], results: ['Pedine Zombie infinite', 'Mana incolore infinito'], bracketTag: 'E', steps: 'Sacrifica Grave Titan e 1 Zombie per {4}, pagali con Nim Deathmantle per riportare Grave Titan e generare 2 nuovi Zombie.' },
  { id: 'loc_phyrexian_gravecrawler', cards: ['Phyrexian Altar', 'Gravecrawler', 'Blood Artist'], identity: ['B'], results: ['Drain infinito', 'Death trigger infiniti'], bracketTag: 'E', steps: 'Con un altro Zombie in campo, sacrifica Gravecrawler a Phyrexian Altar per {B} e rilancialo dal cimitero all’infinito drenando con Blood Artist.' },
  { id: 'loc_karmic_reveillark', cards: ['Karmic Guide', 'Reveillark', 'Viscera Seer'], identity: ['W', 'B'], results: ['ETB infiniti', 'Scry infinito'], bracketTag: 'E', steps: 'Sacrifica Karmic Guide e poi Reveillark: Reveillark riporta Karmic Guide, che riporta Reveillark in loop infinito.' },
  { id: 'loc_heliod_triskelion', cards: ['Heliod, Sun-Crowned', 'Triskelion'], identity: ['W'], results: ['Danni infiniti', 'Punti vita infiniti'], manaNeeded: '{1}{W}', bracketTag: 'S', steps: 'Dai Legame Vitale a Triskelion con Heliod: ogni segnalino rimosso per fare 1 danno fa guadagnare 1 vita e rimette un segnalino +1/+1.' },
  { id: 'loc_chatterfang_pitiless', cards: ['Chatterfang, Squirrel General', 'Pitiless Plunderer'], identity: ['B', 'G'], results: ['Trigger di morte/sacrificio infiniti', 'Rimozione -1/-1 infinita'], manaNeeded: '{B}', bracketTag: 'S', steps: 'Con 1 altro Scoiattolo in campo e {B}: attiva Chatterfang sacrificando 1 Scoiattolo (+1/-1 a una creatura). Pitiless Plunderer crea 1 Tesoro e Chatterfang crea 1 nuovo Scoiattolo; usa il Tesoro per {B} e ripeti in loop infinito.' },
  { id: 'loc_ghave_ashnod', cards: ['Ghave, Guru of Spores', "Ashnod's Altar", "Cathars' Crusade"], identity: ['W', 'B', 'G'], results: ['Mana incolore infinito', 'Pedine Saproling infinite', 'Segnalini +1/+1 infiniti', 'Trigger ETB/morte infiniti'], bracketTag: 'E', steps: "Rimuovi un segnalino da Ghave ({1}) per creare un Saproling; Cathars' Crusade rimette un segnalino +1/+1 su Ghave e tutte le tue creature. Sacrifica il Saproling ad Ashnod's Altar per {2} (+1 mana netto) e ripeti all'infinito." },
  { id: 'loc_bolas_top_aetherflux', cards: ["Bolas's Citadel", "Sensei's Divining Top", 'Aetherflux Reservoir'], identity: ['B'], results: ['Pesca infinita', 'Punti vita infiniti', 'Danni infiniti'], bracketTag: 'P', steps: "Attiva Top per pescare e metterlo in cima al mazzo, rilancialo dalla cima con Bolas's Citadel pagando 1 vita mentre Aetherflux guadagna vita esponenziale." },
  { id: 'loc_curio_cloudstone', cards: ['Worldgorger Dragon', 'Animate Dead'], identity: ['B', 'R'], results: ['Mana infinito', 'ETB infiniti'], bracketTag: 'R', steps: 'Rianima Worldgorger Dragon con Animate Dead: esilia tutti gli altri permanenti incluso Animate Dead, il Drago muore e tutto rientra stappato in loop.' },
  { id: 'loc_god_helm', cards: ['Godo, Bandit Warlord', 'Helm of the Host'], identity: ['R'], results: ['Fasi di combattimento infinite'], manaNeeded: '{5}', bracketTag: 'R', steps: 'Equipaggia Helm of the Host su Godo: ogni combattimento crea una copia di Godo che genera una nuova fase di combattimento.' },
  { id: 'loc_aurelia_helm', cards: ['Aurelia, the Warleader', 'Helm of the Host'], identity: ['W', 'R'], results: ['Fasi di combattimento infinite'], manaNeeded: '{5}', bracketTag: 'S', steps: 'Ogni copia di Aurelia creata da Helm of the Host attacca per la prima volta nel turno e genera una nuova fase di combattimento.' },
];

const scanCache = new Map<string, DeckComboScanResult>();
const inFlightScans = new Map<string, Promise<DeckComboScanResult>>();
const scanGeneration = new Map<string, number>();
const MAX_SCAN_CACHE = 50;
const BRACKET_COMBOS_STORAGE_KEY = 'av2_deck_bracket_combos_v1';
const BRACKET_COMBOS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface PersistedBracketCombosEntry {
  sig?: string;
  scannedAt: number;
  combos: LiveBracketComboInput[];
}

function readPersistedBracketCombos(): Record<string, PersistedBracketCombosEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(BRACKET_COMBOS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, PersistedBracketCombosEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function persistBracketCombosForDeck(deckId: string, sig: string, included: DetectedDeckCombo[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const now = Date.now();
    const map = readPersistedBracketCombos();
    const bracketPriority = (c: DetectedDeckCombo): number => {
      const req = c.requiresCount ?? 0;
      const code = c.bracketInfo?.code || String(c.bracketTag || '').trim().toUpperCase();
      if (code === 'B') return 0;
      if (c.cards.length === 2 && req === 0) return 1;
      if (code === 'R' && c.cards.length <= 3 && req <= 1) return 2;
      if ((code === 'P' || code === 'S') && c.cards.length <= 3 && req <= 1) return 3;
      if (code === 'C' || code === 'O' || code === 'P' || code === 'S' || code === 'R') return 4;
      return 99;
    };
    const compact: LiveBracketComboInput[] = included
      .filter((c) => bracketPriority(c) < 99)
      .sort((a, b) => bracketPriority(a) - bracketPriority(b) || a.cards.length - b.cards.length)
      .slice(0, 40)
      .map((c) => ({
        cards: c.cards.map((cc) => ({ name: cc.name })),
        requiresCount: c.requiresCount ?? 0,
        results: c.results.slice(0, 3),
        bracketTag: c.bracketTag,
        bracketInfo: {
          code: c.bracketInfo.code,
          tagName: c.bracketInfo.tagName,
          allowedLabel: c.bracketInfo.allowedLabel,
        },
        url: c.url,
      }));
    map[deckId] = { sig, scannedAt: now, combos: compact };

    // Prune expired & cap at 60 most recent decks (avoids leaking stale signatures on every deck edit)
    const entries = Object.entries(map)
      .filter(([, v]) => v && now - v.scannedAt < BRACKET_COMBOS_TTL_MS)
      .sort((a, b) => b[1].scannedAt - a[1].scannedAt)
      .slice(0, 60);
    localStorage.setItem(BRACKET_COMBOS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function getCachedLiveCombosForBracket(deck: DeckRecord): LiveBracketComboInput[] | undefined {
  const sig = getDeckComboSignature(deck);
  const mem = scanCache.get(sig);
  if (mem) return mem.included;
  const persistedMap = readPersistedBracketCombos();
  const byDeck = persistedMap[deck.id];
  if (byDeck && byDeck.sig === sig && Date.now() - byDeck.scannedAt < BRACKET_COMBOS_TTL_MS) {
    return byDeck.combos;
  }
  const legacyBySig = persistedMap[sig];
  if (legacyBySig && Date.now() - legacyBySig.scannedAt < BRACKET_COMBOS_TTL_MS) {
    return legacyBySig.combos;
  }
  return undefined;
}

export function getDeckComboSignature(deck: DeckRecord): string {
  const companionCards = (deck.sideboard || []).filter((c) => isCompanionCard(c));
  const parts = [
    deck.commander ? `C:${normalizeCardName(deck.commander.name)}` : '',
    deck.partnerCommander ? `P:${normalizeCardName(deck.partnerCommander.name)}` : '',
    ...companionCards.map((c) => `COMP:${normalizeCardName(c.name)}`).sort(),
    ...deck.mainboard.map((c) => `${normalizeCardName(c.name)}#${c.qty || 1}`).sort(),
  ].filter(Boolean);
  return `${deck.id}|${parts.join('|')}`;
}

export function clearPersistedBracketCombos(): void {
  scanCache.clear();
  inFlightScans.clear();
  scanGeneration.clear();
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(BRACKET_COMBOS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

registerSessionCleanupHook(clearPersistedBracketCombos);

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
  const envApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  const list: Array<{ url: string; usingProxy: boolean }> = [];
  const seen = new Set<string>();
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const canonicalKey = (raw: string) => {
    try {
      const u = origin ? new URL(raw, origin) : new URL(raw);
      return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
      return raw.replace(/\/+$/, '');
    }
  };
  const push = (url: string, usingProxy: boolean) => {
    const key = canonicalKey(url);
    if (!seen.has(key)) {
      seen.add(key);
      list.push({ url, usingProxy });
    }
  };
  if (envProxy) {
    push(normalizeProxyEndpoint(envProxy), true);
  }
  if (envApiBase) {
    push(`${envApiBase.replace(/\/+$/, '')}/api/spellbook/find-my-combos/`, true);
  }
  push('/api/spellbook/find-my-combos/', true);
  push('https://backend.commanderspellbook.com/find-my-combos/', false);
  return list;
}

function mapSpellbookVariant(v: unknown, deckCounts: Map<string, number>): DetectedDeckCombo | null {
  if (!v || typeof v !== 'object') return null;
  const obj = v as Record<string, unknown>;
  const uses = Array.isArray(obj.uses) ? obj.uses : [];
  if (uses.length < 2) return null;

  const cards: SpellbookComboCard[] = uses
    .map((u: unknown) => {
      if (!u || typeof u !== 'object') return null;
      const useObj = u as {
        quantity?: number;
        card?: { name?: string; imageUriFrontNormal?: string };
      };
      const cardObj = useObj.card;
      const name = String(cardObj?.name || '').trim();
      if (!name) return null;
      const requiredQty = Math.max(1, Math.round(Number(useObj.quantity) || 1));
      const norm = normalizeCardName(name);
      const frontNorm = getFrontFaceLookupKey(name);
      const ownedQty = Math.max(deckCounts.get(norm) || 0, deckCounts.get(frontNorm) || 0);
      const inDeck = ownedQty >= requiredQty;
      return {
        name,
        ...(requiredQty > 1 ? { quantity: requiredQty } : {}),
        image: sanitizeExternalUrl(cardObj?.imageUriFrontNormal),
        inDeck,
      };
    })
    .filter(Boolean) as SpellbookComboCard[];

  if (cards.length < 2) return null;

  const missingCards = cards.filter((c) => !c.inDeck).map((c) => c.name);
  const identityStr = String(obj.identity || '').toUpperCase();
  const identity = ['W', 'U', 'B', 'R', 'G'].filter((c) => identityStr.includes(c));
  const produces = Array.isArray(obj.produces)
    ? obj.produces
        .map((p: unknown) => (p && typeof p === 'object' ? (p as { feature?: { name?: string } }).feature?.name : undefined))
        .filter((x): x is string => typeof x === 'string' && x.length > 0)
    : [];

  const prereqParts = [
    String(obj.notablePrerequisites || '').trim(),
    String(obj.easyPrerequisites || '').trim(),
    String(obj.otherPrerequisites || '').trim(),
  ].filter(Boolean);

  const bracketTag = obj.bracketTag ? String(obj.bracketTag) : undefined;
  const requiresCount = Array.isArray(obj.requires) ? obj.requires.length : 0;
  const rawId = obj.id ? String(obj.id).trim() : '';
  return {
    id: rawId || `sb_${Math.random().toString(36).slice(2, 8)}`,
    cards,
    missingCards,
    requiresCount,
    identity,
    results: produces.length ? produces.slice(0, 5) : ['Interazione / Loop'],
    steps: String(obj.description || '').trim(),
    prerequisites: prereqParts.length ? prereqParts.join('\n') : undefined,
    manaNeeded: String(obj.manaNeeded || '').trim() || undefined,
    bracketTag,
    bracketInfo: getComboBracketInfo(bracketTag, cards.length + requiresCount),
    popularity: typeof obj.popularity === 'number' ? obj.popularity : undefined,
    url: rawId
      ? `https://commanderspellbook.com/combo/${encodeURIComponent(rawId)}/`
      : `https://commanderspellbook.com/search/?q=${encodeURIComponent(cards.map((c) => `card:"${c.name}"`).join(' '))}`,
  };
}

function detectLocalFallbackCombos(
  deck: DeckRecord,
  deckCounts: Map<string, number>,
  corsBlocked: boolean,
  notice: string
): DeckComboScanResult {
  const deckCi = new Set(getDeckColorIdentity(deck));
  const included: DetectedDeckCombo[] = [];
  const almostIncluded: DetectedDeckCombo[] = [];

  for (const combo of LOCAL_CURATED_COMBOS) {
    const cards: SpellbookComboCard[] = combo.cards.map((name) => {
      const norm = normalizeCardName(name);
      const frontNorm = getFrontFaceLookupKey(name);
      const inDeck = (deckCounts.get(norm) || 0) >= 1 || (deckCounts.get(frontNorm) || 0) >= 1;
      return {
        name,
        image: getCardImageUrl({ name }),
        inDeck,
      };
    });

    const missingCards = cards.filter((c) => !c.inDeck).map((c) => c.name);
    const bracketInfo = getComboBracketInfo(combo.bracketTag, combo.cards.length);
    if (missingCards.length === 0) {
      included.push({
        id: combo.id,
        cards,
        missingCards,
        identity: combo.identity,
        results: combo.results,
        steps: combo.steps,
        manaNeeded: combo.manaNeeded,
        bracketTag: combo.bracketTag,
        bracketInfo,
        url: `https://commanderspellbook.com/search/?q=${encodeURIComponent(combo.cards.map((n) => `card:"${n}"`).join(' '))}`,
      });
    } else if (missingCards.length === 1) {
      // Only suggest almost-included combos matching the deck's color identity
      // A Colorless Commander (commander present with deckCi.size === 0) can ONLY play colorless combos!
      const hasExplicitCommander = Boolean(deck.commander || deck.partnerCommander);
      const fitsIdentity = hasExplicitCommander
        ? combo.identity.every((col) => deckCi.has(col))
        : deckCi.size === 0 || combo.identity.every((col) => deckCi.has(col));
      if (fitsIdentity) {
        almostIncluded.push({
          id: combo.id,
          cards,
          missingCards,
          identity: combo.identity,
          results: combo.results,
          steps: combo.steps,
          manaNeeded: combo.manaNeeded,
          bracketTag: combo.bracketTag,
          bracketInfo,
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
  const commanders: Array<{ card: string; quantity: number }> = [];
  if (deck.commander) commanders.push({ card: deck.commander.name, quantity: 1 });
  if (deck.partnerCommander) commanders.push({ card: deck.partnerCommander.name, quantity: 1 });

  const companionCards = (deck.sideboard || []).filter((c) => isCompanionCard(c));
  // Deduplicate mainboard rows by normalized card name so multi-printing stacks sum quantities cleanly for Spellbook API
  const mainAgg = new Map<string, { card: string; quantity: number }>();
  for (const c of deck.mainboard) {
    const k = normalizeCardName(c.name);
    if (!k) continue;
    const prev = mainAgg.get(k);
    const q = Math.max(1, Math.round(Number(c.qty) || 1));
    if (prev) prev.quantity += q;
    else mainAgg.set(k, { card: c.name, quantity: q });
  }
  for (const c of companionCards) {
    const k = normalizeCardName(c.name);
    if (!k) continue;
    if (!mainAgg.has(k)) mainAgg.set(k, { card: c.name, quantity: 1 });
  }
  const main = Array.from(mainAgg.values());

  if (commanders.length === 0 && main.length === 0) {
    return { included: [], almostIncluded: [], scannedAt: Date.now(), source: 'spellbook-live' };
  }

  const sig = getDeckComboSignature(deck);
  if (!forceRefresh && scanCache.has(sig)) {
    return scanCache.get(sig)!;
  }
  if (!forceRefresh && inFlightScans.has(sig)) {
    return inFlightScans.get(sig)!;
  }

  const myGen = (scanGeneration.get(sig) || 0) + 1;
  scanGeneration.set(sig, myGen);

  const run = (async (): Promise<DeckComboScanResult> => {

    const deckCounts = new Map<string, number>();
    const addDeckCount = (c: { name: string; layout?: string; qty?: number }, fixedQty?: number) => {
      const q = fixedQty ?? Math.max(1, Math.round(Number(c.qty) || 1));
      const n = normalizeCardName(c.name);
      if (n) deckCounts.set(n, (deckCounts.get(n) || 0) + q);
      const front = getFrontFaceLookupKey(c.name, c.layout);
      if (front && front !== n) deckCounts.set(front, (deckCounts.get(front) || 0) + q);
    };
    if (deck.commander) addDeckCount(deck.commander, 1);
    if (deck.partnerCommander) addDeckCount(deck.partnerCommander, 1);
    for (const c of companionCards) addDeckCount(c, 1);
    for (const c of deck.mainboard) addDeckCount(c);

    const endpoints = getSpellbookEndpoints();
    let lastError: unknown = null;
    let lastUsingProxy = false;
    let lastUrl = endpoints[0].url;
    let lastProxyFailure: { error: unknown; url: string } | null = null;

    for (const ep of endpoints) {
      lastUrl = ep.url;
      lastUsingProxy = ep.usingProxy;
      const timeout = createTimeoutSignal(15000);
      try {
        const res = await fetch(ep.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ commanders, main }),
          signal: timeout.signal,
        });

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok) {
          lastError = new Error(`HTTP_${res.status}`);
          if (ep.usingProxy) {
            lastProxyFailure = { error: lastError, url: ep.url };
            // Respect proxy 429 rate limiting: never bypass directly to upstream Spellbook backend!
            if (res.status === 429) break;
          }
          continue;
        }
        if (!contentType.includes('application/json')) {
          lastError = new Error('INVALID_CONTENT_TYPE');
          if (ep.usingProxy) lastProxyFailure = { error: lastError, url: ep.url };
          continue;
        }

        const json = await res.json().catch(() => null);
        if (!json || typeof json !== 'object') {
          lastError = new Error('INVALID_CONTENT_TYPE');
          if (ep.usingProxy) lastProxyFailure = { error: lastError, url: ep.url };
          continue;
        }
        const payload = json.results && typeof json.results === 'object' ? json.results : json;
        const rawIncluded = Array.isArray(payload.included) ? payload.included : [];
        const rawAlmost = Array.isArray(payload.almostIncluded) ? payload.almostIncluded : [];

        const deckCi = new Set(getDeckColorIdentity(deck));
        const hasExplicitCommander = Boolean(deck.commander || deck.partnerCommander);
        const fitsDeckIdentity = (comboIdentity: string[]) =>
          hasExplicitCommander
            ? comboIdentity.every((col) => deckCi.has(col))
            : deckCi.size === 0 || comboIdentity.every((col) => deckCi.has(col));

        const included = rawIncluded
          .map((v: unknown) => mapSpellbookVariant(v, deckCounts))
          .filter((x: DetectedDeckCombo | null): x is DetectedDeckCombo => x !== null && x.missingCards.length === 0)
          .sort(
            (a: DetectedDeckCombo, b: DetectedDeckCombo) =>
              a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0)
          );

        const almostIncluded = rawAlmost
          .map((v: unknown) => mapSpellbookVariant(v, deckCounts))
          .filter(
            (x: DetectedDeckCombo | null): x is DetectedDeckCombo =>
              x !== null &&
              x.missingCards.length === 1 &&
              x.bracketInfo.code !== 'B' &&
              fitsDeckIdentity(x.identity)
          )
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
        // Avoid stale scan overwriting a newer forceRefresh scan
        if (scanGeneration.get(sig) === myGen) {
          if (scanCache.size >= MAX_SCAN_CACHE) {
            const oldestKey = scanCache.keys().next().value;
            if (oldestKey) {
              scanCache.delete(oldestKey);
              scanGeneration.delete(oldestKey);
            }
          }
          scanCache.set(sig, result);
          persistBracketCombosForDeck(deck.id, sig, included);
        }
        return result;
      } catch (err) {
        lastError = err;
        if (ep.usingProxy) lastProxyFailure = { error: err, url: ep.url };
      } finally {
        timeout.cleanup();
      }
    }

    // Keep scanGeneration monotonically increasing so an older slow scan cannot race a newer retry

    const proxyMsg = (lastProxyFailure?.error as Error)?.message || '';
    const msg = (lastError as Error)?.message || '';
    const errName = (lastError as Error)?.name || '';
    const effectiveMsg = proxyMsg.startsWith('HTTP_') ? proxyMsg : msg;
    const effectiveUrl = proxyMsg.startsWith('HTTP_') ? lastProxyFailure!.url : lastUrl;
    const isHttpError = effectiveMsg.startsWith('HTTP_');
    const isInvalidContentType = effectiveMsg === 'INVALID_CONTENT_TYPE';
    const isTimeout = errName === 'TimeoutError' || errName === 'AbortError' || /timeout|timed out/i.test(effectiveMsg);
    const isCorsLikely = !isHttpError && !isInvalidContentType && !isTimeout && !lastUsingProxy;
    const notice = isCorsLikely
      ? `Scansione live Commander Spellbook temporaneamente non disponibile. Mostro le combo del database locale integrato (${LOCAL_CURATED_COMBOS.length} combo principali).`
      : isInvalidContentType
      ? 'Il servizio Commander Spellbook non ha restituito una risposta valida. Mostro intanto le combo rilevate dal database locale integrato.'
      : isHttpError
      ? `Commander Spellbook ha risposto con errore (${effectiveMsg.replace('HTTP_', 'HTTP ')}). Mostro intanto le combo rilevate dal database locale integrato.`
      : `Servizio Commander Spellbook temporaneamente non raggiungibile (${effectiveUrl}). Mostro intanto le combo rilevate dal database locale integrato.`;

    return detectLocalFallbackCombos(deck, deckCounts, isCorsLikely, notice);
  })();

  inFlightScans.set(sig, run);
  try {
    return await run;
  } finally {
    if (inFlightScans.get(sig) === run) {
      inFlightScans.delete(sig);
    }
  }
}
