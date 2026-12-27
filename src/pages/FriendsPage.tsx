import React, { Suspense, lazy, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeftRight,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Crown,
  ExternalLink,
  Flame,
  Layers,
  Link2,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  Send,
  Shield,
  Sparkles,
  Star,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions } from '../lib/folderTree';
import { useFriendsStore } from '../store/useFriendsStore';
import { fetchFriendFullDeck } from '../lib/friendsService';
import {
  ALLOWED_FRIEND_FORMATS,
  buildFriendInviteUrl,
  clearPendingFriendInvite,
  computeAllTradeMatches,
  computeCappedTradeMatchesTotalEur,
  computeFriendTradeMatches,
  getOtherFriendName,
  getOtherFriendUid,
  isDeckVisibleToFriends,
  isValidFriendCode,
  normalizeFriendCode,
  parseInviteCodeFromSearch,
  readPendingFriendInvite,
  resolveEffectiveTradeBinderAlbumId,
} from '../lib/tradeMatch';
import {
  buildCardmarketSearchUrl,
  formatEur,
  getCardImageUrl,
  getFallbackCardSvg,
  handleCardImgError,
  normalizeCardName,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import { ColorIdentityPips } from '../components/ManaSymbol';
import { ConfirmModal } from '../components/ConfirmModal';
const DeckCompareModal = lazy(() =>
  import('../components/DeckCompareModal').then((m) => ({ default: m.DeckCompareModal }))
);
const FriendDeckPreviewModal = lazy(() =>
  import('../components/FriendDeckPreviewModal').then((m) => ({ default: m.FriendDeckPreviewModal }))
);
const PrivacyAccountModal = lazy(() =>
  import('../components/PrivacyAccountModal').then((m) => ({ default: m.PrivacyAccountModal }))
);
import type { DeckFormat } from '../types/mtg';
import type {
  FriendCodeRecord,
  FriendFullDeckShare,
  FriendSharedDeckSummary,
  FriendTradeMatchSummary,
  FriendshipRecord,
} from '../types/friends';

type FriendsTab = 'friends' | 'trades' | 'requests' | 'privacy';
type FriendDetailTab = 'decks' | 'trade' | 'wishlist';

function extractCodeFromAnyInput(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('?') || trimmed.includes('invite=') || trimmed.includes('code=')) {
    const idx = trimmed.indexOf('?');
    const search = idx >= 0 ? trimmed.slice(idx) : `?${trimmed}`;
    const parsed = parseInviteCodeFromSearch(search);
    if (parsed) return parsed;
  }
  return normalizeFriendCode(trimmed);
}

function getInitials(name: string): string {
  const parts = (name || 'C').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || 'C').slice(0, 2).toUpperCase();
}

