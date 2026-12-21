import type { CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../types/mtg';
import { generateId, normalizeCardName } from './mtgUtils';

export const DEFAULT_UNSORTED_ALBUM_NAME = 'Da smistare';

export interface DeckAssemblyMoveItem {
  sourceCardId: string;
  sourceAlbumId: string;
  cardName: string;
  setCode: string;
  collectorNumber?: string;
  foil: boolean;
  language?: string;
  condition: CardRecord['condition'];
  moveQty: number;
  sourceOriginalQty: number;
  /** True when only part of a stacked CardRecord is taken (requires splitting into 2 rows) */
  isSplit: boolean;
  /** True when the copy matched exact scryfallId or set+collectorNumber */
  exactPrinting: boolean;
  /** True when taken from an album linked to another assembled deck */
  fromOtherDeckAlbum: boolean;
}

export interface DeckAssemblyMissingItem {
  card: DeckCard;
  neededQty: number;
  missingQty: number;
}

export interface DeckAssemblyPlan {
  requestedTotalCopies: number;
  alreadyInTargetCopies: number;
  moveTotalCopies: number;
  missingTotalCopies: number;
  moves: DeckAssemblyMoveItem[];
  missing: DeckAssemblyMissingItem[];
  /** Records to upsert (modified source records + moved whole records + newly split records) */
  cardsToUpsert: CardRecord[];
}

export interface PlanDeckAssemblyOptions {
  deck: DeckRecord;
  collection: CardRecord[];
  /** Existing target album ID if reusing one; pass null/undefined when a brand-new album will be created */
  targetAlbumId?: string | null;
  /** Album IDs linked to OTHER decks so we prefer taking loose copies from normal binders first */
  otherDeckAlbumIds?: Set<string>;
  includeSideboard?: boolean;
  /** Optional custom ID generator (useful for deterministic tests) */
  idFactory?: () => string;
}

function getCardNameKeys(name: string): string[] {
  const full = normalizeCardName(name);
  if (!full) return [];
  if (full.includes('//')) {
    const front = full.split('//')[0].trim();
    if (front && front !== full) return [full, front];
  }
  return [full];
}

function printingMatchScore(
  owned: CardRecord,
  wanted: DeckCard,
  otherDeckAlbumIds: Set<string>
): { score: number; exactPrinting: boolean; fromOtherDeckAlbum: boolean } {
  const fromOtherDeckAlbum = otherDeckAlbumIds.has(owned.albumId);
  let score = fromOtherDeckAlbum ? 0 : 1000;
  let exactPrinting = false;

  const sameScryfall = Boolean(wanted.scryfallId && owned.scryfallId && wanted.scryfallId === owned.scryfallId);
  const wantedSet = (wanted.setCode || '').trim().toUpperCase();
  const ownedSet = (owned.setCode || '').trim().toUpperCase();
  const wantedCn = (wanted.collectorNumber || '').trim().toLowerCase();
  const ownedCn = (owned.collectorNumber || '').trim().toLowerCase();
  const sameFoil = wanted.foil !== undefined ? Boolean(owned.foil) === Boolean(wanted.foil) : !owned.foil;

  if (sameScryfall) {
    score += 500;
    exactPrinting = true;
  } else if (wantedSet && ownedSet === wantedSet) {
    if (wantedCn && ownedCn === wantedCn) {
      score += 420;
      exactPrinting = true;
    } else if (!wantedCn) {
      score += 320;
      exactPrinting = true;
    } else {
      score += 200;
    }
  }

  if (sameFoil) score += 40;
  // Prefer moving an exact-quantity stack cleanly over splitting large stacks when everything else is equal
  if ((owned.qty || 1) === (wanted.qty || 1)) score += 10;

  return { score, exactPrinting, fromOtherDeckAlbum };
}

function buildRequestedDeckEntries(deck: DeckRecord, includeSideboard: boolean): Array<{ card: DeckCard; qty: number }> {
  const raw: DeckCard[] = [
    ...(deck.commander ? [{ ...deck.commander, qty: 1 }] : []),
    ...(deck.partnerCommander ? [{ ...deck.partnerCommander, qty: 1 }] : []),
    ...deck.mainboard,
    ...(includeSideboard ? deck.sideboard : []),
  ];

  // Keep distinct printings separate if user intentionally put 2 printings, while summing identical printing rows
  const merged: Array<{ key: string; card: DeckCard; qty: number }> = [];
  const byKey = new Map<string, number>();

  for (const c of raw) {
    const qty = Math.max(1, Math.round(Number(c.qty) || 1));
    const normName = normalizeCardName(c.name);
    if (!normName) continue;
    const printKey = `${normName}|${c.scryfallId || ''}|${(c.setCode || '').toUpperCase()}|${(c.collectorNumber || '').toLowerCase()}|${c.foil ? '1' : '0'}`;
    const existingIdx = byKey.get(printKey);
    if (existingIdx !== undefined) {
      merged[existingIdx].qty += qty;
    } else {
      byKey.set(printKey, merged.length);
      merged.push({ key: printKey, card: c, qty });
    }
  }

  return merged.map(({ card, qty }) => ({ card, qty }));
}

function sameStackKey(c: CardRecord, albumId: string): string {
  return [
    albumId,
    normalizeCardName(c.name),
    c.scryfallId || '',
    (c.setCode || '').trim().toUpperCase(),
    (c.collectorNumber || '').trim().toLowerCase(),
    c.foil ? '1' : '0',
    (c.condition || 'NM').toUpperCase(),
    (c.language || 'EN').trim().toUpperCase(),
    c.priceLocked ? '1' : '0',
  ].join('|');
}

/**
 * Computes an exact, deterministic plan to assemble a deck from the user's collection into `targetAlbumId`,
 * splitting stacked CardRecords when only partial copies are needed and reporting any missing copies.
 */
export function planDeckAssemblyFromCollection(
  options: PlanDeckAssemblyOptions
): DeckAssemblyPlan {
  const {
    deck,
    collection,
    targetAlbumId,
    otherDeckAlbumIds = new Set<string>(),
    includeSideboard = true,
    idFactory = () => generateId('card'),
  } = options;

  const resolvedTargetId = targetAlbumId || '__NEW_DECK_ALBUM__';
  const requested = buildRequestedDeckEntries(deck, includeSideboard);

  // Track remaining available qty per collection card record
  const remainingById = new Map<string, number>();
  const cardById = new Map<string, CardRecord>();
  const candidatesByNameKey = new Map<string, CardRecord[]>();

  for (const c of collection) {
    const q = Math.max(0, Math.round(Number(c.qty) || 0));
    if (q <= 0) continue;
    remainingById.set(c.id, q);
    cardById.set(c.id, c);
    for (const k of getCardNameKeys(c.name)) {
      const list = candidatesByNameKey.get(k);
      if (list) list.push(c);
      else candidatesByNameKey.set(k, [c]);
    }
  }

  // Track existing stacks already in target album so split copies merge neatly when identical
  const targetStackByKey = new Map<string, CardRecord>();
  if (targetAlbumId) {
    for (const c of collection) {
      if (c.albumId === targetAlbumId) {
        targetStackByKey.set(sameStackKey(c, targetAlbumId), { ...c });
      }
    }
  }

  let requestedTotalCopies = 0;
  let alreadyInTargetCopies = 0;
  let moveTotalCopies = 0;
  let missingTotalCopies = 0;
  const moves: DeckAssemblyMoveItem[] = [];
  const missing: DeckAssemblyMissingItem[] = [];

  // Map of cardId -> mutated CardRecord to upsert
  const mutatedById = new Map<string, CardRecord>();
  const now = Date.now();

  for (const { card: wanted, qty: neededQty } of requested) {
    requestedTotalCopies += neededQty;
    let remainingNeeded = neededQty;

    // Gather unique candidate cards matching full name or front-face
    const candidateMap = new Map<string, CardRecord>();
    for (const k of getCardNameKeys(wanted.name)) {
      for (const c of candidatesByNameKey.get(k) || []) {
        if ((remainingById.get(c.id) || 0) > 0) {
          candidateMap.set(c.id, c);
        }
      }
    }
    const candidates = Array.from(candidateMap.values());

    // 1. First consume copies already sitting inside targetAlbumId (no move required!)
    if (targetAlbumId && remainingNeeded > 0) {
      const inTarget = candidates
        .filter((c) => c.albumId === targetAlbumId)
        .sort(
          (a, b) =>
            printingMatchScore(b, wanted, otherDeckAlbumIds).score -
            printingMatchScore(a, wanted, otherDeckAlbumIds).score
        );
      for (const owned of inTarget) {
        if (remainingNeeded <= 0) break;
        const avail = remainingById.get(owned.id) || 0;
        if (avail <= 0) continue;
        const take = Math.min(avail, remainingNeeded);
        remainingById.set(owned.id, avail - take);
        alreadyInTargetCopies += take;
        remainingNeeded -= take;
      }
    }

    // 2. Then move copies from other albums in priority order
    if (remainingNeeded > 0) {
      const movable = candidates
        .filter((c) => c.albumId !== targetAlbumId && (remainingById.get(c.id) || 0) > 0)
        .map((c) => ({ card: c, meta: printingMatchScore(c, wanted, otherDeckAlbumIds) }))
        .sort((a, b) => b.meta.score - a.meta.score || (a.card.addedAt || 0) - (b.card.addedAt || 0));

      for (const { card: owned, meta } of movable) {
        if (remainingNeeded <= 0) break;
        const avail = remainingById.get(owned.id) || 0;
        if (avail <= 0) continue;
        const take = Math.min(avail, remainingNeeded);
        remainingById.set(owned.id, avail - take);
        remainingNeeded -= take;
        moveTotalCopies += take;

        const originalRecord = mutatedById.get(owned.id) || owned;
        const currentQtyOnRecord = originalRecord.qty || 1;
        const isWholeRecordMove = take >= currentQtyOnRecord && originalRecord.albumId !== resolvedTargetId;

        moves.push({
          sourceCardId: owned.id,
          sourceAlbumId: owned.albumId,
          cardName: owned.name,
          setCode: owned.setCode,
          collectorNumber: owned.collectorNumber,
          foil: Boolean(owned.foil),
          language: owned.language,
          condition: owned.condition,
          moveQty: take,
          sourceOriginalQty: owned.qty || 1,
          isSplit: !isWholeRecordMove,
          exactPrinting: meta.exactPrinting,
          fromOtherDeckAlbum: meta.fromOtherDeckAlbum,
        });

        if (isWholeRecordMove) {
          // Move the entire record to target album cleanly (preserving card ID & history)
          const movedRecord: CardRecord = {
            ...originalRecord,
            albumId: resolvedTargetId,
            updatedAt: now,
          };
          mutatedById.set(movedRecord.id, movedRecord);
          const sk = sameStackKey(movedRecord, resolvedTargetId);
          if (!targetStackByKey.has(sk)) {
            targetStackByKey.set(sk, movedRecord);
          }
        } else {
          // Split stack: decrement source record and add/merge `take` copies in target album
          const decrementedSource: CardRecord = {
            ...originalRecord,
            qty: Math.max(1, currentQtyOnRecord - take),
            updatedAt: now,
          };
          mutatedById.set(decrementedSource.id, decrementedSource);

          const sk = sameStackKey(owned, resolvedTargetId);
          const existingTargetStack = targetStackByKey.get(sk);
          if (existingTargetStack) {
            const latestTarget = mutatedById.get(existingTargetStack.id) || existingTargetStack;
            const mergedTarget: CardRecord = {
              ...latestTarget,
              qty: Math.min(9999, (latestTarget.qty || 1) + take),
              updatedAt: now,
            };
            mutatedById.set(mergedTarget.id, mergedTarget);
            targetStackByKey.set(sk, mergedTarget);
          } else {
            const splitCopy: CardRecord = {
              ...owned,
              id: idFactory(),
              qty: take,
              albumId: resolvedTargetId,
              addedAt: now,
              updatedAt: now,
            };
            mutatedById.set(splitCopy.id, splitCopy);
            targetStackByKey.set(sk, splitCopy);
          }
        }
      }
    }

    if (remainingNeeded > 0) {
      missingTotalCopies += remainingNeeded;
      missing.push({
        card: wanted,
        neededQty,
        missingQty: remainingNeeded,
      });
    }
  }

  return {
    requestedTotalCopies,
    alreadyInTargetCopies,
    moveTotalCopies,
    missingTotalCopies,
    moves,
    missing,
    cardsToUpsert: Array.from(mutatedById.values()),
  };
}

/**
 * Rebinds placeholder target album ID on a computed plan once a new album has been created.
 */
export function bindAssemblyPlanTargetAlbum(
  cardsToUpsert: CardRecord[],
  finalTargetAlbumId: string
): CardRecord[] {
  return cardsToUpsert.map((c) =>
    c.albumId === '__NEW_DECK_ALBUM__' ? { ...c, albumId: finalTargetAlbumId } : c
  );
}

/**
 * Builds WishlistRecord entries for missing deck cards, skipping cards already present in the target wishlist
 * with sufficient quantity (only adding the delta if partially present).
 */
export function buildMissingWishlistRecords(
  missing: DeckAssemblyMissingItem[],
  targetWishlistId: string,
  existingWishlist: WishlistRecord[],
  idFactory: () => string = () => generateId('wish')
): { records: WishlistRecord[]; skippedAlreadyInWishlist: number } {
  const existingQtyByKey = new Map<string, number>();
  for (const w of existingWishlist) {
    if ((w.wishlistId || 'wish_main') !== targetWishlistId) continue;
    const q = Math.max(0, Math.round(Number(w.qty) || 1));
    for (const k of getCardNameKeys(w.name)) {
      existingQtyByKey.set(k, (existingQtyByKey.get(k) || 0) + q);
    }
  }

  const now = Date.now();
  const records: WishlistRecord[] = [];
  let skippedAlreadyInWishlist = 0;

  for (const m of missing) {
    const norm = normalizeCardName(m.card.name);
    const alreadyInWl = existingQtyByKey.get(norm) || 0;
    const qtyToAdd = Math.max(0, m.missingQty - alreadyInWl);
    if (qtyToAdd <= 0) {
      skippedAlreadyInWishlist += 1;
      continue;
    }
    existingQtyByKey.set(norm, alreadyInWl + qtyToAdd);
    records.push({
      id: idFactory(),
      scryfallId: m.card.scryfallId,
      name: m.card.name,
      printedName: m.card.printedName,
      setCode: m.card.setCode,
      setName: m.card.setName,
      collectorNumber: m.card.collectorNumber,
      rarity: m.card.rarity,
      typeLine: m.card.typeLine,
      manaCost: m.card.manaCost,
      cmc: m.card.cmc,
      colors: m.card.colors,
      colorIdentity: m.card.colorIdentity,
      oracleText: m.card.oracleText,
      power: m.card.power,
      toughness: m.card.toughness,
      layout: m.card.layout,
      image: m.card.image,
      imageBack: m.card.imageBack,
      foil: Boolean(m.card.foil),
      condition: 'NM',
      language: 'EN',
      qty: qtyToAdd,
      priceEur: m.card.priceEur || 0,
      initialPrice: m.card.priceEur || 0,
      cardmarketUrl: m.card.cardmarketUrl,
      edhrecUrl: m.card.edhrecUrl,
      legalities: m.card.legalities,
      wishlistId: targetWishlistId,
      priority: 'alta',
      addedAt: now,
    });
  }

  return { records, skippedAlreadyInWishlist };
}
