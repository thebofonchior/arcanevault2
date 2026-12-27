import type { CardRecord, DeckCard, DeckRecord } from '../types/mtg';
import type { BalanceCategoryKey } from './deckBalance';
import { isLandCard, normalizeCardName } from './mtgUtils';

export type SynergyThemeKey =
  | 'tokens'
  | 'aristocrats'
  | 'graveyard'
  | 'counters'
  | 'lifegain'
  | 'artifacts'
  | 'enchantments'
  | 'spellslinger'
  | 'landfall'
  | 'blink'
  | 'voltron'
  | 'combat'
  | 'discard_wheels'
  | 'big_mana'
  | 'stax_tax'
  | 'superfriends'
  | 'energy'
  | 'theft_clone'
  | 'mill';

export interface DetectedSynergyTheme {
  key: SynergyThemeKey;
  labelIt: string;
  score: number;
  scryfallClause: string;
}

export interface DeckSynergyProfile {
  primaryTribes: string[];
  themes: DetectedSynergyTheme[];
  keywords: string[];
  summaryIt: string;
}

export interface CardSynergyMatch {
  score: number;
  matchedLabels: string[];
}

interface ThemeSpec {
  key: SynergyThemeKey;
  labelIt: string;
  commanderPattern: RegExp;
  cardPattern: RegExp;
  typePattern?: RegExp;
  scryfallClause: string;
}

