import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Flame,
  Layers,
  Link2,
  Loader2,
  Play,
  Send,
  Shield,
  Sparkles,
  Swords,
  Trophy,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import { useArenaStore } from '../store/useArenaStore';
import { fetchArenaRoomInfo, type ArenaRoomSummary } from '../lib/arenaClient';
import {
  ARENA_ALLOWED_FORMATS,
  buildArenaRoomInviteUrl,
  computeArenaHeadToHeadStats,
  convertDeckRecordToArenaDeck,
  extractArenaRoomCodeFromInput,
  getFormatRuleDefaults,
  isValidArenaRoomCode,
  normalizeArenaRoomCode,
} from '../lib/arenaEngine';
import { getOtherFriendName, getOtherFriendUid } from '../lib/tradeMatch';
import { formatShortDate, handleCardImgError, sanitizeScryfallImageUrl } from '../lib/mtgUtils';
import { ColorIdentityPips } from '../components/ManaSymbol';
import { ArenaTabletop } from '../components/arena/ArenaTabletop';
import type { DeckFormat, DeckRecord, MatchHistoryEntry } from '../types/mtg';

const EMPTY_MATCH_HISTORY: MatchHistoryEntry[] = [];
const FORMAT_LIST: DeckFormat[] = Array.from(ARENA_ALLOWED_FORMATS) as DeckFormat[];

function getDeckTotalCards(deck: DeckRecord): number {
  return (
    (deck.commander ? 1 : 0) +
    (deck.partnerCommander ? 1 : 0) +
    (deck.mainboard || []).reduce((s, c) => s + (c.qty || 1), 0)
  );
}

