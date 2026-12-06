import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  FRIEND_CODE_REGEX,
  buildDecksIndexPayload,
  buildFriendInviteUrl,
  buildFriendshipPairId,
  buildTradeBinderPayload,
  buildWishlistSharePayload,
  computeAllTradeMatches,
  computeFriendTradeMatches,
  computeSharedDecksFingerprint,
  computeTradeBinderFingerprint,
  computeWishlistFingerprint,
  generateFriendCode,
  getOtherFriendName,
  getOtherFriendUid,
  isDeckVisibleToFriends,
  isValidFriendCode,
  normalizeFriendCode,
  parseInviteCodeFromSearch,
} from '../src/lib/tradeMatch';
import {
  DEFAULT_ALBUMS,
  DEFAULT_PROFILE_META,
  normalizeBackupOrV1Data,
  sanitizeDeckForFirestore,
  sanitizeDeckForPublicShare,
} from '../src/lib/firestoreVault';
import type { CardRecord, DeckRecord, WishlistRecord } from '../src/types/mtg';
import type { FriendBundleData, FriendshipRecord } from '../src/types/friends';

describe('20. Friends List, Invite Codes, Privacy Snapshots & Trade Match Engine', () => {
  it('generates, normalizes, validates Friend Codes and parses invite URLs safely', () => {
    for (let i = 0; i < 20; i++) {
      const code = generateFriendCode();
      assert.match(code, FRIEND_CODE_REGEX);
      assert.equal(/[01IOL]/.test(code.slice(3)), false, `Ambiguous char found in ${code}`);
      assert.equal(isValidFriendCode(code), true);
    }

    assert.equal(normalizeFriendCode('  av-7k4m-9p2x '), 'AV-7K4M-9P2X');
    assert.equal(normalizeFriendCode('7k4m9p2x'), 'AV-7K4M-9P2X');
    assert.equal(normalizeFriendCode('av7k4m9p2x'), 'AV-7K4M-9P2X');
    assert.equal(isValidFriendCode('AV-7K4M-9P2X'), true);
    assert.equal(isValidFriendCode('AV-0O1I-L234'), false);
    assert.equal(isValidFriendCode('AV-SHORT'), false);
    assert.equal(isValidFriendCode('../../../etc'), false);

    const url = buildFriendInviteUrl('7k4m9p2x', 'https://arcanevault.example');
    assert.equal(url, 'https://arcanevault.example/friends?invite=AV-7K4M-9P2X');
    assert.equal(parseInviteCodeFromSearch('?invite=av-7k4m-9p2x'), 'AV-7K4M-9P2X');
    assert.equal(parseInviteCodeFromSearch('?code=7k4m9p2x'), 'AV-7K4M-9P2X');
    assert.equal(parseInviteCodeFromSearch('?invite=INVALID'), null);
  });

  it('builds deterministic sorted friendship pairIds and rejects self-friendships', () => {
    assert.equal(buildFriendshipPairId('uid_zeta', 'uid_alpha'), 'uid_alpha_uid_zeta');
    assert.equal(buildFriendshipPairId('uid_alpha', 'uid_zeta'), 'uid_alpha_uid_zeta');
    assert.throws(() => buildFriendshipPairId('uid_same', 'uid_same'));
    assert.throws(() => buildFriendshipPairId('', 'uid_b'));

    const fsRecord: FriendshipRecord = {
      pairId: 'uid_a_uid_b',
      users: ['uid_a', 'uid_b'],
      requesterUid: 'uid_b',
      recipientUid: 'uid_a',
      status: 'accepted',
      blockedBy: '',
      requesterName: 'Marco',
      recipientName: 'Riccardo',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    assert.equal(getOtherFriendUid(fsRecord, 'uid_a'), 'uid_b');
    assert.equal(getOtherFriendUid(fsRecord, 'uid_b'), 'uid_a');
    assert.equal(getOtherFriendName(fsRecord, 'uid_a'), 'Marco');
    assert.equal(getOtherFriendName(fsRecord, 'uid_b'), 'Riccardo');
  });

  it('builds privacy-safe Trade Binder, Wishlist, and Decks Index snapshots stripping private data', () => {
    const cards: CardRecord[] = [
      {
        id: 'c_private',
        name: 'Black Lotus',
        setCode: 'LEA',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 50000,
        initialPrice: 1000,
        notes: 'Segreto nel caveau',
        albumId: 'album_main',
        addedAt: Date.now(),
      },
      {
        id: 'c_trade',
        name: 'Rhystic Study',
        printedName: 'Studio Ristico',
        setCode: 'WOT',
        setName: 'Wilds of Eldraine',
        foil: true,
        condition: 'NM',
        language: 'EN',
        qty: 2,
        priceEur: 42.5,
        initialPrice: 20,
        previousPriceEur: 38,
        notes: 'Non scendere sotto 40 euro',
        image: 'http://insecure.example/bad.jpg',
        albumId: 'album_trades',
        addedAt: Date.now(),
      },
    ];

    const tradePayload = buildTradeBinderPayload('uid_owner', cards, DEFAULT_ALBUMS, 'album_trades');
    assert.equal(tradePayload.items.length, 1);
    assert.equal(tradePayload.items[0].name, 'Rhystic Study');
    assert.equal(tradePayload.totalCopies, 2);
    assert.equal(tradePayload.albumName, 'Trade Binder');
    assert.equal('notes' in tradePayload.items[0], false);
    assert.equal('initialPrice' in tradePayload.items[0], false);
    assert.equal('previousPriceEur' in tradePayload.items[0], false);
    assert.equal(tradePayload.items[0].image, undefined, 'Cleartext http:// URL must be stripped');

    const wishlist: WishlistRecord[] = [
      {
        id: 'w_low',
        name: 'Sol Ring',
        qty: 1,
        priceEur: 1.5,
        initialPrice: 2,
        targetPriceEur: 0.9,
        notes: 'Solo se sotto 1 euro',
        wishlistId: 'wish_main',
        priority: 'bassa',
        addedAt: Date.now(),
      },
      {
        id: 'w_high',
        name: 'Cyclonic Rift',
        setCode: 'RVR',
        qty: 1,
        priceEur: 28,
        targetPriceEur: 22,
        notes: 'Urgenza torneo',
        wishlistId: 'wish_main',
        priority: 'alta',
        addedAt: Date.now(),
      },
    ];

    const wishPayload = buildWishlistSharePayload('uid_owner', wishlist);
    assert.equal(wishPayload.items.length, 2);
    assert.equal(wishPayload.items[0].name, 'Cyclonic Rift', 'High priority items must sort first');
    assert.equal('notes' in wishPayload.items[0], false);
    assert.equal('targetPriceEur' in wishPayload.items[0], false);
    assert.equal('initialPrice' in wishPayload.items[0], false);

    const decks: DeckRecord[] = [
      {
        id: 'd_priv',
        name: 'Secret Brew',
        format: 'Commander',
        mainboard: [],
        sideboard: [],
        maybeboard: [],
        isPublic: false,
        shareWithFriends: false,
        createdAt: 1,
        updatedAt: 10,
      },
      {
        id: 'd_friends',
        name: 'Playgroup Atraxa',
        format: 'Commander',
        commander: { id: 'cmd', name: "Atraxa, Praetors' Voice", qty: 1, priceEur: 20, isCommander: true },
        mainboard: [{ id: 'm1', name: 'Sol Ring', qty: 1, priceEur: 1.5 }],
        sideboard: [],
        maybeboard: [],
        isPublic: false,
        shareWithFriends: true,
        shareId: 'stale_id_ignored_when_not_public',
        createdAt: 1,
        updatedAt: 20,
      },
      {
        id: 'd_pub',
        name: 'Public Modern Burn',
        format: 'Modern',
        mainboard: [{ id: 'm2', name: 'Lightning Bolt', qty: 4, priceEur: 2 }],
        sideboard: [],
        maybeboard: [],
        isPublic: true,
        shareId: 'share_abc123',
        createdAt: 1,
        updatedAt: 30,
      },
    ];

    assert.equal(isDeckVisibleToFriends(decks[0]), false);
    assert.equal(isDeckVisibleToFriends(decks[1]), true);
    assert.equal(isDeckVisibleToFriends(decks[2]), true);

    const index = buildDecksIndexPayload('uid_owner', decks);
    assert.equal(index.decks.length, 2);
    assert.equal(index.decks[0].id, 'd_pub');
    assert.equal(index.decks[1].id, 'd_friends');
    assert.equal(index.decks[1].totalCards, 2);
    assert.equal(index.decks[1].estimatedValueEur, 21.5);
    assert.equal(index.decks[1].shareId, undefined);

    // sanitizeDeckForFirestore keeps shareWithFriends; sanitizeDeckForPublicShare omits it; backup restore resets it
    const sanitized = sanitizeDeckForFirestore(decks[1]);
    assert.equal(sanitized.shareWithFriends, true);
    const pubSanitized = sanitizeDeckForPublicShare(decks[1]);
    assert.equal('shareWithFriends' in pubSanitized, false);
    const restored = normalizeBackupOrV1Data({ decks: [decks[1]] }, DEFAULT_PROFILE_META());
    assert.equal(restored.decks[0].shareWithFriends, false);
  });

  it('computes two-way Trade Matches (including DFC/split front-face matching, mutual detection, and privacy gates)', () => {
    const myTrade: CardRecord[] = [
      {
        id: 'mt1',
        name: 'Fire // Ice',
        setCode: 'MH2',
        foil: false,
        condition: 'NM',
        qty: 2,
        priceEur: 1.2,
        albumId: 'album_trades',
        addedAt: Date.now(),
      },
      {
        id: 'mt2',
        name: 'Smothering Tithe',
        setCode: 'CMM',
        foil: true,
        condition: 'NM',
        qty: 1,
        priceEur: 25,
        albumId: 'album_trades',
        addedAt: Date.now(),
      },
    ];
    const myWish: WishlistRecord[] = [
      {
        id: 'mw1',
        name: 'Cyclonic Rift',
        setCode: 'RVR',
        foil: false,
        qty: 1,
        priceEur: 28,
        wishlistId: 'wish_main',
        priority: 'alta',
        addedAt: Date.now(),
      },
    ];

    const match = computeFriendTradeMatches({
      friendUid: 'uid_marco',
      friendName: 'Marco',
      myTradeBinder: myTrade,
      myWishlist: myWish,
      friendTradeBinder: [
        {
          id: 'ft1',
          name: 'Cyclonic Rift',
          setCode: 'RVR',
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 27.5,
        },
      ],
      friendWishlist: [
        {
          id: 'fw1',
          name: 'Fire',
          qty: 1,
          priceEur: 1.2,
          priority: 'media',
        },
        {
          id: 'fw2',
          name: 'Smothering Tithe',
          setCode: 'CMM',
          foil: true,
          qty: 1,
          priceEur: 25,
          priority: 'alta',
        },
      ],
    });

    assert.equal(match.isMutualMatch, true);
    assert.equal(match.friendHasForMe.length, 1);
    assert.equal(match.friendHasForMe[0].exactPrintMatch, true);
    assert.equal(match.iHaveForFriend.length, 2);
    assert.equal(match.iHaveForFriend[0].cardName, 'Smothering Tithe');
    assert.equal(match.iHaveForFriend[1].cardName, 'Fire // Ice');
    assert.equal(match.totalValueFriendHasEur, 27.5);
    assert.equal(match.totalValueIHaveEur, 26.2);

    // Privacy gate check in computeAllTradeMatches
    const accepted: FriendshipRecord[] = [
      {
        pairId: 'me_uid_marco',
        users: ['me', 'uid_marco'],
        requesterUid: 'me',
        recipientUid: 'uid_marco',
        status: 'accepted',
        blockedBy: '',
        requesterName: 'Me',
        recipientName: 'Marco',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const hiddenBundles: Record<string, FriendBundleData> = {
      uid_marco: {
        profile: {
          uid: 'uid_marco',
          displayName: 'Marco',
          friendCode: 'AV-7K4M-9P2X',
          bio: '',
          favoriteFormats: [],
          shareDecks: false,
          shareTradeBinder: false,
          shareWishlist: false,
          tradeBinderAlbumId: 'album_trades',
          sharedDecksCount: 0,
          sharedTradeCount: 0,
          sharedWishlistCount: 0,
          updatedAt: 1,
        },
        decksIndex: null,
        tradeBinder: {
          ownerUid: 'uid_marco',
          albumName: 'Trade Binder',
          items: [{ id: 'x', name: 'Cyclonic Rift', setCode: 'RVR', foil: false, condition: 'NM', qty: 1, priceEur: 28 }],
          totalCopies: 1,
          updatedAt: 1,
        },
        wishlist: null,
        loadedAt: 1,
      },
    };
    const allHidden = computeAllTradeMatches({
      myUid: 'me',
      acceptedFriendships: accepted,
      friendBundles: hiddenBundles,
      myTradeBinder: myTrade,
      myWishlist: myWish,
    });
    assert.equal(allHidden.length, 0, 'Must not surface trades when friend privacy flag is false');

    // Fingerprints change when quantities/visibility change
    const fp1 = computeTradeBinderFingerprint(myTrade, DEFAULT_ALBUMS, 'album_trades');
    const fp2 = computeTradeBinderFingerprint(
      myTrade.map((c, i) => (i === 0 ? { ...c, qty: 3 } : c)),
      DEFAULT_ALBUMS,
      'album_trades'
    );
    assert.notEqual(fp1, fp2);
    assert.notEqual(
      computeWishlistFingerprint(myWish),
      computeWishlistFingerprint([{ ...myWish[0], priority: 'bassa' }])
    );
    assert.equal(computeSharedDecksFingerprint([], 'Riccardo'), 'Riccardo|');
  });

  it('enforces hardened Friends Firestore security rules without breaking existing invariants', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    assert.ok(rules.includes('match /friend_codes/{code}'), 'Missing friend_codes rule');
    assert.ok(rules.includes('match /friendships/{pairId}'), 'Missing friendships rule');
    assert.ok(rules.includes('match /friend_profiles/{userId}'), 'Missing friend_profiles rule');
    assert.ok(
      rules.includes('match /friend_shares/{userId}/payloads/{payloadType}'),
      'Missing friend_shares payloads rule'
    );
    assert.ok(
      rules.includes('match /friend_shares/{userId}/decks/{deckId}'),
      'Missing friend_shares decks rule'
    );
    assert.ok(rules.includes("'shareWithFriends'"), 'Missing shareWithFriends allowlist on decks');
    assert.ok(rules.includes('isAcceptedFriend'), 'Missing accepted-friendship verifier');
    assert.equal(rules.includes('https?://'), false, 'Cleartext http:// regex forbidden in firestore.rules');
  });
});