const THEME_SPECS: ThemeSpec[] = [
  {
    key: 'tokens',
    labelIt: 'Pedine / Go-Wide',
    commanderPattern: /\b(create (?:a|an|two|three|four|x|\d+) [^.\n]{0,50}creature token|creates [^.\n]{0,50}creature token|populate|tokens? you control|for each creature you control|convoke|mobilize|offspring)\b/i,
    cardPattern: /\b(create (?:a|an|two|three|four|x|\d+) [^.\n]{0,50}creature token|tokens? you control|populate|for each creature you control|creatures you control get \+\d+\/\+\d+|convoke)\b/i,
    scryfallClause: '(o:"create" o:"token" or o:"tokens you control")',
  },
  {
    key: 'aristocrats',
    labelIt: 'Sacrificio / Aristocrats',
    commanderPattern: /\b(sacrifice|whenever (?:a|another) creature[^.\n]{0,50} dies|dies,|when [^.\n]{0,50} dies|exploit|casualty|bargain)\b/i,
    cardPattern: /\b(sacrifice a creature|sacrifice another|whenever (?:a|another) creature[^.\n]{0,50} dies|each opponent loses \d+ life|blood artist|exploit)\b/i,
    scryfallClause: '(o:"sacrifice" or o:"dies")',
  },
  {
    key: 'graveyard',
    labelIt: 'Cimitero / Reanimator',
    commanderPattern: /\b(graveyard|mill|reanimate|return [^.\n]{0,60} from your graveyard|cast [^.\n]{0,60} from your graveyard|flashback|escape|delve|dredge|unearth|descend|threshold|delirium|encore|embalm|eternalize|disturb)\b/i,
    cardPattern: /\b(from your graveyard|from a graveyard|into your graveyard|mill|flashback|escape|delve|unearth|delirium|threshold|descend)\b/i,
    scryfallClause: '(o:"graveyard" or o:"mill" or kw:flashback or kw:escape)',
  },
  {
    key: 'counters',
    labelIt: 'Segnalini +1/+1 / Proliferate',
    commanderPattern: /\b(\+1\/\+1 counter|proliferate|modular|evolve|adapt|mentor|training|bolster|support|experience counter|oil counter|rad counter)\b/i,
    cardPattern: /\b(\+1\/\+1 counter|proliferate|modified creature|with a \+1\/\+1 counter)\b/i,
    scryfallClause: '(o:"+1/+1 counter" or o:"proliferate")',
  },
  {
    key: 'lifegain',
    labelIt: 'Lifegain / Drain',
    commanderPattern: /\b(whenever you gain life|if you gained life|lifelink|gain life|loses life and you gain)\b/i,
    cardPattern: /\b(whenever you gain life|if you gained life|you gain \d+ life|lifelink|each opponent loses [^.\n]{0,30} life and you gain)\b/i,
    scryfallClause: '(o:"gain life" or kw:lifelink)',
  },
  {
    key: 'artifacts',
    labelIt: 'Artefatti & Tesori',
    commanderPattern: /\b(artifact|artifacts|affinity for artifacts|improvise|treasure|clue|food|blood token|metalcraft|modular|craft with)\b/i,
    cardPattern: /\b(artifact you control|artifacts you control|cast an artifact|whenever an artifact|treasure token|clue token|affinity for artifacts|improvise|metalcraft)\b/i,
    typePattern: /\bartifact\b/i,
    scryfallClause: '(t:artifact or o:"artifact")',
  },
  {
    key: 'enchantments',
    labelIt: 'Incantesimi / Enchantress',
    commanderPattern: /\b(enchantment|enchantments|constellation|aura|saga|shrine|eerie|bestow)\b/i,
    cardPattern: /\b(cast an enchantment|whenever an enchantment|enchantments you control|constellation|eerie|aura)\b/i,
    typePattern: /\benchantment\b/i,
    scryfallClause: '(t:enchantment or o:"enchantment")',
  },
  {
    key: 'spellslinger',
    labelIt: 'Spellslinger / Istantanei & Stregonerie',
    commanderPattern: /\b(instant or sorcery|noncreature spell|magecraft|prowess|storm|copy target instant|copy that spell|flashback|overload|spree)\b/i,
    cardPattern: /\b(instant or sorcery|noncreature spell|magecraft|prowess|storm|copy (?:target|that) (?:instant|sorcery|spell))\b/i,
    typePattern: /\b(instant|sorcery)\b/i,
    scryfallClause: '(t:instant or t:sorcery or o:"instant or sorcery")',
  },
  {
    key: 'landfall',
    labelIt: 'Landfall / Terre',
    commanderPattern: /\b(landfall|whenever a land [^.\n]{0,40} enters|play an additional land|lands you control|land card from your graveyard|search your library for [^.\n]{0,50} land)\b/i,
    cardPattern: /\b(landfall|whenever a land [^.\n]{0,40} enters|play an additional land|land cards? from your graveyard)\b/i,
    scryfallClause: '(o:"landfall" or o:"whenever a land" or o:"additional land")',
  },
  {
    key: 'blink',
    labelIt: 'Blink / ETB',
    commanderPattern: /\b(exile [^.\n]{0,60} return [^.\n]{0,40} to the battlefield|enters the battlefield[^.\n]{0,40}trigger|enters[^.\n]{0,40}additional time|flicker|blink|phase out|warp|plot)\b/i,
    cardPattern: /\b(exile [^.\n]{0,60} then return (?:it|them|that card) to the battlefield|triggers an additional time|enters (?:the battlefield )?under your control, (?:draw|create|put|deal|destroy|exile|gain)|whenever another creature you control enters)\b/i,
    scryfallClause: '(o:"exile" o:"return it to the battlefield" or o:"triggers an additional time")',
  },
  {
    key: 'voltron',
    labelIt: 'Voltron / Equipaggiamenti & Aure',
    commanderPattern: /\b(equipment|equip|aura|equipped creature|enchanted creature|attached to|commander damage|double strike|exalted|living weapon|for mirrodin)\b/i,
    cardPattern: /\b(equipment|equipped creature|enchanted creature|attach [^.\n]{0,40} to target creature|aura)\b/i,
    typePattern: /\b(equipment|aura)\b/i,
    scryfallClause: '(t:equipment or t:aura or o:"equipped creature")',
  },
  {
    key: 'combat',
    labelIt: 'Combattimento / Aggro',
    commanderPattern: /\b(additional combat phase|whenever [^.\n]{0,50} attacks|goad|attacking creatures|battle cry|melee|myriad|exert|enlist|first strike|trample)\b/i,
    cardPattern: /\b(additional combat phase|whenever [^.\n]{0,50} attacks|attacking creatures|goad|myriad|double strike)\b/i,
    scryfallClause: '(o:"whenever" o:"attacks" or o:"additional combat")',
  },
  {
    key: 'discard_wheels',
    labelIt: 'Scarto / Wheel & Cycling',
    commanderPattern: /\b(whenever [^.\n]{0,40} discards?|discard a card|each player discards|madness|cycling|connive|draw your second card|whenever you draw)\b/i,
    cardPattern: /\b(whenever [^.\n]{0,40} discards?|each player discards|madness|cycling|connive|draw your second card)\b/i,
    scryfallClause: '(o:"discard" or kw:cycling or kw:madness)',
  },
  {
    key: 'big_mana',
    labelIt: 'Big Mana / Cheat-in',
    commanderPattern: /\b(mana value \d+ or greater|without paying (?:its|their) mana cost|cascade|discover|add (?:three|four|five|six|\d+) mana|double the amount of mana|power 4 or greater)\b/i,
    cardPattern: /\b(without paying (?:its|their) mana cost|cascade|discover|mana value (?:4|5|6) or greater|power 4 or greater)\b/i,
    scryfallClause: '(o:"without paying" or kw:cascade or kw:discover or o:"power 4 or greater")',
  },
  {
    key: 'stax_tax',
    labelIt: 'Controllo / Tasse & Hatebears',
    commanderPattern: /\b(opponents can't|spells your opponents cast cost|unless that player pays|(?:opponents'|permanents your opponents control|creatures your opponents control|lands your opponents control|nonbasic lands) enter(?: the battlefield)? tapped|skip their|can't cast more than)\b/i,
    cardPattern: /\b(opponents can't|spells your opponents cast cost|unless (?:that player|its controller) pays|can't cast more than)\b/i,
    scryfallClause: '(o:"opponents can\'t" or o:"cost {1} more" or o:"cost {2} more")',
  },
  {
    key: 'superfriends',
    labelIt: 'Planeswalker / Superfriends',
    commanderPattern: /\b(planeswalker|loyalty)\b/i,
    cardPattern: /\b(planeswalker|loyalty counter)\b/i,
    typePattern: /\bplaneswalker\b/i,
    scryfallClause: '(t:planeswalker or o:"planeswalker")',
  },
  {
    key: 'energy',
    labelIt: 'Energia {E}',
    commanderPattern: /(\{E\}|\benergy counter)/i,
    cardPattern: /(\{E\}|\benergy counter)/i,
    scryfallClause: 'o:"{E}"',
  },
  {
    key: 'theft_clone',
    labelIt: 'Furto / Cloni & Esilio',
    commanderPattern: /\b(cast spells? from exile|you don't own|opponent's library|copy of target creature|becomes a copy|heist|steal)\b/i,
    cardPattern: /\b(cast [^.\n]{0,50} from exile|spells? you don't own|opponent's library|copy of (?:target|any) creature)\b/i,
    scryfallClause: '(o:"from exile" or o:"opponent\'s library" or o:"copy of target")',
  },
  {
    key: 'mill',
    labelIt: 'Mill / Macina',
    commanderPattern: /\b(mill|mills|milled|cards from the top of [^.\n]{0,40} library into [^.\n]{0,30} graveyard)\b/i,
    cardPattern: /\b(each opponent mills|target player mills|mill \d+|whenever [^.\n]{0,40} milled)\b/i,
    scryfallClause: 'o:"mill"',
  },
];

