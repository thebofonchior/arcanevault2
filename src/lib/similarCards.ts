import type { CardRecord, DeckCard, DeckRecord, DeckZone, PriceSettings } from '../types/mtg';
import { FORMAT_RULES, getDeckColorIdentity, getMaxAllowedCopiesForCard } from './analytics';
import { isAlwaysTappedLand } from './deckBalance';
import { getCardColorIdentityLoose, getCardNameKeys } from './deckSuggestions';
import {
  extractDeckSynergyProfile,
  scoreCardSynergyWithProfile,
  type DeckSynergyProfile,
} from './deckSynergy';
import {
  EXTENDED_ROLE_LABELS,
  generateId,
  getCardCustomGroups,
  getPrimaryCardTypeLabel,
  inferCardStrategicRoles,
  isBasicLandName,
  isLandCard,
  isModalDfcLandHeuristic,
  normalizeCardName,
  parseColoredManaPips,
  type ExtendedStrategicRole,
} from './mtgUtils';
import {
  DEFAULT_PRICE_SETTINGS,
  scryfallToDeckCard,
  searchScryfall,
  type ScryfallCard,
} from './scryfall';

export interface EffectSignatureMatch {
  id: string;
  labelIt: string;
  weight: number;
  scryfallClause: string;
}

export interface CardEffectProfile {
  effects: EffectSignatureMatch[];
  roles: ExtendedStrategicRole[];
  keywords: string[];
  mechanicalTokens: Set<string>;
  isLand: boolean;
  isBasicLand: boolean;
  primaryType: string;
  producedColors: Array<'W' | 'U' | 'B' | 'R' | 'G'>;
  cmc: number;
  isInstantSpeed: boolean;
  summaryLabels: string[];
}

export interface SimilarCardSuggestion {
  id: string;
  name: string;
  source: 'vault' | 'scryfall';
  deckCardPayload: Omit<DeckCard, 'id'>;
  ownedQty: number;
  inDeckQty: number;
  priceEur: number;
  cmc: number;
  manaCost?: string;
  typeLine?: string;
  oracleText?: string;
  image?: string;
  imageBack?: string;
  similarityScore: number;
  matchedEffects: string[];
}

export interface SimilarCardsQueryPlan {
  primary: string;
  fallback: string;
}

interface EffectSignatureSpec {
  id: string;
  labelIt: string;
  weight: number;
  pattern: RegExp;
  typeFilter?: RegExp;
  scryfallClause: string;
}