export const FriendsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaAlbums = useVaultStore((s) => s.meta.albums);
  const metaAlbumTreeOptions = useMemo(() => flattenFolderTreeOptions(metaAlbums), [metaAlbums]);
  const metaDisplayName = useVaultStore((s) => s.meta.displayName);
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);
  const exitDemoMode = useVaultStore((s) => s.exitDemoMode);
  const toggleDeckFriendsShare = useVaultStore((s) => s.toggleDeckFriendsShare);
  const addToast = useVaultStore((s) => s.addToast);

  const myProfile = useFriendsStore((s) => s.myProfile);
  const profileLoaded = useFriendsStore((s) => s.profileLoaded);
  const profileError = useFriendsStore((s) => s.profileError);
  const friendships = useFriendsStore((s) => s.friendships);
  const friendshipsLoaded = useFriendsStore((s) => s.friendshipsLoaded);
  const friendBundles = useFriendsStore((s) => s.friendBundles);
  const loadingBundles = useFriendsStore((s) => s.loadingBundles);
  const ensureProfile = useFriendsStore((s) => s.ensureProfile);
  const regenerateCode = useFriendsStore((s) => s.regenerateCode);
  const lookupCode = useFriendsStore((s) => s.lookupCode);
  const sendRequest = useFriendsStore((s) => s.sendRequest);
  const acceptRequest = useFriendsStore((s) => s.acceptRequest);
  const declineOrRemove = useFriendsStore((s) => s.declineOrRemove);
  const blockUser = useFriendsStore((s) => s.blockUser);
  const updatePrivacy = useFriendsStore((s) => s.updatePrivacy);
  const syncShares = useFriendsStore((s) => s.syncShares);
  const loadFriendBundle = useFriendsStore((s) => s.loadFriendBundle);
  const loadAllAcceptedFriendBundles = useFriendsStore((s) => s.loadAllAcceptedFriendBundles);

  const [activeTab, setActiveTab] = useState<FriendsTab>('friends');
  const [selectedFriendUid, setSelectedFriendUid] = useState<string | null>(null);
  const [friendDetailTab, setFriendDetailTab] = useState<FriendDetailTab>('decks');
  const [detailSearch, setDetailSearch] = useState('');
  const deferredDetailSearch = useDeferredValue(detailSearch);
  const [tradeVisibleCount, setTradeVisibleCount] = useState(60);
  const [wishlistVisibleCount, setWishlistVisibleCount] = useState(60);

  // Invite & add friend state
  const [codeInput, setCodeInput] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [resolvedTarget, setResolvedTarget] = useState<FriendCodeRecord | null>(null);
  const [sendingRequest, setSendingRequest] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [initBusy, setInitBusy] = useState(false);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [deckShareBusyId, setDeckShareBusyId] = useState<string | null>(null);
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);

  // Trade match filters
  const [tradeOnlyMutual, setTradeOnlyMutual] = useState(false);
  const [tradeSearch, setTradeSearch] = useState('');
  const deferredTradeSearch = useDeferredValue(tradeSearch);
  const [loadingAllTrades, setLoadingAllTrades] = useState(false);
  const [expandedTradeCols, setExpandedTradeCols] = useState<Record<string, boolean>>({});

  // Profile editor draft
  const [bioDraft, setBioDraft] = useState('');
  const [formatsDraft, setFormatsDraft] = useState<DeckFormat[]>([]);
  const [savingBio, setSavingBio] = useState(false);

  // Modals
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [previewDeckOpen, setPreviewDeckOpen] = useState(false);
  const [previewDeckLoading, setPreviewDeckLoading] = useState(false);
  const [previewDeckShare, setPreviewDeckShare] = useState<FriendFullDeckShare | null>(null);
  const [compareTarget, setCompareTarget] = useState<FriendFullDeckShare | null>(null);

  const codeInputId = useId();
  const codeHintId = useId();
  const bioInputId = useId();
  const tradeAlbumSelectId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const initAttemptedUidRef = useRef<string | null>(null);
  const seenProfileUidRef = useRef<string | null>(null);
  const profileDirtyRef = useRef(false);
  const lastProfileUidRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const inviteLookupReqRef = useRef(0);
  const previewDeckReqRef = useRef(0);
  const copyCodeTimerRef = useRef<number | null>(null);
  const copyLinkTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyCodeTimerRef.current !== null) window.clearTimeout(copyCodeTimerRef.current);
      if (copyLinkTimerRef.current !== null) window.clearTimeout(copyLinkTimerRef.current);
    };
  }, []);

  const isVerified = !isDemo && Boolean(user) && emailVerified;
  const myUid = user?.uid || '';
  const myName = metaDisplayName || user?.displayName || 'Collezionista';
  const albumCardCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of collection) {
      counts.set(c.albumId, (counts.get(c.albumId) || 0) + 1);
    }
    return counts;
  }, [collection]);

  // Sync bio & formats draft when profile loads, without clobbering unsaved local edits on snapshot ticks
  useEffect(() => {
    if (!myProfile) {
      if (lastProfileUidRef.current !== null) {
        lastProfileUidRef.current = null;
        profileDirtyRef.current = false;
      }
      return;
    }
    seenProfileUidRef.current = myProfile.uid;
    setInitBusy(false);
    const uidChanged = lastProfileUidRef.current !== myProfile.uid;
    if (uidChanged || !profileDirtyRef.current) {
      lastProfileUidRef.current = myProfile.uid;
      profileDirtyRef.current = false;
      setBioDraft(myProfile.bio || '');
      setFormatsDraft(myProfile.favoriteFormats || []);
    }
  }, [myProfile]);

  // Lazy-initialize friend profile & code when a verified user visits /friends
  // Guards against Firestore transient errors (profileError) and post-deletion auto-recreation (seenProfileUidRef)
  useEffect(() => {
    if (!isVerified || !user || !profileLoaded || profileError || myProfile) {
      if (myProfile || profileError || !isVerified) setInitBusy(false);
      return;
    }
    if (seenProfileUidRef.current === user.uid) return;
    if (initAttemptedUidRef.current === user.uid) return;
    initAttemptedUidRef.current = user.uid;
    setInitBusy(true);
    void ensureProfile(user.uid, myName)
      .catch(() => {
        if (!mountedRef.current) return;
        initAttemptedUidRef.current = null;
        addToast('Impossibile inizializzare il Codice Amico. Controlla la connessione.', 'error');
      })
      .finally(() => {
        if (mountedRef.current) setInitBusy(false);
      });
  }, [isVerified, user, profileLoaded, profileError, myProfile, ensureProfile, myName, addToast]);

  // Resolve invite link (?invite=AV-XXXX-XXXX) or pending post-login invite (sessionStorage / localStorage).
  // Uses an incremental request ref + mountedRef so stripping ?invite via setSearchParams never cancels the lookup!
  useEffect(() => {
    if (!isVerified || !user) return;
    let inviteCode = parseInviteCodeFromSearch(searchParams.toString());
    if (!inviteCode) {
      inviteCode = readPendingFriendInvite();
    }
    if (!inviteCode) return;

    clearPendingFriendInvite();
    if (searchParams.has('invite') || searchParams.has('code')) {
      const next = new URLSearchParams(searchParams);
      next.delete('invite');
      next.delete('code');
      setSearchParams(next, { replace: true });
    }

    const reqId = ++inviteLookupReqRef.current;
    const currentUid = user.uid;
    setCodeInput(inviteCode);
    setLookupBusy(true);
    setLookupError(null);
    void lookupCode(inviteCode)
      .then((found) => {
        if (!mountedRef.current || inviteLookupReqRef.current !== reqId) return;
        if (!found) {
          setLookupError(`Codice invito "${inviteCode}" non trovato o scaduto.`);
        } else if (found.uid === currentUid) {
          setLookupError('Questo è il tuo Codice Amico personale!');
        } else {
          setResolvedTarget(found);
        }
      })
      .catch(() => {
        if (mountedRef.current && inviteLookupReqRef.current === reqId) {
          setLookupError('Errore durante la verifica del link invito.');
        }
      })
      .finally(() => {
        if (mountedRef.current && inviteLookupReqRef.current === reqId) {
          setLookupBusy(false);
        }
      });
  }, [isVerified, user, searchParams, setSearchParams, lookupCode]);

  // Partition friendships
  const acceptedFriendships = useMemo(
    () => friendships.filter((f) => f.status === 'accepted'),
    [friendships]
  );
  const incomingRequests = useMemo(
    () => friendships.filter((f) => f.status === 'pending' && f.recipientUid === myUid),
    [friendships, myUid]
  );
  const outgoingRequests = useMemo(
    () => friendships.filter((f) => f.status === 'pending' && f.requesterUid === myUid),
    [friendships, myUid]
  );
  const blockedByMe = useMemo(
    () => friendships.filter((f) => f.status === 'blocked' && f.blockedBy === myUid),
    [friendships, myUid]
  );

  // Keep selectedFriendUid valid
  useEffect(() => {
    if (!acceptedFriendships.length) {
      setSelectedFriendUid(null);
      return;
    }
    const stillValid =
      selectedFriendUid &&
      acceptedFriendships.some((f) => getOtherFriendUid(f, myUid) === selectedFriendUid);
    if (!stillValid) {
      setSelectedFriendUid(getOtherFriendUid(acceptedFriendships[0], myUid));
    }
  }, [acceptedFriendships, myUid, selectedFriendUid]);

  // Load selected friend's bundle
  useEffect(() => {
    if (!isVerified || !selectedFriendUid) return;
    void loadFriendBundle(selectedFriendUid);
  }, [isVerified, selectedFriendUid, loadFriendBundle]);

  // Preload accepted friends' bundles ONLY when opening Trade Match tab (Friends tab loads selected friend on demand)
  const [tradeMatchVisibleCount, setTradeMatchVisibleCount] = useState(12);
  useEffect(() => {
    if (!isVerified || !myUid || !acceptedFriendships.length) return;
    if (activeTab === 'trades') {
      void loadAllAcceptedFriendBundles(myUid);
    }
  }, [isVerified, myUid, activeTab, acceptedFriendships.length, loadAllAcceptedFriendBundles]);

  const myTradeAlbumId = useMemo(
    () => resolveEffectiveTradeBinderAlbumId(metaAlbums, myProfile?.tradeBinderAlbumId).albumId,
    [metaAlbums, myProfile?.tradeBinderAlbumId]
  );
  const myTradeBinderCards = useMemo(
    () => collection.filter((c) => c.albumId === myTradeAlbumId && (c.qty || 0) > 0),
    [collection, myTradeAlbumId]
  );
  const myOwnedNamesSet = useMemo(() => {
    const s = new Set<string>();
    for (const c of collection) {
      if ((c.qty || 0) <= 0) continue;
      s.add(normalizeCardName(c.name));
      if (c.name.includes('//')) s.add(normalizeCardName(c.name.split('//')[0]));
    }
    return s;
  }, [collection]);
  const myTradeNamesSet = useMemo(() => {
    const s = new Set<string>();
    for (const c of myTradeBinderCards) {
      s.add(normalizeCardName(c.name));
      if (c.name.includes('//')) s.add(normalizeCardName(c.name.split('//')[0]));
    }
    return s;
  }, [myTradeBinderCards]);
  const myWishlistNamesSet = useMemo(() => {
    const s = new Set<string>();
    for (const w of wishlist) {
      s.add(normalizeCardName(w.name));
      if (w.name.includes('//')) s.add(normalizeCardName(w.name.split('//')[0]));
    }
    return s;
  }, [wishlist]);

  const allTradeMatches = useMemo(() => {
    if (!myUid || (activeTab !== 'trades' && activeTab !== 'friends')) return [];
    return computeAllTradeMatches({
      myUid,
      acceptedFriendships,
      friendBundles,
      myTradeBinder: myTradeBinderCards,
      myWishlist: wishlist,
    });
  }, [myUid, activeTab, acceptedFriendships, friendBundles, myTradeBinderCards, wishlist]);

  const tradeMatchByFriendUid = useMemo(() => {
    const map = new Map<string, FriendTradeMatchSummary>();
    for (const m of allTradeMatches) {
      map.set(m.friendUid, m);
    }
    return map;
  }, [allTradeMatches]);

  const sharedDecksCountLocal = useMemo(
    () => decks.filter(isDeckVisibleToFriends).length,
    [decks]
  );

  const filteredTradeMatches = useMemo(() => {
    if (activeTab !== 'trades') return [];
    const q = deferredTradeSearch.trim().toLowerCase();
    return allTradeMatches
      .map((m) => {
        if (!q || m.friendName.toLowerCase().includes(q)) return m;
        const fh = m.friendHasForMe.filter(
          (i) =>
            i.cardName.toLowerCase().includes(q) ||
            (i.printedName || '').toLowerCase().includes(q)
        );
        const ih = m.iHaveForFriend.filter(
          (i) =>
            i.cardName.toLowerCase().includes(q) ||
            (i.printedName || '').toLowerCase().includes(q)
        );
        return {
          ...m,
          friendHasForMe: fh,
          iHaveForFriend: ih,
          totalValueFriendHasEur: computeCappedTradeMatchesTotalEur(fh),
          totalValueIHaveEur: computeCappedTradeMatchesTotalEur(ih),
          isMutualMatch: fh.length > 0 && ih.length > 0,
        };
      })
      .filter((m) => (!tradeOnlyMutual ? true : m.isMutualMatch))
      .filter((m) => m.friendHasForMe.length > 0 || m.iHaveForFriend.length > 0);
  }, [activeTab, allTradeMatches, tradeOnlyMutual, deferredTradeSearch]);

  const totalTradeMatchCount = useMemo(
    () => allTradeMatches.reduce((sum, m) => sum + m.friendHasForMe.length + m.iHaveForFriend.length, 0),
    [allTradeMatches]
  );

  const selectedFriendship = useMemo(
    () =>
      selectedFriendUid
        ? acceptedFriendships.find((f) => getOtherFriendUid(f, myUid) === selectedFriendUid) || null
        : null,
    [acceptedFriendships, myUid, selectedFriendUid]
  );
  const selectedBundle = selectedFriendUid ? friendBundles[selectedFriendUid] || null : null;
  const selectedFriendName =
    selectedBundle?.profile?.displayName ||
    (selectedFriendship ? getOtherFriendName(selectedFriendship, myUid) : '');

  const selectedFriendTradeMatch = useMemo(() => {
    if (!selectedFriendUid || !selectedBundle?.profile) return null;
    return computeFriendTradeMatches({
      friendUid: selectedFriendUid,
      friendName: selectedFriendName,
      myTradeBinder: myTradeBinderCards,
      myWishlist: wishlist,
      friendTradeBinder: selectedBundle.profile.shareTradeBinder
        ? selectedBundle.tradeBinder?.items
        : [],
      friendWishlist: selectedBundle.profile.shareWishlist ? selectedBundle.wishlist?.items : [],
    });
  }, [selectedFriendUid, selectedBundle, selectedFriendName, myTradeBinderCards, wishlist]);

  const filteredFriendTradeItems = useMemo(() => {
    const items = selectedBundle?.tradeBinder?.items || [];
    const q = deferredDetailSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.printedName || '').toLowerCase().includes(q) ||
        (c.setCode || '').toLowerCase().includes(q)
    );
  }, [selectedBundle?.tradeBinder?.items, deferredDetailSearch]);

  const filteredFriendWishlistItems = useMemo(() => {
    const items = selectedBundle?.wishlist?.items || [];
    const q = deferredDetailSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        (w.printedName || '').toLowerCase().includes(q)
    );
  }, [selectedBundle?.wishlist?.items, deferredDetailSearch]);

  useEffect(() => {
    setTradeVisibleCount(60);
    setWishlistVisibleCount(60);
  }, [selectedFriendUid, friendDetailTab, deferredDetailSearch]);

  const visibleFriendTradeItems = useMemo(
    () => filteredFriendTradeItems.slice(0, tradeVisibleCount),
    [filteredFriendTradeItems, tradeVisibleCount]
  );

  const visibleFriendWishlistItems = useMemo(
    () => filteredFriendWishlistItems.slice(0, wishlistVisibleCount),
    [filteredFriendWishlistItems, wishlistVisibleCount]
  );

  const handleCopyCode = async () => {
    if (!myProfile?.friendCode) return;
    try {
      await navigator.clipboard.writeText(myProfile.friendCode);
      setCopiedCode(true);
      addToast('Codice Amico copiato negli appunti!', 'success');
      if (copyCodeTimerRef.current !== null) window.clearTimeout(copyCodeTimerRef.current);
      copyCodeTimerRef.current = window.setTimeout(() => {
        copyCodeTimerRef.current = null;
        setCopiedCode(false);
      }, 2000);
    } catch {
      addToast('Impossibile copiare automaticamente.', 'warning');
    }
  };

  const handleCopyInviteLink = async () => {
    if (!myProfile?.friendCode) return;
    const url = buildFriendInviteUrl(myProfile.friendCode);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      addToast('Link invito copiato! Condividilo con il tuo playgroup.', 'success');
      if (copyLinkTimerRef.current !== null) window.clearTimeout(copyLinkTimerRef.current);
      copyLinkTimerRef.current = window.setTimeout(() => {
        copyLinkTimerRef.current = null;
        setCopiedLink(false);
      }, 2000);
    } catch {
      addToast('Impossibile copiare automaticamente.', 'warning');
    }
  };

  const handleSearchCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || lookupBusy) return;
    const normalized = extractCodeFromAnyInput(codeInput);
    if (!isValidFriendCode(normalized)) {
      setLookupError('Inserisci un Codice Amico valido (es. AV-7K4M-9P2X) o un link invito.');
      setResolvedTarget(null);
      return;
    }
    const reqId = ++inviteLookupReqRef.current;
    const currentUid = user.uid;
    setLookupError(null);
    setLookupBusy(true);
    setResolvedTarget(null);
    try {
      const found = await lookupCode(normalized);
      if (!mountedRef.current || inviteLookupReqRef.current !== reqId) return;
      if (!found) {
        setLookupError('Nessun giocatore trovato con questo Codice Amico.');
      } else if (found.uid === currentUid) {
        setLookupError('Non puoi aggiungere il tuo stesso Codice Amico.');
      } else {
        setResolvedTarget(found);
      }
    } catch {
      if (!mountedRef.current || inviteLookupReqRef.current !== reqId) return;
      setLookupError('Errore durante la ricerca del codice. Riprova.');
    } finally {
      if (mountedRef.current && inviteLookupReqRef.current === reqId) {
        setLookupBusy(false);
      }
    }
  };

  const handleConfirmSendRequest = async () => {
    if (!user || !resolvedTarget || sendingRequest) return;
    setSendingRequest(true);
    setLookupError(null);
    try {
      if (!myProfile) {
        await ensureProfile(user.uid, myName);
      }
      await sendRequest({
        myUid: user.uid,
        myDisplayName: myName,
        targetUid: resolvedTarget.uid,
        targetDisplayName: resolvedTarget.displayName,
        inviteCode: resolvedTarget.code,
      });
      addToast(`Richiesta di amicizia inviata a ${resolvedTarget.displayName}!`, 'success');
      setResolvedTarget(null);
      setCodeInput('');
    } catch (err) {
      const msg = (err as Error).message || 'Impossibile inviare la richiesta.';
      setLookupError(msg);
      addToast(msg, 'warning');
    } finally {
      setSendingRequest(false);
    }
  };

  const handleAccept = async (fs: FriendshipRecord) => {
    if (!user || actionBusyId) return;
    setActionBusyId(fs.pairId);
    try {
      await acceptRequest(fs, user.uid, myName);
      const otherUid = getOtherFriendUid(fs, user.uid);
      addToast(`Ora sei amico di ${fs.requesterName}!`, 'success');
      void loadFriendBundle(otherUid, true);
    } catch (err) {
      addToast((err as Error).message || 'Errore accettazione richiesta.', 'error');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDeclineOrCancel = async (fs: FriendshipRecord, label: string) => {
    if (actionBusyId) return;
    setActionBusyId(fs.pairId);
    try {
      await declineOrRemove(fs.pairId);
      addToast(label, 'info');
    } catch {
      addToast('Operazione non riuscita. Riprova.', 'error');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleBlock = (fs: FriendshipRecord, otherName: string) => {
    if (!user) return;
    setConfirmState({
      title: `Blocca ${otherName}`,
      message: `Bloccando ${otherName}, l’amicizia verrà revocata e non potrà inviarti nuove richieste finché non lo sbloccherai.`,
      confirmLabel: 'Blocca Utente',
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        setActionBusyId(fs.pairId);
        try {
          await blockUser(fs, user.uid);
          addToast(`${otherName} è stato bloccato.`, 'info');
        } catch {
          addToast('Errore durante il blocco utente.', 'error');
        } finally {
          setActionBusyId(null);
        }
      },
    });
  };

  const handleOpenFriendDeck = async (friendUid: string, deckSummary: FriendSharedDeckSummary) => {
    const reqId = ++previewDeckReqRef.current;
    setPreviewDeckOpen(true);
    setPreviewDeckLoading(true);
    setPreviewDeckShare(null);
    try {
      const full = await fetchFriendFullDeck(friendUid, deckSummary.id);
      if (!mountedRef.current || reqId !== previewDeckReqRef.current) return;
      setPreviewDeckShare(full);
    } catch {
      if (!mountedRef.current || reqId !== previewDeckReqRef.current) return;
      addToast('Impossibile caricare la lista completa del mazzo.', 'error');
    } finally {
      if (mountedRef.current && reqId === previewDeckReqRef.current) {
        setPreviewDeckLoading(false);
      }
    }
  };

  const handlePrivacyToggle = async (
    key: 'shareDecks' | 'shareTradeBinder' | 'shareWishlist',
    nextVal: boolean
  ) => {
    if (!user || privacyBusy) return;
    setPrivacyBusy(true);
    try {
      await updatePrivacy({
        uid: user.uid,
        displayName: myName,
        patch: { [key]: nextVal },
        collection,
        wishlist,
        decks,
        albums: metaAlbums,
      });
      const labels = {
        shareDecks: nextVal
          ? 'Condivisione mazzi con amici attivata!'
          : 'Mazzi nascosti agli amici.',
        shareTradeBinder: nextVal
          ? 'Trade Binder condiviso con gli amici!'
          : 'Trade Binder reso privato e snapshot rimosso.',
        shareWishlist: nextVal
          ? 'Wishlist condivisa con gli amici!'
          : 'Wishlist resa privata e snapshot rimosso.',
      };
      addToast(labels[key], nextVal ? 'success' : 'info');
    } catch {
      addToast('Errore aggiornamento impostazioni privacy amici.', 'error');
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleTradeAlbumChange = async (albumId: string) => {
    if (!user || privacyBusy) return;
    setPrivacyBusy(true);
    try {
      await updatePrivacy({
        uid: user.uid,
        displayName: myName,
        patch: { tradeBinderAlbumId: albumId },
        collection,
        wishlist,
        decks,
        albums: metaAlbums,
      });
      addToast('Album Trade Binder aggiornato.', 'success');
    } catch {
      addToast('Errore aggiornamento album scambi.', 'error');
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleSaveProfileMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || savingBio) return;
    setSavingBio(true);
    try {
      await updatePrivacy({
        uid: user.uid,
        displayName: myName,
        patch: { bio: bioDraft.trim().slice(0, 160), favoriteFormats: formatsDraft },
        collection,
        wishlist,
        decks,
        albums: metaAlbums,
      });
      profileDirtyRef.current = false;
      addToast('Profilo amici salvato!', 'success');
    } catch {
      addToast('Errore salvataggio profilo amici.', 'error');
    } finally {
      setSavingBio(false);
    }
  };

  const handleManualSync = async () => {
    if (!user || !myProfile || syncingNow) return;
    setSyncingNow(true);
    try {
      await syncShares({
        uid: user.uid,
        collection,
        wishlist,
        decks,
        albums: metaAlbums,
      });
      addToast('Snapshot condivisi sincronizzati con successo!', 'success');
    } catch {
      addToast('Errore durante la sincronizzazione.', 'error');
    } finally {
      setSyncingNow(false);
    }
  };

  const tabs: Array<{ id: FriendsTab; label: string; count?: number }> = [
    { id: 'friends', label: 'Amici', count: acceptedFriendships.length },
    { id: 'trades', label: 'Trade Match', count: totalTradeMatchCount },
    {
      id: 'requests',
      label: 'Richieste',
      count: incomingRequests.length + outgoingRequests.length,
    },
    { id: 'privacy', label: 'Privacy & Profilo' },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(tabs[nextIdx].id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  // Demo guard
  if (isDemo || !user) {
    return (
      <div className="max-w-2xl mx-auto py-8">
        <div className="vault-panel rounded-2xl p-6 sm:p-8 text-center space-y-4 border border-indigo-500/30">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center">
            <Users className="w-7 h-7 text-indigo-300" aria-hidden="true" />
          </div>
          <h1 className="font-display text-2xl font-bold text-white">Lista Amici &amp; Scambi</h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-lg mx-auto">
            La Lista Amici, i mazzi condivisi con il playgroup e il <strong>Trade Match automatico</strong> (Trade Binder ↔ Wishlist) richiedono un account cloud Firebase gratuito. In Modalità Demo i dati restano solo sul tuo browser.
          </p>
          <div className="pt-1 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={exitDemoMode}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              Esci dalla Demo e Accedi
            </button>
            <Link
              to="/"
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold"
            >
              Torna alla Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Unverified email guard
  if (!emailVerified) {
    return (
      <div className="max-w-2xl mx-auto py-8">
        <div className="vault-panel rounded-2xl p-6 sm:p-8 text-center space-y-4 border border-amber-500/35">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/40 flex items-center justify-center">
            <Mail className="w-7 h-7 text-amber-300" aria-hidden="true" />
          </div>
          <h1 className="font-display text-2xl font-bold text-white">Verifica Email Richiesta</h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-lg mx-auto">
            Per proteggere la community da account spam, la <strong>Lista Amici</strong>, il Codice Amico e la condivisione di mazzi/scambi sono riservati agli account con indirizzo email verificato.
          </p>
          <div className="pt-1 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => setPrivacyModalOpen(true)}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Shield className="w-4 h-4" aria-hidden="true" /> Apri Account &amp; Verifica Email
            </button>
          </div>
        </div>
        {privacyModalOpen && (
          <Suspense fallback={null}>
            <PrivacyAccountModal open={privacyModalOpen} onClose={() => setPrivacyModalOpen(false)} />
          </Suspense>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Hero + Friend Code + Quick Add */}
      <section className="vault-panel rounded-2xl p-4 sm:p-5 border border-indigo-500/25 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
              <Users className="w-6 h-6 text-indigo-400 shrink-0" aria-hidden="true" />
              Amici &amp; Playgroup
            </h1>
            <p className="text-xs text-slate-400">
              Aggiungi giocatori tramite Codice Amico o link invito, confronta mazzi, trova scambi automatici e scegli gli avversari nel Companion.
            </p>
          </div>

          {/* Personal Friend Code Box */}
          <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 max-w-full">
            <div className="px-2">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Il tuo Codice Amico
              </div>
              <div className="font-mono text-sm sm:text-base font-bold text-indigo-300 tracking-wider">
                {!profileLoaded ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 font-sans">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Caricamento...
                  </span>
                ) : initBusy || !myProfile?.friendCode ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 font-sans">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Generazione...
                  </span>
                ) : (
                  myProfile.friendCode
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!myProfile?.friendCode}
                onClick={handleCopyCode}
                className="px-2.5 py-2 av-touch-btn rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedCode ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{copiedCode ? 'Copiato' : 'Codice'}</span>
              </button>
              <button
                type="button"
                disabled={!myProfile?.friendCode}
                onClick={handleCopyInviteLink}
                className="px-2.5 py-2 av-touch-btn rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedLink ? (
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{copiedLink ? 'Link Copiato' : 'Link Invito'}</span>
              </button>
              <button
                type="button"
                disabled={!myProfile?.friendCode}
                title="Rigenera Codice Amico"
                aria-label="Rigenera il tuo Codice Amico"
                onClick={() =>
                  setConfirmState({
                    title: 'Rigenera Codice Amico',
                    message:
                      'Verrà creato un nuovo Codice Amico e il codice/link precedente smetterà subito di funzionare.\n\nGli amici che hai già aggiunto resteranno nella tua lista.',
                    confirmLabel: 'Rigenera Codice',
                    danger: false,
                    onConfirm: async () => {
                      setConfirmState(null);
                      try {
                        const updated = await regenerateCode(user.uid);
                        addToast(`Nuovo Codice Amico: ${updated.friendCode}`, 'success');
                      } catch {
                        addToast('Errore rigenerazione Codice Amico.', 'error');
                      }
                    },
                  })
                }
                className="p-2 av-touch-btn rounded-lg bg-slate-800/80 hover:bg-slate-700 disabled:opacity-40 text-slate-400 hover:text-white cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Add Friend Form */}
        <form onSubmit={handleSearchCode} className="pt-2 border-t border-slate-800/80 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-end gap-2">
            <div className="flex-1 min-w-0">
              <label htmlFor={codeInputId} className="block text-xs font-semibold text-slate-300 mb-1">
                Aggiungi un amico tramite Codice Amico o Link Invito
              </label>
              <p id={codeHintId} className="text-[11px] text-slate-400 mb-1.5">
                Incolla un codice nel formato <span className="font-mono text-indigo-300">AV-XXXX-XXXX</span> oppure l’intero link invito ricevuto.
              </p>
              <div className="relative">
                <UserPlus className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                <input
                  id={codeInputId}
                  type="text"
                  aria-describedby={codeHintId}
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value);
                    if (lookupError) setLookupError(null);
                  }}
                  placeholder="Es. AV-7K4M-9P2X"
                  autoComplete="off"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700 focus:border-indigo-500 focus:outline-none text-xs sm:text-sm text-white font-mono"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={lookupBusy || !codeInput.trim()}
              className="px-4 py-2.5 av-touch-btn rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
            >
              {lookupBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Search className="w-4 h-4" aria-hidden="true" />
              )}
              Cerca Codice
            </button>
          </div>

          {lookupError && (
            <div role="alert" className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200">
              {lookupError}
            </div>
          )}

          {resolvedTarget && (
            <div className="p-3.5 rounded-xl bg-indigo-500/15 border border-indigo-400/40 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-indigo-600/35 border border-indigo-400/50 flex items-center justify-center font-display font-bold text-indigo-100 shrink-0">
                  {getInitials(resolvedTarget.displayName)}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white truncate">
                    {resolvedTarget.displayName}
                  </div>
                  <div className="text-[11px] text-indigo-200 font-mono">{resolvedTarget.code}</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={sendingRequest}
                  onClick={() => setResolvedTarget(null)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={sendingRequest}
                  onClick={handleConfirmSendRequest}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {sendingRequest ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Invia Richiesta
                </button>
              </div>
            </div>
          )}
        </form>
      </section>

      {/* Main Accessible Tablist (wraps cleanly on narrow mobile viewports instead of clipping) */}
      <div
        role="tablist"
        aria-label="Sezioni Lista Amici"
        className="flex flex-wrap sm:flex-nowrap items-center gap-1 sm:gap-1.5 sm:overflow-x-auto pb-1 border-b border-slate-800/90"
      >
        {tabs.map((t, idx) => {
          const selected = activeTab === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`friends-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              onClick={() => setActiveTab(t.id)}
              className={`av-tab-btn flex-none px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-t-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 sm:gap-2 whitespace-nowrap transition cursor-pointer ${
                selected
                  ? 'text-indigo-200 bg-indigo-500/15'
                  : 'text-slate-400 hover:text-white hover:bg-white/5'
              }`}
            >
              <span>{t.label}</span>
              {typeof t.count === 'number' && t.count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                    t.id === 'requests' && incomingRequests.length > 0
                      ? 'bg-amber-400 text-slate-950'
                      : t.id === 'trades'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800 text-slate-200'
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: AMICI */}
      <div
        role="tabpanel"
        aria-labelledby="friends-tab-friends"
        hidden={activeTab !== 'friends'}
      >
        {activeTab === 'friends' && (
          <div className="space-y-4">
            {!friendshipsLoaded ? (
              <div className="vault-panel rounded-2xl p-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-400" aria-hidden="true" />
                Caricamento lista amici...
              </div>
            ) : acceptedFriendships.length === 0 ? (
              <div className="vault-panel rounded-2xl p-8 text-center space-y-3">
                <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center">
                  <Users className="w-6 h-6 text-indigo-300" aria-hidden="true" />
                </div>
                <h2 className="font-display text-lg font-bold text-white">Nessun amico ancora</h2>
                <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                  Condividi il tuo <strong>Codice Amico</strong> o il <strong>Link Invito</strong> con il tuo gruppo di gioco, oppure incolla il codice di un amico nel riquadro in alto!
                </p>
                {incomingRequests.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('requests')}
                    className="px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-semibold cursor-pointer"
                  >
                    Hai {incomingRequests.length} {incomingRequests.length === 1 ? 'richiesta' : 'richieste'} in attesa →
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Left Sidebar: Friends List */}
                <div className="lg:col-span-4 vault-panel rounded-2xl p-3 space-y-2">
                  <div className="px-1 flex items-center justify-between text-xs text-slate-400">
                    <span className="font-semibold text-slate-200">
                      I tuoi Amici ({acceptedFriendships.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadAllAcceptedFriendBundles(myUid, true)}
                      className="text-[11px] text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" /> Aggiorna
                    </button>
                  </div>

                  <ul className="space-y-1.5">
                    {acceptedFriendships.map((fs) => {
                      const fUid = getOtherFriendUid(fs, myUid);
                      const bundle = friendBundles[fUid];
                      const fName = bundle?.profile?.displayName || getOtherFriendName(fs, myUid);
                      const isSelected = selectedFriendUid === fUid;
                      const matchSummary = tradeMatchByFriendUid.get(fUid);
                      const matchCount = matchSummary
                        ? matchSummary.friendHasForMe.length + matchSummary.iHaveForFriend.length
                        : 0;
                      return (
                        <li key={fs.pairId}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedFriendUid(fUid);
                              setDetailSearch('');
                            }}
                            aria-current={isSelected ? 'true' : undefined}
                            className={`w-full p-3 rounded-xl border text-left transition flex items-center gap-3 cursor-pointer ${
                              isSelected
                                ? 'bg-indigo-600/20 border-indigo-400/50 text-white'
                                : 'bg-slate-900/70 border-slate-800/90 hover:border-slate-700 text-slate-200'
                            }`}
                          >
                            <div className="w-10 h-10 rounded-xl bg-indigo-500/25 border border-indigo-400/35 flex items-center justify-center font-display font-bold text-indigo-100 text-sm shrink-0">
                              {getInitials(fName)}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="font-semibold text-sm truncate">{fName}</span>
                                {matchCount > 0 && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-bold shrink-0">
                                    🤝 {matchCount}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10px] text-slate-400">
                                {bundle?.profile?.shareDecks && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-sky-300">
                                    Mazzi ({bundle.profile.sharedDecksCount})
                                  </span>
                                )}
                                {bundle?.profile?.shareTradeBinder && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-emerald-300">
                                    Trade ({bundle.profile.sharedTradeCount})
                                  </span>
                                )}
                                {bundle?.profile?.shareWishlist && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-amber-300">
                                    Wish ({bundle.profile.sharedWishlistCount})
                                  </span>
                                )}
                                {bundle?.profile &&
                                  !bundle.profile.shareDecks &&
                                  !bundle.profile.shareTradeBinder &&
                                  !bundle.profile.shareWishlist && (
                                    <span className="text-slate-500">Profilo privato</span>
                                  )}
                              </div>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                {/* Right Panel: Selected Friend Hub */}
                <div className="lg:col-span-8 vault-panel rounded-2xl p-4 sm:p-5 space-y-4">
                  {selectedFriendship && selectedFriendUid ? (
                    <>
                      {/* Friend Profile Header */}
                      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-800">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-12 h-12 rounded-2xl bg-indigo-500/25 border border-indigo-400/40 flex items-center justify-center font-display font-bold text-indigo-100 text-lg shrink-0">
                            {getInitials(selectedFriendName)}
                          </div>
                          <div className="min-w-0 space-y-1">
                            <h2 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                              {selectedFriendName}
                            </h2>
                            {selectedBundle?.profile?.bio && (
                              <p className="text-xs text-slate-300 leading-relaxed">
                                {selectedBundle.profile.bio}
                              </p>
                            )}
                            {selectedBundle?.profile?.favoriteFormats &&
                              selectedBundle.profile.favoriteFormats.length > 0 && (
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {selectedBundle.profile.favoriteFormats.map((fmt) => (
                                    <span
                                      key={fmt}
                                      className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-semibold text-indigo-200"
                                    >
                                      {fmt}
                                    </span>
                                  ))}
                                </div>
                              )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            to={`/arena?challenge=${encodeURIComponent(selectedFriendUid)}`}
                            className="px-3 py-2 av-touch-btn rounded-xl bg-amber-600/85 hover:bg-amber-500 text-xs text-white font-semibold inline-flex items-center gap-1.5 shadow shadow-amber-900/30"
                          >
                            <Flame className="w-3.5 h-3.5" aria-hidden="true" />
                            Sfida Online
                          </Link>
                          <button
                            type="button"
                            onClick={() => void loadFriendBundle(selectedFriendUid, true)}
                            aria-label={`Aggiorna dati di ${selectedFriendName}`}
                            className="px-2.5 py-2 av-touch-btn rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                loadingBundles[selectedFriendUid] ? 'animate-spin' : ''
                              }`}
                              aria-hidden="true"
                            />
                            Aggiorna
                          </button>
                          <button
                            type="button"
                            aria-label={`Rimuovi ${selectedFriendName} dagli amici`}
                            onClick={() =>
                              setConfirmState({
                                title: `Rimuovi ${selectedFriendName}`,
                                message: `Vuoi rimuovere ${selectedFriendName} dalla tua lista amici? Non vedrete più i rispettivi mazzi e liste scambi condivisi.`,
                                confirmLabel: 'Rimuovi Amico',
                                danger: true,
                                onConfirm: async () => {
                                  setConfirmState(null);
                                  await handleDeclineOrCancel(
                                    selectedFriendship,
                                    `${selectedFriendName} rimosso dalla lista amici.`
                                  );
                                },
                              })
                            }
                            className="px-2.5 py-2 av-touch-btn rounded-xl bg-slate-800 hover:bg-rose-500/20 hover:text-rose-200 text-xs text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <UserMinus className="w-3.5 h-3.5" aria-hidden="true" /> Rimuovi
                          </button>
                          <button
                            type="button"
                            aria-label={`Blocca ${selectedFriendName}`}
                            onClick={() => handleBlock(selectedFriendship, selectedFriendName)}
                            className="p-2 av-touch-btn rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
                            title="Blocca utente"
                          >
                            <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {/* Inline Trade Match Banner for this Friend */}
                      {selectedFriendTradeMatch &&
                        (selectedFriendTradeMatch.friendHasForMe.length > 0 ||
                          selectedFriendTradeMatch.iHaveForFriend.length > 0) && (
                          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="space-y-0.5">
                              <div className="font-bold text-emerald-200 flex items-center gap-1.5">
                                <ArrowLeftRight className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                                {selectedFriendTradeMatch.isMutualMatch
                                  ? `Scambio Reciproco trovato con ${selectedFriendName}!`
                                  : `Match Scambi trovato con ${selectedFriendName}`}
                              </div>
                              <div className="text-[11px] text-emerald-100/85">
                                {selectedFriendTradeMatch.friendHasForMe.length > 0 && (
                                  <span>
                                    Ha <strong>{selectedFriendTradeMatch.friendHasForMe.length}</strong> carte della tua Wishlist ({formatEur(selectedFriendTradeMatch.totalValueFriendHasEur)})
                                  </span>
                                )}
                                {selectedFriendTradeMatch.friendHasForMe.length > 0 &&
                                  selectedFriendTradeMatch.iHaveForFriend.length > 0 && ' · '}
                                {selectedFriendTradeMatch.iHaveForFriend.length > 0 && (
                                  <span>
                                    Tu hai <strong>{selectedFriendTradeMatch.iHaveForFriend.length}</strong> carte che cerca ({formatEur(selectedFriendTradeMatch.totalValueIHaveEur)})
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setTradeOnlyMutual(false);
                                setTradeSearch(selectedFriendName);
                                setActiveTab('trades');
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Vedi Dettaglio Match →
                            </button>
                          </div>
                        )}

                      {/* Sub-tabs inside Friend Hub */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-slate-800 text-xs max-w-full overflow-x-auto">
                          {(
                            [
                              {
                                id: 'decks' as const,
                                label: `Mazzi (${selectedBundle?.decksIndex?.decks?.length || 0})`,
                                icon: Layers,
                              },
                              {
                                id: 'trade' as const,
                                label: `Trade Binder (${selectedBundle?.tradeBinder?.items?.length || 0})`,
                                icon: ArrowLeftRight,
                              },
                              {
                                id: 'wishlist' as const,
                                label: `Wishlist (${selectedBundle?.wishlist?.items?.length || 0})`,
                                icon: Star,
                              },
                            ]
                          ).map(({ id, label, icon: Icon }) => (
                            <button
                              key={id}
                              type="button"
                              aria-pressed={friendDetailTab === id}
                              onClick={() => {
                                setFriendDetailTab(id);
                                setDetailSearch('');
                              }}
                              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                                friendDetailTab === id
                                  ? 'bg-indigo-600 text-white shadow'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                              {label}
                            </button>
                          ))}
                        </div>

                        {friendDetailTab !== 'decks' && (
                          <div className="relative min-w-[200px] flex-1 sm:flex-initial">
                            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                            <input
                              type="search"
                              aria-label="Filtra carte dell'amico"
                              value={detailSearch}
                              onChange={(e) => setDetailSearch(e.target.value)}
                              placeholder="Filtra carte..."
                              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-indigo-500"
                            />
                          </div>
                        )}
                      </div>

                      {loadingBundles[selectedFriendUid] && !selectedBundle ? (
                        <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
                          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" aria-hidden="true" />
                          Caricamento dati di {selectedFriendName}...
                        </div>
                      ) : friendDetailTab === 'decks' ? (
                        !selectedBundle?.profile?.shareDecks ? (
                          <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                            {selectedFriendName} non ha ancora attivato la condivisione dei mazzi con gli amici.
                          </div>
                        ) : !selectedBundle.decksIndex?.decks?.length ? (
                          <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                            {selectedFriendName} non ha ancora marcato nessun mazzo come visibile agli amici.
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {selectedBundle.decksIndex.decks.map((d) => (
                              <div
                                key={d.id}
                                className="rounded-xl overflow-hidden bg-slate-900/80 border border-slate-800 hover:border-indigo-500/45 transition flex flex-col"
                              >
                                <div className="relative h-32 bg-slate-950 overflow-hidden">
                                  <img
                                    src={sanitizeScryfallImageUrl(d.coverImage) || getFallbackCardSvg(d.name)}
                                    alt={d.name}
                                    loading="lazy"
                                    decoding="async"
                                    onError={(e) => handleCardImgError(e, d.commanderName || d.name)}
                                    className="w-full h-full object-cover object-top opacity-75"
                                  />
                                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/40 to-transparent" />
                                  <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                                    <span className="px-2 py-0.5 rounded bg-black/75 border border-slate-700 text-[10px] font-bold text-indigo-200">
                                      {d.format}
                                    </span>
                                    {d.colorIdentity && d.colorIdentity.length > 0 && (
                                      <span className="px-1.5 py-0.5 rounded-full bg-black/65">
                                        <ColorIdentityPips colors={d.colorIdentity} size="xs" />
                                      </span>
                                    )}
                                  </div>
                                  <div className="absolute bottom-2 left-2.5 right-2.5">
                                    <div className="font-display font-bold text-sm text-white truncate">
                                      {d.name}
                                    </div>
                                    {d.commanderName && (
                                      <div className="text-[11px] text-amber-200/90 truncate flex items-center gap-1">
                                        <Crown className="w-3 h-3 shrink-0" aria-hidden="true" />
                                        <span className="truncate">
                                          {d.commanderName}
                                          {d.partnerCommanderName ? ` + ${d.partnerCommanderName}` : ''}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <div className="p-3 flex items-center justify-between gap-2 text-xs">
                                  <div className="text-slate-400">
                                    <strong className="text-slate-100">{d.totalCards}</strong> carte ·{' '}
                                    <span className="text-emerald-300 font-semibold">
                                      {formatEur(d.estimatedValueEur)}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenFriendDeck(selectedFriendUid, d)}
                                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
                                  >
                                    Apri / Confronta
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )
                      ) : friendDetailTab === 'trade' ? (
                        !selectedBundle?.profile?.shareTradeBinder ? (
                          <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                            {selectedFriendName} non ha attivato la condivisione del Trade Binder.
                          </div>
                        ) : !selectedBundle.tradeBinder?.items?.length ? (
                          <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                            Il Trade Binder di {selectedFriendName} è attualmente vuoto.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <div className="text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                              <span>
                                Album: <strong className="text-emerald-300">{selectedBundle.tradeBinder.albumName}</strong> ·{' '}
                                {selectedBundle.tradeBinder.totalCopies} copie totali
                              </span>
                            </div>
                            {filteredFriendTradeItems.length === 0 ? (
                              <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                                Nessuna carta corrisponde alla ricerca.
                              </div>
                            ) : (
                              <>
                                <div className="max-h-[460px] overflow-y-auto divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/50">
                                  {visibleFriendTradeItems.map((c) => {
                                    const key = normalizeCardName(c.name);
                                    const inMyWish =
                                      myWishlistNamesSet.has(key) ||
                                      (c.name.includes('//') &&
                                        myWishlistNamesSet.has(normalizeCardName(c.name.split('//')[0])));
                                    return (
                                      <div
                                        key={c.id}
                                        style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 68px' }}
                                        className={`p-2.5 flex items-center justify-between gap-3 text-xs ${
                                          inMyWish ? 'bg-emerald-500/10' : 'hover:bg-white/5'
                                        }`}
                                      >
                                        <div className="flex items-center gap-2.5 min-w-0">
                                          <img
                                            src={getCardImageUrl(c)}
                                            alt={c.name}
                                            loading="lazy"
                                            decoding="async"
                                            onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                                            className="w-9 h-12 rounded object-cover shrink-0 bg-slate-900"
                                          />
                                          <div className="min-w-0">
                                            <div className="font-semibold text-white truncate flex items-center gap-1.5">
                                              <span className="truncate">{c.printedName || c.name}</span>
                                              {inMyWish && (
                                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/40 text-emerald-200 text-[10px] font-bold shrink-0">
                                                  ⭐ In tua Wishlist
                                                </span>
                                              )}
                                            </div>
                                            <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                                              <span className="font-mono text-indigo-300">{c.qty}x</span>
                                              <span>{c.setCode}</span>
                                              <span>· {c.condition}</span>
                                              {c.language && <span>· {c.language}</span>}
                                              {c.foil && (
                                                <span className="px-1 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                                                  FOIL
                                                </span>
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                          <span className="font-bold text-emerald-300">
                                            {formatEur(c.priceEur)}
                                          </span>
                                          <a
                                            href={buildCardmarketSearchUrl(c.name, c.setName)}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            aria-label={`Apri ${c.name} su Cardmarket`}
                                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300"
                                          >
                                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                          </a>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                                {filteredFriendTradeItems.length > tradeVisibleCount && (
                                  <div className="flex justify-center pt-1">
                                    <button
                                      type="button"
                                      onClick={() => setTradeVisibleCount((n) => n + 60)}
                                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                                    >
                                      Mostra altri ({filteredFriendTradeItems.length - tradeVisibleCount} rimanenti)
                                    </button>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )
                      ) : !selectedBundle?.profile?.shareWishlist ? (
                        <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                          {selectedFriendName} non ha attivato la condivisione della Wishlist.
                        </div>
                      ) : !selectedBundle.wishlist?.items?.length ? (
                        <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                          La Wishlist di {selectedFriendName} è attualmente vuota.
                        </div>
                      ) : filteredFriendWishlistItems.length === 0 ? (
                        <div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400">
                          Nessuna carta corrisponde alla ricerca.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="max-h-[460px] overflow-y-auto divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/50">
                            {visibleFriendWishlistItems.map((w) => {
                              const key = normalizeCardName(w.name);
                              const frontKey = w.name.includes('//')
                                ? normalizeCardName(w.name.split('//')[0])
                                : '';
                              const inMyTrade =
                                myTradeNamesSet.has(key) || (frontKey ? myTradeNamesSet.has(frontKey) : false);
                              const inMyVault =
                                !inMyTrade &&
                                (myOwnedNamesSet.has(key) || (frontKey ? myOwnedNamesSet.has(frontKey) : false));
                              return (
                                <div
                                  key={w.id}
                                  style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 68px' }}
                                  className={`p-2.5 flex items-center justify-between gap-3 text-xs ${
                                    inMyTrade ? 'bg-indigo-500/15' : 'hover:bg-white/5'
                                  }`}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <img
                                      src={getCardImageUrl(w)}
                                      alt={w.name}
                                      loading="lazy"
                                      decoding="async"
                                      onError={(e) => handleCardImgError(e, w.name, w.scryfallId)}
                                      className="w-9 h-12 rounded object-cover shrink-0 bg-slate-900"
                                    />
                                    <div className="min-w-0">
                                      <div className="font-semibold text-white truncate flex flex-wrap items-center gap-1.5">
                                        <span className="truncate">{w.printedName || w.name}</span>
                                        {inMyTrade && (
                                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/30 border border-indigo-400/50 text-indigo-200 text-[10px] font-bold shrink-0">
                                            🤝 Nel tuo Trade Binder
                                          </span>
                                        )}
                                        {inMyVault && (
                                          <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 text-[10px] shrink-0">
                                            Nel tuo Vault
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                                        <span className="font-mono text-amber-300">Cerca {w.qty}x</span>
                                        {w.setCode && <span>· {w.setCode}</span>}
                                        {w.priority && (
                                          <span
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                              w.priority === 'alta'
                                                ? 'bg-rose-500/20 text-rose-300'
                                                : w.priority === 'media'
                                                ? 'bg-amber-500/20 text-amber-300'
                                                : 'bg-slate-800 text-slate-400'
                                            }`}
                                          >
                                            Priorità {w.priority}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                  <span className="font-bold text-emerald-300 shrink-0">
                                    {formatEur(w.priceEur)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                          {filteredFriendWishlistItems.length > wishlistVisibleCount && (
                            <div className="flex justify-center pt-1">
                              <button
                                type="button"
                                onClick={() => setWishlistVisibleCount((n) => n + 60)}
                                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                              >
                                Mostra altri ({filteredFriendWishlistItems.length - wishlistVisibleCount} rimanenti)
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* TAB 2: TRADE MATCH */}
      <div
        role="tabpanel"
        aria-labelledby="friends-tab-trades"
        hidden={activeTab !== 'trades'}
      >
        {activeTab === 'trades' && (
          <div className="space-y-4">
            {/* Controls & Status */}
            <div className="vault-panel rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2">
                    <ArrowLeftRight className="w-5 h-5 text-emerald-400" aria-hidden="true" />
                    Incrocio Automatico Scambi (Trade Binder ↔ Wishlist)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Confronta automaticamente la tua Wishlist con il Trade Binder dei tuoi amici — e il tuo Trade Binder ({myTradeBinderCards.length} carte) con le loro Wishlist.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loadingAllTrades}
                  onClick={async () => {
                    setLoadingAllTrades(true);
                    try {
                      await loadAllAcceptedFriendBundles(myUid, true);
                      addToast('Trade Match aggiornato!', 'success');
                    } finally {
                      setLoadingAllTrades(false);
                    }
                  }}
                  className="px-3 py-2 av-touch-btn rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAllTrades ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Ricalcola
                </button>
              </div>

              {(!myProfile?.shareTradeBinder || !myProfile?.shareWishlist) && (
                <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-200">
                  <span>
                    Suggerimento: attiva la condivisione del tuo <strong>Trade Binder</strong> e della tua <strong>Wishlist</strong> in <em>Privacy &amp; Profilo</em> così anche i tuoi amici vedranno gli scambi possibili con te!
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('privacy')}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Imposta Condivisione
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="Cerca carta o amico nei Trade Match"
                    value={tradeSearch}
                    onChange={(e) => setTradeSearch(e.target.value)}
                    placeholder="Cerca per nome carta o amico..."
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <button
                  type="button"
                  aria-pressed={tradeOnlyMutual}
                  onClick={() => setTradeOnlyMutual((v) => !v)}
                  className={`px-3 py-2 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                    tradeOnlyMutual
                      ? 'bg-emerald-600/25 border-emerald-400/50 text-emerald-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  🤝 Solo Scambi Reciproci
                </button>
              </div>
            </div>

            {filteredTradeMatches.length === 0 ? (
              <div className="vault-panel rounded-2xl p-8 text-center space-y-2 text-xs text-slate-400">
                <Sparkles className="w-7 h-7 text-indigo-400 mx-auto" aria-hidden="true" />
                <div className="text-sm font-semibold text-white">Nessun Trade Match trovato</div>
                <p className="max-w-md mx-auto leading-relaxed">
                  Assicurati di avere carte nel tuo album <strong>Trade Binder</strong> e nella tua <strong>Wishlist</strong>, e che i tuoi amici abbiano attivato la condivisione nelle loro impostazioni Privacy.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredTradeMatches.slice(0, tradeMatchVisibleCount).map((m) => (
                  <article
                    key={m.friendUid}
                    style={{ contentVisibility: 'auto', containIntrinsicSize: '1px 320px' }}
                    className={`vault-panel rounded-2xl p-4 sm:p-5 space-y-4 border ${
                      m.isMutualMatch ? 'border-emerald-500/45' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-indigo-500/25 border border-indigo-400/35 flex items-center justify-center font-display font-bold text-indigo-100 text-xs">
                          {getInitials(m.friendName)}
                        </div>
                        <div>
                          <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                            {m.friendName}
                            {m.isMutualMatch && (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 text-[10px] font-bold font-sans">
                                🤝 Scambio Reciproco
                              </span>
                            )}
                          </h3>
                          <div className="text-[11px] text-slate-400">
                            Ha per te: <strong className="text-emerald-300">{formatEur(m.totalValueFriendHasEur)}</strong> ·
                            Hai per {m.friendName}: <strong className="text-indigo-300">{formatEur(m.totalValueIHaveEur)}</strong>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFriendUid(m.friendUid);
                          setFriendDetailTab('trade');
                          setActiveTab('friends');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-indigo-200 font-semibold cursor-pointer"
                      >
                        Apri Profilo →
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      {/* Column A: Friend has for me */}
                      <div className="rounded-xl bg-slate-900/75 border border-emerald-500/25 p-3 space-y-2">
                        <div className="font-bold text-emerald-300 flex items-center justify-between pb-1 border-b border-slate-800">
                          <span>⭐ {m.friendName} ha carte della tua Wishlist</span>
                          <span>{m.friendHasForMe.length}</span>
                        </div>
                        {m.friendHasForMe.length === 0 ? (
                          <p className="text-[11px] text-slate-500 py-2">Nessuna carta corrispondente.</p>
                        ) : (
                          <>
                            <ul className="space-y-2 max-h-72 overflow-y-auto">
                              {(expandedTradeCols[`fh:${m.friendUid}`]
                                ? m.friendHasForMe
                                : m.friendHasForMe.slice(0, 40)
                              ).map((item) => (
                                <li
                                  key={`${item.normalizedName}_${item.setCode || ''}_${item.collectorNumber || ''}_${item.foil ? '1' : '0'}_${item.condition || ''}_${item.language || ''}`}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <img
                                      width={32}
                                      height={44}
                                      src={getCardImageUrl({ name: item.cardName, image: item.image }, 'thumb')}
                                      alt={item.cardName}
                                      loading="lazy"
                                      decoding="async"
                                      onError={(e) => handleCardImgError(e, item.cardName)}
                                      className="w-8 h-11 rounded object-cover shrink-0 bg-slate-950"
                                    />
                                    <div className="min-w-0">
                                      <div className="font-semibold text-white truncate">
                                        {item.printedName || item.cardName}
                                      </div>
                                      <div className="text-[10px] text-slate-400">
                                        Disp. {item.availableQty}x · Cerchi {item.wantedQty}x
                                        {item.setCode ? ` · ${item.setCode}` : ''}
                                        {item.foil ? ' · Foil' : ''}
                                        {item.condition ? ` · ${item.condition}` : ''}
                                      </div>
                                    </div>
                                  </div>
                                  <span className="font-bold text-emerald-300 shrink-0">
                                    {formatEur(item.priceEur)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                            {m.friendHasForMe.length > 40 && !expandedTradeCols[`fh:${m.friendUid}`] && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedTradeCols((prev) => ({ ...prev, [`fh:${m.friendUid}`]: true }))
                                }
                                className="w-full py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-[11px] font-semibold text-emerald-300 cursor-pointer"
                              >
                                Mostra tutte (+{m.friendHasForMe.length - 40})
                              </button>
                            )}
                          </>
                        )}
                      </div>

                      {/* Column B: I have for Friend */}
                      <div className="rounded-xl bg-slate-900/75 border border-indigo-500/25 p-3 space-y-2">
                        <div className="font-bold text-indigo-300 flex items-center justify-between pb-1 border-b border-slate-800">
                          <span>🤝 Hai nel Trade Binder carte che cerca</span>
                          <span>{m.iHaveForFriend.length}</span>
                        </div>
                        {m.iHaveForFriend.length === 0 ? (
                          <p className="text-[11px] text-slate-500 py-2">Nessuna carta corrispondente.</p>
                        ) : (
                          <>
                            <ul className="space-y-2 max-h-72 overflow-y-auto">
                              {(expandedTradeCols[`ih:${m.friendUid}`]
                                ? m.iHaveForFriend
                                : m.iHaveForFriend.slice(0, 40)
                              ).map((item) => (
                                <li
                                  key={`${item.normalizedName}_${item.setCode || ''}_${item.collectorNumber || ''}_${item.foil ? '1' : '0'}_${item.condition || ''}_${item.language || ''}`}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <img
                                      width={32}
                                      height={44}
                                      src={getCardImageUrl({ name: item.cardName, image: item.image }, 'thumb')}
                                      alt={item.cardName}
                                      loading="lazy"
                                      decoding="async"
                                      onError={(e) => handleCardImgError(e, item.cardName)}
                                      className="w-8 h-11 rounded object-cover shrink-0 bg-slate-950"
                                    />
                                    <div className="min-w-0">
                                      <div className="font-semibold text-white truncate">
                                        {item.printedName || item.cardName}
                                      </div>
                                      <div className="text-[10px] text-slate-400">
                                        Hai {item.availableQty}x · Cerca {item.wantedQty}x
                                        {item.setCode ? ` · ${item.setCode}` : ''}
                                        {item.foil ? ' · Foil' : ''}
                                        {item.priority ? ` · Priorità ${item.priority}` : ''}
                                      </div>
                                    </div>
                                  </div>
                                  <span className="font-bold text-indigo-300 shrink-0">
                                    {formatEur(item.priceEur)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                            {m.iHaveForFriend.length > 40 && !expandedTradeCols[`ih:${m.friendUid}`] && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedTradeCols((prev) => ({ ...prev, [`ih:${m.friendUid}`]: true }))
                                }
                                className="w-full py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-[11px] font-semibold text-indigo-300 cursor-pointer"
                              >
                                Mostra tutte (+{m.iHaveForFriend.length - 40})
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
                {filteredTradeMatches.length > tradeMatchVisibleCount && (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      onClick={() => setTradeMatchVisibleCount((n) => n + 12)}
                      className="px-5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                    >
                      Mostra altri amici ({filteredTradeMatches.length - tradeMatchVisibleCount} rimanenti)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* TAB 3: RICHIESTE */}
      <div
        role="tabpanel"
        aria-labelledby="friends-tab-requests"
        hidden={activeTab !== 'requests'}
      >
        {activeTab === 'requests' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Incoming */}
            <section className="vault-panel rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-amber-400" aria-hidden="true" />
                Richieste Ricevute ({incomingRequests.length})
              </h2>
              {incomingRequests.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">
                  Nessuna richiesta in arrivo al momento.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {incomingRequests.map((req) => (
                    <li
                      key={req.pairId}
                      className="p-3 rounded-xl bg-slate-900/80 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/35 flex items-center justify-center font-display font-bold text-amber-100 text-xs shrink-0">
                          {getInitials(req.requesterName)}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-white truncate">
                            {req.requesterName}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Vuole aggiungerti agli amici
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={actionBusyId === req.pairId}
                          aria-label={`Accetta richiesta di ${req.requesterName}`}
                          onClick={() => void handleAccept(req)}
                          className="px-3 py-1.5 av-touch-btn rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" /> Accetta
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === req.pairId}
                          aria-label={`Rifiuta richiesta di ${req.requesterName}`}
                          onClick={() =>
                            void handleDeclineOrCancel(req, `Richiesta di ${req.requesterName} rifiutata.`)
                          }
                          className="px-3 py-1.5 av-touch-btn rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-semibold cursor-pointer"
                        >
                          Rifiuta
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === req.pairId}
                          aria-label={`Blocca ${req.requesterName}`}
                          onClick={() => handleBlock(req, req.requesterName)}
                          className="p-2 av-touch-btn rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
                          title="Blocca"
                        >
                          <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Outgoing + Blocked */}
            <div className="space-y-4">
              <section className="vault-panel rounded-2xl p-4 sm:p-5 space-y-3">
                <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-400" aria-hidden="true" />
                  Richieste Inviate ({outgoingRequests.length})
                </h2>
                {outgoingRequests.length === 0 ? (
                  <p className="text-xs text-slate-400 py-4 text-center">
                    Nessuna richiesta inviata in sospeso.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {outgoingRequests.map((req) => (
                      <li
                        key={req.pairId}
                        className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white truncate">
                            {req.recipientName}
                          </div>
                          <div className="text-[11px] text-slate-400">In attesa di conferma</div>
                        </div>
                        <button
                          type="button"
                          disabled={actionBusyId === req.pairId}
                          aria-label={`Annulla richiesta inviata a ${req.recipientName}`}
                          onClick={() =>
                            void handleDeclineOrCancel(req, `Richiesta a ${req.recipientName} annullata.`)
                          }
                          className="px-3 py-1.5 av-touch-btn rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" /> Annulla
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {blockedByMe.length > 0 && (
                <section className="vault-panel rounded-2xl p-4 sm:p-5 space-y-3 border border-rose-500/25">
                  <h2 className="font-display text-base font-bold text-rose-200 flex items-center gap-2">
                    <Ban className="w-4 h-4 text-rose-400" aria-hidden="true" />
                    Utenti Bloccati ({blockedByMe.length})
                  </h2>
                  <ul className="space-y-2">
                    {blockedByMe.map((b) => {
                      const otherName = getOtherFriendName(b, myUid);
                      return (
                        <li
                          key={b.pairId}
                          className="p-2.5 rounded-xl bg-slate-900/75 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="font-semibold text-slate-200 truncate">{otherName}</span>
                          <button
                            type="button"
                            disabled={actionBusyId === b.pairId}
                            aria-label={`Sblocca ${otherName}`}
                            onClick={() => void handleDeclineOrCancel(b, `${otherName} sbloccato.`)}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                          >
                            Sblocca
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          </div>
        )}
      </div>

      {/* TAB 4: PRIVACY & PROFILO */}
      <div
        role="tabpanel"
        aria-labelledby="friends-tab-privacy"
        hidden={activeTab !== 'privacy'}
      >
        {activeTab === 'privacy' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Opt-in Sharing Controls */}
            <section className="lg:col-span-7 vault-panel rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div>
                  <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
                    <Shield className="w-4 h-4 text-indigo-400" aria-hidden="true" />
                    Controllo Condivisioni Amici (Opt-In)
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Tutto è privato per impostazione predefinita. Disattivando un interruttore lo snapshot condiviso viene rimosso subito.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={syncingNow || !myProfile}
                  onClick={handleManualSync}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingNow ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Sincronizza ora
                </button>
              </div>

              {/* Switch 1: Decks */}
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-sky-400" aria-hidden="true" />
                      Condividi Mazzi abilitati con gli Amici
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Rende visibili ai soli amici i mazzi contrassegnati come <strong>Solo Amici</strong> o <strong>Pubblici</strong> ({sharedDecksCountLocal} su {decks.length}). Maybeboard, note personali delle carte e versioni restano sempre privati.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(myProfile?.shareDecks)}
                    aria-label="Attiva o disattiva condivisione mazzi con amici"
                    disabled={privacyBusy}
                    onClick={() => void handlePrivacyToggle('shareDecks', !myProfile?.shareDecks)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-50 ${
                      myProfile?.shareDecks
                        ? 'bg-emerald-600 border-emerald-400/50'
                        : 'bg-slate-800 border-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                        myProfile?.shareDecks ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {decks.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-300">
                      Scegli quali mazzi mostrare agli amici:
                    </div>
                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {decks.map((d) => {
                        const visible = isDeckVisibleToFriends(d);
                        return (
                          <div
                            key={d.id}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="text-slate-100 font-medium truncate block">{d.name}</span>
                              <span className="text-[10px] text-slate-500">
                                {d.format}
                                {d.isPublic ? ' · Pubblico' : ''}
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={
                                deckShareBusyId === d.id || (Boolean(d.isPublic) && !d.shareWithFriends)
                              }
                              aria-pressed={Boolean(d.shareWithFriends)}
                              title={
                                d.isPublic && !d.shareWithFriends
                                  ? 'Mazzo già pubblico: per renderlo privato disattiva la condivisione pubblica dal Deck Builder'
                                  : undefined
                              }
                              onClick={async () => {
                                if (deckShareBusyId) return;
                                setDeckShareBusyId(d.id);
                                try {
                                  await toggleDeckFriendsShare(d.id);
                                } catch {
                                  addToast('Impossibile aggiornare la visibilità del mazzo.', 'error');
                                } finally {
                                  setDeckShareBusyId(null);
                                }
                              }}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 border transition disabled:opacity-60 ${
                                d.isPublic && !d.shareWithFriends ? 'cursor-not-allowed' : 'cursor-pointer'
                              } ${
                                visible
                                  ? 'bg-sky-600/25 border-sky-400/40 text-sky-200'
                                  : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                              }`}
                            >
                              {d.shareWithFriends
                                ? 'Solo Amici ✓'
                                : d.isPublic
                                ? 'Pubblico ✓'
                                : 'Privato'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Switch 2: Trade Binder */}
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-white flex items-center gap-1.5">
                      <ArrowLeftRight className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                      Condividi Trade Binder (per Scambi &amp; Match)
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Condivide con gli amici <strong>solo</strong> le carte presenti nell’album scambi selezionato ({myTradeBinderCards.length} carte). Il resto della collezione, note personali e prezzi d’acquisto restano privati.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(myProfile?.shareTradeBinder)}
                    aria-label="Attiva o disattiva condivisione Trade Binder con amici"
                    disabled={privacyBusy}
                    onClick={() =>
                      void handlePrivacyToggle('shareTradeBinder', !myProfile?.shareTradeBinder)
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-50 ${
                      myProfile?.shareTradeBinder
                        ? 'bg-emerald-600 border-emerald-400/50'
                        : 'bg-slate-800 border-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                        myProfile?.shareTradeBinder ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <label htmlFor={tradeAlbumSelectId} className="text-[11px] text-slate-300 font-medium">
                    Album usato come Trade Binder:
                  </label>
                  <select
                    id={tradeAlbumSelectId}
                    disabled={privacyBusy}
                    value={myTradeAlbumId}
                    onChange={(e) => void handleTradeAlbumChange(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    {metaAlbumTreeOptions.map(({ item: a, pathLabel }) => (
                      <option key={a.id} value={a.id}>
                        {a.icon ? `${a.icon} ` : ''}
                        {pathLabel} ({albumCardCounts.get(a.id) || 0})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Switch 3: Wishlist */}
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Star className="w-4 h-4 text-amber-400" aria-hidden="true" />
                    Condividi Wishlist con gli Amici
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Permette agli amici di vedere le carte che cerchi ({wishlist.length} carte) e di attivare il <strong>Trade Match</strong> automatico. Note personali e Prezzo Target non vengono condivisi.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(myProfile?.shareWishlist)}
                  aria-label="Attiva o disattiva condivisione Wishlist con amici"
                  disabled={privacyBusy}
                  onClick={() => void handlePrivacyToggle('shareWishlist', !myProfile?.shareWishlist)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-50 ${
                    myProfile?.shareWishlist
                      ? 'bg-emerald-600 border-emerald-400/50'
                      : 'bg-slate-800 border-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      myProfile?.shareWishlist ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </section>

            {/* Social Profile Card Editor */}
            <form
              onSubmit={handleSaveProfileMeta}
              className="lg:col-span-5 vault-panel rounded-2xl p-4 sm:p-5 space-y-4 h-fit"
            >
              <div className="pb-2 border-b border-slate-800">
                <h2 className="font-display text-base font-bold text-white">Scheda Profilo Amici</h2>
                <p className="text-[11px] text-slate-400">
                  Visibile esclusivamente agli amici accettati.
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={bioInputId} className="block text-xs font-semibold text-slate-300">
                  Bio / Playgroup (opzionale)
                </label>
                <textarea
                  id={bioInputId}
                  rows={3}
                  maxLength={160}
                  value={bioDraft}
                  onChange={(e) => {
                    profileDirtyRef.current = true;
                    setBioDraft(e.target.value);
                  }}
                  placeholder="Es. Commander Bracket 2-3 a Milano, cerco staple Blu/Nero..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-indigo-500 resize-none"
                />
                <div className="text-right text-[10px] font-mono text-slate-500">
                  {bioDraft.length}/160
                </div>
              </div>

              <div className="space-y-2">
                <span className="block text-xs font-semibold text-slate-300">Formati Preferiti</span>
                <div className="flex flex-wrap gap-1.5">
                  {ALLOWED_FRIEND_FORMATS.map((fmt) => {
                    const active = formatsDraft.includes(fmt);
                    return (
                      <button
                        key={fmt}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          profileDirtyRef.current = true;
                          setFormatsDraft((cur) =>
                            cur.includes(fmt) ? cur.filter((x) => x !== fmt) : [...cur, fmt]
                          );
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                          active
                            ? 'bg-indigo-600/30 border-indigo-400/60 text-indigo-100'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {fmt}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                disabled={savingBio}
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {savingBio ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                Salva Profilo Amici
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Modals (conditionally mounted when open) */}
      {previewDeckOpen && (
        <Suspense fallback={null}>
          <FriendDeckPreviewModal
            open={true}
            loading={previewDeckLoading}
            deckShare={previewDeckShare}
            onClose={() => {
              previewDeckReqRef.current++;
              setPreviewDeckLoading(false);
              setPreviewDeckOpen(false);
            }}
            onCompare={(share) => setCompareTarget(share)}
          />
        </Suspense>
      )}

      {compareTarget && (
        <Suspense fallback={null}>
          <DeckCompareModal
            open={true}
            onClose={() => setCompareTarget(null)}
            externalDeck={{ deck: compareTarget.deck, ownerLabel: compareTarget.ownerName }}
          />
        </Suspense>
      )}

      {confirmState && (
        <ConfirmModal
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger ?? true}
          onConfirm={() => confirmState.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};