const THEME_SPEC_BY_KEY = new Map<SynergyThemeKey, ThemeSpec>(
  THEME_SPECS.map((spec) => [spec.key, spec])
);

// Common MTG creature tribes (canonical English singular creature subtypes only — valid in Scryfall `t:` queries)
const KNOWN_TRIBES = [
  'Vampire', 'Elf', 'Zombie', 'Dragon', 'Goblin', 'Angel', 'Wizard', 'Sliver',
  'Merfolk', 'Cat', 'Dinosaur', 'Pirate', 'Knight', 'Soldier', 'Human', 'Spirit',
  'Eldrazi', 'Elemental', 'Rogue', 'Faerie', 'Demon', 'Phyrexian', 'Rat', 'Squirrel',
  'Bird', 'Assassin', 'Samurai', 'Ninja', 'Cleric', 'Shaman', 'Druid', 'Ally',
  'Golem', 'Thopter', 'Construct', 'Hydra', 'Wurm', 'Beast', 'Treefolk', 'Saproling',
  'Fungus', 'Insect', 'Spider', 'Bear', 'Wolf', 'Werewolf', 'Horror', 'Nightmare',
  'Skeleton', 'Shapeshifter', 'Warrior', 'Monk', 'Barbarian', 'Berserker', 'Archer',
  'Artificer', 'Scout', 'Ranger', 'Warlock', 'Bard', 'Noble', 'Citizen', 'Rebel',
  'Mercenary', 'Dwarf', 'Halfling', 'Wraith', 'Mount', 'Mouse', 'Rabbit', 'Frog', 'Otter', 'Lizard',
  'Bat', 'Raccoon', 'Fox', 'Dog', 'Horse', 'Snake', 'Turtle', 'Kraken', 'Leviathan',
  'Octopus', 'Serpent', 'Shark', 'Sphinx', 'Phoenix', 'Giant', 'Troll', 'Ogre', 'Orc',
  'Minotaur', 'Centaur', 'Satyr', 'Nymph', 'Dryad', 'Gorgon', 'Ooze', 'Myr',
  'Servo', 'Scarecrow', 'Wall', 'God', 'Demigod', 'Avatar', 'Praetor',
  'Tyranid', 'Necron', 'Astartes', 'Doctor', 'Time Lord', 'Dalek', 'Mutant', 'Hero',
  'Kithkin', 'Robot', 'Alien', 'Pilot', 'Moogle', 'Chocobo', 'Borg', 'Klingon',
  'Ferengi', 'Devil', 'Imp', 'Gnome', 'Drake', 'Griffin', 'Elephant', 'Monkey',
  'Lhurgoyf', 'Illusion', 'Plant', 'Kor', 'Kobold', 'Specter', 'Unicorn',
  'Pegasus', 'Symbiote', 'Archon', 'Djinn', 'Crab', 'Whale', 'Boar', 'Ape',
];

const TRIBE_MAP_LOWER = new Map<string, string>(KNOWN_TRIBES.map((t) => [t.toLowerCase(), t]));

