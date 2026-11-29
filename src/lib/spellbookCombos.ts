import type { DeckRecord } from '../types/mtg';
import { normalizeCardName } from './mtgUtils';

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
}

const scanCache = new Map<string, DeckComboScanResult>();

export function getDeckComboSignature(deck: DeckRecord): string {
  const parts = [
    deck.commander ? `C:${normalizeCardName(deck.commander.name)}` : '',
    deck.partnerCommander ? `P:${normalizeCardName(deck.partnerCommander.name)}` : '',
    ...deck.mainboard.map((c) => normalizeCardName(c.name)).sort(),
  ].filter(Boolean);
  return `${deck.id}|${parts.join('|')}`;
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

  return {
    id: String(v.id || `sb_${Math.random().toString(36).slice(2, 8)}`),
    cards,
    missingCards,
    identity,
    results: produces.length ? produces.slice(0, 5) : ['Interazione / Loop'],
    steps: String(v.description || '').trim(),
    prerequisites: String(v.otherPrerequisites || '').trim() || undefined,
    manaNeeded: String(v.manaNeeded || '').trim() || undefined,
    bracketTag: v.bracketTag ? String(v.bracketTag) : undefined,
    popularity: typeof v.popularity === 'number' ? v.popularity : undefined,
    url: `https://commanderspellbook.com/combo/${v.id}/`,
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
    return { included: [], almostIncluded: [], scannedAt: Date.now() };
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

  const res = await fetch('https://backend.commanderspellbook.com/find-my-combos/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commanders, main }),
  });

  if (!res.ok) {
    throw new Error(`Commander Spellbook non raggiungibile (HTTP ${res.status})`);
  }

  const json = await res.json();
  const payload = json.results || json;
  const rawIncluded = Array.isArray(payload.included) ? payload.included : [];
  const rawAlmost = Array.isArray(payload.almostIncluded) ? payload.almostIncluded : [];

  const included = rawIncluded
    .map((v: unknown) => mapSpellbookVariant(v, deckNames))
    .filter((x: DetectedDeckCombo | null): x is DetectedDeckCombo => Boolean(x))
    .sort((a: DetectedDeckCombo, b: DetectedDeckCombo) => a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0));

  const almostIncluded = rawAlmost
    .map((v: unknown) => mapSpellbookVariant(v, deckNames))
    .filter((x: DetectedDeckCombo | null): x is DetectedDeckCombo => x !== null && x.missingCards.length <= 1)
    .sort((a: DetectedDeckCombo, b: DetectedDeckCombo) => a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0))
    .slice(0, 40);

  const result: DeckComboScanResult = {
    included,
    almostIncluded,
    scannedAt: Date.now(),
  };
  scanCache.set(sig, result);
  return result;
}
