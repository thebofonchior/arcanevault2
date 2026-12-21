import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  flattenFolderTreeOptions,
  getDirectChildren,
  getFolderBreadcrumbs,
  getFolderPathLabel,
  getSubtreeIds,
  removeFolderAndReparentChildren,
  sanitizeParentLinks,
  wouldCreateFolderCycle,
} from '../src/lib/folderTree';
import {
  DEFAULT_UNSORTED_ALBUM_NAME,
  bindAssemblyPlanTargetAlbum,
  buildMissingWishlistRecords,
  planDeckAssemblyFromCollection,
  planDisassembleMerge,
} from '../src/lib/deckCollectionSync';
import { exportCollectionToCsv } from '../src/lib/parsers';
import {
  sanitizeDeckForFirestore,
  sanitizeDeckForPublicShare,
  sanitizeProfileMetaPatch,
} from '../src/lib/firestoreVault';
import { useVaultStore } from '../src/store/useVaultStore';
import type { CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../src/types/mtg';

function makeCard(overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id: overrides.id || `card_${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Sol Ring',
    setCode: overrides.setCode || 'CMM',
    collectorNumber: overrides.collectorNumber,
    foil: overrides.foil ?? false,
    condition: overrides.condition || 'NM',
    language: overrides.language || 'EN',
    qty: overrides.qty ?? 1,
    priceEur: overrides.priceEur ?? 1.5,
    albumId: overrides.albumId || 'album_main',
    addedAt: overrides.addedAt ?? 1000,
    ...overrides,
  };
}

function makeDeckCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || `dc_${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Sol Ring',
    qty: overrides.qty ?? 1,
    priceEur: overrides.priceEur ?? 1.5,
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: overrides.id || 'deck_1',
    name: overrides.name || 'Atraxa Bracket 3',
    format: overrides.format || 'Commander',
    mainboard: overrides.mainboard || [],
    sideboard: overrides.sideboard || [],
    maybeboard: overrides.maybeboard || [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('32. Subfolders (Collection & Decks), Assemble Deck to Collection & Disassemble Deck', () => {
  it('handles multi-level folder trees, breadcrumbs, cycle prevention, and safe reparenting on delete', () => {
    const folders = [
      { id: 'f_done', name: 'Finiti' },
      { id: 'f_wip', name: 'WIP' },
      { id: 'f_b3', name: 'Bracket 3', parentId: 'f_done' },
      { id: 'f_b4', name: 'Bracket 4', parentId: 'f_done' },
      { id: 'f_cedh_lite', name: 'High Power', parentId: 'f_b4' },
    ];

    assert.deepEqual(
      getDirectChildren(folders, null).map((f) => f.id),
      ['f_done', 'f_wip']
    );
    assert.deepEqual(
      getDirectChildren(folders, 'f_done').map((f) => f.id),
      ['f_b3', 'f_b4']
    );
    assert.deepEqual(
      Array.from(getSubtreeIds(folders, 'f_done')).sort(),
      ['f_b3', 'f_b4', 'f_cedh_lite', 'f_done']
    );
    assert.deepEqual(
      getFolderBreadcrumbs(folders, 'f_cedh_lite').map((f) => f.name),
      ['Finiti', 'Bracket 4', 'High Power']
    );
    assert.equal(getFolderPathLabel(folders, 'f_cedh_lite'), 'Finiti / Bracket 4 / High Power');

    // Cycle detection
    assert.equal(wouldCreateFolderCycle(folders, 'f_done', 'f_done'), true);
    assert.equal(wouldCreateFolderCycle(folders, 'f_done', 'f_cedh_lite'), true);
    assert.equal(wouldCreateFolderCycle(folders, 'f_b3', 'f_wip'), false);

    // Flattened options exclude edited subtree
    const opts = flattenFolderTreeOptions(folders, 'f_b4');
    assert.deepEqual(
      opts.map((o) => o.pathLabel),
      ['Finiti', 'Finiti / Bracket 3', 'WIP']
    );

    // Sanitize cyclic & dangling parent links
    const corrupted = [
      { id: 'a', name: 'A', parentId: 'b' },
      { id: 'b', name: 'B', parentId: 'a' },
      { id: 'c', name: 'C', parentId: 'missing' },
    ];
    const clean = sanitizeParentLinks(corrupted);
    assert.equal(clean.find((x) => x.id === 'a')?.parentId, undefined);
    assert.equal(clean.find((x) => x.id === 'b')?.parentId, undefined);
    assert.equal(clean.find((x) => x.id === 'c')?.parentId, undefined);

    // Deleting middle node reparents its children to grandparent
    const { remaining, fallbackParentId } = removeFolderAndReparentChildren(folders, 'f_b4');
    assert.equal(fallbackParentId, 'f_done');
    assert.equal(remaining.find((x) => x.id === 'f_cedh_lite')?.parentId, 'f_done');
  });

  it('plans deck assembly with exact printing priority, stack splitting, other-deck avoidance, and wishlist delta', () => {
    const deck = makeDeck({
      commander: makeDeckCard({
        id: 'dc_cmd',
        name: "Atraxa, Praetors' Voice",
        scryfallId: 'sc_atraxa_2xm',
        setCode: '2XM',
        collectorNumber: '190',
        foil: true,
        qty: 1,
      }),
      mainboard: [
        makeDeckCard({ id: 'dc_sol', name: 'Sol Ring', setCode: 'CMM', collectorNumber: '410', qty: 1 }),
        makeDeckCard({ id: 'dc_bolt', name: 'Lightning Bolt', qty: 2 }),
        makeDeckCard({ id: 'dc_rift', name: 'Cyclonic Rift', priceEur: 32, qty: 1 }),
      ],
      sideboard: [makeDeckCard({ id: 'dc_sw', name: 'Swords to Plowshares', qty: 1 })],
    });

    const collection: CardRecord[] = [
      // Stacked Sol Ring (qty 4) in main binder -> must split (leave 3, move 1)
      makeCard({ id: 'c_sol_stack', name: 'Sol Ring', setCode: 'CMM', collectorNumber: '410', qty: 4, albumId: 'album_main' }),
      // Wrong set Sol Ring in another deck -> should NOT be chosen
      makeCard({ id: 'c_sol_other_deck', name: 'Sol Ring', setCode: 'LCC', qty: 1, albumId: 'album_other_deck' }),
      // Exact Atraxa in trade binder (qty 1 -> whole record move)
      makeCard({ id: 'c_atraxa', name: "Atraxa, Praetors' Voice", scryfallId: 'sc_atraxa_2xm', setCode: '2XM', collectorNumber: '190', foil: true, qty: 1, albumId: 'album_trades' }),
      // Only 1 Lightning Bolt owned (inside another deck album) -> 1 moved (flagged fromOtherDeckAlbum), 1 missing
      makeCard({ id: 'c_bolt_other', name: 'Lightning Bolt', setCode: 'M11', qty: 1, albumId: 'album_other_deck' }),
      // Swords to Plowshares already in target album when reusing
      makeCard({ id: 'c_sw_already', name: 'Swords to Plowshares', setCode: 'CMR', qty: 1, albumId: 'album_atraxa' }),
    ];

    let seq = 0;
    const plan = planDeckAssemblyFromCollection({
      deck,
      collection,
      targetAlbumId: 'album_atraxa',
      otherDeckAlbumIds: new Set(['album_other_deck']),
      includeSideboard: true,
      idFactory: () => `split_${++seq}`,
    });

    assert.equal(plan.requestedTotalCopies, 6);
    assert.equal(plan.alreadyInTargetCopies, 1); // Swords already in album_atraxa
    assert.equal(plan.moveTotalCopies, 3); // Atraxa (1) + Sol Ring (1) + Lightning Bolt (1)
    assert.equal(plan.missingTotalCopies, 2); // 1 Lightning Bolt + 1 Cyclonic Rift

    // Sol Ring stack must be split cleanly: original row left with qty=3 in album_main, new split row with qty=1 in album_atraxa
    const bound = bindAssemblyPlanTargetAlbum(plan.cardsToUpsert, 'album_atraxa');
    const origSol = bound.find((c) => c.id === 'c_sol_stack');
    const splitSol = bound.find((c) => c.id === 'split_1');
    assert.equal(origSol?.albumId, 'album_main');
    assert.equal(origSol?.qty, 3);
    assert.equal(splitSol?.albumId, 'album_atraxa');
    assert.equal(splitSol?.qty, 1);

    // Atraxa whole-record move preserves ID
    const movedAtraxa = bound.find((c) => c.id === 'c_atraxa');
    assert.equal(movedAtraxa?.albumId, 'album_atraxa');
    assert.equal(movedAtraxa?.qty, 1);

    // Lightning Bolt move flagged as coming from another deck album
    const boltMove = plan.moves.find((m) => m.cardName === 'Lightning Bolt');
    assert.equal(boltMove?.fromOtherDeckAlbum, true);

    // Wishlist builder deduplicates existing wishlist item (Cyclonic Rift already in wish_main)
    const existingWl: WishlistRecord[] = [
      {
        id: 'w_existing',
        name: 'Cyclonic Rift',
        qty: 1,
        priceEur: 32,
        wishlistId: 'wish_main',
        addedAt: 1,
      },
    ];
    const { records, skippedAlreadyInWishlist } = buildMissingWishlistRecords(
      plan.missing,
      'wish_main',
      existingWl,
      () => `w_new_${++seq}`
    );
    assert.equal(skippedAlreadyInWishlist, 1);
    assert.equal(records.length, 1);
    assert.equal(records[0].name, 'Lightning Bolt');
    assert.equal(records[0].qty, 1);
  });

  it('executes subfolders, deck assembly (with wishlist), duplicateDeck unlink, and disassemble to "Da smistare" in Demo store', async () => {
    const store = useVaultStore.getState();
    store.enterDemoMode();

    try {
      // 1. Subfolders on DeckFolders
      const rootFolder = await useVaultStore.getState().addDeckFolder({ name: 'Finiti', color: '#10b981' });
      const childFolder = await useVaultStore
        .getState()
        .addDeckFolder({ name: 'Bracket 3', color: '#6366f1', parentId: rootFolder.id });
      assert.equal(childFolder.parentId, rootFolder.id);

      // Cycle guard on updateDeckFolder
      await useVaultStore.getState().updateDeckFolder({ ...rootFolder, parentId: childFolder.id });
      assert.equal(
        useVaultStore.getState().meta.deckFolders.find((f) => f.id === rootFolder.id)?.parentId,
        undefined
      );

      // 2. Subfolder container for decks inside Collection albums
      const decksParentAlbum = await useVaultStore
        .getState()
        .addAlbum({ name: 'Mazzi Montati', color: '#8b5cf6', icon: '📦' });

      const demoDeck = useVaultStore.getState().decks[0];
      assert.ok(demoDeck, 'Demo mode must have at least one deck');

      // 3. Assemble deck into a subfolder under "Mazzi Montati" + add missing to Wishlist
      const assembleRes = await useVaultStore.getState().assembleDeckToAlbum({
        deckId: demoDeck.id,
        newAlbum: {
          name: demoDeck.name,
          parentId: decksParentAlbum.id,
          color: '#6366f1',
          icon: '🃏',
        },
        includeSideboard: true,
        addMissingToWishlist: true,
      });

      assert.ok(assembleRes.albumId);
      assert.ok(assembleRes.movedCopies > 0, 'Demo deck should move owned demo cards into its new album');

      const createdDeckAlbum = useVaultStore
        .getState()
        .meta.albums.find((a) => a.id === assembleRes.albumId);
      assert.equal(createdDeckAlbum?.parentId, decksParentAlbum.id);

      const updatedDeck = useVaultStore.getState().decks.find((d) => d.id === demoDeck.id);
      assert.equal(updatedDeck?.linkedAlbumId, assembleRes.albumId);

      // Verify Command Tower stack (started with qty 4 in album_main) was split (not all 4 moved if deck needs 1)
      const cmdTowerInDeckAlbum = useVaultStore
        .getState()
        .collection.filter((c) => c.albumId === assembleRes.albumId && c.name === 'Command Tower')
        .reduce((s, c) => s + c.qty, 0);
      const cmdTowerInMain = useVaultStore
        .getState()
        .collection.filter((c) => c.albumId === 'album_main' && c.name === 'Command Tower')
        .reduce((s, c) => s + c.qty, 0);
      if (cmdTowerInDeckAlbum > 0) {
        assert.equal(cmdTowerInDeckAlbum + cmdTowerInMain, 4, 'Splitting a stack must conserve total copies');
        assert.ok(cmdTowerInMain >= 1, 'Remaining copies of stacked Command Tower must stay in album_main');
      }

      // 4. Duplicating the deck must NOT copy linkedAlbumId
      const cloned = await useVaultStore.getState().duplicateDeck(demoDeck.id);
      assert.ok(cloned);
      assert.equal(cloned?.linkedAlbumId, undefined);

      // 5. Disassemble deck -> auto-creates "Da smistare", moves all cards there, deletes empty deck album, keeps decklist!
      const disRes = await useVaultStore.getState().disassembleDeckAlbum({
        deckId: demoDeck.id,
        sourceAlbumId: assembleRes.albumId,
        createDefaultUnsortedAlbum: true,
        deleteEmptyDeckAlbum: true,
      });
      assert.equal(disRes.destinationAlbumName, DEFAULT_UNSORTED_ALBUM_NAME);
      assert.equal(disRes.movedCopies, assembleRes.movedCopies);
      assert.equal(disRes.deletedSourceAlbum, true);

      // Deck album deleted, cards now in "Da smistare", deck still exists with linkedAlbumId cleared
      assert.equal(
        useVaultStore.getState().meta.albums.some((a) => a.id === assembleRes.albumId),
        false
      );
      const cardsInUnsorted = useVaultStore
        .getState()
        .collection.filter((c) => c.albumId === disRes.destinationAlbumId)
        .reduce((s, c) => s + c.qty, 0);
      assert.equal(cardsInUnsorted, assembleRes.movedCopies);
      const deckAfterDisassemble = useVaultStore.getState().decks.find((d) => d.id === demoDeck.id);
      assert.ok(deckAfterDisassemble, 'Disassembling must keep the saved decklist intact');
      assert.equal(deckAfterDisassemble?.linkedAlbumId, undefined);

      // 6. Deleting root deckFolder reparents childFolder to root instead of losing it
      await useVaultStore.getState().deleteDeckFolder(rootFolder.id);
      const survivingChild = useVaultStore
        .getState()
        .meta.deckFolders.find((f) => f.id === childFolder.id);
      assert.ok(survivingChild);
      assert.equal(survivingChild?.parentId, undefined);
    } finally {
      useVaultStore.getState().exitDemoMode();
    }
  });

  it('sanitizes parentId and linkedAlbumId safely and enforces private-only linkedAlbumId in firestore.rules', () => {
    const metaPatch = sanitizeProfileMetaPatch({
      albums: [
        { id: 'a_root', name: 'Root' },
        { id: 'a_sub', name: 'Sub', parentId: 'a_root' },
        { id: 'a_bad', name: 'Bad', parentId: 'nonexistent' },
      ],
      deckFolders: [
        { id: 'f_root', name: 'Finiti' },
        { id: 'f_sub', name: 'Bracket 3', parentId: 'f_root' },
      ],
    });
    assert.equal(metaPatch.albums?.find((a) => a.id === 'a_sub')?.parentId, 'a_root');
    assert.equal(metaPatch.albums?.find((a) => a.id === 'a_bad')?.parentId, undefined);
    assert.equal(metaPatch.deckFolders?.find((f) => f.id === 'f_sub')?.parentId, 'f_root');

    const privDeck = sanitizeDeckForFirestore(
      makeDeck({ folderId: 'f_sub', linkedAlbumId: 'a_sub' })
    );
    assert.equal(privDeck.linkedAlbumId, 'a_sub');

    const pubDeck = sanitizeDeckForPublicShare(
      makeDeck({ folderId: 'f_sub', linkedAlbumId: 'a_sub', isPublic: true, shareId: 'sh_1' })
    );
    assert.equal((pubDeck as unknown as Record<string, unknown>).linkedAlbumId, undefined);
    assert.equal((pubDeck as unknown as Record<string, unknown>).folderId, undefined);

    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    assert.ok(rules.includes("'parentId'"), 'firestore.rules must allow parentId on profile albums/deckFolders');
    assert.ok(rules.includes("'linkedAlbumId'"), 'firestore.rules must allow linkedAlbumId on private user decks');
    // Ensure linkedAlbumId is NOT leaked into public/friend shared deck validator
    const sanitizedDeckSection = rules.slice(
      rules.indexOf('function isValidSanitizedDeckBody'),
      rules.indexOf('function profileMetaAllowedKeys')
    );
    assert.equal(
      sanitizedDeckSection.includes('linkedAlbumId'),
      false,
      'linkedAlbumId must remain private and forbidden on public_decks/friend_shares'
    );
    // P2-5: Verify [last] validation for albums/deckFolders/wishlists and no parentId on wishlists
    assert.ok(rules.includes('function isValidAlbumList('));
    assert.ok(rules.includes('function isValidDeckFolderList('));
    assert.ok(rules.includes('function isValidWishlistMetaList('));
    assert.ok(rules.includes('xs[xs.size() - 1]'), 'firestore.rules must validate [last] item on profile lists');
    const wishlistValidator = rules.slice(
      rules.indexOf('function isValidWishlistMetaItem'),
      rules.indexOf('function isValidAlbumList')
    );
    assert.equal(
      wishlistValidator.includes("'parentId'"),
      false,
      'wishlists do not support parentId and must reject it in firestore.rules'
    );
  });

  it('merges identical stacks atomically during assembly & disassemble, preserves DFC/multi-printing missing wishlist counts, and keeps empty album linked when deleteEmptyDeckAlbum=false', async () => {
    // 1. P1-1: buildMissingWishlistRecords handles 2 missing printings of same card + DFC front-face dedup
    const missingEntries = [
      { card: makeDeckCard({ id: 'm1', name: 'Lightning Bolt', setCode: 'M11' }), neededQty: 1, missingQty: 1 },
      { card: makeDeckCard({ id: 'm2', name: 'Lightning Bolt', setCode: 'STA' }), neededQty: 1, missingQty: 1 },
      {
        card: makeDeckCard({ id: 'm3', name: 'Valki, God of Lies // Tibalt, Cosmic Impostor' }),
        neededQty: 1,
        missingQty: 1,
      },
    ];
    const existingWl: WishlistRecord[] = [
      { id: 'w_valki', name: 'Valki, God of Lies', qty: 1, priceEur: 5, wishlistId: 'wish_main', addedAt: 1 },
      { id: 'w_bolt', name: 'Lightning Bolt', qty: 1, priceEur: 1, wishlistId: 'wish_main', addedAt: 1 },
    ];
    let wSeq = 0;
    const wlRes = buildMissingWishlistRecords(missingEntries, 'wish_main', existingWl, () => `w_${++wSeq}`);
    assert.equal(wlRes.skippedAlreadyInWishlist, 2, '1 Bolt + 1 Valki (DFC front-face) already covered');
    assert.equal(wlRes.records.length, 1, 'Second missing Lightning Bolt must still be added!');
    assert.equal(wlRes.records[0].name, 'Lightning Bolt');
    assert.equal(wlRes.records[0].qty, 1);

    // 2. P0-3 & P1-2: Whole-record move into an album with an identical stack merges & deletes source in 1 atomicGroup
    const deckMerge = makeDeck({
      mainboard: [makeDeckCard({ id: 'dc_isl', name: 'Island', setCode: 'DMU', collectorNumber: '278', qty: 2 })],
    });
    const colMerge: CardRecord[] = [
      makeCard({ id: 'c_isl_target', name: 'Island', setCode: 'DMU', collectorNumber: '278', qty: 1, albumId: 'album_deck' }),
      makeCard({ id: 'c_isl_main', name: 'Island', setCode: 'DMU', collectorNumber: '278', qty: 1, albumId: 'album_main' }),
    ];
    const mergePlan = planDeckAssemblyFromCollection({
      deck: deckMerge,
      collection: colMerge,
      targetAlbumId: 'album_deck',
    });
    assert.equal(mergePlan.alreadyInTargetCopies, 1);
    assert.equal(mergePlan.moveTotalCopies, 1);
    assert.deepEqual(mergePlan.cardIdsToDelete, ['c_isl_main']);
    assert.equal(mergePlan.cardsToUpsert.find((c) => c.id === 'c_isl_target')?.qty, 2);
    assert.equal(mergePlan.atomicGroups.length, 1);
    assert.deepEqual(mergePlan.atomicGroups[0].deleteIds, ['c_isl_main']);
    assert.equal(mergePlan.atomicGroups[0].upserts.length, 1);

    // 3. P1-2: planDisassembleMerge merges identical stacks back cleanly with zero duplicate rows
    const disMerge = planDisassembleMerge(
      [makeCard({ id: 'c_deck_sol', name: 'Sol Ring', setCode: 'CMM', collectorNumber: '410', qty: 1, albumId: 'album_deck' })],
      [makeCard({ id: 'c_main_sol', name: 'Sol Ring', setCode: 'CMM', collectorNumber: '410', qty: 3, albumId: 'album_main' })],
      'album_main'
    );
    assert.equal(disMerge.movedCopies, 1);
    assert.equal(disMerge.mergedStacksCount, 1);
    assert.deepEqual(disMerge.cardIdsToDelete, ['c_deck_sol']);
    assert.equal(disMerge.cardsToUpsert.find((c) => c.id === 'c_main_sol')?.qty, 4);

    // 4. P1-8 & P2-10: getDirectChildren handles cyclic arrays without losing root items, and CSV exports hierarchical album path
    const cyclic = [
      { id: 'x1', name: 'X1', parentId: 'x2' },
      { id: 'x2', name: 'X2', parentId: 'x1' },
    ];
    assert.equal(getDirectChildren(cyclic, null).length, 2);
    const csvOut = exportCollectionToCsv(
      [makeCard({ id: 'c_csv', name: 'Sol Ring', albumId: 'a_child' })],
      [
        { id: 'a_root', name: 'Mazzi Montati' },
        { id: 'a_child', name: 'Atraxa', parentId: 'a_root' },
      ]
    );
    assert.ok(csvOut.includes('Mazzi Montati / Atraxa'), `Expected hierarchical path in CSV, got: ${csvOut}`);

    // 5. Demo store: disassemble with deleteEmptyDeckAlbum=false keeps empty album linked & merges stacks back!
    const store = useVaultStore.getState();
    store.enterDemoMode();
    try {
      const demoDeck = useVaultStore.getState().decks[0];
      const assembled = await useVaultStore.getState().assembleDeckToAlbum({
        deckId: demoDeck.id,
        newAlbum: { name: 'Deck Reuse Test', color: '#6366f1' },
        includeSideboard: true,
        addMissingToWishlist: false,
      });
      const beforeRows = useVaultStore.getState().collection.length;
      const disKeep = await useVaultStore.getState().disassembleDeckAlbum({
        deckId: demoDeck.id,
        sourceAlbumId: assembled.albumId,
        destinationAlbumId: 'album_main',
        createDefaultUnsortedAlbum: false,
        deleteEmptyDeckAlbum: false,
      });
      assert.equal(disKeep.deletedSourceAlbum, false);
      // Empty album must remain linked to the deck per user preference #2
      assert.equal(
        useVaultStore.getState().decks.find((d) => d.id === demoDeck.id)?.linkedAlbumId,
        assembled.albumId
      );
      // Album still exists and is empty
      assert.equal(
        useVaultStore.getState().collection.filter((c) => c.albumId === assembled.albumId).length,
        0
      );
      // Merging split copies back into album_main should not grow row count
      assert.ok(useVaultStore.getState().collection.length <= beforeRows);

      // P2-4: Explicit non-existent targetAlbumId must throw instead of silently creating a duplicate album
      await assert.rejects(
        () =>
          useVaultStore.getState().assembleDeckToAlbum({
            deckId: demoDeck.id,
            targetAlbumId: 'album_does_not_exist',
          }),
        /non esiste più/
      );

      // Unlinked custom album disassemble (deckId omitted) moves cards into "Da smistare" and deletes empty album
      const legacyAlbum = await useVaultStore.getState().addAlbum({ name: 'Vecchio Mazzo Fisico' });
      await useVaultStore.getState().addCard({
        id: 'c_legacy_1',
        name: 'Arcane Signet',
        setCode: 'cmr',
        collectorNumber: '297',
        qty: 1,
        foil: false,
        condition: 'NM',
        language: 'EN',
        priceEur: 0.7,
        albumId: legacyAlbum.id,
        addedAt: 1,
        updatedAt: 1,
      });
      const legacyRes = await useVaultStore.getState().disassembleDeckAlbum({
        sourceAlbumId: legacyAlbum.id,
        createDefaultUnsortedAlbum: true,
        deleteEmptyDeckAlbum: true,
      });
      assert.equal(legacyRes.movedCopies, 1);
      assert.equal(legacyRes.destinationAlbumName, 'Da smistare');
      assert.equal(legacyRes.deletedSourceAlbum, true);
      assert.equal(
        useVaultStore.getState().meta.albums.some((a) => a.id === legacyAlbum.id),
        false
      );
    } finally {
      useVaultStore.getState().exitDemoMode();
    }
  });
});