// Italian theme keywords → canonical English tribes/themes for user notes/theme hints
const IT_TRIBE_ALIASES: Record<string, string> = {
  vampiri: 'Vampire',
  vampiro: 'Vampire',
  elfi: 'Elf',
  elfo: 'Elf',
  zombi: 'Zombie',
  draghi: 'Dragon',
  drago: 'Dragon',
  angeli: 'Angel',
  angelo: 'Angel',
  maghi: 'Wizard',
  mago: 'Wizard',
  tritoni: 'Merfolk',
  gatti: 'Cat',
  dinosauri: 'Dinosaur',
  pirati: 'Pirate',
  cavalieri: 'Knight',
  soldati: 'Soldier',
  umani: 'Human',
  spiriti: 'Spirit',
  elementali: 'Elemental',
  ladri: 'Rogue',
  fata: 'Faerie',
  fatine: 'Faerie',
  'tribale fate': 'Faerie',
  'mazzo fate': 'Faerie',
  'fate tribal': 'Faerie',
  orchi: 'Orc',
  orco: 'Orc',
  demoni: 'Demon',
  ratti: 'Rat',
  scoiattoli: 'Squirrel',
  uccelli: 'Bird',
  assassini: 'Assassin',
  chierici: 'Cleric',
  sciamani: 'Shaman',
  druidi: 'Druid',
  bestie: 'Beast',
  lupi: 'Wolf',
  'lupi mannari': 'Werewolf',
  'lupo mannaro': 'Werewolf',
  lupi_mannari: 'Werewolf',
  scheletri: 'Skeleton',
  guerrieri: 'Warrior',
  giganti: 'Giant',
  serpenti: 'Snake',
  ragni: 'Spider',
  insetti: 'Insect',
  idre: 'Hydra',
  topi: 'Mouse',
  conigli: 'Rabbit',
  rane: 'Frog',
  pipistrelli: 'Bat',
  nani: 'Dwarf',
  nano: 'Dwarf',
  mezzuomini: 'Halfling',
  spettri: 'Wraith',
};

const IT_THEME_ALIASES: Array<[RegExp, SynergyThemeKey]> = [
  [/\b(pedin[ae]|token|go[- ]?wide)\b/i, 'tokens'],
  [/\b(sacrifici[o]?|aristocrat|mort[ei])\b/i, 'aristocrats'],
  [/\b(cimitero|reanimator|rianim|macina|graveyard)\b/i, 'graveyard'],
  [/\b(segnalin[oi]|\+1\/\+1|proliferat)\b/i, 'counters'],
  [/\b(vit[ae]|lifegain|lifedrain|drain)\b/i, 'lifegain'],
  [/\b(artefatt[oi]|tesor[oi]|treasure)\b/i, 'artifacts'],
  [/\b(incantesim[oi]|enchantress|aur[ae]|sag[ae])\b/i, 'enchantments'],
  [/\b(istantane[oi]|stregoneri[ae]|spellslinger|storm)\b/i, 'spellslinger'],
  [/\b(landfall|terre?\s+extra)\b/i, 'landfall'],
  [/\b(blink|flicker|etb)\b/i, 'blink'],
  [/\b(voltron|equipaggiament[oi]|equipment)\b/i, 'voltron'],
  [/\b(combattiment[oi]|aggro|attacc)\b/i, 'combat'],
  [/\b(scart[oa]|wheel|cycling|discard)\b/i, 'discard_wheels'],
  [/\b(big\s*mana|cascade|discover|rampone)\b/i, 'big_mana'],
  [/\b(stax|tass[ae]|hatebear|lock)\b/i, 'stax_tax'],
  [/\b(planeswalker|superfriends)\b/i, 'superfriends'],
  [/\b(energia|energy)\b/i, 'energy'],
  [/\b(furt[oi]|ruba|clon[ei]|esilio|theft)\b/i, 'theft_clone'],
  [/\b(mill|macina)\b/i, 'mill'],
];

const CREATURE_OR_TRIBAL_RE = /\b(creature|kindred|tribal)\b/;
const NON_ALPHA_RE = /[^a-zA-Z]/g;
const CHANGELING_RE = /\bchangeling\b/i;
const CHOOSE_CREATURE_TYPE_RE = /choose a creature type/i;

function extractCreatureSubtypes(typeLine?: string): string[] {
  if (!typeLine) return [];
  if (!typeLine.includes('—') && !typeLine.includes('–') && !typeLine.includes('-')) return [];
  const out: string[] = [];
  const faces = typeLine.includes('//') ? typeLine.split('//') : [typeLine];
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    const parts = face.split(/[—–-]/);
    if (parts.length < 2) continue;
    const left = parts[0].toLowerCase();
    if (!CREATURE_OR_TRIBAL_RE.test(left)) continue;
    const rightStr = parts.length === 2 ? parts[1].trim() : parts.slice(1).join(' ').trim();
    if (!rightStr) continue;
    const rawTokens = rightStr.split(/\s+/);
    const rightTokens: string[] = [];
    for (let t = 0; t < rawTokens.length; t++) {
      const cleaned = rawTokens[t].replace(NON_ALPHA_RE, '').toLowerCase();
      if (cleaned) rightTokens.push(cleaned);
    }
    for (let i = 0; i < rightTokens.length; i++) {
      if (i + 1 < rightTokens.length) {
        const pair = `${rightTokens[i]} ${rightTokens[i + 1]}`;
        const multiCanonical = TRIBE_MAP_LOWER.get(pair);
        if (multiCanonical) {
          if (!out.includes(multiCanonical)) out.push(multiCanonical);
          i += 1;
          continue;
        }
      }
      const canonical = TRIBE_MAP_LOWER.get(rightTokens[i]);
      if (canonical && !out.includes(canonical)) {
        out.push(canonical);
      }
    }
  }
  return out;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const IRREGULAR_TRIBE_PLURALS: Record<string, string> = {
  elf: 'elves',
  wolf: 'wolves',
  werewolf: 'werewolves',
  dwarf: 'dwarves',
  mouse: 'mice',
  fox: 'foxes',
  sphinx: 'sphinxes',
  phoenix: 'phoenixes',
  octopus: 'octopuses',
  hero: 'heroes',
  fungus: 'fungi',
  'time lord': 'time lords',
  kithkin: 'kithkin',
  borg: 'borg',
  ferengi: 'ferengi',
  monkey: 'monkeys',
};

