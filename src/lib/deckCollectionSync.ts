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
  /** Remaining copies left on the source record immediately after this move */
  remainingAfterMove: number;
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

/**
 * Atomic mutation unit: every card ID inside a connected component (split source + target copy,
 * or merged target + absorbed source deletion) MUST commit inside the same Firestore WriteBatch
 * so partial network failure can never duplicate or lose copies.
 */
export interface AtomicCardOpGroup {
  upserts: CardRecord[];
  deleteIds: string[];
}

export interface DeckAssemblyPlan {
  requestedTotalCopies: number;
  alreadyInTargetCopies: number;
  moveTotalCopies: number;
  missingTotalCopies: number;
  moves: DeckAssemblyMoveItem[];
  missing: DeckAssemblyMissingItem[];
  /** Final records to upsert (modified source records + moved whole records + merged/split target records) */
  cardsToUpsert: CardRecord[];
  /** Source record IDs absorbed into an identical existing stack in targetAlbumId */
  cardIdsToDelete: string[];
  /** Connected atomic groups safe to pass directly to `commitAtomicVaultOps` */
  atomicGroups: AtomicCardOpGroup[];
}

export interface DisassembleMergePlan {
  movedCopies: number;
  movedRecords: number;
  mergedStacksCount: number;
  cardsToUpsert: CardRecord[];
  cardIdsToDelete: string[];
  atomicGroups: AtomicCardOpGroup[];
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

function normalizeCnForSync(cn?: string): string {
  const raw = (cn || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '');
  return raw.replace(/^0+(?=\d)/, '');
}

function mergeStackCardMetadata(target: CardRecord, incoming: CardRecord, addQty: number, now: number): CardRecord {
  const targetQty = Math.max(1, target.qty || 1);
  const nextQty = Math.min(9999, targetQty + addQty);
  const mergedTags =
    target.tags?.length || incoming.tags?.length
      ? Array.from(new Set([...(target.tags || []), ...(incoming.tags || [])])).slice(0, 50)
      : undefined;
  const targetNote = (target.notes || '').trim();
  const incomingNote = (incoming.notes || '').trim();
  const mergedNotes =
    targetNote && incomingNote && targetNote !== incomingNote
      ? `${targetNote} | ${incomingNote}`.slice(0, 2000)
      : targetNote || incomingNote || undefined;
  let mergedInitialPrice = target.initialPrice;
  if (incoming.initialPrice !== undefined && Number.isFinite(incoming.initialPrice)) {
    const baseInit =
      target.initialPrice !== undefined && Number.isFinite(target.initialPrice)
        ? target.initialPrice
        : target.priceEur || 0;
    mergedInitialPrice =
      Math.round(((baseInit * targetQty + incoming.initialPrice * addQty) / (targetQty + addQty)) * 100) / 100;
  }
  return {
    ...target,
    qty: nextQty,
    ...(mergedTags ? { tags: mergedTags } : {}),
    ...(mergedNotes ? { notes: mergedNotes } : {}),
    ...(mergedInitialPrice !== undefined ? { initialPrice: mergedInitialPrice } : {}),
    updatedAt: now,
  };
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
  const wantedCn = normalizeCnForSync(wanted.collectorNumber);
  const ownedCn = normalizeCnForSync(owned.collectorNumber);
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
    normalizeCnForSync(c.collectorNumber),
    c.foil ? '1' : '0',
    (c.condition || 'NM').toUpperCase(),
    (c.language || 'EN').trim().toUpperCase(),
    c.priceLocked ? '1' : '0',
  ].join('|');
}

/**
 * Partitions coupled card mutations into connected atomic components via union-find so every
 * split pair (decremented source + split copy) and merge pair (incremented target + deleted source)
 * commits in the same Firestore WriteBatch.
 */
