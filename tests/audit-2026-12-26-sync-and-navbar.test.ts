import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  shouldDeferRemoteSnapshot,
  shouldRecoverStreamFromServer,
} from '../src/store/useVaultStore';
import { computeVisibleDesktopNavCount } from '../src/lib/navbarLayout';

describe('33. Cloud Sync Hydration Recovery & Priority+ Desktop Navbar', () => {
  it('never drops initial stream hydration when IndexedDB has pending writes, while preserving anti-rubber-banding afterwards', () => {
    // Unhydrated initial snapshot with pending IndexedDB writes and 0 in-flight writes in this tab
    // MUST hydrate immediately so collection/wishlist/decks never stay empty ([]).
    assert.equal(shouldDeferRemoteSnapshot(0, true, 5000, 0, false), false);
    assert.equal(shouldDeferRemoteSnapshot(0, true, 5000, 4000, false), false);
    assert.equal(shouldDeferRemoteSnapshot(0, false, 5000, 0, false), false);

    // If a write IS actively in flight in this tab, still defer even before hydration completes
    assert.equal(shouldDeferRemoteSnapshot(1, true, 5000, 0, false), true);
    assert.equal(shouldDeferRemoteSnapshot(1, false, 5000, 0, false), true);

    // Once hydrated (default isStreamHydrated = true), anti-rubber-banding behaves identically to before
    assert.equal(shouldDeferRemoteSnapshot(1, false, 5000, 4000), true);
    assert.equal(shouldDeferRemoteSnapshot(0, true, 5000, 4000), true);
    assert.equal(shouldDeferRemoteSnapshot(0, false, 3500, 4000), true);
    assert.equal(shouldDeferRemoteSnapshot(0, false, 4500, 4000), false);
  });

  it('recovers empty or unhydrated Cloud streams during forceCloudSync without clobbering non-empty pending local edits', () => {
    // No pending writes on this stream -> always safe to refresh from server
    assert.equal(shouldRecoverStreamFromServer(false, true, 120, 125), true);
    assert.equal(shouldRecoverStreamFromServer(false, true, 0, 0), true);

    // Stream never hydrated yet (e.g. listener dropped initial snapshot) -> safe to recover from server
    assert.equal(shouldRecoverStreamFromServer(true, false, 0, 300), true);

    // Local collection is empty (0 cards) while Cloud has cards -> recover immediately!
    assert.equal(shouldRecoverStreamFromServer(true, true, 0, 240), true);

    // Non-empty local stream WITH pending writes (e.g. Mobile unsynced edits) -> NEVER overwrite!
    assert.equal(shouldRecoverStreamFromServer(true, true, 45, 40), false);
    assert.equal(shouldRecoverStreamFromServer(true, true, 45, 0), false);
  });

  it('re-emits full snapshots on hasPendingWrites true->false transitions, prevents priceSync/forceCloudSync deadlock, and gates auto-sync', () => {
    const root = process.cwd();

    // 1. firestoreVault.ts must track pending-write transitions so changes.length === 0 after hasPendingWrites=true never swallows data
    const vaultSrc = fs.readFileSync(path.join(root, 'src/lib/firestoreVault.ts'), 'utf8');
    assert.ok(vaultSrc.includes('let cardsHadPendingWrites = false;'));
    assert.ok(vaultSrc.includes('let wishHadPendingWrites = false;'));
    assert.ok(vaultSrc.includes('let decksHadPendingWrites = false;'));
    assert.ok(
      vaultSrc.includes('if (cardsInitialized && changes !== null && changes.length === 0 && !wasPending)'),
      'cards listener must replay full snapshot when transitioning out of hasPendingWrites'
    );
    assert.ok(
      vaultSrc.includes('if (wishInitialized && changes !== null && changes.length === 0 && !wasPending)'),
      'wishlist listener must replay full snapshot when transitioning out of hasPendingWrites'
    );
    assert.ok(
      vaultSrc.includes('if (decksInitialized && changes !== null && changes.length === 0 && !wasPending)'),
      'decks listener must replay full snapshot when transitioning out of hasPendingWrites'
    );

    // 2. firebase.ts reconnectFirestoreNetwork must always re-enable network in finally with bounded timeouts
    const fbSrc = fs.readFileSync(path.join(root, 'src/lib/firebase.ts'), 'utf8');
    assert.ok(fbSrc.includes('raceWithTimeout(disableNetwork(db)'), 'disableNetwork must be bounded');
    assert.ok(fbSrc.includes('raceWithTimeout(enableNetwork(db)'), 'enableNetwork must be bounded');

    // 3. useVaultStore.ts must not deadlock forceCloudSync behind runGlobalPriceSync and must guard bumpTodaySnapshot on streamHydrated.cards
    const storeSrc = fs.readFileSync(path.join(root, 'src/store/useVaultStore.ts'), 'utf8');
    const priceSyncStart = storeSrc.indexOf('runGlobalPriceSync: async');
    const priceSyncEnd = storeSrc.indexOf('updatePriceSettings: async');
    assert.ok(priceSyncStart > 0 && priceSyncEnd > priceSyncStart);
    const priceSyncBlock = storeSrc.slice(priceSyncStart, priceSyncEnd);
    assert.equal(
      priceSyncBlock.includes('activeCriticalOpsCount++'),
      false,
      'runGlobalPriceSync must not block forceCloudSync via activeCriticalOpsCount'
    );
    assert.ok(
      storeSrc.includes('if (s.user && (!s.metaHydrated || !streamHydrated.cards)) return;'),
      'bumpTodaySnapshot must wait until both meta and cards streams have hydrated'
    );

    // 4. GlobalKpiBar.tsx auto-sync 2h must wait until syncStatus === "synced" (or Demo) before firing
    const kpiSrc = fs.readFileSync(path.join(root, 'src/components/GlobalKpiBar.tsx'), 'utf8');
    assert.ok(
      kpiSrc.includes("canAutoSync: isDemo || (metaHydrated && syncStatus === 'synced')"),
      'GlobalKpiBar 2h auto-sync must only fire once Cloud sync is confirmed'
    );
  });

  it('computes exact Priority+ desktop nav counts so Importa / Esporta never overlaps header actions at any viewport width', () => {
    // Representative measured widths for:
    // [Home, Collezione, Mazzi, Ricerca, Wishlist, Arena, Companion, Statistiche, Importa / Esporta]
    const nineItems = [66, 92, 68, 74, 78, 68, 98, 94, 134];
    const tenItemsAdmin = [...nineItems, 62]; // + Live
    const moreBtnW = 68;
    const gapPx = 4;
    const safetyPx = 12;

    const totalWidth = (widths: number[], count: number) => {
      let sum = 0;
      for (let i = 0; i < count; i++) {
        sum += widths[i] + (i > 0 ? gapPx : 0);
      }
      if (count < widths.length) {
        sum += (count > 0 ? gapPx : 0) + moreBtnW;
      }
      return sum;
    };

    // Wide desktop (e.g. 1440px+ container with 850px nav room): all 9 items fit inline with no Altro button
    const wideCount = computeVisibleDesktopNavCount(nineItems, 850, moreBtnW, gapPx, safetyPx);
    assert.equal(wideCount, 9);
    assert.ok(totalWidth(nineItems, wideCount) <= 850 - safetyPx);

    // Same container when "In invio" badge widens actions by 40px (810px room): Importa / Esporta moves cleanly into Altro!
    const pendingCount = computeVisibleDesktopNavCount(nineItems, 810, moreBtnW, gapPx, safetyPx);
    assert.equal(pendingCount, 8);
    assert.ok(totalWidth(nineItems, pendingCount) <= 810 - safetyPx);

    // Admin with 10 items at 850px room: collapses tail into Altro instead of overflowing
    const adminCount = computeVisibleDesktopNavCount(tenItemsAdmin, 850, moreBtnW, gapPx, safetyPx);
    assert.ok(adminCount < 10);
    assert.ok(totalWidth(tenItemsAdmin, adminCount) <= 850 - safetyPx);

    // Sweep every desktop width from 300px to 1000px in 5px steps: rendered nav NEVER exceeds availableWidth - safetyPx!
    for (let avail = 300; avail <= 1000; avail += 5) {
      for (const list of [nineItems, tenItemsAdmin]) {
        const c = computeVisibleDesktopNavCount(list, avail, moreBtnW, gapPx, safetyPx);
        assert.ok(c >= 0 && c <= list.length);
        assert.ok(
          totalWidth(list, c) <= avail - safetyPx,
          `Overlap detected at availableWidth=${avail}: count=${c}, used=${totalWidth(list, c)} > ${avail - safetyPx}`
        );
      }
    }

    // Verify Layout.tsx uses Priority+ measurement without ARIA application-menu anti-patterns on site nav
    const layoutSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/Layout.tsx'), 'utf8');
    assert.ok(layoutSrc.includes('computeVisibleDesktopNavCount'));
    assert.ok(layoutSrc.includes('new ResizeObserver'));
    assert.equal(layoutSrc.includes('aria-haspopup="menu"'), false);
    assert.equal(layoutSrc.includes('role="menuitem"'), false);
  });

  it('keeps every Firestore domain validator safely below Cloud Firestore 1,000-expression CEL ceiling', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');

    const extractFn = (name: string): string | null => {
      const idx = rules.indexOf(`function ${name}(`);
      if (idx < 0) return null;
      let depth = 0;
      const start = rules.indexOf('{', idx);
      for (let i = start; i < rules.length; i++) {
        if (rules[i] === '{') depth++;
        else if (rules[i] === '}') {
          depth--;
          if (depth === 0) return rules.slice(idx, i + 1);
        }
      }
      return null;
    };

    const BUILTIN_METHODS = new Set([
      'get', 'size', 'keys', 'hasOnly', 'hasAll', 'hasAny', 'matches', 'diff',
      'affectedKeys', 'lower', 'split', 'toMillis', 'floor', 'value', 'int',
      'exists', 'existsAfter', 'getAfter', 'join', 'concat', 'removeAll', 'toSet',
      'intersection', 'abs',
    ]);

    const countCelExprs = (fnName: string, stack = new Set<string>()): number => {
      if (stack.has(fnName)) return 0;
      const body = extractFn(fnName);
      if (!body) return 0;
      stack.add(fnName);
      const inner = body.slice(body.indexOf('{') + 1, -1).replace(/\/\/[^\n]*/g, '');
      const re = /"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b\d+\b|\b[A-Za-z_][A-Za-z0-9_]*\b|&&|\|\||==|!=|<=|>=|<|>|\+|-|!|\.|\[/g;
      let count = 0;
      let tok: RegExpExecArray | null;
      while ((tok = re.exec(inner)) !== null) {
        if (tok[0] === 'return' || tok[0] === 'let') continue;
        count += 1;
      }
      const callRe = /\b([a-z][A-Za-z0-9_]*)\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = callRe.exec(inner)) !== null) {
        const callee = m[1];
        if (BUILTIN_METHODS.has(callee)) continue;
        if (m.index > 0 && inner[m.index - 1] === '.') continue;
        count += countCelExprs(callee, new Set(stack));
      }
      return count;
    };

    const criticalValidators = [
      'isValidDeck',
      'validPublicSharePayload',
      'isValidFriendDeckShare',
      'isValidSanitizedDeckBody',
      'isValidCardItem',
      'isValidWishlistItem',
      'isValidCompanionState',
      'isValidProfileMeta',
    ];
    for (const fn of criticalValidators) {
      const exprs = countCelExprs(fn);
      assert.ok(
        exprs > 0 && exprs <= 800,
        `Firestore validator ${fn} estimated at ${exprs} CEL expressions (must stay <= 800 to avoid 1,000-expression runtime permission-denied)`
      );
    }
  });
});