// Precompile tribe matchers ONCE at module load: single combined RegExp scan + per-tribe map (100x faster on 5k+ Vault scoring!)
// Negative lookbehind `(?<!non-)` ensures "non-Human creatures" (e.g. Mikaeus) NEVER matches tribe "Human".
const EN_TRIBE_REGEX_BY_CANONICAL = new Map<string, RegExp>();
const EN_TERM_TO_CANONICAL = new Map<string, string>();
const enAlternations: string[] = [];

for (const [lowTribe, canonical] of TRIBE_MAP_LOWER.entries()) {
  if (lowTribe.length < 3) continue;
  const plural =
    IRREGULAR_TRIBE_PLURALS[lowTribe] ||
    (lowTribe.endsWith('y') ? `${lowTribe.slice(0, -1)}ies` : `${lowTribe}s`);
  EN_TERM_TO_CANONICAL.set(lowTribe, canonical);
  EN_TERM_TO_CANONICAL.set(plural, canonical);
  enAlternations.push(escapeRegExp(lowTribe), escapeRegExp(plural));
  const regex = new RegExp(`(?<!non-)\\b(?:${escapeRegExp(lowTribe)}|${escapeRegExp(plural)})\\b`, 'i');
  EN_TRIBE_REGEX_BY_CANONICAL.set(canonical, regex);
}
// Sort longest terms first so "time lords" / "werewolves" match before shorter substrings
enAlternations.sort((a, b) => b.length - a.length);
const COMBINED_EN_TRIBE_REGEX = new RegExp(`(?<!non-)\\b(?:${enAlternations.join('|')})\\b`, 'gi');

const COMPILED_IT_TRIBE_REGEXES: Array<{ canonical: string; regex: RegExp }> = Object.entries(
  IT_TRIBE_ALIASES
).map(([alias, canonical]) => ({
  canonical,
  regex: new RegExp(`(?<!non-)\\b${escapeRegExp(alias)}\\b`, 'i'),
}));

// Unambiguous anti-tribal hate clauses in English oracle text (e.g. Mikaeus "Whenever a Human deals damage to you, destroy it.",
// Elite Inquisitor "Protection from Vampires", Slayer of the Wicked "Destroy target Vampire, Werewolf, or Zombie") are NOT positive tribal payoffs.
const ANTI_TRIBE_HATE_PATTERNS: RegExp[] = [
  /\bprotection from [^.;]+/gi,
  /\bwhenever (?:a|an) [^.;,]+ deals (?:combat )?damage to you[^.;]*/gi,
  /\bcan't be blocked by [^.;]+/gi,
  /\b(?:destroy|exile) (?:all|each|target) (?!non-)[^.;]{1,80}/gi,
];

function stripAntiTribeHateClauses(text: string): string {
  // Preserve modal tribal-protective sweepers like Crux of Fate ("Destroy all Dragon creatures. / Destroy all non-Dragon creatures.")
  const hasProtectiveNonTribeChoice = /\b(?:destroy|exile) (?:all|each) non-[a-z]+\b/i.test(text);
  let cleaned = text;
  for (let i = 0; i < ANTI_TRIBE_HATE_PATTERNS.length; i++) {
    if (hasProtectiveNonTribeChoice && i === ANTI_TRIBE_HATE_PATTERNS.length - 1) continue;
    cleaned = cleaned.replace(ANTI_TRIBE_HATE_PATTERNS[i], ' ');
  }
  return cleaned;
}

/**
 * Strips self-references to a card's own name from its oracle text so names containing a creature subtype
 * (e.g. "The Locust God", "The Scarab God", "Dragonlord Ojutai") never falsely trigger tribal detection.
 */