const EFFECT_SIGNATURES: EffectSignatureSpec[] = [
  // Theft / Casting Opponent's or Graveyard Spells
  {
    id: 'cast_opponent_gy',
    labelIt: 'Lancia da cimitero avversario',
    weight: 16,
    pattern:
      /exile[^.\n]{0,80}from an opponent's graveyard[\s\S]{0,150}(?:you may cast|play it|cast that|cast the|cast it)|cast[^.\n]{0,60}from an opponent's graveyard/i,
    scryfallClause: '(o:"opponent\'s graveyard" o:"cast")',
  },
  {
    id: 'theft_exile_cast',
    labelIt: 'Furto / Esilio avversario',
    weight: 14,
    pattern:
      /(?:exile[^.\n]{0,90}(?:opponent's|that player's|defending player's|their) (?:library|graveyard|hand)[\s\S]{0,160}(?:you may (?:cast|play)|mana of any)|mana of any (?:type|color) can be spent to cast|spells? you don't own)/i,
    scryfallClause: '(o:"mana of any type" o:"cast" or o:"opponent\'s library" o:"cast")',
  },
  {
    id: 'cast_gy_spell',
    labelIt: 'Lancia magie dal cimitero',
    weight: 13,
    pattern:
      /(?:(?:cast|play)[^.\n]{0,60}(?:instant|sorcery)[^.\n]{0,60}from (?:your |a |an opponent's )?graveyard|exile[^.\n]{0,50}instant or sorcery[^.\n]{0,40}graveyard[\s\S]{0,140}cast|\bflashback\b|gains? flashback)/i,
    scryfallClause: '(o:"instant or sorcery" o:"graveyard" o:"cast" or o:"gains flashback")',
  },
  {
    id: 'control_theft',
    labelIt: 'Ruba permanente',
    weight: 14,
    pattern: /gain control of target (?:creature|artifact|permanent|nonland|enchantment)/i,
    scryfallClause: 'o:"gain control of target"',
  },

  // Doublers & Amplifiers
  {
    id: 'token_doubler',
    labelIt: 'Raddoppia pedine',
    weight: 16,
    pattern: /creates? twice that many (?:of those )?tokens|twice that many tokens/i,
    scryfallClause: '(o:"twice that many" o:"token")',
  },
  {
    id: 'counter_doubler',
    labelIt: 'Raddoppia segnalini',
    weight: 16,
    pattern: /twice that many of those counters|double the number of [^.\n]{0,40}counters/i,
    scryfallClause: '(o:"twice that many" o:"counter" or o:"double the number of" o:"counter")',
  },
  {
    id: 'trigger_doubler',
    labelIt: 'Raddoppia trigger',
    weight: 16,
    pattern: /triggers? an additional time/i,
    scryfallClause: 'o:"triggers an additional time"',
  },
  {
    id: 'damage_doubler',
    labelIt: 'Amplifica danni',
    weight: 15,
    pattern: /deals? (?:double|twice|triple) that (?:much )?damage|plus \d+ damage instead/i,
    scryfallClause: '(o:"double that damage" or o:"twice that much damage")',
  },
  {
    id: 'mana_doubler',
    labelIt: 'Raddoppia mana',
    weight: 15,
    pattern:
      /tap a [^.\n]{0,30}(?:land|permanent) for mana[^.\n]{0,60}(?:additional|twice|three times)|double the amount of mana/i,
    scryfallClause: '(o:"for mana" o:"add an additional" or o:"twice as much")',
  },

  // Spell Copy / Redirect / Counterspells
  {
    id: 'copy_redirect_spell',
    labelIt: 'Copia / Devia magia',
    weight: 14,
    pattern:
      /copy target (?:instant|sorcery|spell)|copy (?:that|it)[^.\n]{0,40}new targets|change the target(?:s)? of target/i,
    scryfallClause: '(o:"copy target instant" or o:"new targets for the copy" or o:"change the target")',
  },
  {
    id: 'counterspell',
    labelIt: 'Counterspell',
    weight: 13,
    pattern:
      /counter target (?:spell|noncreature|creature|instant|sorcery|artifact|enchantment|activated|triggered)|exile target spell/i,
    scryfallClause: 'otag:counterspell',
  },

  // Sweepers & Removal
  {
    id: 'mass_bounce',
    labelIt: 'Rimbalzo di massa',
    weight: 14,
    pattern:
      /return all (?:creatures|nonland permanents|permanents)[^.\n]{0,60}to their owners?' hands?|\boverload\b[^.\n]{0,80}return target/i,
    scryfallClause: '(o:"return all" o:"to their owners\' hands")',
  },
  {
    id: 'board_wipe_permanents',
    labelIt: 'Board Wipe permanenti',
    weight: 14,
    pattern: /(?:destroy|exile) all (?:nonland permanents|artifacts|enchantments|permanents)/i,
    scryfallClause: '(o:"destroy all nonland" or o:"exile all" or o:"destroy all artifacts")',
  },
  {
    id: 'board_wipe_creatures',
    labelIt: 'Board Wipe creature',
    weight: 13,
    pattern:
      /(?:destroy|exile) all creatures|(?:each|all) creatures? get[s]? -[x\d]+\/-[x\d]+|deals? (?:\d+|x) damage to each creature|each player sacrifices all creatures/i,
    scryfallClause: 'otag:board-wipe',
  },
  {
    id: 'exile_spot_removal',
    labelIt: 'Rimozione esilio',
    weight: 12,
    pattern:
      /exile (?:up to [a-z0-9]+ )?target (?:creature|nonland|permanent|artifact|enchantment|planeswalker)(?! you control[^.\n]*return)/i,
    scryfallClause: '(o:"exile target creature" or o:"exile target nonland permanent")',
  },
  {
    id: 'destroy_spot_removal',
    labelIt: 'Rimozione bersaglio',
    weight: 11,
    pattern: /destroy (?:up to [a-z0-9]+ )?target (?:creature|nonland|permanent|planeswalker)/i,
    scryfallClause: '(o:"destroy target creature" or o:"destroy target nonland permanent")',
  },
  {
    id: 'artifact_enchantment_removal',
    labelIt: 'Rimozione artefatti/incantesimi',
    weight: 12,
    pattern:
      /(?:destroy|exile) (?:up to [a-z0-9]+ )?target (?:artifact|enchantment)(?: or (?:artifact|enchantment))?/i,
    scryfallClause:
      '(o:"destroy target artifact" or o:"destroy target enchantment" or o:"exile target artifact")',
  },
  {
    id: 'edict_removal',
    labelIt: 'Rimozione sacrificio',
    weight: 12,
    pattern: /(?:target|each) opponent sacrifices (?:a|an|two|\d+) (?:creature|permanent|nonland)/i,
    scryfallClause: '(o:"each opponent sacrifices a creature" or o:"target opponent sacrifices")',
  },
  {
    id: 'bounce_removal',
    labelIt: 'Rimbalzo',
    weight: 11,
    pattern: /return target (?:nonland |creature|artifact|enchantment|permanent)[^.\n]{0,60}to its owner's hand/i,
    scryfallClause: '(o:"return target" o:"to its owner\'s hand")',
  },
  {
    id: 'burn_damage',
    labelIt: 'Danno diretto / Burn',
    weight: 10,
    pattern:
      /deals? (?:\d+|x) damage to (?:any target|target creature|each opponent|target player|target creature or planeswalker)/i,
    scryfallClause: '(o:"damage to any target" or o:"damage to target creature" or o:"damage to each opponent")',
  },
  {
    id: 'fight_bite',
    labelIt: 'Lotta / Danno da forza',
    weight: 12,
    pattern: /fights? target creature|deals? damage equal to its power to target creature/i,
    scryfallClause: '(o:"fights target creature" or o:"damage equal to its power to target creature")',
  },
  {
    id: 'graveyard_hate',
    labelIt: 'Odio cimitero',
    weight: 12,
    pattern:
      /exile (?:all cards from|target player's|each opponent's|up to [^.\n]{0,30} from)[^.\n]{0,40}graveyard|cards? in graveyards? can't|exiled instead of being put into a graveyard/i,
    scryfallClause: '(o:"exile" o:"graveyard" (o:"all cards" or o:"target card" or o:"opponent\'s graveyard"))',
  },

  // Ramp & Mana Acceleration
  {
    id: 'land_ramp',
    labelIt: 'Ramp terre',
    weight: 12,
    pattern:
      /search your library for[^.\n]{0,80}(?:basic |forest|plains|island|swamp|mountain|land)[^.\n]{0,80}onto the battlefield|play an additional land/i,
    scryfallClause:
      '(o:"search your library for" o:"land" o:"onto the battlefield" or o:"play an additional land")',
  },
  {
    id: 'mana_rock',
    labelIt: 'Mana Rock',
    weight: 11,
    typeFilter: /\bartifact\b/i,
    pattern: /add \{|add (?:one|two|three) mana of any/i,
    scryfallClause: '(t:artifact o:"Add {" mv<=4)',
  },
  {
    id: 'mana_dork',
    labelIt: 'Mana Dork',
    weight: 11,
    typeFilter: /\bcreature\b/i,
    pattern: /\{t\}: add \{|add (?:one|two) mana of any/i,
    scryfallClause: '(t:creature o:"{T}: Add" mv<=3)',
  },
  {
    id: 'ritual_mana',
    labelIt: 'Rituale / Fast Mana',
    weight: 13,
    typeFilter: /\b(?:instant|sorcery)\b/i,
    pattern: /add \{[wubrgc]\}\{[wubrgc]\}|add (?:three|four|five|\d+|an amount of) /i,
    scryfallClause: '((t:instant or t:sorcery) o:"Add {")',
  },
  {
    id: 'treasure_gen',
    labelIt: 'Genera Tesori',
    weight: 12,
    pattern: /create[^.\n]{0,45}treasure token/i,
    scryfallClause: '(o:"create" o:"Treasure token")',
  },
  {
    id: 'cost_reducer',
    labelIt: 'Riduzione costi',
    weight: 13,
    pattern: /spells you cast cost \{\d+\} less to cast|abilities [^.\n]{0,30} cost \{\d+\} less/i,
    scryfallClause: '(o:"spells you cast cost" o:"less to cast")',
  },

  // Card Draw / Filtering / Tutoring
  {
    id: 'impulse_draw',
    labelIt: 'Impulse Draw',
    weight: 13,
    pattern: /exile the top [^.\n]{0,45}of your library[\s\S]{0,120}(?:you may play|you may cast)/i,
    scryfallClause: '(o:"exile the top" o:"you may play")',
  },
  {
    id: 'wheel_discard',
    labelIt: 'Wheel / Ricambio mano',
    weight: 14,
    pattern: /each player discards their hand[\s\S]{0,80}draws?|discard your hand, then draw/i,
    scryfallClause: '(o:"each player discards their hand" or o:"discard your hand, then draw")',
  },
  {
    id: 'loot_rummage',
    labelIt: 'Loot / Scarta e pesca',
    weight: 11,
    pattern:
      /draw (?:a|two|three|\d+) cards?, then discard|discard (?:a|two|up to [a-z0-9]+|\d+) cards?[\s\S]{0,55}draw (?:a|two|three|that many|\d+) card|\bconnive\b/i,
    scryfallClause: '(o:"draw a card, then discard" or (o:"discard a card" o:"draw a card") or kw:connive)',
  },
  {
    id: 'opponent_tax_draw',
    labelIt: 'Pescaggio reattivo / Tassa',
    weight: 14,
    pattern: /whenever an opponent [^.\n]{0,60}draw a card|unless that player pays/i,
    scryfallClause: '(o:"whenever an opponent" o:"draw a card" or o:"unless that player pays")',
  },
  {
    id: 'repeatable_draw',
    labelIt: 'Pescaggio continuo',
    weight: 10,
    pattern: /(?:whenever|at the beginning of)[^.\n]{0,90}draw (?:a|two|\d+) card/i,
    scryfallClause: '(otag:draw (o:"whenever" or o:"at the beginning of"))',
  },
  {
    id: 'burst_draw',
    labelIt: 'Pescaggio diretto',
    weight: 9,
    pattern: /draws? (?:two|three|four|five|six|seven|x|\d+) cards|draw cards equal to/i,
    scryfallClause: '(otag:draw (o:"draw two" or o:"draw three" or o:"draw cards equal"))',
  },
  {
    id: 'cantrip_filter',
    labelIt: 'Cantrip / Filtro mazzo',
    weight: 9,
    pattern:
      /(?:scry \d+|surveil \d+|look at the top (?:three|four|five) cards)[\s\S]{0,110}(?:draw a card|into your hand)/i,
    scryfallClause: '((o:"look at the top" o:"into your hand" or (o:"scry" o:"draw a card")) mv<=3)',
  },
  {
    id: 'tutor_nonland',
    labelIt: 'Tutore',
    weight: 13,
    pattern:
      /search your library for (?:a|an|up to [a-z0-9]+) (?:card|creature|artifact|enchantment|instant|sorcery|planeswalker|legendary|equipment|aura)/i,
    scryfallClause: '(o:"search your library for a" -o:"basic land")',
  },

  // Recursion / Blink / Clones
  {
    id: 'reanimate',
    labelIt: 'Rianimazione',
    weight: 14,
    pattern:
      /return target (?:creature|permanent|artifact|enchantment) card from (?:your |a )?graveyard to the battlefield|put target creature card from a graveyard onto the battlefield/i,
    scryfallClause: '(o:"from your graveyard to the battlefield" or o:"from a graveyard to the battlefield")',
  },
  {
    id: 'regrowth_hand',
    labelIt: 'Recupero dal cimitero',
    weight: 12,
    pattern: /return (?:up to [a-z0-9]+ )?target [^.\n]{0,40}card from your graveyard to your hand/i,
    scryfallClause: 'o:"from your graveyard to your hand"',
  },
  {
    id: 'blink_flicker',
    labelIt: 'Blink / Flicker',
    weight: 14,
    pattern:
      /exile (?:up to [a-z0-9]+ )?target [^.\n]{0,50}(?:,?\s*then|\.)\s*return (?:it|them|that card|those cards) to the battlefield/i,
    scryfallClause: '(o:"exile" o:"return it to the battlefield")',
  },
  {
    id: 'clone_copy',
    labelIt: 'Clone / Copia permanente',
    weight: 14,
    pattern: /(?:enters|enter) as a copy of|create a token that's a copy of|becomes a copy of target/i,
    scryfallClause: '(o:"as a copy of" or o:"token that\'s a copy of")',
  },

  // Aristocrats / Tokens / Counters / Protection / Lifegain / Stax / Combat
  {
    id: 'death_drain',
    labelIt: 'Drain su morte',
    weight: 14,
    pattern: /whenever (?:a|another|this creature or another) creature[^.\n]{0,45}dies[^.\n]{0,90}loses? \d+ life/i,
    scryfallClause: '(o:"creature" o:"dies" o:"loses 1 life")',
  },
  {
    id: 'sac_outlet',
    labelIt: 'Sacrifice Outlet',
    weight: 12,
    pattern: /sacrifice (?:a|another) (?:creature|artifact|permanent):/i,
    scryfallClause: '(o:"Sacrifice a creature:" or o:"Sacrifice another creature:")',
  },
  {
    id: 'token_generator',
    labelIt: 'Genera pedine',
    weight: 10,
    pattern: /create (?:a|an|two|three|four|x|\d+) [^.\n]{0,50}creature token/i,
    scryfallClause: '(o:"create" o:"creature token")',
  },
  {
    id: 'anthem_pump',
    labelIt: 'Anthem / Buff',
    weight: 11,
    pattern:
      /(?:other )?creatures you control get \+\d+\/\+\d+|creatures you control have (?:haste|trample|flying|vigilance|lifelink|deathtouch|double strike)/i,
    scryfallClause: 'o:"creatures you control get +"',
  },
  {
    id: 'proliferate',
    labelIt: 'Proliferate',
    weight: 14,
    pattern: /\bproliferate\b/i,
    scryfallClause: 'o:"proliferate"',
  },
  {
    id: 'counters_plus',
    labelIt: 'Segnalini +1/+1',
    weight: 10,
    pattern: /\+1\/\+1 counter/i,
    scryfallClause: 'o:"+1/+1 counter"',
  },
  {
    id: 'protection_defensive',
    labelIt: 'Protezione / Salvezza',
    weight: 12,
    pattern:
      /(?:gains?|have) (?:hexproof|indestructible|shroud|protection from)|phases? out|prevent all (?:combat )?damage/i,
    scryfallClause: 'otag:protection',
  },
  {
    id: 'lifegain_payoff',
    labelIt: 'Lifegain / Drain',
    weight: 10,
    pattern: /whenever you gain life|each opponent loses [^.\n]{0,25} life and you gain|you gain \d+ life/i,
    scryfallClause: '(o:"whenever you gain life" or (o:"each opponent loses" o:"you gain"))',
  },
  {
    id: 'stax_hatebear',
    labelIt: 'Stax / Tasse',
    weight: 13,
    pattern:
      /opponents can't|players can't|spells your opponents cast cost|can't cast more than one|can't attack you unless/i,
    scryfallClause: '(o:"opponents can\'t" or o:"players can\'t" or o:"can\'t attack you unless")',
  },
  {
    id: 'extra_turn_combat',
    labelIt: 'Turno / Combat extra',
    weight: 15,
    pattern: /take an extra turn|additional combat phase/i,
    scryfallClause: '(o:"take an extra turn" or o:"additional combat phase")',
  },
  {
    id: 'goad_evasion',
    labelIt: 'Goad / Evasione',
    weight: 12,
    pattern: /\bgoad\b|can't be blocked/i,
    scryfallClause: '(o:"goad" or o:"can\'t be blocked")',
  },
  {
    id: 'mill_effect',
    labelIt: 'Macina / Mill',
    weight: 12,
    pattern: /\b(?:mill|mills)\b/i,
    scryfallClause: 'o:"mill"',
  },
  {
    id: 'discard_disruption',
    labelIt: 'Scarto avversario',
    weight: 12,
    pattern: /(?:target|each) opponent discards|target player reveals their hand[^.\n]{0,60}discard/i,
    scryfallClause: '(o:"opponent discards" or (o:"reveals their hand" o:"discard"))',
  },
  {
    id: 'equipment_aura_buff',
    labelIt: 'Equipaggiamento / Aura',
    weight: 9,
    typeFilter: /\b(?:equipment|aura)\b/i,
    pattern: /(?:equipped|enchanted) creature/i,
    scryfallClause: '(t:equipment or t:aura)',
  },
  {
    id: 'cast_spell_trigger',
    labelIt: 'Trigger Spellslinger',
    weight: 10,
    pattern: /whenever you cast (?:an instant or sorcery|a noncreature|an artifact|an enchantment)/i,
    scryfallClause: '(o:"whenever you cast an instant or sorcery" or o:"whenever you cast a noncreature")',
  },
  {
    id: 'attack_damage_trigger',
    labelIt: 'Trigger Attacco / Danno',
    weight: 6,
    pattern: /whenever (?:this creature|a creature|[^,\n]{1,40}) (?:attacks|deals combat damage)/i,
    scryfallClause: '(o:"whenever" o:"deals combat damage" or o:"whenever" o:"attacks")',
  },
  {
    id: 'etb_creature_value',
    labelIt: 'Effetto ETB',
    weight: 5,
    typeFilter: /\bcreature\b/i,
    pattern: /when (?:this creature|[^,\n]{1,40}) enters(?: the battlefield)?,/i,
    scryfallClause: '(t:creature o:"when" o:"enters")',
  },
];

const KNOWN_KEYWORDS = [
  'flash',
  'flying',
  'haste',
  'deathtouch',
  'lifelink',
  'vigilance',
  'trample',
  'first strike',
  'double strike',
  'menace',
  'reach',
  'ward',
  'hexproof',
  'indestructible',
  'shroud',
  'cascade',
  'discover',
  'storm',
  'flashback',
  'cycling',
  'convoke',
  'affinity',
  'prowess',
  'ninjutsu',
  'evoke',
  'kicker',
  'madness',
  'escape',
  'delve',
  'unearth',
  'equip',
  'myriad',
  'goad',
  'proliferate',
  'overload',
  'buyback',
  'rebound',
  'improvise',
  'landfall',
  'constellation',
  'magecraft',
  'changeling',
];

const KEYWORD_REGEXES = KNOWN_KEYWORDS.map((kw) => ({
  kw,
  re: new RegExp(`\\b${kw.replace(/\s+/g, '\\s+')}\\b`, 'i'),
}));

const ORACLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'into', 'onto',
  'and', 'or', 'if', 'as', 'is', 'are', 'be', 'it', 'its', 'this', 'that', 'these', 'those',
  'you', 'your', 'they', 'their', 'them', 'may', 'can', 'has', 'have', 'had', 'do', 'does',
  'one', 'two', 'three', 'four', 'five', 'card', 'cards', 'turn', 'until', 'end', 'then',
  'when', 'whenever', 'while', 'where', 'than', 'other', 'only', 'any', 'all', 'each', 'up',
  'would', 'could', 'instead', 'otherwise', 'choose', 'put', 'get', 'gets', 'number', 'amount',
]);

const HIGH_SIGNAL_PHRASES: Array<{ token: string; re: RegExp; scryfall?: string }> = [
  { token: 'no_max_hand', re: /no maximum hand size/i, scryfall: 'o:"no maximum hand size"' },
  { token: 'cant_gain_life', re: /can't gain life/i, scryfall: 'o:"can\'t gain life"' },
  { token: 'cant_be_countered', re: /can't be countered/i, scryfall: 'o:"can\'t be countered"' },
  { token: 'without_paying', re: /without paying (?:its|their) mana cost/i, scryfall: 'o:"without paying"' },
  { token: 'untap_target', re: /untap (?:up to [a-z0-9]+ )?target/i, scryfall: 'o:"untap target"' },
  { token: 'untap_all', re: /untap all (?:creatures|lands|permanents|artifacts)/i, scryfall: 'o:"untap all"' },
  { token: 'top_library_cast', re: /play lands and cast spells from the top of your library|cast [^.\n]{0,30} from the top of your library/i, scryfall: 'o:"from the top of your library"' },
  { token: 'mana_any_type', re: /mana of any type can be spent/i, scryfall: 'o:"mana of any type"' },
  { token: 'opponent_gy', re: /opponent's graveyard/i, scryfall: 'o:"opponent\'s graveyard"' },
  { token: 'opponent_lib', re: /opponent's library/i, scryfall: 'o:"opponent\'s library"' },
  { token: 'life_total', re: /life total/i },
  { token: 'combat_damage', re: /combat damage/i },
  { token: 'enters_tapped', re: /enters?(?: the battlefield)? tapped/i },
  { token: 'creature_dies', re: /creature[^.\n]{0,30}dies/i },
  { token: 'cast_from_exile', re: /from exile/i, scryfall: 'o:"from exile"' },
  { token: 'noncreature_spell', re: /noncreature spell/i, scryfall: 'o:"noncreature spell"' },
  { token: 'instant_or_sorcery', re: /instant or sorcery/i, scryfall: 'o:"instant or sorcery"' },
  { token: 'artifact_or_enchantment', re: /artifact or enchantment/i },
  { token: 'monarch_initiative', re: /become the monarch|take the initiative/i, scryfall: '(o:"become the monarch" or o:"take the initiative")' },
  { token: 'poison_toxic', re: /poison counter|\binfect\b|\btoxic\b/i, scryfall: '(o:"poison counter" or kw:toxic or kw:infect)' },
  { token: 'planeswalker_loyalty', re: /loyalty counter|planeswalker/i },
  { token: 'cascade_discover', re: /\bcascade\b|\bdiscover\b/i, scryfall: '(kw:cascade or kw:discover)' },
  { token: 'extra_upkeep', re: /additional upkeep|beginning of your upkeep/i },
  { token: 'etb_hate', re: /entering(?: the battlefield)? don't cause abilities to trigger/i, scryfall: 'o:"don\'t cause abilities to trigger"' },
];

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanOracleForEffectScan(oracleText?: string, cardName?: string): string {
  if (!oracleText) return '';
  let text = oracleText.replace(/\([^)]*\)/g, ' ');
  if (cardName && cardName.trim().length >= 3) {
    const names = [cardName.trim()];
    if (cardName.includes('//')) {
      for (const part of cardName.split('//')) {
        if (part.trim().length >= 3) names.push(part.trim());
      }
    }
    const front = cardName.split('//')[0].trim();
    const commaIdx = front.indexOf(',');
    if (commaIdx >= 3) names.push(front.slice(0, commaIdx).trim());
    for (const n of names) {
      text = text.replace(new RegExp(`\\b${escapeRegexLiteral(n)}\\b`, 'gi'), 'this permanent');
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

function extractProducedColorsFromCard(card: {
  producedMana?: string[];
  colorIdentity?: string[];
  oracleText?: string;
  typeLine?: string;
}): Array<'W' | 'U' | 'B' | 'R' | 'G'> {
  const cols = new Set<'W' | 'U' | 'B' | 'R' | 'G'>();
  for (const c of card.producedMana || []) {
    if (c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G') cols.add(c);
  }
  const text = (card.oracleText || '').toLowerCase();
  const tl = (card.typeLine || '').toLowerCase();
  if (/add [^.]{0,30}mana of any color|any color in your commander/.test(text)) {
    return ['W', 'U', 'B', 'R', 'G'];
  }
  if (/add[^.\n]*\{w\}/.test(text) || /\bplains\b/.test(tl)) cols.add('W');
  if (/add[^.\n]*\{u\}/.test(text) || /\bisland\b/.test(tl)) cols.add('U');
  if (/add[^.\n]*\{b\}/.test(text) || /\bswamp\b/.test(tl)) cols.add('B');
  if (/add[^.\n]*\{r\}/.test(text) || /\bmountain\b/.test(tl)) cols.add('R');
  if (/add[^.\n]*\{g\}/.test(text) || /\bforest\b/.test(tl)) cols.add('G');
  if (cols.size === 0 && isLandCard(card.typeLine)) {
    for (const c of card.colorIdentity || []) {
      if (c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G') cols.add(c);
    }
  }
  return (['W', 'U', 'B', 'R', 'G'] as const).filter((c) => cols.has(c));
}

function extractMechanicalTokens(cleanOracle: string): Set<string> {
  const tokens = new Set<string>();
  if (!cleanOracle) return tokens;

  for (const ph of HIGH_SIGNAL_PHRASES) {
    if (ph.re.test(cleanOracle)) {
      tokens.add(`ph:${ph.token}`);
    }
  }

  const words = cleanOracle
    .toLowerCase()
    .replace(/\{[^}]+\}/g, ' ')
    .replace(/[^a-z0-9+/ -]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !ORACLE_STOPWORDS.has(w) && !/^\d+$/.test(w));

  for (let i = 0; i < words.length; i++) {
    tokens.add(words[i]);
    if (i + 1 < words.length) {
      tokens.add(`${words[i]}_${words[i + 1]}`);
    }
  }
  return tokens;
}

/**
 * Extracts a deterministic mechanical effect profile from any MTG card.
 */
export function extractCardEffectProfile(card: {
  name?: string;
  typeLine?: string;
  oracleText?: string;
  manaCost?: string;
  cmc?: number;
  colors?: string[];
  colorIdentity?: string[];
  producedMana?: string[];
  layout?: string;
}): CardEffectProfile {
  const cleanOracle = cleanOracleForEffectScan(card.oracleText, card.name);
  const typeLine = card.typeLine || '';
  const primaryType = getPrimaryCardTypeLabel(typeLine);
  const isLand = isLandCard(typeLine);
  const isBasicLand = isBasicLandName(card.name);
  const cmc = Number.isFinite(Number(card.cmc)) ? Number(card.cmc) : 0;
  const roles = inferCardStrategicRoles(card);
  const producedColors = extractProducedColorsFromCard(card);

  const effects: EffectSignatureMatch[] = [];
  for (const sig of EFFECT_SIGNATURES) {
    if (sig.typeFilter && !sig.typeFilter.test(typeLine)) continue;
    if (sig.pattern.test(cleanOracle)) {
      effects.push({
        id: sig.id,
        labelIt: sig.labelIt,
        weight: sig.weight,
        scryfallClause: sig.scryfallClause,
      });
    }
  }
  effects.sort((a, b) => b.weight - a.weight);

  const keywords: string[] = [];
  for (const { kw, re } of KEYWORD_REGEXES) {
    if (re.test(cleanOracle)) keywords.push(kw);
  }

  const isInstantSpeed = /\binstant\b/i.test(typeLine) || keywords.includes('flash');
  const mechanicalTokens = extractMechanicalTokens(cleanOracle);

  const summaryLabels: string[] = [];
  if (isLand) {
    if (effects.length > 0) {
      summaryLabels.push(effects[0].labelIt);
    }
    if (producedColors.length >= 2) {
      summaryLabels.push(`Terra ${producedColors.join('/')}`);
    } else if (producedColors.length === 1) {
      summaryLabels.push(`Terra ${producedColors[0]}`);
    } else {
      summaryLabels.push('Terra utilità');
    }
  } else {
    for (const ef of effects.slice(0, 2)) {
      summaryLabels.push(ef.labelIt);
    }
    if (summaryLabels.length === 0) {
      for (const r of roles.slice(0, 2)) {
        const lbl = EXTENDED_ROLE_LABELS[r]?.label;
        if (lbl && !summaryLabels.includes(lbl)) summaryLabels.push(lbl);
      }
    }
  }

  return {
    effects,
    roles,
    keywords,
    mechanicalTokens,
    isLand,
    isBasicLand,
    primaryType,
    producedColors,
    cmc,
    isInstantSpeed,
    summaryLabels: summaryLabels.slice(0, 3),
  };
}

function getFormatRule(format: DeckRecord['format'] | string) {
  return Object.hasOwn(FORMAT_RULES, format)
    ? FORMAT_RULES[format as DeckRecord['format']]
    : FORMAT_RULES.Casual;
}

function buildDeckCountsMap(deck: DeckRecord): Map<string, number> {
  const map = new Map<string, number>();
  const all = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...deck.mainboard,
    ...(deck.sideboard || []),
  ];
  for (const c of all) {
    const qty = Math.max(1, Math.round(Number(c.qty) || 1));
    for (const k of getCardNameKeys(c.name)) {
      map.set(k, (map.get(k) || 0) + qty);
    }
  }
  return map;
}

function getCardCastableColors(card: { colors?: string[]; manaCost?: string; layout?: string }): string[] {
  const set = new Set<string>();
  const frontCost =
    card.manaCost && card.manaCost.includes('//') && card.layout !== 'split' && card.layout !== 'room'
      ? card.manaCost.split('//')[0]
      : card.manaCost;
  const pips = parseColoredManaPips(frontCost, { ignorePhyrexian: true });
  const hasFrontManaCost = Boolean(frontCost && /\{[^}]+\}/.test(frontCost));
  const isTransformOrMdfc = card.layout === 'transform' || card.layout === 'modal_dfc';
  if (!(isTransformOrMdfc && hasFrontManaCost)) {
    for (const c of card.colors || []) {
      if (['W', 'U', 'B', 'R', 'G'].includes(c)) set.add(c);
    }
  }
  for (const k of ['W', 'U', 'B', 'R', 'G'] as const) {
    if (pips[k] > 0) set.add(k);
  }
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => set.has(c));
}

function resolveAllowedDeckColors(
  deck: DeckRecord,
  sourceCard: Pick<DeckCard, 'colorIdentity' | 'colors' | 'manaCost' | 'oracleText' | 'typeLine'>
): { colors: string[]; enforceColorIdentity: boolean } {
  const rule = getFormatRule(deck.format);
  const deckColors = getDeckColorIdentity(deck);
  const enforceColorIdentity = Boolean(
    rule.requiresCommander && (deck.commander || deck.partnerCommander || deck.colorIdentity?.length)
  );
  if (deckColors.length > 0) {
    return { colors: deckColors, enforceColorIdentity };
  }
  if (enforceColorIdentity) {
    // Explicitly colorless Commander deck
    return { colors: [], enforceColorIdentity: true };
  }
  const sourceCols = getCardColorIdentityLoose(sourceCard);
  return { colors: sourceCols, enforceColorIdentity: false };
}

function isCandidateLegalForDeck(
  card: {
    name: string;
    colorIdentity?: string[];
    colors?: string[];
    manaCost?: string;
    typeLine?: string;
    oracleText?: string;
    layout?: string;
    legalities?: Record<string, string>;
  },
  deck: DeckRecord,
  allowedColors: Set<string>,
  enforceColorIdentity: boolean
): boolean {
  const rule = getFormatRule(deck.format);
  if (rule.scryfallKey && card.legalities) {
    const st = card.legalities[rule.scryfallKey];
    if (st === 'banned' || st === 'not_legal') return false;
    if (deck.format === 'Pauper Commander' && st === 'restricted') return false;
  }
  if (enforceColorIdentity) {
    const ci = getCardColorIdentityLoose(card);
    for (const col of ci) {
      if (!allowedColors.has(col)) return false;
    }
  } else if (allowedColors.size > 0) {
    const isLand = isLandCard(card.typeLine) || isModalDfcLandHeuristic(card);
    const cols = isLand ? getCardColorIdentityLoose(card) : getCardCastableColors(card);
    for (const col of cols) {
      if (!allowedColors.has(col)) return false;
    }
  }
  return true;
}

/**
 * Scores mechanical effect similarity (0..100) between a source card profile and a candidate card.
 */
export function scoreCardEffectSimilarity(
  sourceProfile: CardEffectProfile,
  candidate: {
    name: string;
    typeLine?: string;
    oracleText?: string;
    manaCost?: string;
    cmc?: number;
    colors?: string[];
    colorIdentity?: string[];
    producedMana?: string[];
    layout?: string;
    edhrecRank?: number;
  },
  options?: {
    synergyProfile?: DeckSynergyProfile | null;
    ownedQty?: number;
  }
): { score: number; matchedEffects: string[] } {
  const candProfile = extractCardEffectProfile(candidate);

  // Enforce land / non-land separation (allow MDFC lands on either side when relevant)
  const candIsMdfcLand = !candProfile.isLand && isModalDfcLandHeuristic(candidate);
  if (sourceProfile.isLand && !candProfile.isLand && !candIsMdfcLand) {
    // Allow non-land matches ONLY when a utility land has a strong non-mana effect
    if (sourceProfile.effects.length === 0) {
      return { score: 0, matchedEffects: [] };
    }
  }
  if (!sourceProfile.isLand && candProfile.isLand) {
    return { score: 0, matchedEffects: [] };
  }

  let raw = 0;
  const matchedEffects: string[] = [];

  // 1. Direct shared mechanical effect signatures (strongest signal: up to 55 pts)
  const candEffectIds = new Set(candProfile.effects.map((e) => e.id));
  let matchedWeight = 0;
  let sourceTotalWeight = 0;
  for (const ef of sourceProfile.effects) {
    sourceTotalWeight += ef.weight;
    if (candEffectIds.has(ef.id)) {
      matchedWeight += ef.weight;
      if (!matchedEffects.includes(ef.labelIt)) {
        matchedEffects.push(ef.labelIt);
      }
    }
  }
  if (matchedWeight > 0 && sourceTotalWeight > 0) {
    const coverage = matchedWeight / sourceTotalWeight;
    const specificityBoost = Math.min(20, matchedWeight * 0.9);
    raw += coverage * 35 + specificityBoost;
  }

  // 2. Land mana-production similarity
  if (sourceProfile.isLand && (candProfile.isLand || candIsMdfcLand)) {
    const srcCols = sourceProfile.producedColors;
    const candCols = candProfile.producedColors;
    if (srcCols.length > 0 && candCols.length > 0) {
      const overlap = srcCols.filter((c) => candCols.includes(c)).length;
      if (overlap > 0) {
        const union = new Set([...srcCols, ...candCols]).size;
        raw += (overlap / Math.max(1, srcCols.length)) * 26 + (overlap / union) * 10;
        if (candCols.length >= 5) {
          matchedEffects.push('Mana qualsiasi colore');
        } else if (overlap >= 2) {
          matchedEffects.push(`Produce ${srcCols.filter((c) => candCols.includes(c)).join('/')}`);
        } else if (matchedEffects.length === 0) {
          matchedEffects.push(`Terra ${srcCols.filter((c) => candCols.includes(c)).join('/')}`);
        }
      }
    }
    if (!isAlwaysTappedLand(candidate)) {
      raw += 6;
    }
    if (candProfile.isBasicLand) {
      raw -= 18;
    }
  }

  // 3. Oracle text mechanical token & high-signal phrase overlap (up to 24 pts)
  if (sourceProfile.mechanicalTokens.size > 0 && candProfile.mechanicalTokens.size > 0) {
    let sharedPhrases = 0;
    let sharedWords = 0;
    for (const tok of sourceProfile.mechanicalTokens) {
      if (candProfile.mechanicalTokens.has(tok)) {
        if (tok.startsWith('ph:')) sharedPhrases += 1;
        else if (tok.includes('_')) sharedWords += 1.6;
        else sharedWords += 0.7;
      }
    }
    const denom = Math.sqrt(sourceProfile.mechanicalTokens.size * candProfile.mechanicalTokens.size);
    const tokenSim = denom > 0 ? sharedWords / denom : 0;
    raw += Math.min(12, sharedPhrases * 6) + Math.min(14, tokenSim * 28);
  }

  // 4. Shared strategic roles (up to 10 pts)
  const candRoleSet = new Set(candProfile.roles);
  let sharedRoles = 0;
  for (const r of sourceProfile.roles) {
    if (r === 'threat' && sourceProfile.effects.length > 0) continue;
    if (candRoleSet.has(r)) {
      sharedRoles += 1;
      if (matchedEffects.length < 2) {
        const lbl = EXTENDED_ROLE_LABELS[r]?.label;
        if (lbl && !matchedEffects.includes(lbl)) matchedEffects.push(lbl);
      }
    }
  }
  raw += Math.min(10, sharedRoles * 5);

  // 5. Card type, speed & CMC proximity (up to 15 pts)
  if (sourceProfile.primaryType === candProfile.primaryType) {
    raw += 6;
  }
  if (sourceProfile.isInstantSpeed && candProfile.isInstantSpeed) {
    raw += 3;
  }
  if (!sourceProfile.isLand) {
    const cmcDiff = Math.abs(candProfile.cmc - sourceProfile.cmc);
    raw += Math.max(0, 6 - cmcDiff * 1.5);
  }

  // 6. Shared MTG keywords (up to 5 pts)
  if (sourceProfile.keywords.length > 0 && candProfile.keywords.length > 0) {
    const candKwSet = new Set(candProfile.keywords);
    const sharedKw = sourceProfile.keywords.filter((k) => candKwSet.has(k));
    raw += Math.min(5, sharedKw.length * 2.5);
    if (matchedEffects.length === 0 && sharedKw.length > 0) {
      matchedEffects.push(sharedKw[0].charAt(0).toUpperCase() + sharedKw[0].slice(1));
    }
  }

  // Require at least some real effect/role/token overlap before applying tie-breakers
  if (raw < 10) {
    return { score: 0, matchedEffects: [] };
  }

  // 7. Gentle tie-breakers: Deck synergy, Vault ownership & EDHREC playability
  if (options?.synergyProfile) {
    const syn = scoreCardSynergyWithProfile(candidate, options.synergyProfile);
    raw += Math.min(4, syn.score * 0.2);
  }
  if ((options?.ownedQty || 0) > 0) {
    raw += 2;
  }
  if (typeof candidate.edhrecRank === 'number' && candidate.edhrecRank > 0) {
    if (candidate.edhrecRank <= 500) raw += 3;
    else if (candidate.edhrecRank <= 2500) raw += 2;
    else if (candidate.edhrecRank <= 8000) raw += 1;
  }

  if (matchedEffects.length === 0) {
    matchedEffects.push(
      candProfile.effects[0]?.labelIt ||
        EXTENDED_ROLE_LABELS[candProfile.roles[0]]?.label ||
        'Effetto affine'
    );
  }

  return {
    score: Math.min(100, Math.round(raw)),
    matchedEffects: matchedEffects.slice(0, 2),
  };
}

const ROLE_SCRYFALL_FALLBACK: Record<ExtendedStrategicRole, string> = {
  land: 't:land -t:basic',
  ramp: 'otag:ramp -t:land',
  draw: 'otag:draw -t:land',
  removal: 'otag:removal -t:land',
  wipe: 'otag:board-wipe -t:land',
  counter: 'otag:counterspell -t:land',
  protection: 'otag:protection -t:land',
  tutor: '(o:"search your library for a" -o:"basic land")',
  recursion: '(o:"from your graveyard to the battlefield" or o:"from your graveyard to your hand")',
  threat: '-t:land',
};

const TYPE_SCRYFALL_TOKEN: Record<string, string> = {
  Creature: 't:creature',
  Istantanei: 't:instant',
  Stregonerie: 't:sorcery',
  Artefatti: 't:artifact',
  Incantesimi: 't:enchantment',
  Planeswalker: 't:planeswalker',
  Terre: 't:land',
  Battaglie: 't:battle',
};

/**
 * Builds a 2-stage Scryfall query plan tailored to a card's mechanical effects,
 * strictly respecting deck format legality and color identity.
 */
export function buildSimilarCardsScryfallQuery(
  sourceCard: Pick<
    DeckCard,
    'name' | 'typeLine' | 'oracleText' | 'manaCost' | 'cmc' | 'colors' | 'colorIdentity' | 'producedMana' | 'layout'
  >,
  deck: DeckRecord,
  profileInput?: CardEffectProfile
): SimilarCardsQueryPlan {
  const profile = profileInput || extractCardEffectProfile(sourceCard);
  const rule = getFormatRule(deck.format);
  const { colors, enforceColorIdentity } = resolveAllowedDeckColors(deck, sourceCard);

  const baseParts: string[] = ['game:paper'];
  if (rule.scryfallKey) {
    baseParts.push(`f:${rule.scryfallKey}`);
  }
  if (colors.length > 0) {
    const colorOp = rule.requiresCommander || profile.isLand ? 'id<=' : 'c<=';
    baseParts.push(`${colorOp}${colors.join('').toLowerCase()}`);
  } else if (enforceColorIdentity) {
    baseParts.push('id=c');
  }
  const base = baseParts.join(' ');

  // Special case: Lands
  if (profile.isLand) {
    if (profile.effects.length > 0 && !profile.isBasicLand) {
      const efClause = profile.effects[0].scryfallClause;
      return {
        primary: `${base} t:land -t:basic ${efClause}`,
        fallback:
          profile.producedColors.length >= 2
            ? `${base} t:land -t:basic produces:${profile.producedColors.slice(0, 2).join('').toLowerCase()}`
            : `${base} t:land -t:basic`,
      };
    }
    if (profile.producedColors.length >= 2 && profile.producedColors.length <= 3) {
      const prod = profile.producedColors.join('').toLowerCase();
      return {
        primary: `${base} t:land -t:basic produces:${prod}`,
        fallback: `${base} t:land -t:basic produces>=2`,
      };
    }
    if (profile.producedColors.length === 1) {
      const col = profile.producedColors[0].toLowerCase();
      return {
        primary: `${base} t:land -t:basic produces:${col}`,
        fallback: `${base} t:land -t:basic`,
      };
    }
    return {
      primary: `${base} t:land -t:basic`,
      fallback: `${base} t:land`,
    };
  }

  // Non-land cards: prioritize top 2-3 specific mechanical effect clauses
  const nonLandBase = `${base} -t:land`;
  const primaryClauses: string[] = [];
  for (const ef of profile.effects.slice(0, 3)) {
    if (ef.scryfallClause && !primaryClauses.includes(ef.scryfallClause)) {
      // Skip generic ETB/attack fallback if we already have high-specificity effect clauses
      if (ef.weight <= 6 && primaryClauses.length > 0) continue;
      primaryClauses.push(ef.scryfallClause);
    }
  }

  // Add distinctive high-signal phrase clauses for unique/niche cards
  if (primaryClauses.length < 2) {
    const clean = cleanOracleForEffectScan(sourceCard.oracleText, sourceCard.name);
    for (const ph of HIGH_SIGNAL_PHRASES) {
      if (ph.scryfall && ph.re.test(clean) && !primaryClauses.includes(ph.scryfall)) {
        primaryClauses.push(ph.scryfall);
        if (primaryClauses.length >= 2) break;
      }
    }
  }

  const typeTok = TYPE_SCRYFALL_TOKEN[profile.primaryType];
  const cmcMax = Math.max(2, Math.min(9, Math.round(profile.cmc) + 2));

  let primary: string;
  if (primaryClauses.length === 1) {
    primary = `${nonLandBase} ${primaryClauses[0]}`;
  } else if (primaryClauses.length >= 2) {
    primary = `${nonLandBase} (${primaryClauses.slice(0, 3).join(' or ')})`;
  } else if (profile.keywords.length > 0) {
    const kwClause = profile.keywords
      .slice(0, 2)
      .map((k) => (k.includes(' ') ? `o:"${k}"` : `kw:${k}`))
      .join(' ');
    primary = `${nonLandBase}${typeTok ? ` ${typeTok}` : ''} ${kwClause} mv<=${cmcMax}`;
  } else {
    const roleClause = ROLE_SCRYFALL_FALLBACK[profile.roles[0] || 'threat'];
    primary = `${nonLandBase}${typeTok ? ` ${typeTok}` : ''} ${roleClause} mv<=${cmcMax}`.replace(/\s+/g, ' ').trim();
  }

  // Broader stage-2 fallback based on strategic role + card type + CMC window
  const primaryRole = profile.roles.find((r) => r !== 'land' && r !== 'threat');
  const fallback = primaryRole
    ? `${nonLandBase} ${ROLE_SCRYFALL_FALLBACK[primaryRole]}`
    : `${nonLandBase}${typeTok ? ` ${typeTok}` : ''} mv<=${cmcMax}`;

  return { primary, fallback };
}

/**
 * Instant (0ms, offline-safe) search inside the user's Vault collection for cards
 * with similar mechanical effects that are legal in `deck`.
 */
export function findVaultSimilarCards(
  sourceCard: DeckCard,
  deck: DeckRecord,
  collection: CardRecord[],
  options?: {
    limit?: number;
    synergyProfile?: DeckSynergyProfile | null;
    sourceProfile?: CardEffectProfile;
  }
): SimilarCardSuggestion[] {
  const limit = options?.limit ?? 12;
  const sourceProfile = options?.sourceProfile || extractCardEffectProfile(sourceCard);
  const synergyProfile = options?.synergyProfile ?? extractDeckSynergyProfile(deck);
  const sourceKeys = new Set(getCardNameKeys(sourceCard.name));
  const deckCounts = buildDeckCountsMap(deck);
  const { colors, enforceColorIdentity } = resolveAllowedDeckColors(deck, sourceCard);
  const allowedColors = new Set(colors);

  // Deduplicate collection by normalized name while accumulating total owned qty
  const uniqueVault = new Map<string, { card: CardRecord; ownedQty: number }>();
  for (const c of collection) {
    const norm = normalizeCardName(c.name);
    if (!norm) continue;
    const prev = uniqueVault.get(norm);
    if (!prev) {
      uniqueVault.set(norm, { card: c, ownedQty: Math.max(1, c.qty || 1) });
    } else {
      prev.ownedQty += Math.max(1, c.qty || 1);
      if (!prev.card.oracleText && c.oracleText) prev.card = { ...prev.card, oracleText: c.oracleText };
    }
  }

  const results: SimilarCardSuggestion[] = [];
  for (const { card, ownedQty } of uniqueVault.values()) {
    const keys = getCardNameKeys(card.name);
    if (keys.some((k) => sourceKeys.has(k))) continue;
    if (isBasicLandName(card.name)) continue;

    const inDeckQty = Math.max(0, ...keys.map((k) => deckCounts.get(k) || 0));
    const maxAllowed = getMaxAllowedCopiesForCard(card, deck.format);
    if (Number.isFinite(maxAllowed) && inDeckQty >= maxAllowed) continue;

    if (!isCandidateLegalForDeck(card, deck, allowedColors, enforceColorIdentity)) continue;

    const extCard = card as CardRecord & Partial<Pick<DeckCard, 'producedMana' | 'reserved' | 'edhrecRank'>>;
    const { score, matchedEffects } = scoreCardEffectSimilarity(sourceProfile, extCard, {
      synergyProfile,
      ownedQty,
    });
    if (score < 16) continue;

    const deckCardPayload: Omit<DeckCard, 'id'> = {
      scryfallId: card.scryfallId,
      name: card.name,
      printedName: card.printedName,
      setCode: card.setCode,
      setName: card.setName,
      collectorNumber: card.collectorNumber,
      rarity: card.rarity,
      typeLine: card.typeLine,
      manaCost: card.manaCost,
      cmc: card.cmc,
      colors: card.colors,
      colorIdentity: card.colorIdentity,
      oracleText: card.oracleText,
      power: card.power,
      toughness: card.toughness,
      layout: card.layout,
      producedMana: extCard.producedMana,
      reserved: extCard.reserved,
      edhrecRank: extCard.edhrecRank,
      image: card.image,
      imageBack: card.imageBack,
      priceEur: card.priceEur,
      qty: 1,
      foil: card.foil,
      legalities: card.legalities,
      cardmarketUrl: card.cardmarketUrl,
      edhrecUrl: card.edhrecUrl,
    };

    results.push({
      id: `vault_${card.id}`,
      name: card.name,
      source: 'vault',
      deckCardPayload,
      ownedQty,
      inDeckQty,
      priceEur: card.priceEur || 0,
      cmc: card.cmc || 0,
      manaCost: card.manaCost,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      image: card.image,
      imageBack: card.imageBack,
      similarityScore: score,
      matchedEffects,
    });
  }

  return results
    .sort((a, b) => b.similarityScore - a.similarityScore || a.cmc - b.cmc || a.name.localeCompare(b.name))
    .slice(0, limit);
}

// ============================================================
// Cached Live Scryfall Similar Cards Fetcher
// ============================================================

interface CachedSimilarEntry {
  ts: number;
  cards: ScryfallCard[];
}

const similarScryfallCache = new Map<string, CachedSimilarEntry>();
const MAX_SIMILAR_CACHE = 100;
const SIMILAR_CACHE_TTL_MS = 15 * 60 * 1000;

export function clearSimilarCardsCache(): void {
  similarScryfallCache.clear();
}

export function hasSimilarCardsCache(
  sourceCard: DeckCard,
  deck: DeckRecord,
  sourceProfile?: CardEffectProfile
): boolean {
  const { primary, fallback } = buildSimilarCardsScryfallQuery(sourceCard, deck, sourceProfile);
  const cached = similarScryfallCache.get(`${primary}||${fallback}`);
  return Boolean(cached && Date.now() - cached.ts < SIMILAR_CACHE_TTL_MS);
}

export async function fetchSimilarCardsForDeckCard(
  sourceCard: DeckCard,
  deck: DeckRecord,
  collection: CardRecord[],
  options?: {
    priceSettings?: PriceSettings;
    limit?: number;
    signal?: AbortSignal;
    synergyProfile?: DeckSynergyProfile | null;
    sourceProfile?: CardEffectProfile;
  }
): Promise<SimilarCardSuggestion[]> {
  const limit = options?.limit ?? 12;
  const priceSettings = options?.priceSettings || DEFAULT_PRICE_SETTINGS;
  const sourceProfile = options?.sourceProfile || extractCardEffectProfile(sourceCard);
  const synergyProfile = options?.synergyProfile ?? extractDeckSynergyProfile(deck);
  const { primary, fallback } = buildSimilarCardsScryfallQuery(sourceCard, deck, sourceProfile);

  const now = Date.now();
  const cacheKey = `${primary}||${fallback}`;
  let rawScryfallCards: ScryfallCard[] = [];
  const cached = similarScryfallCache.get(cacheKey);

  if (cached && now - cached.ts < SIMILAR_CACHE_TTL_MS) {
    rawScryfallCards = cached.cards;
  } else {
    let hadError = false;
    try {
      const res = await searchScryfall(primary, {
        order: 'edhrec',
        unique: 'cards',
        signal: options?.signal,
      });
      rawScryfallCards = res.data || [];
    } catch (err) {
      if (options?.signal?.aborted) throw err;
      hadError = true;
      rawScryfallCards = [];
    }

    if (rawScryfallCards.length < 10 && fallback !== primary && !options?.signal?.aborted) {
      try {
        const fbRes = await searchScryfall(fallback, {
          order: 'edhrec',
          unique: 'cards',
          signal: options?.signal,
        });
        const existingIds = new Set(rawScryfallCards.map((c) => c.id));
        for (const c of fbRes.data || []) {
          if (!existingIds.has(c.id)) {
            existingIds.add(c.id);
            rawScryfallCards.push(c);
          }
        }
        if (rawScryfallCards.length > 0) hadError = false;
      } catch (err) {
        if (options?.signal?.aborted) throw err;
      }
    }

    if (!options?.signal?.aborted && !(rawScryfallCards.length === 0 && hadError)) {
      if (similarScryfallCache.size >= MAX_SIMILAR_CACHE) {
        const oldest = similarScryfallCache.keys().next().value;
        if (oldest) similarScryfallCache.delete(oldest);
      }
      similarScryfallCache.set(cacheKey, { ts: now, cards: rawScryfallCards });
    }
  }

  const vaultCandidates = findVaultSimilarCards(sourceCard, deck, collection, {
    limit: 24,
    synergyProfile,
    sourceProfile,
  });

  const ownedByKey = new Map<string, number>();
  for (const c of collection) {
    const qty = Math.max(1, c.qty || 1);
    for (const k of getCardNameKeys(c.name)) {
      ownedByKey.set(k, (ownedByKey.get(k) || 0) + qty);
    }
  }

  const sourceKeys = new Set(getCardNameKeys(sourceCard.name));
  const deckCounts = buildDeckCountsMap(deck);
  const mergedByCanonical = new Map<string, SimilarCardSuggestion>();
  const keyToCanonical = new Map<string, string>();

  const registerMerged = (canonicalKey: string, item: SimilarCardSuggestion) => {
    mergedByCanonical.set(canonicalKey, item);
    for (const k of getCardNameKeys(item.name)) {
      keyToCanonical.set(k, canonicalKey);
    }
  };

  for (const v of vaultCandidates) {
    const existingCanonical = getCardNameKeys(v.name)
      .map((k) => keyToCanonical.get(k))
      .find((c): c is string => Boolean(c));
    if (!existingCanonical) {
      registerMerged(normalizeCardName(v.name), v);
    }
  }

  for (const sc of rawScryfallCards) {
    const keys = getCardNameKeys(sc.name);
    if (keys.some((k) => sourceKeys.has(k))) continue;
    if (isBasicLandName(sc.name)) continue;

    const payload = scryfallToDeckCard(sc, 1, priceSettings);
    if (deck.format === 'Pauper Commander' && sc.legalities?.paupercommander === 'restricted') {
      continue;
    }
    const inDeckQty = Math.max(0, ...keys.map((k) => deckCounts.get(k) || 0));
    const maxAllowed = getMaxAllowedCopiesForCard(payload, deck.format);
    if (Number.isFinite(maxAllowed) && inDeckQty >= maxAllowed) continue;

    const ownedQty = Math.max(0, ...keys.map((k) => ownedByKey.get(k) || 0));
    const { score, matchedEffects } = scoreCardEffectSimilarity(sourceProfile, payload, {
      synergyProfile,
      ownedQty,
    });
    if (score < 14) continue;

    const existingCanonical = keys
      .map((k) => keyToCanonical.get(k))
      .find((c): c is string => Boolean(c));
    const canonicalKey = existingCanonical || normalizeCardName(sc.name);
    const existing = mergedByCanonical.get(canonicalKey);
    const sfItem: SimilarCardSuggestion = {
      id: `sf_${sc.id}`,
      name: sc.name,
      source: ownedQty > 0 ? 'vault' : 'scryfall',
      deckCardPayload: existing ? existing.deckCardPayload : payload,
      ownedQty,
      inDeckQty,
      priceEur: existing && existing.priceEur > 0 ? existing.priceEur : payload.priceEur || 0,
      cmc: payload.cmc || 0,
      manaCost: payload.manaCost,
      typeLine: payload.typeLine,
      oracleText: payload.oracleText || existing?.oracleText,
      image: existing?.image || payload.image,
      imageBack: existing?.imageBack || payload.imageBack,
      similarityScore: Math.max(score, existing?.similarityScore || 0),
      matchedEffects: matchedEffects.length > 0 ? matchedEffects : existing?.matchedEffects || [],
    };
    registerMerged(canonicalKey, sfItem);
  }

  return Array.from(mergedByCanonical.values())
    .sort(
      (a, b) =>
        b.similarityScore - a.similarityScore ||
        (b.ownedQty > 0 ? 1 : 0) - (a.ownedQty > 0 ? 1 : 0) ||
        a.cmc - b.cmc ||
        a.name.localeCompare(b.name)
    )
    .slice(0, limit);
}

/**
 * Pure helper: adds 1 copy of `incoming` to `sourceZone` of `deck`, honoring format copy limits
 * (outside maybeboard) and merging quantities if the card is already present in `sourceZone`.
 */
export function applySimilarCardAddToZone(
  deck: DeckRecord,
  sourceZone: DeckZone,
  incoming: Omit<DeckCard, 'id'>
): { nextDeck: DeckRecord; addedCardName: string } {
  const incomingKeys = getCardNameKeys(incoming.name);
  const isBasic = isBasicLandName(incoming.name);

  if (sourceZone !== 'maybeboard' && !isBasic) {
    const counts = buildDeckCountsMap(deck);
    const currentCopies = Math.max(0, ...incomingKeys.map((k) => counts.get(k) || 0));
    const maxAllowed = getMaxAllowedCopiesForCard(incoming, deck.format);
    if (Number.isFinite(maxAllowed) && currentCopies >= maxAllowed) {
      throw new Error(`"${incoming.name}" è già al limite di copie (${maxAllowed}x) in ${deck.format}.`);
    }
  }

  const zoneList = [...(deck[sourceZone] || [])];
  const existingIdx = zoneList.findIndex((c) =>
    getCardNameKeys(c.name).some((k) => incomingKeys.includes(k))
  );
  if (existingIdx >= 0) {
    zoneList[existingIdx] = {
      ...zoneList[existingIdx],
      qty: Math.min(999, (zoneList[existingIdx].qty || 1) + 1),
    };
  } else {
    zoneList.push({ ...incoming, id: generateId('dc'), qty: 1 });
  }

  return {
    nextDeck: {
      ...deck,
      [sourceZone]: zoneList,
    },
    addedCardName: incoming.name,
  };
}

/**
 * Pure helper: swaps 1 copy of `targetCardId` in `sourceZone` with 1 copy of `incoming`,
 * preserving custom groups on the swapped slot and respecting format copy limits.
 */
export function applySimilarCardSwapInZone(
  deck: DeckRecord,
  sourceZone: DeckZone,
  targetCardId: string,
  incoming: Omit<DeckCard, 'id'>,
  options?: { preserveCustomGroups?: string[] }
): { nextDeck: DeckRecord; replacedCardName: string; addedCardName: string } {
  const zoneList = [...(deck[sourceZone] || [])];
  const targetIdx = zoneList.findIndex((c) => c.id === targetCardId);
  if (targetIdx < 0) {
    throw new Error('Carta da sostituire non trovata nella zona selezionata.');
  }

  const target = zoneList[targetIdx];
  const targetKeys = new Set(getCardNameKeys(target.name));
  const incomingKeys = getCardNameKeys(incoming.name);
  if (incomingKeys.some((k) => targetKeys.has(k))) {
    throw new Error(`"${target.name}" è già la stessa carta.`);
  }

  const inheritedGroups = Array.from(
    new Set(
      (options?.preserveCustomGroups ?? getCardCustomGroups(target))
        .map((g) => g.trim())
        .filter(Boolean)
    )
  );

  // Build intermediate zone with 1 copy of target removed
  const isSingleCopy = (target.qty || 1) <= 1;
  const withoutOneTarget = isSingleCopy
    ? zoneList.filter((_, idx) => idx !== targetIdx)
    : zoneList.map((c, idx) => (idx === targetIdx ? { ...c, qty: (c.qty || 1) - 1 } : c));

  const deckAfterRemoval: DeckRecord = {
    ...deck,
    [sourceZone]: withoutOneTarget,
  };

  if (sourceZone !== 'maybeboard' && !isBasicLandName(incoming.name)) {
    const counts = buildDeckCountsMap(deckAfterRemoval);
    const currentCopies = Math.max(0, ...incomingKeys.map((k) => counts.get(k) || 0));
    const maxAllowed = getMaxAllowedCopiesForCard(incoming, deck.format);
    if (Number.isFinite(maxAllowed) && currentCopies >= maxAllowed) {
      throw new Error(`"${incoming.name}" è già al limite di copie (${maxAllowed}x) in ${deck.format}.`);
    }
  }

  const existingIncomingIdx = withoutOneTarget.findIndex((c) =>
    getCardNameKeys(c.name).some((k) => incomingKeys.includes(k))
  );

  let nextZoneList: DeckCard[];
  if (existingIncomingIdx >= 0) {
    nextZoneList = withoutOneTarget.map((c, idx) => {
      if (idx !== existingIncomingIdx) return c;
      const mergedGroups = Array.from(new Set([...getCardCustomGroups(c), ...inheritedGroups]));
      return {
        ...c,
        qty: Math.min(999, (c.qty || 1) + 1),
        customGroups: mergedGroups.length > 0 ? mergedGroups : c.customGroups,
        customGroup: mergedGroups[0] || c.customGroup,
      };
    });
  } else {
    const newEntry: DeckCard = {
      ...incoming,
      id: generateId('dc'),
      qty: 1,
      customGroups: inheritedGroups.length > 0 ? inheritedGroups : undefined,
      customGroup: inheritedGroups[0],
    };
    if (isSingleCopy) {
      // Replace in-place at the exact original position
      nextZoneList = [...zoneList];
      nextZoneList[targetIdx] = newEntry;
    } else {
      nextZoneList = [...withoutOneTarget, newEntry];
    }
  }

  return {
    nextDeck: {
      ...deck,
      [sourceZone]: nextZoneList,
    },
    replacedCardName: target.name,
    addedCardName: incoming.name,
  };
}