export const ArenaPage: React.FC = () => {
  const { roomCode: routeRoomCode } = useParams<{ roomCode?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const isDemo = useVaultStore((s) => s.isDemo);
  const decks = useVaultStore((s) => s.decks);
  const metaDisplayName = useVaultStore((s) => s.meta.displayName);
  const rawMatchHistory = useVaultStore((s) => s.meta.matchHistory);
  const matchHistory = rawMatchHistory ?? EMPTY_MATCH_HISTORY;
  const recordMatchHistory = useVaultStore((s) => s.recordMatchHistory);
  const addToast = useVaultStore((s) => s.addToast);

  const friendships = useFriendsStore((s) => s.friendships);

  const incomingInvites = useArenaStore((s) => s.incomingInvites);
  const outgoingInvites = useArenaStore((s) => s.outgoingInvites);
  const mode = useArenaStore((s) => s.mode);
  const activeRoomCode = useArenaStore((s) => s.roomCode);
  const connectionStatus = useArenaStore((s) => s.connectionStatus);
  const roomState = useArenaStore((s) => s.roomState);
  const lastError = useArenaStore((s) => s.lastError);
  const busy = useArenaStore((s) => s.busy);
  const createOnlineMatch = useArenaStore((s) => s.createOnlineMatch);
  const joinOnlineMatch = useArenaStore((s) => s.joinOnlineMatch);
  const startSoloPractice = useArenaStore((s) => s.startSoloPractice);
  const dispatchAction = useArenaStore((s) => s.dispatchAction);
  const leaveRoom = useArenaStore((s) => s.leaveRoom);
  const sendChallengeInvite = useArenaStore((s) => s.sendChallengeInvite);
  const acceptInvite = useArenaStore((s) => s.acceptInvite);
  const declineInvite = useArenaStore((s) => s.declineInvite);
  const cancelInvite = useArenaStore((s) => s.cancelInvite);
  const clearError = useArenaStore((s) => s.clearError);

  const isVerified = !isDemo && Boolean(user) && emailVerified;
  const myUid = user?.uid || 'solo_host';
  const myName = metaDisplayName || user?.displayName || 'Collezionista';

  // Accepted friends list
  const acceptedFriends = useMemo(() => {
    if (!user) return [];
    return friendships
      .filter((f) => f.status === 'accepted')
      .map((f) => ({
        uid: getOtherFriendUid(f, user.uid),
        name: getOtherFriendName(f, user.uid),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [friendships, user]);

  // Playable decks (non-empty)
  const playableDecks = useMemo(
    () =>
      [...decks]
        .filter((d) => getDeckTotalCards(d) > 0)
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)),
    [decks]
  );

  // Lobby form state
  const preselectDeckId = searchParams.get('deck') || '';
  const preselectChallengeUid = searchParams.get('challenge') || '';

  const [selectedDeckId, setSelectedDeckId] = useState<string>(() => preselectDeckId || playableDecks[0]?.id || '');
  const [format, setFormat] = useState<DeckFormat>(() => {
    const d = playableDecks.find((x) => x.id === preselectDeckId) || playableDecks[0];
    return d?.format || 'Commander';
  });
  const [maxPlayers, setMaxPlayers] = useState<number>(() => getFormatRuleDefaults(format).maxPlayers);
  const [startingLife, setStartingLife] = useState<number>(() => getFormatRuleDefaults(format).startingLife);
  const [selectedFriendUids, setSelectedFriendUids] = useState<string[]>(() =>
    preselectChallengeUid ? [preselectChallengeUid] : []
  );
  const [joinInput, setJoinInput] = useState('');
  const [withDummyBot, setWithDummyBot] = useState(true);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);
  const [invitingUid, setInvitingUid] = useState<string | null>(null);
  const [acceptingInviteId, setAcceptingInviteId] = useState<string | null>(null);
  const preselectedAppliedRef = useRef<string>('');
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Join preview state when navigating directly to /arena/AR-XXXX-YYYY
  const normalizedRouteCode = routeRoomCode ? normalizeArenaRoomCode(routeRoomCode) : '';
  const [routeSummary, setRouteSummary] = useState<ArenaRoomSummary | null>(null);
  const [routeSummaryLoading, setRouteSummaryLoading] = useState(false);
  const [routeSummaryError, setRouteSummaryError] = useState<string | null>(null);

  // Keep selectedDeckId valid when decks hydrate (apply ?deck= preselection at most once per param value)
  useEffect(() => {
    if (
      preselectDeckId &&
      preselectedAppliedRef.current !== preselectDeckId &&
      playableDecks.some((d) => d.id === preselectDeckId)
    ) {
      preselectedAppliedRef.current = preselectDeckId;
      setSelectedDeckId(preselectDeckId);
      const d = playableDecks.find((x) => x.id === preselectDeckId);
      if (d) {
        const defs = getFormatRuleDefaults(d.format);
        setFormat(d.format);
        setMaxPlayers(defs.maxPlayers);
        setStartingLife(defs.startingLife);
      }
      return;
    }
    if (!playableDecks.some((d) => d.id === selectedDeckId) && playableDecks[0]) {
      setSelectedDeckId(playableDecks[0].id);
    }
  }, [playableDecks, preselectDeckId, selectedDeckId]);

  useEffect(() => {
    if (preselectChallengeUid && !selectedFriendUids.includes(preselectChallengeUid)) {
      setSelectedFriendUids([preselectChallengeUid]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectChallengeUid]);

  // Redirect ?room=AR-XXXX-YYYY shortcut cleanly
  useEffect(() => {
    const roomParam = searchParams.get('room');
    if (roomParam && !routeRoomCode) {
      const code = extractArenaRoomCodeFromInput(roomParam);
      if (code) {
        navigate(`/arena/${encodeURIComponent(code)}`, { replace: true });
      }
    }
  }, [searchParams, routeRoomCode, navigate]);

  // Fetch room info when opening /arena/:roomCode without being connected to it yet
  const isSeatedInRouteRoom =
    Boolean(roomState) &&
    ((mode === 'solo' && (!normalizedRouteCode || activeRoomCode === normalizedRouteCode)) ||
      (mode === 'online' && activeRoomCode === normalizedRouteCode));

  useEffect(() => {
    if (!normalizedRouteCode || isSeatedInRouteRoom || !isVerified) {
      setRouteSummary(null);
      setRouteSummaryError(null);
      return;
    }
    if (!isValidArenaRoomCode(normalizedRouteCode)) {
      setRouteSummaryError('Codice stanza non valido (formato atteso: AR-XXXX-YYYY).');
      return;
    }
    let alive = true;
    setRouteSummaryLoading(true);
    setRouteSummaryError(null);
    fetchArenaRoomInfo(normalizedRouteCode)
      .then((summary) => {
        if (alive) setRouteSummary(summary);
      })
      .catch((err) => {
        if (alive) setRouteSummaryError(err instanceof Error ? err.message : 'Stanza non trovata.');
      })
      .finally(() => {
        if (alive) setRouteSummaryLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [normalizedRouteCode, isSeatedInRouteRoom, isVerified]);

  // Surface store errors via toast
  useEffect(() => {
    if (lastError) {
      addToast(lastError, 'warning');
      clearError();
    }
  }, [lastError, addToast, clearError]);

  const selectedDeck = useMemo(
    () => playableDecks.find((d) => d.id === selectedDeckId) || null,
    [playableDecks, selectedDeckId]
  );

  const h2hStats = useMemo(
    () => computeArenaHeadToHeadStats(matchHistory, myName),
    [matchHistory, myName]
  );

  const handleFormatChange = (nextFmt: DeckFormat) => {
    setFormat(nextFmt);
    const defs = getFormatRuleDefaults(nextFmt);
    setMaxPlayers(defs.maxPlayers);
    setStartingLife(defs.startingLife);
  };

  const toggleFriendInvite = (uid: string) => {
    setSelectedFriendUids((prev) => {
      if (prev.includes(uid)) return prev.filter((x) => x !== uid);
      if (prev.length >= 3) {
        addToast('Puoi invitare fino a 3 amici per tavolo (max 4 giocatori).', 'info');
        return prev;
      }
      return [...prev, uid];
    });
  };

  const handleCreateOnlineRoom = async () => {
    if (!isVerified || !user) {
      addToast('Accedi con un account con email verificata per creare tavoli online.', 'warning');
      return;
    }
    if (!selectedDeck) {
      addToast('Crea o seleziona prima almeno un mazzo con carte nel tuo Vault.', 'warning');
      return;
    }
    try {
      const code = await createOnlineMatch({
        hostName: myName,
        format,
        startingLife,
        maxPlayers: Math.max(maxPlayers, selectedFriendUids.length + 1),
        deck: selectedDeck,
      });

      // Fire friend invites in parallel (best-effort; never blocks room creation)
      if (selectedFriendUids.length > 0) {
        const inviteResults = await Promise.allSettled(
          selectedFriendUids.map((fUid) => {
            const friend = acceptedFriends.find((f) => f.uid === fUid);
            return sendChallengeInvite({
              roomCode: code,
              hostUid: user.uid,
              hostName: myName,
              recipientUid: fUid,
              recipientName: friend?.name || 'Amico',
              format,
              maxPlayers: Math.max(maxPlayers, selectedFriendUids.length + 1),
              hostDeckName: selectedDeck.name,
            });
          })
        );
        const sentCount = inviteResults.filter((r) => r.status === 'fulfilled').length;
        if (sentCount > 0) {
          addToast(
            `Stanza ${code} creata e sfida inviata a ${sentCount} ${sentCount === 1 ? 'amico' : 'amici'}!`,
            'success'
          );
        }
      } else {
        addToast(`Stanza online ${code} creata! Condividi il codice o invita gli amici.`, 'success');
      }
      navigate(`/arena/${encodeURIComponent(code)}`);
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Errore creazione stanza.', 'error');
    }
  };

  const handleJoinByCode = async (codeOverride?: string) => {
    if (!isVerified) {
      addToast('Accedi con un account con email verificata per entrare in una stanza online.', 'warning');
      return;
    }
    const code = extractArenaRoomCodeFromInput(codeOverride || joinInput);
    if (!code) {
      addToast('Inserisci un codice stanza valido (es. AR-ABCD-2345) o un link invito.', 'warning');
      return;
    }
    try {
      await joinOnlineMatch({
        roomCode: code,
        displayName: myName,
        deck: selectedDeck,
      });
      navigate(`/arena/${encodeURIComponent(code)}`);
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Impossibile entrare nella stanza.', 'error');
    }
  };

  const handleStartSolo = async () => {
    if (!selectedDeck) {
      addToast('Seleziona un mazzo con almeno una carta per iniziare la pratica.', 'warning');
      return;
    }
    const code = await startSoloPractice({
      hostUid: myUid,
      hostName: myName,
      format,
      startingLife,
      deck: selectedDeck,
      withDummyOpponent: withDummyBot,
    });
    if (code) navigate(`/arena/${encodeURIComponent(code)}`);
  };

  const handleCopyText = async (text: string, which: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(which);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedKey(null);
      }, 1800);
      addToast(which === 'link' ? 'Link invito copiato!' : 'Codice stanza copiato!', 'success');
    } catch {
      addToast(text, 'info');
    }
  };

  const handleSendInLobbyInvite = async (friendUid: string, friendName: string) => {
    if (!user || !roomState || invitingUid) return;
    setInvitingUid(friendUid);
    try {
      await sendChallengeInvite({
        roomCode: roomState.roomCode,
        hostUid: user.uid,
        hostName: myName,
        recipientUid: friendUid,
        recipientName: friendName,
        format: roomState.settings.format,
        maxPlayers: roomState.settings.maxPlayers,
        hostDeckName: roomState.players.find((p) => p.uid === user.uid)?.deckName,
      });
      addToast(`Sfida inviata a ${friendName}!`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Impossibile inviare l’invito.', 'error');
    } finally {
      setInvitingUid(null);
    }
  };

  // =========================================================================
  // VIEW A: ACTIVE LIVE TABLETOP (playing or finished)
  // =========================================================================
  if (roomState && (roomState.status === 'playing' || roomState.status === 'finished') && (isSeatedInRouteRoom || mode === 'solo')) {
    return (
      <ArenaTabletop
        state={roomState}
        connectionStatus={connectionStatus}
        onAction={(action) => {
          const res = dispatchAction(action);
          if (!res.ok && res.error) addToast(res.error, 'warning');
        }}
        onSaveHistory={async (entry) => {
          await recordMatchHistory(entry);
        }}
        onExit={() => {
          leaveRoom(true);
          navigate('/arena');
        }}
        onToast={addToast}
      />
    );
  }

  // =========================================================================
  // VIEW B: PRE-GAME ONLINE ROOM LOBBY (waiting for friends / deck selection)
  // =========================================================================
  if (roomState && roomState.status === 'lobby' && isSeatedInRouteRoom) {
    const isHost = roomState.hostUid === roomState.viewerUid;
    const meSeated = roomState.players.find((p) => p.uid === roomState.viewerUid);
    const roomLink = buildArenaRoomInviteUrl(roomState.roomCode);
    const roomInvites = outgoingInvites.filter((inv) => inv.roomCode === roomState.roomCode);
    const allHaveDecks = roomState.players.every((p) => p.isDummy || p.deckCardCount > 0);
    const canStart = isHost && roomState.players.length >= 2 && allHaveDecks;

    return (
      <div className="space-y-5 max-w-5xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <button
              type="button"
              onClick={() => {
                leaveRoom(true);
                navigate('/arena');
              }}
              className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1 mb-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Esci dalla Stanza
            </button>
            <h1 className="font-display text-2xl font-bold text-white flex items-center gap-2.5">
              <Flame className="w-6 h-6 text-amber-400" />
              Lobby Stanza Online · <span className="font-mono text-indigo-300">{roomState.roomCode}</span>
            </h1>
            <p className="text-xs text-slate-400">
              {roomState.settings.format} · {roomState.settings.startingLife} vite iniziali ·{' '}
              {roomState.players.length}/{roomState.settings.maxPlayers} giocatori seduti
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopyText(roomState.roomCode, 'code')}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-mono font-bold text-white flex items-center gap-1.5 cursor-pointer"
            >
              {copiedKey === 'code' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {roomState.roomCode}
            </button>
            <button
              type="button"
              onClick={() => handleCopyText(roomLink, 'link')}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
            >
              {copiedKey === 'link' ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
              Copia Link Invito
            </button>
          </div>
        </div>

        {/* Seats Grid */}
        <section className="vault-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-400" />
              Posti al Tavolo ({roomState.players.length}/{roomState.settings.maxPlayers})
            </h2>
            <span className="text-xs text-slate-400">
              Connessione:{' '}
              <strong className={connectionStatus === 'connected' ? 'text-emerald-300' : 'text-amber-300'}>
                {connectionStatus === 'connected' ? 'Live' : 'Sincronizzazione...'}
              </strong>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {Array.from({ length: roomState.settings.maxPlayers }).map((_, idx) => {
              const p = roomState.players[idx];
              if (!p) {
                return (
                  <div
                    key={idx}
                    className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-4 flex items-center justify-center text-xs text-slate-500 min-h-[88px]"
                  >
                    Posto #{idx + 1} libero — in attesa di un amico...
                  </div>
                );
              }
              return (
                <div
                  key={p.uid}
                  className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-3.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {sanitizeScryfallImageUrl(p.commanderImage) ? (
                      <img
                        src={sanitizeScryfallImageUrl(p.commanderImage)}
                        alt={p.commanderName || p.deckName || 'Mazzo'}
                        className="w-11 h-14 object-cover rounded-lg border border-slate-700 shrink-0"
                      />
                    ) : (
                      <div
                        className="w-11 h-14 rounded-lg border border-slate-700 flex items-center justify-center shrink-0"
                        style={{ backgroundColor: `${p.color}22` }}
                      >
                        <Layers className="w-5 h-5" style={{ color: p.color }} />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full ${p.connected ? 'bg-emerald-400' : 'bg-slate-600'}`}
                        />
                        <span className="font-display font-bold text-sm text-white truncate">
                          {p.name}
                        </span>
                        {p.uid === roomState.hostUid && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9px] font-bold">
                            HOST
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-300 truncate mt-0.5">
                        {p.deckName ? `${p.deckName} (${p.deckCardCount} carte)` : 'Nessun mazzo selezionato'}
                      </div>
                      <div className="text-[11px] mt-0.5">
                        {p.ready && p.deckCardCount > 0 ? (
                          <span className="text-emerald-300 font-semibold">✓ Pronto</span>
                        ) : (
                          <span className="text-amber-300">Scegliendo il mazzo...</span>
                        )}
                      </div>
                    </div>
                  </div>
                  {isHost && p.uid !== roomState.hostUid && (
                    <button
                      type="button"
                      onClick={() => dispatchAction({ type: 'kick_player', targetUid: p.uid })}
                      title="Rimuovi dalla lobby"
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* My Deck Picker inside Lobby */}
          <div className="pt-3 border-t border-slate-800 flex flex-wrap items-end justify-between gap-3">
            <div className="flex-1 min-w-[220px] space-y-1">
              <label htmlFor="arena-lobby-deck" className="text-xs font-semibold text-slate-300 block">
                Il tuo Mazzo per questa partita:
              </label>
              <select
                id="arena-lobby-deck"
                value={meSeated?.deckId || selectedDeckId}
                onChange={(e) => {
                  setSelectedDeckId(e.target.value);
                  const d = playableDecks.find((x) => x.id === e.target.value);
                  if (d) {
                    const converted = convertDeckRecordToArenaDeck(d);
                    if (converted) dispatchAction({ type: 'select_deck', deck: converted });
                  }
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
              >
                {playableDecks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.format} · {getDeckTotalCards(d)} carte)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {meSeated && (
                <button
                  type="button"
                  onClick={() => dispatchAction({ type: 'set_ready', ready: !meSeated.ready })}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer ${
                    meSeated.ready
                      ? 'bg-emerald-600/25 border-emerald-400/50 text-emerald-200'
                      : 'bg-slate-800 border-slate-700 text-slate-200'
                  }`}
                >
                  {meSeated.ready ? '✓ Pronto' : 'Segna Pronto'}
                </button>
              )}
              {isHost && (
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() => dispatchAction({ type: 'start_game' })}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-indigo-600/25 cursor-pointer"
                >
                  <Play className="w-4 h-4" /> Inizia Partita (Sorteggio d20)
                </button>
              )}
            </div>
          </div>
          {isHost && !canStart && (
            <p className="text-[11px] text-amber-300/90">
              {roomState.players.length < 2
                ? 'Invita almeno un amico o condividi il codice stanza per iniziare.'
                : 'Attendi che tutti i giocatori selezionino un mazzo valido.'}
            </p>
          )}
        </section>

        {/* Host Room Settings + Invite Accepted Friends */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Invite Friends */}
          <section className="vault-panel rounded-2xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-amber-400" /> Invita Amici Online
            </h2>
            {acceptedFriends.length === 0 ? (
              <p className="text-xs text-slate-400">
                Non hai ancora amici collegati.{' '}
                <Link to="/friends" className="text-indigo-300 hover:underline font-semibold">
                  Aggiungi amici nella sezione Amici →
                </Link>{' '}
                oppure condividi il link stanza qui sopra!
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {acceptedFriends.map((fr) => {
                  const alreadySeated = roomState.players.some((p) => p.uid === fr.uid);
                  const sentInv = roomInvites.find((inv) => inv.recipientUid === fr.uid);
                  return (
                    <div
                      key={fr.uid}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800 text-xs"
                    >
                      <span className="font-semibold text-white truncate">{fr.name}</span>
                      {alreadySeated ? (
                        <span className="text-emerald-300 font-semibold text-[11px]">✓ Al tavolo</span>
                      ) : sentInv && sentInv.status === 'pending' ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-amber-300 text-[11px]">Invitato...</span>
                          <button
                            type="button"
                            onClick={() => void cancelInvite(sentInv.id)}
                            className="text-[10px] text-slate-400 hover:text-rose-300 cursor-pointer"
                          >
                            Annulla
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={invitingUid === fr.uid}
                          onClick={() => handleSendInLobbyInvite(fr.uid, fr.name)}
                          className="px-3 py-1 rounded-lg bg-amber-600/80 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Send className="w-3 h-3" /> Sfida
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Host Settings */}
          <section className="vault-panel rounded-2xl p-5 space-y-3 text-xs">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Shield className="w-4 h-4 text-indigo-400" /> Regole del Tavolo
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-slate-400 block">Formato</span>
                <select
                  disabled={!isHost}
                  value={roomState.settings.format}
                  onChange={(e) =>
                    dispatchAction({
                      type: 'update_room_settings',
                      format: e.target.value as DeckFormat,
                    })
                  }
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white disabled:opacity-60"
                >
                  {FORMAT_LIST.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 block">Giocatori Max</span>
                <select
                  disabled={!isHost}
                  value={roomState.settings.maxPlayers}
                  onChange={(e) =>
                    dispatchAction({
                      type: 'update_room_settings',
                      maxPlayers: Number(e.target.value),
                    })
                  }
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white disabled:opacity-60"
                >
                  <option value={2}>2 (1v1)</option>
                  <option value={3}>3 (Pod)</option>
                  <option value={4}>4 (Pod Commander)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 block">Vita Iniziale</span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  disabled={!isHost}
                  value={roomState.settings.startingLife}
                  onChange={(e) =>
                    dispatchAction({
                      type: 'update_room_settings',
                      startingLife: Number(e.target.value) || 20,
                    })
                  }
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white disabled:opacity-60"
                />
              </label>
              <div className="flex items-end pb-1">
                <div className="text-[11px] text-slate-400 leading-snug">
                  Mulligan: <strong>{roomState.settings.freeFirstMulligan ? '1° Gratis' : 'Standard'}</strong>
                  <br />
                  Danni CMD: <strong>{roomState.settings.hasCommanderDamage ? `Letale ${roomState.settings.cmdDamageLethal}` : 'No'}</strong>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW C: DIRECT ROOM JOIN SCREEN (/arena/:roomCode not yet seated)
  // =========================================================================
  if (normalizedRouteCode) {
    return (
      <div className="max-w-xl mx-auto py-8 space-y-4">
        <button
          type="button"
          onClick={() => navigate('/arena')}
          className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Torna alla Lobby Arena
        </button>

        <div className="vault-panel rounded-2xl p-6 space-y-5 border border-indigo-500/40">
          <div className="text-center space-y-1.5">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center">
              <Swords className="w-6 h-6 text-indigo-300" />
            </div>
            <h1 className="font-display text-2xl font-bold text-white">
              Entra al Tavolo <span className="font-mono text-indigo-300">{normalizedRouteCode}</span>
            </h1>
            {routeSummaryLoading ? (
              <div className="text-xs text-slate-400 flex items-center justify-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Verifica stanza...
              </div>
            ) : routeSummary ? (
              <p className="text-xs text-slate-300">
                Host: <strong>{routeSummary.hostName}</strong> · Formato:{' '}
                <strong>{routeSummary.format}</strong> ({routeSummary.startingLife} vite) ·{' '}
                {routeSummary.playersCount}/{routeSummary.maxPlayers} giocatori
              </p>
            ) : routeSummaryError ? (
              <p className="text-xs text-rose-300">{routeSummaryError}</p>
            ) : null}
          </div>

          {!isVerified ? (
            <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-100 text-center">
              Per unirti a una partita online con amici devi accedere con un account con email verificata.
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <label htmlFor="arena-join-deck" className="text-xs font-semibold text-slate-300 block">
                  Scegli il tuo Mazzo dal Vault:
                </label>
                {playableDecks.length === 0 ? (
                  <p className="text-xs text-rose-300">
                    Non hai ancora mazzi con carte.{' '}
                    <Link to="/decks" className="underline font-semibold">
                      Crea un mazzo prima →
                    </Link>
                  </p>
                ) : (
                  <select
                    id="arena-join-deck"
                    value={selectedDeckId}
                    onChange={(e) => setSelectedDeckId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    {playableDecks.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.format} · {getDeckTotalCards(d)} carte)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <button
                type="button"
                disabled={busy || Boolean(routeSummaryError) || playableDecks.length === 0}
                onClick={() => void handleJoinByCode(normalizedRouteCode)}
                className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                {routeSummary?.alreadySeated ? 'Riconnettiti al Tavolo' : 'Siediti al Tavolo Online'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW D: MAIN ARENA LOBBY (/arena)
  // =========================================================================
  return (
    <div className="space-y-6">
      {/* Hero Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white flex items-center gap-2.5">
            <Flame className="w-7 h-7 text-amber-400" />
            Arena Online — Sfida gli Amici
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Gioca a Magic: The Gathering online con i mazzi del tuo Vault in 1v1 o Pod Commander fino a 4 giocatori, con fasi guidate, pila magie, combattimento assistito e mani segrete protette sul server.
          </p>
        </div>
        {!isVerified && (
          <div className="px-3.5 py-2 rounded-xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 max-w-sm">
            <strong>Modalità Ospite / Email non verificata:</strong> puoi provare subito la{' '}
            <strong>Modalità Pratica Solo</strong>. Verifica il tuo account per le sfide online multiplayer.
          </div>
        )}
      </div>

      {/* ACTIVE ROOM RETURN BANNER */}
      {activeRoomCode && roomState && (
        <section className="rounded-2xl bg-indigo-600/20 border border-indigo-400/45 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <Flame className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <div className="font-display font-bold text-white text-sm">
                Hai un tavolo attivo: <span className="font-mono text-indigo-200">{activeRoomCode}</span>
              </div>
              <div className="text-slate-300">
                {roomState.settings.format} · {roomState.status === 'lobby' ? 'In lobby' : 'Partita in corso'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate(`/arena/${encodeURIComponent(activeRoomCode)}`)}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" /> Torna al Tavolo Attivo
            </button>
            <button
              type="button"
              onClick={() => leaveRoom(true)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
            >
              Esci
            </button>
          </div>
        </section>
      )}

      {/* INCOMING FRIEND CHALLENGES */}
      {incomingInvites.length > 0 && (
        <section className="rounded-2xl bg-gradient-to-r from-amber-500/15 via-indigo-600/15 to-purple-600/15 border border-amber-400/50 p-4 space-y-3">
          <div className="flex items-center gap-2 font-display font-bold text-amber-200 text-sm">
            <Flame className="w-4 h-4 text-amber-400" />
            Sfide Ricevute dagli Amici ({incomingInvites.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {incomingInvites.map((inv) => (
              <div
                key={inv.id}
                className="p-3.5 rounded-xl bg-slate-950/85 border border-amber-400/35 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-bold text-white text-sm">
                    ⚔️ {inv.hostName} ti sfida!
                  </div>
                  <div className="text-slate-300">
                    {inv.format} · {inv.maxPlayers > 2 ? `Pod ${inv.maxPlayers}P` : '1v1'}
                    {inv.hostDeckName ? ` · Mazzo: ${inv.hostDeckName}` : ''}
                  </div>
                  <div className="text-[10px] font-mono text-indigo-300">Stanza {inv.roomCode}</div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={acceptingInviteId === inv.id}
                    onClick={async () => {
                      if (acceptingInviteId) return;
                      setAcceptingInviteId(inv.id);
                      try {
                        await acceptInvite(inv.id);
                        navigate(`/arena/${encodeURIComponent(inv.roomCode)}`);
                      } catch (err) {
                        addToast(
                          err instanceof Error ? err.message : 'Impossibile accettare la sfida.',
                          'error'
                        );
                      } finally {
                        setAcceptingInviteId(null);
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> {acceptingInviteId === inv.id ? '...' : 'Accetta'}
                  </button>
                  <button
                    type="button"
                    disabled={acceptingInviteId === inv.id}
                    onClick={() => void declineInvite(inv.id).catch(() => addToast('Errore rifiuto invito.', 'error'))}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-300 font-semibold cursor-pointer"
                  >
                    Rifiuta
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* MAIN TWO-COLUMN ACTION GRID */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-5">
        {/* LEFT: CREATE ONLINE TABLE */}
        <section className="vault-panel rounded-2xl p-5 space-y-4 border border-indigo-500/30">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Swords className="w-5 h-5 text-indigo-400" /> Crea un Nuovo Tavolo Online
              </h2>
              <p className="text-xs text-slate-400">
                Configura formato, posti al tavolo, scegli il tuo mazzo e invita i tuoi amici in 1 click.
              </p>
            </div>
          </div>

          {/* Format + Max Players + Starting Life */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-400 font-semibold block">Formato</span>
              <select
                value={format}
                onChange={(e) => handleFormatChange(e.target.value as DeckFormat)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
              >
                {FORMAT_LIST.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            <div className="space-y-1">
              <span className="text-slate-400 font-semibold block">Giocatori</span>
              <div className="grid grid-cols-3 gap-1">
                {[2, 3, 4].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMaxPlayers(n)}
                    className={`py-2 rounded-xl font-bold border cursor-pointer transition ${
                      maxPlayers === n
                        ? 'bg-indigo-600 border-indigo-400 text-white'
                        : 'bg-slate-950 border-slate-700 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {n === 2 ? '1v1' : `${n}P`}
                  </button>
                ))}
              </div>
            </div>
            <label className="space-y-1">
              <span className="text-slate-400 font-semibold block">Vite Iniziali</span>
              <input
                type="number"
                min={1}
                max={1000}
                value={startingLife}
                onChange={(e) => setStartingLife(Math.max(1, Number(e.target.value) || 20))}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono"
              />
            </label>
          </div>

          {/* Visual Deck Picker */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-300">Scegli il tuo Mazzo ({playableDecks.length} disponibili)</span>
              <Link to="/decks" className="text-indigo-300 hover:underline text-[11px]">
                Gestisci Mazzi →
              </Link>
            </div>
            {playableDecks.length === 0 ? (
              <div className="p-5 rounded-xl bg-slate-950/70 border border-dashed border-slate-800 text-center text-xs text-slate-400 space-y-2">
                <p>Non hai ancora nessun mazzo con carte nel tuo Vault.</p>
                <Link
                  to="/decks"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 text-white font-semibold"
                >
                  <Layers className="w-3.5 h-3.5" /> Crea il tuo primo Mazzo
                </Link>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                {playableDecks.map((d) => {
                  const selected = d.id === selectedDeckId;
                  const cover = d.commander?.image || d.coverImage || d.mainboard[0]?.image;
                  const total = getDeckTotalCards(d);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        setSelectedDeckId(d.id);
                        handleFormatChange(d.format);
                      }}
                      className={`p-2.5 rounded-xl border text-left flex items-center gap-2.5 transition cursor-pointer ${
                        selected
                          ? 'bg-indigo-600/20 border-indigo-400 ring-1 ring-indigo-400/50'
                          : 'bg-slate-900/80 border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      {cover ? (
                        <img
                          src={cover}
                          alt={d.name}
                          loading="lazy"
                          onError={(e) => handleCardImgError(e, d.commander?.name || d.name)}
                          className="w-10 h-14 object-cover rounded-lg shrink-0 border border-slate-700"
                        />
                      ) : (
                        <div className="w-10 h-14 rounded-lg bg-slate-800 flex items-center justify-center shrink-0">
                          <Layers className="w-4 h-4 text-slate-500" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-white truncate">{d.name}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5">
                          <span>{d.format}</span>
                          <span>·</span>
                          <span>{total} carte</span>
                        </div>
                        {d.colorIdentity && d.colorIdentity.length > 0 && (
                          <div className="mt-1">
                            <ColorIdentityPips colors={d.colorIdentity} size="xs" />
                          </div>
                        )}
                      </div>
                      {selected && <CheckCircle2 className="w-4 h-4 text-indigo-300 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Direct Friend Invite Selection */}
          {isVerified && (
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-amber-300" />
                  Sfida subito i tuoi Amici (opzionale)
                </span>
                <Link to="/friends" className="text-amber-300 hover:underline text-[11px]">
                  Lista Amici →
                </Link>
              </div>
              {acceptedFriends.length === 0 ? (
                <p className="text-[11px] text-slate-500">
                  Nessun amico collegato ancora — potrai comunque condividere il codice o il link della stanza su WhatsApp/Discord!
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {acceptedFriends.map((fr) => {
                    const active = selectedFriendUids.includes(fr.uid);
                    return (
                      <button
                        key={fr.uid}
                        type="button"
                        onClick={() => toggleFriendInvite(fr.uid)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 cursor-pointer transition ${
                          active
                            ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {active ? <Check className="w-3 h-3" /> : <UserPlus className="w-3 h-3" />}
                        {fr.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={busy || !isVerified || !selectedDeck}
            onClick={() => void handleCreateOnlineRoom()}
            className="w-full py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 disabled:opacity-45 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/25 cursor-pointer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Flame className="w-4 h-4" />}
            {selectedFriendUids.length > 0
              ? `Crea Stanza e Sfida ${selectedFriendUids.length} ${selectedFriendUids.length === 1 ? 'Amico' : 'Amici'}`
              : 'Crea Stanza Online & Genera Codice'}
          </button>
        </section>

        {/* RIGHT: JOIN BY CODE + SOLO PRACTICE MODE */}
        <div className="space-y-5">
          {/* Join with Room Code */}
          <section className="vault-panel rounded-2xl p-5 space-y-3.5 border border-emerald-500/25">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Link2 className="w-5 h-5 text-emerald-400" /> Entra con Codice o Link Stanza
            </h2>
            <p className="text-xs text-slate-400">
              Incolla il codice stanza (es. <code className="text-emerald-300">AR-7K9M-2P4X</code>) o il link ricevuto da un amico su WhatsApp o Discord.
            </p>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void handleJoinByCode();
              }}
            >
              <input
                type="text"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="AR-XXXX-YYYY oppure link stanza..."
                className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
              />
              <button
                type="submit"
                disabled={busy || !isVerified || !joinInput.trim()}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-bold shrink-0 cursor-pointer"
              >
                Entra
              </button>
            </form>
          </section>

          {/* Solo / Practice Mode */}
          <section className="vault-panel rounded-2xl p-5 space-y-3.5 border border-amber-500/25">
            <div>
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Bot className="w-5 h-5 text-amber-400" /> Modalità Pratica / Tavolo Solo
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Prova il tavolo Arena completo in solitaria (fasi, pila, combattimento, Scry/Tutor, pedine e segnalini) prima di sfidare un amico. Funziona anche offline!
              </p>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={withDummyBot}
                onChange={(e) => setWithDummyBot(e.target.checked)}
                className="accent-amber-500"
              />
              Includi Avversario Bot Bersaglio (con creature bloccanti per testare il combattimento)
            </label>

            <button
              type="button"
              disabled={!selectedDeck}
              onClick={handleStartSolo}
              className="w-full py-2.5 rounded-xl bg-amber-600/85 hover:bg-amber-500 disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-4 h-4" /> Avvia Tavolo Pratica con "{selectedDeck?.name || 'Mazzo'}"
            </button>
          </section>
        </div>
      </div>

      {/* ================================================================ */}
      {/* MATCH HISTORY & HEAD-TO-HEAD V/S FRIENDS STATS                   */}
      {/* ================================================================ */}
      <section className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Trophy className="w-5 h-5 text-amber-400" /> Bilancio V/S Amici &amp; Storico Sfide
            </h2>
            <p className="text-xs text-slate-400">
              Statistiche sincronizzate automaticamente tra le partite online in Arena e il Registro Serate di Companion.
            </p>
          </div>
          <Link
            to="/companion"
            className="text-xs text-indigo-300 hover:underline font-semibold"
          >
            Apri Registro Completo →
          </Link>
        </div>

        {/* KPI Row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-slate-400">Partite Registrate</div>
            <div className="font-mono text-xl font-bold text-white mt-0.5">{h2hStats.totalMatches}</div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-slate-400">Sfide Arena Online</div>
            <div className="font-mono text-xl font-bold text-indigo-300 mt-0.5">{h2hStats.onlineMatches}</div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-slate-400">Tue Vittorie</div>
            <div className="font-mono text-xl font-bold text-emerald-300 mt-0.5">{h2hStats.myWins}</div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-slate-400">Winrate Globale</div>
            <div className="font-mono text-xl font-bold text-amber-300 mt-0.5">
              {h2hStats.totalMatches > 0 ? Math.round((h2hStats.myWins / h2hStats.totalMatches) * 100) : 0}%
            </div>
          </div>
        </div>

        {/* Head-to-Head Table */}
        {h2hStats.opponents.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-[11px] uppercase text-slate-400 border-b border-slate-800">
                <tr>
                  <th scope="col" className="py-2 pr-3">Avversario</th>
                  <th scope="col" className="py-2 px-3 text-center">Partite</th>
                  <th scope="col" className="py-2 px-3 text-center">Vinte</th>
                  <th scope="col" className="py-2 px-3 text-center">Perse</th>
                  <th scope="col" className="py-2 px-3 text-center">Online</th>
                  <th scope="col" className="py-2 pl-3 text-right">Winrate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {h2hStats.opponents.slice(0, 12).map((op) => {
                  const wr = op.played > 0 ? Math.round((op.wins / op.played) * 100) : 0;
                  return (
                    <tr key={op.opponentName} className="hover:bg-white/5">
                      <td className="py-2.5 pr-3 font-semibold text-white">{op.opponentName}</td>
                      <td className="py-2.5 px-3 text-center font-mono text-slate-300">{op.played}</td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold text-emerald-300">{op.wins}</td>
                      <td className="py-2.5 px-3 text-center font-mono text-rose-300">{op.losses}</td>
                      <td className="py-2.5 px-3 text-center font-mono text-indigo-300">{op.onlinePlayed}</td>
                      <td className="py-2.5 pl-3 text-right font-mono font-bold text-amber-300">{wr}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-6 text-center text-xs text-slate-500">
            Nessuna sfida registrata ancora. Completa una partita in Arena e salvala nello storico per costruire la tua classifica contro gli amici!
          </div>
        )}

        {/* Recent Matches Strip */}
        {matchHistory.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-2 border-t border-slate-800">
            {matchHistory.slice(0, 4).map((m) => (
              <div
                key={m.id}
                className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-amber-200 truncate">
                    🏆 {m.winnerName}
                    {m.winnerDeckName ? ` (${m.winnerDeckName})` : ''}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {m.format} · {m.players.map((p) => p.name).join(' vs ')}
                  </div>
                </div>
                <span className="text-[10px] font-mono text-slate-500 shrink-0">
                  {formatShortDate(m.date)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