function stripCardSelfName(text: string, cardName?: string): string {
  if (!text || !cardName) return text;
  const full = cardName.trim();
  if (full.length < 3) return text;
  const textLower = text.toLowerCase();
  const candidates: string[] = [];
  if (textLower.includes(full.toLowerCase())) {
    candidates.push(full);
  }
  if (full.includes('//')) {
    for (const part of full.split('//')) {
      const p = part.trim();
      if (p.length >= 3 && !candidates.includes(p) && textLower.includes(p.toLowerCase())) {
        candidates.push(p);
      }
    }
  }
  const front = full.includes('//') ? full.split('//')[0].trim() : full;
  const commaIdx = front.indexOf(',');
  if (commaIdx > 0) {
    const shortTitle = front.slice(0, commaIdx).trim();
    if (
      shortTitle.length >= 3 &&
      !TRIBE_MAP_LOWER.has(shortTitle.toLowerCase()) &&
      !candidates.includes(shortTitle) &&
      textLower.includes(shortTitle.toLowerCase())
    ) {
      candidates.push(shortTitle);
    }
  }
  if (candidates.length === 0) return text;
  if (candidates.length > 1) candidates.sort((a, b) => b.length - a.length);
  let out = text;
  for (let i = 0; i < candidates.length; i++) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(candidates[i])}\\b`, 'gi'), ' ');
  }
  return out;
}

function detectTribeMentionsInText(text: string, includeItalianAliases = false): string[] {
  if (!text) return [];
  const scanText = includeItalianAliases ? text : stripAntiTribeHateClauses(text);
  const found: string[] = [];
  const foundSet = new Set<string>();
  COMBINED_EN_TRIBE_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COMBINED_EN_TRIBE_REGEX.exec(scanText)) !== null) {
    const canonical = EN_TERM_TO_CANONICAL.get(m[0].toLowerCase());
    if (canonical && !foundSet.has(canonical)) {
      foundSet.add(canonical);
      found.push(canonical);
    }
  }
  if (includeItalianAliases) {
    for (let i = 0; i < COMPILED_IT_TRIBE_REGEXES.length; i++) {
      const entry = COMPILED_IT_TRIBE_REGEXES[i];
      if (entry.regex.test(scanText) && !foundSet.has(entry.canonical)) {
        foundSet.add(entry.canonical);
        found.push(entry.canonical);
      }
    }
  }
  return found;
}

/**
 * Deterministically extracts a deck's real synergy profile (tribes, mechanical themes,
 * and Scryfall search clauses) from Commander(s), mainboard cards, and optional user hints.
 * Runs locally in <2ms with 0 AI API calls.
 */
export function extractDeckSynergyProfile(
  deck: Pick<DeckRecord, 'name' | 'description' | 'commander' | 'partnerCommander' | 'mainboard'>,
  extraHints?: string
): DeckSynergyProfile {
  const commanders: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
  ];
  const main = deck.mainboard || [];
  // Match commander theme patterns against oracle text ONLY (not typeLine/name) so Theros Gods
  // ("Legendary Enchantment Creature — God") or Artifact Creatures aren't falsely tagged Enchantress/Artifacts!
  const commanderText = commanders
    .map((c) => stripCardSelfName(c.oracleText || '', c.name))
    .join('\n');
  const hintsText = [deck.name || '', deck.description || '', extraHints || ''].join(' ').trim();

  // 1. Tribe detection: count creature subtypes in mainboard + weight commander oracle mentions
  const tribeScores = new Map<string, number>();
  const addTribeScore = (tribe: string, pts: number) => {
    tribeScores.set(tribe, (tribeScores.get(tribe) || 0) + pts);
  };

  const explicitCommanderMentions = new Set<string>();
  for (const cmd of commanders) {
    // Commander English oracle text: strip commander's own name (fixes Locust/Scarab God -> false "Tribale God")
    // and NEVER apply Italian aliases ("fate counter" != Italian "fate"/Faerie!)
    const cmdOracleNoSelf = stripCardSelfName(cmd.oracleText || '', cmd.name);
    for (const t of detectTribeMentionsInText(cmdOracleNoSelf, false)) {
      explicitCommanderMentions.add(t);
      addTribeScore(t, 12);
    }
    // Commander's own subtypes get a modest baseline (confirmed only if mainboard supports it)
    for (const t of extractCreatureSubtypes(cmd.typeLine)) {
      addTribeScore(t, 2);
    }
  }

  const explicitHintMentions = new Set<string>();
  for (const t of detectTribeMentionsInText(hintsText, true)) {
    explicitHintMentions.add(t);
    addTribeScore(t, 10);
  }

  const mainTribeCounts = new Map<string, number>();
  let totalCreatures = 0;
  // Pass 1: count all creature subtypes first so tribal payoff scoring is order-independent
  for (const c of main) {
    const qty = Math.max(1, c.qty || 1);
    const tl = (c.typeLine || '').toLowerCase();
    if (tl.includes('creature')) totalCreatures += qty;
    for (const t of extractCreatureSubtypes(c.typeLine)) {
      mainTribeCounts.set(t, (mainTribeCounts.get(t) || 0) + qty);
      addTribeScore(t, qty * 1.1);
    }
  }
  // Pass 2: score tribal payoff cards in mainboard using full subtype totals
  for (const c of main) {
    if (!c.oracleText) continue;
    for (const t of detectTribeMentionsInText(stripCardSelfName(c.oracleText, c.name), false)) {
      if ((mainTribeCounts.get(t) || 0) >= 2 || (tribeScores.get(t) || 0) >= 4) {
        addTribeScore(t, 1.5);
      }
    }
  }

  const primaryTribes = Array.from(tribeScores.entries())
    .filter(([tribe, score]) => {
      const mainCount = mainTribeCounts.get(tribe) || 0;
      const explicitMention = explicitCommanderMentions.has(tribe) || explicitHintMentions.has(tribe);
      if (explicitMention && score >= 10) return true;
      // Avoid noisy tribes like Human/Wizard unless truly concentrated
      const minThreshold = totalCreatures >= 15 ? Math.max(7, Math.round(totalCreatures * 0.28)) : 6;
      return mainCount >= minThreshold;
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([tribe]) => tribe);

  // 2. Mechanical Theme detection
  const themeScoreMap = new Map<SynergyThemeKey, number>();
  for (const spec of THEME_SPECS) {
    let score = 0;
    if (commanderText && spec.commanderPattern.test(commanderText)) {
      score += 18;
    }
    if (commanders.some((c) => spec.typePattern && spec.typePattern.test(c.typeLine || ''))) {
      score += 4;
    }
    for (const [aliasRe, aliasKey] of IT_THEME_ALIASES) {
      if (aliasKey === spec.key && hintsText && aliasRe.test(hintsText)) {
        score += 14;
      }
    }

    let typeHits = 0;
    let oracleHits = 0;
    for (const c of main) {
      if (isLandCard(c.typeLine)) continue;
      const qty = Math.max(1, c.qty || 1);
      const text = c.oracleText || '';
      if (text && spec.cardPattern.test(text)) {
        oracleHits += qty;
      }
      if (spec.typePattern && spec.typePattern.test(c.typeLine || '')) {
        typeHits += qty;
      }
    }
    score += Math.min(28, oracleHits * 2.2);
    // High density of artifacts/enchantments/instants-sorceries/planeswalkers
    if (spec.key === 'artifacts' && typeHits >= 12) score += Math.min(18, (typeHits - 8) * 1.4);
    if (spec.key === 'enchantments' && typeHits >= 10) score += Math.min(18, (typeHits - 7) * 1.5);
    if (spec.key === 'spellslinger' && typeHits >= 16) score += Math.min(18, (typeHits - 12) * 1.2);
    if (spec.key === 'voltron' && typeHits >= 6) score += Math.min(18, typeHits * 2);
    if (spec.key === 'superfriends' && typeHits >= 5) score += Math.min(20, typeHits * 3);

    if (score >= 12) {
      themeScoreMap.set(spec.key, Math.round(score));
    }
  }

  const themes: DetectedSynergyTheme[] = THEME_SPECS
    .filter((s) => themeScoreMap.has(s.key))
    .map((s) => ({
      key: s.key,
      labelIt: s.labelIt,
      score: themeScoreMap.get(s.key) || 0,
      scryfallClause: s.scryfallClause,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const keywords: string[] = [
    ...primaryTribes.map((t) => t.toLowerCase()),
    ...themes.map((t) => t.key),
  ];

  const summaryParts: string[] = [];
  if (primaryTribes.length > 0) {
    summaryParts.push(`Tribale ${primaryTribes.join(' / ')}`);
  }
  if (themes.length > 0) {
    summaryParts.push(themes.slice(0, 3).map((t) => t.labelIt).join(' · '));
  }

  return {
    primaryTribes,
    themes,
    keywords,
    summaryIt: summaryParts.join(' — ') || 'Strategia bilanciata / Goodstuff',
  };
}

/**
 * Scores how strongly a candidate card synergizes with a DeckSynergyProfile.
 * Pure, deterministic, O(themes + tribes) per card.
 */
export function scoreCardSynergyWithProfile(
  card: Pick<CardRecord, 'name' | 'typeLine' | 'oracleText'>,
  profile: DeckSynergyProfile
): CardSynergyMatch {
  if (profile.primaryTribes.length === 0 && profile.themes.length === 0) {
    return { score: 0, matchedLabels: [] };
  }

  let score = 0;
  const matchedLabels: string[] = [];
  const tl = card.typeLine || '';
  const oracle = card.oracleText || '';

  // Tribe synergy (O(primaryTribes) using precompiled regexes + lazy anti-tribe hate stripping!)
  if (profile.primaryTribes.length > 0) {
    const subtypes = extractCreatureSubtypes(tl);
    const isChangeling = Boolean(oracle && CHANGELING_RE.test(oracle));
    let cleanedOracleForTribes: string | null = null;
    for (let i = 0; i < profile.primaryTribes.length; i++) {
      const tribe = profile.primaryTribes[i];
      const weight = i === 0 ? 1 : 0.7;
      if (subtypes.includes(tribe) || isChangeling) {
        score += Math.round(14 * weight);
        matchedLabels.push(`Tribale ${tribe}`);
      } else if (oracle) {
        const tribeRegex = EN_TRIBE_REGEX_BY_CANONICAL.get(tribe);
        if (tribeRegex && tribeRegex.test(oracle)) {
          if (cleanedOracleForTribes === null) {
            cleanedOracleForTribes = stripAntiTribeHateClauses(stripCardSelfName(oracle, card.name));
          }
          if (cleanedOracleForTribes && tribeRegex.test(cleanedOracleForTribes)) {
            score += Math.round(16 * weight);
            matchedLabels.push(`Supporto ${tribe}`);
          }
        }
      }
    }
  }

  // Theme synergy
  for (let i = 0; i < profile.themes.length; i++) {
    const th = profile.themes[i];
    const spec = THEME_SPEC_BY_KEY.get(th.key);
    if (!spec) continue;
    const rankWeight = i === 0 ? 1 : i === 1 ? 0.75 : 0.5;
    const matchesOracle = Boolean(oracle && (spec.cardPattern.test(oracle) || spec.commanderPattern.test(oracle)));
    const matchesType = Boolean(spec.typePattern && spec.typePattern.test(tl));
    if (matchesOracle) {
      score += Math.round(12 * rankWeight);
      if (!matchedLabels.includes(th.labelIt)) matchedLabels.push(th.labelIt);
    } else if (matchesType && !isLandCard(tl)) {
      score += Math.round(5 * rankWeight);
      if (!matchedLabels.includes(th.labelIt)) matchedLabels.push(th.labelIt);
    }
  }

  // Subtle bonus for flexible utility lands matching tribe/theme
  if (
    profile.primaryTribes.length > 0 &&
    isLandCard(tl) &&
    (CHOOSE_CREATURE_TYPE_RE.test(oracle) || CHOOSE_CREATURE_TYPE_RE.test(tl))
  ) {
    score += 12;
    if (!matchedLabels.includes(`Tribale ${profile.primaryTribes[0]}`)) {
      matchedLabels.push(`Tribale ${profile.primaryTribes[0]}`);
    }
  }

  return {
    score,
    matchedLabels: matchedLabels.slice(0, 3),
  };
}

/**
 * Builds targeted Scryfall synergy clauses (for Level 2 Synergy Finder and Deep Mode Pre-Retrieval).
 */
export function buildSynergyScryfallClauses(
  profile: DeckSynergyProfile,
  role?: BalanceCategoryKey
): string[] {
  const clauses: string[] = [];

  if (role === 'lands') {
    if (profile.primaryTribes.length > 0) {
      clauses.push('(o:"choose a creature type" or o:"creature type")');
    }
    if (profile.themes.some((t) => t.key === 'graveyard')) {
      clauses.push('(o:"graveyard" or o:"mill" or kw:cycling)');
    }
    if (profile.themes.some((t) => t.key === 'artifacts')) {
      clauses.push('(t:artifact or o:"artifact")');
    }
    return clauses;
  }

  if (profile.primaryTribes.length > 0) {
    const t = profile.primaryTribes[0].toLowerCase();
    const typeClause = t.includes(' ') ? `t:"${t}"` : `t:${t}`;
    clauses.push(`(${typeClause} or o:"${t}")`);
  }
  for (const th of profile.themes.slice(0, 2)) {
    if (th.scryfallClause && !clauses.includes(th.scryfallClause)) {
      clauses.push(th.scryfallClause);
    }
  }
  return clauses.slice(0, 3);
}

/**
 * Helper to create a clean profile from a Wizard theme/commander before a full deck exists.
 */
export function extractWizardSynergyProfile(params: {
  commander?: DeckCard | null;
  partnerCommander?: DeckCard | null;
  theme?: string;
  notes?: string;
  winCondition?: string;
}): DeckSynergyProfile {
  return extractDeckSynergyProfile(
    {
      name: params.theme || '',
      description: [params.theme, params.winCondition, params.notes].filter(Boolean).join(' '),
      commander: params.commander || null,
      partnerCommander: params.partnerCommander || null,
      mainboard: [],
    },
    [params.theme, params.winCondition, params.notes].filter(Boolean).join(' ')
  );
}

/**
 * Returns the top N non-land cards in a deck that represent its core synergy/engine
 * (useful to pass compact Oracle texts to Gemini without bloating payload size).
 */
export function pickKeySynergyDeckCards(
  deck: DeckRecord,
  profile: DeckSynergyProfile,
  maxCards = 14
): DeckCard[] {
  const seen = new Set<string>();
  const scored: Array<{ card: DeckCard; score: number }> = [];

  for (const c of deck.mainboard) {
    if (isLandCard(c.typeLine)) continue;
    const norm = normalizeCardName(c.name);
    if (seen.has(norm)) continue;
    seen.add(norm);
    const oracleLen = (c.oracleText || '').trim().length;
    if (oracleLen < 20) continue;

    const syn = scoreCardSynergyWithProfile(c, profile);
    const rarityPts = c.rarity === 'mythic' ? 5 : c.rarity === 'rare' ? 3 : 0;
    const legendPts = /\blegendary\b/i.test(c.typeLine || '') ? 4 : 0;
    const pricePts = Math.min(8, (c.priceEur || 0) * 0.4);
    scored.push({
      card: c,
      score: syn.score * 2 + rarityPts + legendPts + pricePts,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCards)
    .map((x) => x.card);
}