function buildConnectedAtomicGroups(
  mutatedById: Map<string, CardRecord>,
  deletedIds: Set<string>,
  edges: Array<[string, string]>
): AtomicCardOpGroup[] {
  const parent = new Map<string, string>();
  const ensure = (id: string) => {
    if (!parent.has(id)) parent.set(id, id);
  };
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = id;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    ensure(a);
    ensure(b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  for (const id of mutatedById.keys()) ensure(id);
  for (const id of deletedIds) ensure(id);
  for (const [a, b] of edges) union(a, b);

  const buckets = new Map<string, AtomicCardOpGroup>();
  for (const id of parent.keys()) {
    const r = find(id);
    let grp = buckets.get(r);
    if (!grp) {
      grp = { upserts: [], deleteIds: [] };
      buckets.set(r, grp);
    }
    if (deletedIds.has(id)) {
      grp.deleteIds.push(id);
    } else {
      const rec = mutatedById.get(id);
      if (rec) grp.upserts.push(rec);
    }
  }
  return Array.from(buckets.values()).filter((g) => g.upserts.length > 0 || g.deleteIds.length > 0);
}

/**
 * Computes an exact, deterministic, atomic plan to assemble a deck from the user's collection into `targetAlbumId`:
 * - consumes copies already in `targetAlbumId` first;
 * - moves copies from loose binders before other deck albums;
 * - splits stacked CardRecords cleanly when only partial copies are needed;
 * - merges into identical target stacks (avoiding duplicate rows);
 * - returns connected `atomicGroups` for `commitAtomicVaultOps`.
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

  const remainingById = new Map<string, number>();
  const candidatesByNameKey = new Map<string, CardRecord[]>();

  for (const c of collection) {
    const q = Math.max(0, Math.round(Number(c.qty) || 0));
    if (q <= 0) continue;
    remainingById.set(c.id, q);
    for (const k of getCardNameKeys(c.name)) {
      const list = candidatesByNameKey.get(k);
      if (list) list.push(c);
      else candidatesByNameKey.set(k, [c]);
    }
  }

  // Track existing stacks in target album so both whole-record moves and split copies merge cleanly
  const targetStackByKey = new Map<string, CardRecord>();
  if (targetAlbumId) {
    for (const c of collection) {
      if (c.albumId === targetAlbumId) {
        const sk = sameStackKey(c, targetAlbumId);
        if (!targetStackByKey.has(sk)) {
          targetStackByKey.set(sk, { ...c });
        }
      }
    }
  }

  let requestedTotalCopies = 0;
  let alreadyInTargetCopies = 0;
  let moveTotalCopies = 0;
  let missingTotalCopies = 0;
  const moves: DeckAssemblyMoveItem[] = [];
  const missing: DeckAssemblyMissingItem[] = [];

  const mutatedById = new Map<string, CardRecord>();
  const deletedIds = new Set<string>();
  const atomicEdges: Array<[string, string]> = [];
  const now = Date.now();

  for (const { card: wanted, qty: neededQty } of requested) {
    requestedTotalCopies += neededQty;
    let remainingNeeded = neededQty;

    const candidateMap = new Map<string, CardRecord>();
    for (const k of getCardNameKeys(wanted.name)) {
      for (const c of candidatesByNameKey.get(k) || []) {
        if ((remainingById.get(c.id) || 0) > 0 && !deletedIds.has(c.id)) {
          candidateMap.set(c.id, c);
        }
      }
    }
    const candidates = Array.from(candidateMap.values());

    // 1. First consume copies already sitting inside targetAlbumId (no move required)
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
        .filter((c) => c.albumId !== targetAlbumId && (remainingById.get(c.id) || 0) > 0 && !deletedIds.has(c.id))
        .map((c) => ({ card: c, meta: printingMatchScore(c, wanted, otherDeckAlbumIds) }))
        .sort((a, b) => b.meta.score - a.meta.score || (a.card.addedAt || 0) - (b.card.addedAt || 0));

      for (const { card: owned, meta } of movable) {
        if (remainingNeeded <= 0) break;
        const avail = remainingById.get(owned.id) || 0;
        if (avail <= 0 || deletedIds.has(owned.id)) continue;
        const take = Math.min(avail, remainingNeeded);
        const remainingAfter = avail - take;
        remainingById.set(owned.id, remainingAfter);
        remainingNeeded -= take;
        moveTotalCopies += take;

        const originalRecord = mutatedById.get(owned.id) || owned;
        const currentQtyOnRecord = originalRecord.qty || 1;
        const isWholeRecordMove = take >= currentQtyOnRecord && originalRecord.albumId !== resolvedTargetId;
        const sk = sameStackKey(owned, resolvedTargetId);
        const existingTargetStack = targetStackByKey.get(sk);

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
          remainingAfterMove: remainingAfter,
          isSplit: remainingAfter > 0 || (owned.qty || 1) > take,
          exactPrinting: meta.exactPrinting,
          fromOtherDeckAlbum: meta.fromOtherDeckAlbum,
        });

        if (isWholeRecordMove) {
          if (existingTargetStack && existingTargetStack.id !== owned.id) {
            // Merge whole moved row into the identical stack already in target album & delete absorbed source row atomically
            const latestTarget = mutatedById.get(existingTargetStack.id) || existingTargetStack;
            const mergedTarget = mergeStackCardMetadata(latestTarget, originalRecord, take, now);
            mutatedById.delete(owned.id);
            deletedIds.add(owned.id);
            mutatedById.set(mergedTarget.id, mergedTarget);
            targetStackByKey.set(sk, mergedTarget);
            atomicEdges.push([owned.id, mergedTarget.id]);
          } else {
            // Move the entire record to target album cleanly (preserving card ID & history)
            const movedRecord: CardRecord = {
              ...originalRecord,
              albumId: resolvedTargetId,
              updatedAt: now,
            };
            mutatedById.set(movedRecord.id, movedRecord);
            targetStackByKey.set(sk, movedRecord);
          }
        } else {
          // Split stack: decrement source record and add/merge `take` copies in target album atomically
          const decrementedSource: CardRecord = {
            ...originalRecord,
            qty: Math.max(1, currentQtyOnRecord - take),
            updatedAt: now,
          };
          mutatedById.set(decrementedSource.id, decrementedSource);

          if (existingTargetStack) {
            const latestTarget = mutatedById.get(existingTargetStack.id) || existingTargetStack;
            const mergedTarget = mergeStackCardMetadata(latestTarget, originalRecord, take, now);
            mutatedById.set(mergedTarget.id, mergedTarget);
            targetStackByKey.set(sk, mergedTarget);
            atomicEdges.push([decrementedSource.id, mergedTarget.id]);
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
            atomicEdges.push([decrementedSource.id, splitCopy.id]);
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

  const atomicGroups = buildConnectedAtomicGroups(mutatedById, deletedIds, atomicEdges);

  return {
    requestedTotalCopies,
    alreadyInTargetCopies,
    moveTotalCopies,
    missingTotalCopies,
    moves,
    missing,
    cardsToUpsert: Array.from(mutatedById.values()),
    cardIdsToDelete: Array.from(deletedIds),
    atomicGroups,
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
 * Rebinds placeholder target album ID inside connected atomic op groups.
 */
export function bindAtomicGroupsTargetAlbum(
  groups: AtomicCardOpGroup[],
  finalTargetAlbumId: string
): AtomicCardOpGroup[] {
  return groups.map((g) => ({
    upserts: bindAssemblyPlanTargetAlbum(g.upserts, finalTargetAlbumId),
    deleteIds: g.deleteIds.slice(),
  }));
}

/**
 * Plans an atomic disassemble transfer from `sourceCards` into `destinationAlbumId`,
 * automatically merging identical stacks already present in `destinationCards` (or among `sourceCards`)
 * so assemble/disassemble roundtrips never fragment or duplicate collection rows.
 */
export function planDisassembleMerge(
  sourceCards: CardRecord[],
  destinationCards: CardRecord[],
  destinationAlbumId: string
): DisassembleMergePlan {
  const now = Date.now();
  const destStackByKey = new Map<string, CardRecord>();
  for (const c of destinationCards) {
    if (c.albumId !== destinationAlbumId) continue;
    const sk = sameStackKey(c, destinationAlbumId);
    if (!destStackByKey.has(sk)) {
      destStackByKey.set(sk, { ...c });
    }
  }

  const mutatedById = new Map<string, CardRecord>();
  const deletedIds = new Set<string>();
  const edges: Array<[string, string]> = [];
  let movedCopies = 0;
  let mergedStacksCount = 0;

  for (const src of sourceCards) {
    const qty = Math.max(1, Math.round(Number(src.qty) || 1));
    movedCopies += qty;
    const sk = sameStackKey(src, destinationAlbumId);
    const existingDest = destStackByKey.get(sk);
    if (existingDest && existingDest.id !== src.id) {
      const latestDest = mutatedById.get(existingDest.id) || existingDest;
      const merged = mergeStackCardMetadata(latestDest, src, qty, now);
      mutatedById.set(merged.id, merged);
      destStackByKey.set(sk, merged);
      deletedIds.add(src.id);
      edges.push([src.id, merged.id]);
      mergedStacksCount += 1;
    } else {
      const moved: CardRecord = {
        ...src,
        albumId: destinationAlbumId,
        updatedAt: now,
      };
      mutatedById.set(moved.id, moved);
      destStackByKey.set(sk, moved);
    }
  }

  const atomicGroups = buildConnectedAtomicGroups(mutatedById, deletedIds, edges);
  return {
    movedCopies,
    movedRecords: sourceCards.length,
    mergedStacksCount,
    cardsToUpsert: Array.from(mutatedById.values()),
    cardIdsToDelete: Array.from(deletedIds),
    atomicGroups,
  };
}

/**
 * Builds WishlistRecord entries for missing deck cards, consuming existing wishlist quantities
 * as a decremental credit pool (supporting both multi-printing missing entries and DFC front-face matches).
 */
export function buildMissingWishlistRecords(
  missing: DeckAssemblyMissingItem[],
  targetWishlistId: string,
  existingWishlist: WishlistRecord[],
  idFactory: () => string = () => generateId('wish')
): { records: WishlistRecord[]; skippedAlreadyInWishlist: number } {
  // Build consumable pool keyed by canonical front-face / normalized name so DFCs & multi-printings align accurately
  const canonicalKey = (name: string): string => {
    const keys = getCardNameKeys(name);
    // Front face (last key when split/DFC) unifies "Valki" with "Valki // Tibalt"
    return keys.length > 1 ? keys[keys.length - 1] : keys[0] || '';
  };

  const remainingCreditByCanon = new Map<string, number>();
  for (const w of existingWishlist) {
    if ((w.wishlistId || 'wish_main') !== targetWishlistId) continue;
    const ck = canonicalKey(w.name);
    if (!ck) continue;
    const q = Math.max(0, Math.round(Number(w.qty) || 1));
    remainingCreditByCanon.set(ck, (remainingCreditByCanon.get(ck) || 0) + q);
  }

  const now = Date.now();
  const records: WishlistRecord[] = [];
  let skippedAlreadyInWishlist = 0;

  for (const m of missing) {
    const ck = canonicalKey(m.card.name);
    const credit = ck ? remainingCreditByCanon.get(ck) || 0 : 0;
    const consumed = Math.min(credit, m.missingQty);
    if (ck && consumed > 0) {
      remainingCreditByCanon.set(ck, credit - consumed);
    }
    const qtyToAdd = Math.max(0, m.missingQty - consumed);
    if (qtyToAdd <= 0) {
      skippedAlreadyInWishlist += 1;
      continue;
    }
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
