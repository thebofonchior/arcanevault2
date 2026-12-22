import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Crown,
  Dices,
  Eye,
  EyeOff,
  Flag,
  Flame,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  Shuffle,
  SkipForward,
  Skull,
  Sparkles,
  Swords,
  Target,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  ARENA_KEYWORD_LABELS,
  ARENA_PHASES,
  ARENA_PHASE_LABELS,
  ARENA_PHASE_SHORT_LABELS,
  ARENA_QUICK_EMOTES,
  buildArenaRoomInviteUrl,
  computeCombatOutcome,
  extractCardKeywords,
  getPermanentEffectiveStats,
  isLandTypeLine,
  isMdfcLandCard,
} from '../../lib/arenaEngine';
import { getCardImageUrl, handleCardImgError } from '../../lib/mtgUtils';
import { ManaPip } from '../ManaSymbol';
import { ConfirmModal } from '../ConfirmModal';
import { ArenaCardMenu, type ArenaCardMenuTarget } from './ArenaCardMenu';
import {
  ArenaCardZoomModal,
  ArenaDiceModal,
  ArenaMatchSummaryModal,
  ArenaPlayerCountersModal,
  ArenaScryModal,
  ArenaStackAbilityModal,
  ArenaTokenModal,
  ArenaTutorModal,
  ArenaZoneViewerModal,
} from './ArenaModals';
import type {
  ArenaActionPayload,
  ArenaCardInstance,
  ArenaManaColor,
  ArenaPermanent,
  ArenaPlayerState,
  ArenaProjectedState,
} from '../../types/arena';
import type { ArenaConnectionStatus } from '../../store/useArenaStore';
import type { MatchHistoryEntry } from '../../types/mtg';

const MANA_ORDER: ArenaManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

function playArenaChime(kind: 'turn' | 'ping' | 'spell', muted: boolean): void {
  if (muted || typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    if (kind === 'turn') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.14);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.start(now);
      osc.stop(now + 0.26);
    } else if (kind === 'ping') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.12);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.19);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(392, now);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.15);
    }
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 350);
  } catch {
    // Audio playback optional
  }
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface ArenaTabletopProps {
  state: ArenaProjectedState;
  connectionStatus: ArenaConnectionStatus;
  onAction: (action: ArenaActionPayload) => void;
  onSaveHistory: (entry: Omit<MatchHistoryEntry, 'id'>) => Promise<void>;
  onExit: () => void;
  onToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

export const ArenaTabletop: React.FC<ArenaTabletopProps> = ({
  state,
  connectionStatus,
  onAction,
  onSaveHistory,
  onExit,
  onToast,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const myUid = state.viewerUid;
  const me = useMemo(
    () => state.players.find((p) => p.uid === myUid) || state.players[0],
    [state.players, myUid]
  );
  const opponents = useMemo(
    () => state.players.filter((p) => p.uid !== me?.uid),
    [state.players, me?.uid]
  );
  const activePlayer = state.players[state.activeSeatIndex] || state.players[0];
  const isMyTurn = activePlayer?.uid === me?.uid;
  const isHost = state.hostUid === myUid;

  // UI state
  const [menuState, setMenuState] = useState<{
    target: ArenaCardMenuTarget;
    anchor: { x: number; y: number };
  } | null>(null);
  const [zoomItem, setZoomItem] = useState<ArenaPermanent | ArenaCardInstance | null>(null);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [diceOpen, setDiceOpen] = useState(false);
  const [abilityOpen, setAbilityOpen] = useState(false);
  const [zoneViewer, setZoneViewer] = useState<{ playerUid: string; zone: 'graveyard' | 'exile' } | null>(null);
  const [countersTargetUid, setCountersTargetUid] = useState<string | null>(null);
  const [libraryMenuOpen, setLibraryMenuOpen] = useState(false);
  const [focusedOppUid, setFocusedOppUid] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatFilter, setChatFilter] = useState<'all' | 'chat' | 'log'>('all');
  const [chatInput, setChatInput] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [confirmConcedeOpen, setConfirmConcedeOpen] = useState(false);
  const [historySaved, setHistorySaved] = useState(false);

  // Combat selection state
  const [attackDefenderUid, setAttackDefenderUid] = useState<string>('');
  const [selectedAttackerForBlock, setSelectedAttackerForBlock] = useState<string | null>(null);

  // Live clock tick
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Reset historySaved on rematch
  useEffect(() => {
    if (state.status === 'playing') {
      setHistorySaved(false);
    }
  }, [state.status, state.startedAt]);

  // Default attack defender to first alive opponent
  useEffect(() => {
    const aliveOpps = opponents.filter((o) => !o.eliminated);
    if (!aliveOpps.some((o) => o.uid === attackDefenderUid)) {
      setAttackDefenderUid(aliveOpps[0]?.uid || '');
    }
  }, [opponents, attackDefenderUid]);

  // Auto-select first attacker for defending player during Declare Blockers
  useEffect(() => {
    if (state.phase === 'combat_blockers' && state.combat.attackers.length > 0) {
      if (!selectedAttackerForBlock || !state.combat.attackers.some((a) => a.attackerUid === selectedAttackerForBlock)) {
        const attackingMe = state.combat.attackers.find((a) => a.defenderUid === me?.uid);
        setSelectedAttackerForBlock(attackingMe?.attackerUid || state.combat.attackers[0].attackerUid);
      }
    } else {
      setSelectedAttackerForBlock(null);
    }
  }, [state.phase, state.combat.attackers, me?.uid, selectedAttackerForBlock]);

  // Sound cues & unread counter
  const prevTurnRef = useRef(state.turnNumber);
  const prevPingCountRef = useRef(state.pings.length);
  const prevLogLenRef = useRef(state.log.length);
  const prevStackLenRef = useRef(state.stack.length);

  useEffect(() => {
    if (state.turnNumber > prevTurnRef.current && isMyTurn) {
      playArenaChime('turn', muted);
    }
    prevTurnRef.current = state.turnNumber;
  }, [state.turnNumber, isMyTurn, muted]);

  useEffect(() => {
    if (state.pings.length > prevPingCountRef.current) {
      playArenaChime('ping', muted);
    }
    prevPingCountRef.current = state.pings.length;
  }, [state.pings.length, muted]);

  useEffect(() => {
    if (state.stack.length > prevStackLenRef.current) {
      playArenaChime('spell', muted);
    }
    prevStackLenRef.current = state.stack.length;
  }, [state.stack.length, muted]);

  useEffect(() => {
    if (state.log.length > prevLogLenRef.current && !chatOpen) {
      const added = state.log.slice(prevLogLenRef.current);
      const chatAdded = added.filter((e) => e.kind === 'chat' || e.kind === 'emote' || e.kind === 'ping').length;
      if (chatAdded > 0) setUnreadCount((c) => c + chatAdded);
    }
    prevLogLenRef.current = state.log.length;
  }, [state.log, chatOpen]);

  useEffect(() => {
    if (chatOpen) setUnreadCount(0);
  }, [chatOpen]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && rootRef.current?.requestFullscreen) {
        await rootRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const openMenuAt = useCallback(
    (target: ArenaCardMenuTarget, x: number, y: number) => {
      setMenuState({ target, anchor: { x, y } });
    },
    []
  );

  const activePingMap = useMemo(() => {
    const map = new Map<string, (typeof state.pings)[number]>();
    for (const p of state.pings) {
      if (p.expiresAt > nowTick) {
        map.set(`${p.targetType}:${p.targetId}`, p);
      }
    }
    return map;
  }, [state.pings, nowTick]);

  const attackersByUid = useMemo(() => {
    const m = new Map<string, (typeof state.combat.attackers)[number]>();
    for (const a of state.combat.attackers) m.set(a.attackerUid, a);
    return m;
  }, [state.combat.attackers]);

  const blockersByUid = useMemo(() => {
    const m = new Map<string, (typeof state.combat.blockers)[number]>();
    for (const b of state.combat.blockers) m.set(b.blockerUid, b);
    return m;
  }, [state.combat.blockers]);

  const combatOutcome = useMemo(() => {
    if (state.combat.attackers.length === 0) return null;
    return computeCombatOutcome(state);
  }, [state]);

  const matchElapsedSec = state.startedAt ? Math.max(0, (nowTick - state.startedAt) / 1000) : 0;
  const turnElapsedSec = state.turnStartedAt ? Math.max(0, (nowTick - state.turnStartedAt) / 1000) : 0;

  const zoneViewerPlayer = zoneViewer
    ? state.players.find((p) => p.uid === zoneViewer.playerUid) || null
    : null;
  const countersTargetPlayer = countersTargetUid
    ? state.players.find((p) => p.uid === countersTargetUid) || null
    : null;

  const copyRoomCode = async () => {
    try {
      await navigator.clipboard.writeText(buildArenaRoomInviteUrl(state.roomCode));
      onToast(`Link stanza ${state.roomCode} copiato!`, 'success');
    } catch {
      onToast(`Codice stanza: ${state.roomCode}`, 'info');
    }
  };

  const handlePermanentClick = (perm: ArenaPermanent, isMine: boolean, ownerIsDummy?: boolean) => {
    // Combat attacker declaration
    if (state.phase === 'combat_attackers' && isMine && isMyTurn) {
      const stats = getPermanentEffectiveStats(perm);
      if (stats.isCreature && !perm.playedAsLand) {
        onAction({
          type: 'toggle_attacker',
          permanentUid: perm.uid,
          defenderUid: attackDefenderUid || undefined,
        });
        return;
      }
    }
    // Combat blocker declaration
    if (state.phase === 'combat_blockers' && selectedAttackerForBlock) {
      const canBlockWithThis = isMine || (state.soloMode && ownerIsDummy);
      const stats = getPermanentEffectiveStats(perm);
      if (canBlockWithThis && stats.isCreature && !perm.playedAsLand) {
        const curBlock = blockersByUid.get(perm.uid);
        onAction({
          type: 'assign_blocker',
          blockerUid: perm.uid,
          attackerUid: curBlock?.attackerUid === selectedAttackerForBlock ? null : selectedAttackerForBlock,
        });
        return;
      }
      // Clicking an attacking creature selects it as target to block
      if (attackersByUid.has(perm.uid)) {
        setSelectedAttackerForBlock(perm.uid);
        return;
      }
    }
    // Default click: TAP/UNTAP if own permanent (or inspect if opponent)
    if (isMine || (state.soloMode && ownerIsDummy)) {
      onAction({ type: 'tap_permanent', permanentUid: perm.uid });
    } else {
      setZoomItem(perm);
    }
  };

  const handleHandCardClick = (inst: ArenaCardInstance) => {
    if (!me) return;
    if (me.pendingBottomCount > 0) {
      onAction({ type: 'mulligan_bottom', cardUid: inst.uid });
      return;
    }
    if (isLandTypeLine(inst.card.typeLine)) {
      onAction({ type: 'cast_spell', cardUid: inst.uid, fromZone: 'hand', asLand: true });
      return;
    }
    onAction({ type: 'cast_spell', cardUid: inst.uid, fromZone: 'hand' });
  };

  const renderPermanentCard = (perm: ArenaPermanent, isMine: boolean, compact = false, ownerIsDummy = false) => {
    const ping = activePingMap.get(`permanent:${perm.uid}`);
    const atkInfo = attackersByUid.get(perm.uid);
    const blkInfo = blockersByUid.get(perm.uid);
    const stats = getPermanentEffectiveStats(perm);
    const kws = extractCardKeywords(perm.card, perm.faceDown, perm.note);
    const counterEntries = Object.entries(perm.counters || {}).filter(([, v]) => v > 0);
    const showingBack = perm.flipped && Boolean(perm.card.imageBack);
    const displayName = perm.faceDown
      ? isMine
        ? `Coperta (${perm.card.name})`
        : 'Carta a faccia in giù'
      : perm.card.printedName || perm.card.name;
    const isSelectedAtkTarget = state.phase === 'combat_blockers' && selectedAttackerForBlock === perm.uid;

    return (
      <div
        key={perm.uid}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt({ kind: 'battlefield', perm, isMine }, e.clientX, e.clientY);
        }}
        className={`relative group flex flex-col items-center shrink-0 transition-transform duration-200 ${
          compact ? 'w-[76px] sm:w-[88px]' : 'w-[92px] sm:w-[106px] xl:w-[116px]'
        } ${perm.tapped ? 'mx-2' : ''}`}
      >
        {/* Ping floating pill */}
        {ping && (
          <div className="absolute -top-6 left-1/2 -translate-x-1/2 z-30 whitespace-nowrap px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold shadow-lg animate-bounce">
            🎯 {ping.byName}
          </div>
        )}

        {/* Card visual button */}
        <button
          type="button"
          onClick={() => handlePermanentClick(perm, isMine, ownerIsDummy)}
          aria-label={`${displayName}${perm.tapped ? ' (TAPpata)' : ''}`}
          className={`relative w-full aspect-[5/7] rounded-xl overflow-hidden border-2 transition-all duration-200 cursor-pointer bg-slate-950 shadow-md ${
            ping
              ? 'border-amber-400 ring-4 ring-amber-400/60 scale-[1.04]'
              : isSelectedAtkTarget
                ? 'border-rose-400 ring-4 ring-rose-500/50 scale-[1.04]'
                : atkInfo
                  ? 'border-rose-500 ring-2 ring-rose-500/50 -translate-y-1'
                  : blkInfo
                    ? 'border-sky-400 ring-2 ring-sky-400/50 -translate-y-1'
                    : perm.isCommander
                      ? 'border-amber-400/80 hover:border-amber-300'
                      : perm.isToken
                        ? 'border-emerald-400/60 hover:border-emerald-300'
                        : 'border-slate-700/80 hover:border-indigo-400'
          } ${perm.tapped ? 'rotate-[16deg] opacity-80 scale-95' : ''}`}
        >
          {perm.faceDown ? (
            <div className="w-full h-full bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-950 flex flex-col items-center justify-center p-2 text-center">
              <EyeOff className="w-6 h-6 text-indigo-300 mb-1" />
              <span className="text-[10px] font-bold text-indigo-100">2/2 Coperta</span>
              {isMine && (
                <span className="text-[9px] text-slate-400 truncate w-full mt-0.5">{perm.card.name}</span>
              )}
            </div>
          ) : perm.isToken && !perm.card.image ? (
            <div className="w-full h-full bg-gradient-to-br from-emerald-950 via-slate-900 to-indigo-950 p-2 flex flex-col justify-between text-left">
              <span className="text-[9px] font-bold uppercase text-emerald-300">Pedina</span>
              <div className="text-[11px] font-display font-bold text-white leading-tight line-clamp-2">
                {perm.card.name}
              </div>
              <div className="text-[9px] text-slate-300 line-clamp-2">
                {perm.card.oracleText || perm.card.typeLine.replace('Token ', '')}
              </div>
            </div>
          ) : (
            <img
              src={showingBack && perm.card.imageBack ? perm.card.imageBack : getCardImageUrl(perm.card)}
              alt={perm.card.name}
              loading="lazy"
              decoding="async"
              onError={(e) => handleCardImgError(e, perm.card.name, perm.card.scryfallId)}
              className="w-full h-full object-cover"
            />
          )}

          {/* Top-left badges: Commander / Tapped / Sick */}
          <div className="absolute top-1 left-1 flex flex-col gap-0.5 pointer-events-none">
            {perm.isCommander && (
              <span className="px-1 py-0.5 rounded bg-amber-500/90 text-slate-950 text-[8px] font-extrabold leading-none">
                CMD
              </span>
            )}
            {perm.tapped && (
              <span className="px-1 py-0.5 rounded bg-black/85 text-amber-300 text-[8px] font-extrabold leading-none">
                TAP
              </span>
            )}
            {perm.summoningSick && stats.isCreature && (
              <span className="px-1 py-0.5 rounded bg-black/80 text-sky-300 text-[8px] font-bold leading-none">
                💤
              </span>
            )}
          </div>

          {/* Combat badges */}
          {atkInfo && (
            <div className="absolute inset-x-1 top-1/2 -translate-y-1/2 py-0.5 rounded-md bg-rose-600/95 text-white text-[9px] font-extrabold text-center shadow pointer-events-none">
              ⚔️ ATTACCA
            </div>
          )}
          {blkInfo && (
            <div className="absolute inset-x-1 top-1/2 -translate-y-1/2 py-0.5 rounded-md bg-sky-600/95 text-white text-[9px] font-extrabold text-center shadow pointer-events-none">
              🛡️ BLOCCA
            </div>
          )}

          {/* Bottom-right P/T badge */}
          {stats.isCreature && (
            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md bg-black/90 border border-slate-600 text-[10px] font-mono font-extrabold text-white leading-none pointer-events-none">
              {stats.power}/{stats.toughness}
            </span>
          )}

          {/* Bottom-left Counters */}
          {counterEntries.length > 0 && (
            <div className="absolute bottom-1 left-1 flex flex-wrap gap-0.5 max-w-[65%] pointer-events-none">
              {counterEntries.slice(0, 2).map(([k, v]) => (
                <span
                  key={k}
                  className="px-1 py-0.5 rounded bg-indigo-600/95 text-white text-[8px] font-extrabold leading-none shadow"
                >
                  {k === '+1/+1' ? `+${v}` : k === '-1/-1' ? `-${v}` : k === 'loyalty' ? `♦${v}` : `${k.slice(0, 3)}:${v}`}
                </span>
              ))}
            </div>
          )}
        </button>

        {/* Always-visible Accessible Context Menu Trigger (Modern Web Guidance >= 24x24px) */}
        <button
          type="button"
          aria-label={`Azioni per ${displayName}`}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            openMenuAt({ kind: 'battlefield', perm, isMine }, r.left, r.bottom + 4);
          }}
          className="absolute top-1 right-1 z-10 w-6 h-6 rounded-lg bg-black/80 hover:bg-indigo-600 text-slate-200 hover:text-white flex items-center justify-center shadow border border-white/15 cursor-pointer"
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>

        {/* Keywords / Note micro-strip */}
        {(kws.length > 0 || perm.note) && !compact && (
          <div className="mt-0.5 flex flex-wrap justify-center gap-0.5 w-full">
            {kws.slice(0, 2).map((kw) => (
              <span
                key={kw}
                className="px-1 rounded bg-slate-800/90 text-[8px] text-indigo-200 font-semibold truncate max-w-full"
              >
                {ARENA_KEYWORD_LABELS[kw]}
              </span>
            ))}
            {perm.note && (
              <span className="px-1 rounded bg-amber-500/20 text-[8px] text-amber-200 font-semibold truncate max-w-full">
                {perm.note}
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderOpponentBoard = (opp: ArenaPlayerState, isMultiPod: boolean) => {
    const isExpanded = focusedOppUid === opp.uid;
    const compact = isMultiPod && !isExpanded;
    const isOppActive = activePlayer?.uid === opp.uid;
    const oppPing = activePingMap.get(`player:${opp.uid}`);
    const lands = opp.battlefield.filter((p) => p.row === 'lands');
    const nonLands = opp.battlefield.filter((p) => p.row !== 'lands');

    return (
      <section
        key={opp.uid}
        className={`rounded-2xl border p-2.5 sm:p-3 space-y-2 transition ${
          opp.eliminated
            ? 'bg-slate-950/60 border-slate-800/70 opacity-60'
            : oppPing
              ? 'bg-amber-950/20 border-amber-400 ring-2 ring-amber-400/50'
              : isOppActive
                ? 'bg-[#121629]/90 border-indigo-400/60 shadow-lg shadow-indigo-950/40'
                : 'bg-[#0e1120]/85 border-slate-800/90'
        } ${isExpanded ? 'col-span-full' : ''}`}
      >
        {/* Opponent Header Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: opp.color }}
              title={opp.connected ? 'Connesso' : 'Disconnesso'}
            />
            <span className="font-display font-bold text-white truncate">
              {opp.name}
              {opp.isDummy && <span className="ml-1 text-[10px] text-slate-400">(Bot)</span>}
            </span>
            {isOppActive && !opp.eliminated && (
              <span className="px-1.5 py-0.5 rounded-md bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 text-[10px] font-bold">
                Turno Attivo
              </span>
            )}
            {state.monarchUid === opp.uid && (
              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-200 text-[10px] font-bold">
                👑 Monarca
              </span>
            )}
            {state.initiativeUid === opp.uid && (
              <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 text-[10px] font-bold">
                🧭 Iniziativa
              </span>
            )}
            {!opp.connected && !opp.isDummy && (
              <span className="px-1.5 py-0.5 rounded-md bg-rose-500/20 text-rose-300 text-[10px] font-semibold">
                Offline
              </span>
            )}
            {opp.eliminated && (
              <span className="px-1.5 py-0.5 rounded-md bg-rose-600/25 text-rose-200 text-[10px] font-bold">
                💀 Eliminato
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Opponent Life Controls */}
            <div className="flex items-center gap-1 px-2 py-1 rounded-xl bg-slate-950 border border-slate-800">
              <button
                type="button"
                aria-label={`Togli 1 vita a ${opp.name}`}
                onClick={() => onAction({ type: 'adjust_life', targetUid: opp.uid, delta: -1 })}
                className="w-5 h-5 rounded bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 font-bold flex items-center justify-center cursor-pointer"
              >
                -
              </button>
              <span className="font-mono font-extrabold text-sm text-white min-w-[2.2rem] text-center">
                ❤️ {opp.life}
              </span>
              <button
                type="button"
                aria-label={`Aggiungi 1 vita a ${opp.name}`}
                onClick={() => onAction({ type: 'adjust_life', targetUid: opp.uid, delta: 1 })}
                className="w-5 h-5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 font-bold flex items-center justify-center cursor-pointer"
              >
                +
              </button>
            </div>

            <button
              type="button"
              onClick={() => setCountersTargetUid(opp.uid)}
              title="Veleno, Comandante & altri segnalini"
              className="px-2 py-1 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer"
            >
              {opp.poison > 0 && <span className="text-emerald-300 font-bold">☠️{opp.poison}</span>}
              <Crown className="w-3 h-3 text-amber-300" />
            </button>

            <span className="px-2 py-1 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-300">
              🖐️ <strong>{opp.handCount}</strong> · 📚 <strong>{opp.libraryCount}</strong>
            </span>

            <button
              type="button"
              onClick={() => setZoneViewer({ playerUid: opp.uid, zone: 'graveyard' })}
              className="px-2 py-1 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/30 text-[11px] text-purple-200 cursor-pointer"
            >
              🪦 {opp.graveyard.length}
            </button>
            <button
              type="button"
              onClick={() => setZoneViewer({ playerUid: opp.uid, zone: 'exile' })}
              className="px-2 py-1 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-[11px] text-sky-200 cursor-pointer"
            >
              ✨ {opp.exile.length}
            </button>

            <button
              type="button"
              aria-label={`Ping ${opp.name}`}
              onClick={() =>
                onAction({ type: 'ping_target', targetType: 'player', targetId: opp.uid, label: opp.name })
              }
              className="p-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 cursor-pointer"
              title="Indica / Ping giocatore"
            >
              <Target className="w-3.5 h-3.5" />
            </button>

            {isMultiPod && (
              <button
                type="button"
                onClick={() => setFocusedOppUid(isExpanded ? null : opp.uid)}
                className="px-2 py-1 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-[11px] text-indigo-200 font-semibold cursor-pointer"
              >
                {isExpanded ? 'Riduci' : 'Focus'}
              </button>
            )}
          </div>
        </div>

        {/* Opponent Command Zone + Revealed Hand Cards + Top Library Card */}
        {(opp.commandZone.length > 0 || opp.topLibraryCard || opp.hand.some((h) => !('hidden' in h))) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            {opp.commandZone.map((cz) => (
              <button
                key={cz.uid}
                type="button"
                onClick={() => setZoomItem(cz)}
                className="px-2 py-1 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Crown className="w-3 h-3" /> {cz.card.name}
                {(opp.commandCastCounts[cz.uid] || 0) > 0 && ` (+${(opp.commandCastCounts[cz.uid] || 0) * 2})`}
              </button>
            ))}
            {opp.topLibraryCard && (
              <button
                type="button"
                onClick={() => setZoomItem(opp.topLibraryCard!)}
                className="px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-400/40 text-sky-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Eye className="w-3 h-3" /> Cima: {opp.topLibraryCard.card.name}
              </button>
            )}
            {opp.hand
              .filter((h): h is ArenaCardInstance => !('hidden' in h))
              .map((rev) => (
                <button
                  key={rev.uid}
                  type="button"
                  onClick={() => setZoomItem(rev)}
                  className="px-2 py-1 rounded-lg bg-indigo-500/15 border border-indigo-400/40 text-indigo-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="w-3 h-3" /> Mano: {rev.card.name}
                </button>
              ))}
          </div>
        )}

        {/* Opponent Battlefield: Lands (top/back row) then Creatures & Non-Lands (front line) */}
        <div className="space-y-2 min-h-[82px]">
          {lands.length > 0 && (
            <div className="flex flex-wrap gap-1.5 items-start">
              {lands.map((perm) => renderPermanentCard(perm, false, compact, Boolean(opp.isDummy)))}
            </div>
          )}
          {nonLands.length > 0 ? (
            <div className="flex flex-wrap gap-2 items-start">
              {nonLands.map((perm) => renderPermanentCard(perm, false, compact, Boolean(opp.isDummy)))}
            </div>
          ) : lands.length === 0 ? (
            <div className="py-5 text-center text-[11px] text-slate-600">
              Campo di battaglia di {opp.name} vuoto
            </div>
          ) : null}
        </div>
      </section>
    );
  };

  if (!me) return null;

  const myLands = me.battlefield.filter((p) => p.row === 'lands');
  const myNonLands = me.battlefield.filter((p) => p.row !== 'lands');
  const myHandCards = me.hand.filter((h): h is ArenaCardInstance => !('hidden' in h));
  const filteredLog = state.log.filter((entry) => {
    if (chatFilter === 'chat') return entry.kind === 'chat' || entry.kind === 'emote';
    if (chatFilter === 'log') return entry.kind !== 'chat' && entry.kind !== 'emote';
    return true;
  });

  const freeFirstMull = state.settings.freeFirstMulligan;
  const maxMulligans = freeFirstMull ? 7 : 6;
  const nextPenalty = freeFirstMull ? Math.max(0, me.mulligans) : me.mulligans + 1;
  const nextKeepSize = Math.max(1, 7 - nextPenalty);

  return (
    <div
      ref={rootRef}
      className="min-h-[calc(100vh-4.5rem)] flex flex-col gap-2.5 bg-[#080a12] rounded-2xl border border-slate-800/80 p-2 sm:p-3 text-slate-100 select-none"
    >
      {/* ================================================================ */}
      {/* TOP HUD BAR: Connection, Turn, Phase Stepper, Clocks & Tools      */}
      {/* ================================================================ */}
      <header className="rounded-2xl bg-[#101322] border border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        {/* Left: Status + Room Code + Turn */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={copyRoomCode}
            title="Copia link stanza"
            className="px-2.5 py-1 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 font-mono text-[11px] text-indigo-200 flex items-center gap-1.5 cursor-pointer"
          >
            {connectionStatus === 'connected' ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-400" />
            ) : connectionStatus === 'solo' ? (
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-amber-400 animate-pulse" />
            )}
            <span>{state.soloMode ? 'PRATICA' : state.roomCode}</span>
            {!state.soloMode && <Copy className="w-3 h-3 text-slate-400" />}
          </button>

          <span className="px-2.5 py-1 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-indigo-100 font-bold">
            Turno {state.turnNumber} · {activePlayer?.name}
          </span>

          <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 rounded-xl bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-300">
            ⏱️ {formatClock(matchElapsedSec)}
            <span className="text-slate-600">|</span>
            Turno {formatClock(turnElapsedSec)}
          </span>
        </div>

        {/* Right: Quick Tabletop Tools */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setDiceOpen(true)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
            title="Dadi, Moneta & Sorteggio"
          >
            <Dices className="w-3.5 h-3.5 text-indigo-300" />
            <span className="hidden sm:inline">Dadi</span>
          </button>
          <button
            type="button"
            onClick={() => setTokenOpen(true)}
            className="px-2.5 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Pedina
          </button>
          <button
            type="button"
            onClick={() => setAbilityOpen(true)}
            className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Flame className="w-3.5 h-3.5" />
            <span className="hidden md:inline">+ Abilità Pila</span>
          </button>
          <button
            type="button"
            onClick={() => setChatOpen((o) => !o)}
            className={`relative px-2.5 py-1.5 rounded-xl border font-semibold flex items-center gap-1 cursor-pointer ${
              chatOpen
                ? 'bg-indigo-600 border-indigo-400 text-white'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Chat &amp; Log</span>
            {unreadCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold flex items-center justify-center">
                {unreadCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? 'Attiva suoni' : 'Disattiva suoni'}
            className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Esci da schermo intero' : 'Schermo intero'}
            className="hidden sm:inline-flex p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setConfirmConcedeOpen(true)}
            className="px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{state.soloMode ? 'Esci' : 'Concedi'}</span>
          </button>
        </div>
      </header>

      {/* ================================================================ */}
      {/* SEMI-GUIDED PHASE STEPPER BAR                                     */}
      {/* ================================================================ */}
      <div className="rounded-2xl bg-[#0e1120] border border-slate-800/90 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] py-0.5">
          {ARENA_PHASES.map((ph) => {
            const active = state.phase === ph;
            const isCombat = ph.startsWith('combat_');
            return (
              <button
                key={ph}
                type="button"
                onClick={() => onAction({ type: 'set_phase', phase: ph })}
                title={ARENA_PHASE_LABELS[ph]}
                className={`px-2 py-1 rounded-lg text-[10px] font-bold whitespace-nowrap transition cursor-pointer ${
                  active
                    ? isCombat
                      ? 'bg-rose-600 text-white shadow'
                      : 'bg-indigo-600 text-white shadow'
                    : 'bg-slate-900/90 text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                {ARENA_PHASE_SHORT_LABELS[ph]}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 text-xs shrink-0">
          {!isMyTurn && state.players.length > 1 && (
            <button
              type="button"
              onClick={() => onAction({ type: 'pass_priority' })}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
            >
              Cedi Priorità
            </button>
          )}
          <button
            type="button"
            onClick={() => onAction({ type: 'next_phase' })}
            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
          >
            Fase Successiva <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onAction({ type: 'pass_turn' })}
            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" /> Passa Turno
          </button>
        </div>
      </div>

      {/* ================================================================ */}
      {/* MAIN TABLE + OPTIONAL COLLAPSIBLE CHAT/LOG SIDEBAR               */}
      {/* ================================================================ */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_auto] gap-2.5 min-h-0">
        <div className="flex flex-col gap-2.5 min-w-0">
          {/* OPPONENTS AREA */}
          {opponents.length > 0 ? (
            <div
              className={`grid gap-2.5 ${
                opponents.length === 1
                  ? 'grid-cols-1'
                  : opponents.length === 2
                    ? 'grid-cols-1 md:grid-cols-2'
                    : 'grid-cols-1 md:grid-cols-3'
              }`}
            >
              {opponents.map((opp) => renderOpponentBoard(opp, opponents.length > 1))}
            </div>
          ) : (
            <div className="rounded-2xl bg-[#0e1120]/70 border border-dashed border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>Modalità Pratica Solo — nessun avversario seduto al momento.</span>
              {state.soloMode && (
                <button
                  type="button"
                  onClick={() => onAction({ type: 'add_dummy_opponent', name: 'Avversario Allenamento' })}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/40 text-indigo-200 font-semibold cursor-pointer"
                >
                  + Aggiungi Avversario Bot da Allenamento
                </button>
              )}
            </div>
          )}

          {/* LONDON MULLIGAN BANNER */}
          {state.status === 'playing' && !me.mulliganDone && (
            <div className="rounded-2xl bg-amber-950/40 border border-amber-400/50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <div className="font-display font-bold text-amber-200 text-sm">
                  {me.pendingBottomCount > 0
                    ? `London Mulligan: clicca ${me.pendingBottomCount} ${
                        me.pendingBottomCount === 1 ? 'carta' : 'carte'
                      } nella tua mano da mettere in fondo al grimorio`
                    : `Mano Iniziale (${me.handCount} carte) — Vuoi tenere o fare Mulligan?`}
                </div>
                <p className="text-[11px] text-amber-100/75">
                  {freeFirstMull && me.mulligans === 0
                    ? 'Questo formato include 1 London Mulligan gratuito a 7 carte.'
                    : 'Puoi comunque giocare carte direttamente per iniziare subito.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {me.pendingBottomCount === 0 && (
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'keep_hand' })}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> Tieni Mano ({me.handCount})
                  </button>
                )}
                <button
                  type="button"
                  disabled={me.mulligans >= maxMulligans}
                  onClick={() => onAction({ type: 'mulligan' })}
                  className="px-3.5 py-2 rounded-xl bg-amber-600/80 hover:bg-amber-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {freeFirstMull && me.mulligans === 0
                    ? 'Mulligan Gratis (7)'
                    : `Mulligan (tieni ${nextKeepSize})`}
                </button>
              </div>
            </div>
          )}

          {/* VISUAL STACK (PILA MAGIE) */}
          {state.stack.length > 0 && (
            <section className="rounded-2xl bg-indigo-950/55 border border-indigo-400/55 p-3 space-y-2.5 shadow-lg shadow-indigo-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-display font-bold text-indigo-200 flex items-center gap-2">
                  <Flame className="w-4 h-4 text-amber-400" />
                  Pila Magie &amp; Abilità ({state.stack.length}) — si risolve dall’alto (LIFO)
                </div>
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'resolve_stack_top' })}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> Risolvi Cima
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {[...state.stack].reverse().map((item, idx) => {
                  const isTop = idx === 0;
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center gap-2.5 p-2 rounded-xl border text-xs ${
                        isTop
                          ? 'bg-indigo-600/30 border-indigo-300/70'
                          : 'bg-slate-900/90 border-slate-700'
                      }`}
                    >
                      {item.cardInstance && !item.faceDown && (
                        <button
                          type="button"
                          onClick={() => setZoomItem(item.cardInstance!)}
                          className="shrink-0 cursor-pointer"
                        >
                          <img
                            src={getCardImageUrl(item.cardInstance.card)}
                            alt={item.label}
                            onError={(e) =>
                              handleCardImgError(
                                e,
                                item.cardInstance!.card.name,
                                item.cardInstance!.card.scryfallId
                              )
                            }
                            className="w-10 h-14 object-cover rounded-lg"
                          />
                        </button>
                      )}
                      <div className="min-w-0">
                        <div className="font-bold text-white flex items-center gap-1.5">
                          {isTop && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 text-[9px] font-extrabold">
                              CIMA
                            </span>
                          )}
                          <span className="truncate max-w-[180px]">{item.label}</span>
                        </div>
                        <div className="text-[10px] text-slate-300">
                          di {item.controllerName}
                          {item.targetDesc ? ` → ${item.targetDesc}` : ''}
                        </div>
                        <div className="flex items-center gap-1 mt-1">
                          {isTop && (
                            <button
                              type="button"
                              onClick={() => onAction({ type: 'resolve_stack_top' })}
                              className="px-2 py-0.5 rounded-md bg-emerald-600/80 hover:bg-emerald-500 text-white text-[10px] font-semibold cursor-pointer"
                            >
                              Risolvi
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onAction({ type: 'counter_stack_item', stackId: item.id })}
                            className="px-2 py-0.5 rounded-md bg-rose-600/70 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                          >
                            Neutralizza
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onAction({
                                type: 'ping_target',
                                targetType: 'stack',
                                targetId: item.id,
                                label: item.label,
                              })
                            }
                            className="px-1.5 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-amber-300 text-[10px] cursor-pointer"
                          >
                            🎯
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ASSISTED COMBAT BANNER */}
          {(state.phase === 'combat_attackers' ||
            state.phase === 'combat_blockers' ||
            state.phase === 'combat_damage' ||
            state.combat.attackers.length > 0) && (
            <section className="rounded-2xl bg-rose-950/40 border border-rose-500/50 p-3 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-display font-bold text-rose-200 flex items-center gap-2">
                  <Swords className="w-4 h-4 text-rose-400" />
                  Combattimento Assistito — {ARENA_PHASE_LABELS[state.phase]} (
                  {state.combat.attackers.length} attaccanti, {state.combat.blockers.length} bloccanti)
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {state.phase === 'combat_attackers' && isMyTurn && opponents.length > 1 && (
                    <label className="flex items-center gap-1.5 text-[11px] text-rose-100">
                      Attacca:
                      <select
                        value={attackDefenderUid}
                        onChange={(e) => setAttackDefenderUid(e.target.value)}
                        className="px-2 py-1 rounded-lg bg-slate-950 border border-rose-400/50 text-white text-xs"
                      >
                        {opponents
                          .filter((o) => !o.eliminated)
                          .map((o) => (
                            <option key={o.uid} value={o.uid}>
                              {o.name} (❤️ {o.life})
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  {state.phase === 'combat_attackers' && (
                    <button
                      type="button"
                      onClick={() => onAction({ type: 'next_phase' })}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
                    >
                      {state.combat.attackers.length > 0
                        ? 'Conferma Attaccanti → Bloccanti'
                        : 'Salta Combattimento → Main 2'}
                    </button>
                  )}
                  {state.phase === 'combat_blockers' && (
                    <button
                      type="button"
                      onClick={() => onAction({ type: 'set_phase', phase: 'combat_damage' })}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
                    >
                      Conferma Bloccanti → Danni
                    </button>
                  )}
                  {state.phase === 'combat_damage' && (
                    <>
                      <button
                        type="button"
                        onClick={() => onAction({ type: 'apply_combat_damage' })}
                        className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                      >
                        💥 Applica Danni Combattimento
                      </button>
                      <button
                        type="button"
                        onClick={() => onAction({ type: 'skip_combat_damage' })}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                      >
                        Risolvi Manualmente
                      </button>
                    </>
                  )}
                </div>
              </div>

              {state.phase === 'combat_attackers' && isMyTurn && (
                <p className="text-[11px] text-rose-100/80">
                  Clicca sulle tue creature STAPpate qui sotto per aggiungerle o toglierle dagli attaccanti. Le creature senza Cautela verranno TAPpate automaticamente passando ai Bloccanti.
                </p>
              )}

              {state.phase === 'combat_blockers' && (
                <div className="space-y-1.5">
                  <p className="text-[11px] text-sky-200">
                    1) Clicca un attaccante qui sotto per selezionarlo · 2) Clicca una tua creatura STAPpata (o del Bot in Pratica) per assegnarla come bloccante!
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {state.combat.attackers.map((atk) => {
                      const owner = state.players.find((p) => p.uid === atk.controllerUid);
                      const perm = owner?.battlefield.find((b) => b.uid === atk.attackerUid);
                      const def = state.players.find((p) => p.uid === atk.defenderUid);
                      const blks = state.combat.blockers.filter((b) => b.attackerUid === atk.attackerUid);
                      const kws = perm ? extractCardKeywords(perm.card, perm.faceDown, perm.note) : [];
                      const selected = selectedAttackerForBlock === atk.attackerUid;
                      return (
                        <button
                          key={atk.attackerUid}
                          type="button"
                          onClick={() => setSelectedAttackerForBlock(atk.attackerUid)}
                          className={`px-2.5 py-1.5 rounded-xl border text-left transition cursor-pointer ${
                            selected
                              ? 'bg-rose-600/35 border-rose-300 text-white'
                              : 'bg-slate-900/90 border-slate-700 text-slate-200'
                          }`}
                        >
                          <div className="font-bold">
                            ⚔️ {perm?.faceDown ? 'Creatura 2/2' : perm?.card.name} → {def?.name}
                          </div>
                          <div className="text-[10px] text-slate-300 flex items-center gap-1.5">
                            <span>{blks.length === 0 ? 'Non bloccata' : `Bloccata da ${blks.length}`}</span>
                            {kws.includes('flying') && <span className="text-sky-300 font-bold">[Volare]</span>}
                            {kws.includes('menace') && <span className="text-amber-300 font-bold">[Minaccia: 2+]</span>}
                            {kws.includes('trample') && <span className="text-emerald-300 font-bold">[Travolgere]</span>}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {combatOutcome && combatOutcome.summaryLines.length > 0 && state.phase === 'combat_damage' && (
                <div className="p-2.5 rounded-xl bg-slate-950/80 border border-rose-500/30 space-y-1 text-[11px] text-slate-200">
                  <div className="font-bold text-amber-300">Anteprima Danni Calcolati:</div>
                  {combatOutcome.summaryLines.map((line, i) => (
                    <div key={i}>• {line}</div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* ================================================================ */}
          {/* MY BATTLEFIELD (Front: Creatures/Non-Lands, Back: Lands)          */}
          {/* ================================================================ */}
          <section
            className={`flex-1 rounded-2xl border p-3 space-y-3 min-h-[210px] transition ${
              isMyTurn
                ? 'bg-[#0f1325]/95 border-indigo-500/50 shadow-inner'
                : 'bg-[#0c0f1d]/90 border-slate-800/90'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5" /> Il Tuo Campo ({me.battlefield.length}) — {myNonLands.length} permanenti · {myLands.length} terre
              </span>
              <div className="flex items-center gap-2 text-slate-400">
                <span className="hidden sm:inline">
                  {state.phase === 'combat_attackers' && isMyTurn
                    ? 'Clicca le creature per attaccare'
                    : state.phase === 'combat_blockers'
                      ? 'Clicca le creature per bloccare'
                      : 'Clicca = TAP/STAP · Tasto destro o ⋯ = Menu completo'}
                </span>
                <button
                  type="button"
                  onClick={() => onAction({ type: 'untap_all' })}
                  className="px-2 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/35 text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> STAPPA Tutto
                </button>
              </div>
            </div>

            {me.battlefield.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Il tuo campo è vuoto. Clicca una carta nella tua Mano in basso per giocarla o lanciarla in Pila!
              </div>
            ) : (
              <div className="space-y-3">
                {myNonLands.length > 0 && (
                  <div className="flex flex-wrap gap-2.5 items-start">
                    {myNonLands.map((perm) => renderPermanentCard(perm, true, false))}
                  </div>
                )}
                {myLands.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/80 flex flex-wrap gap-2 items-start">
                    {myLands.map((perm) => renderPermanentCard(perm, true, false))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ================================================================ */}
          {/* BOTTOM DOCK: MY HUD + PRIVATE HAND + LIBRARY / ZONES             */}
          {/* ================================================================ */}
          <section className="rounded-2xl bg-[#101322] border border-slate-800 p-3 grid grid-cols-1 xl:grid-cols-[240px_1fr_230px] gap-3">
            {/* LEFT: My Life, Counters & Mana Pool */}
            <div className="rounded-xl bg-slate-950/85 border border-slate-800 p-2.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: me.color }} />
                  <span className="font-display font-bold text-xs text-white truncate">{me.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCountersTargetUid(me.uid)}
                  className="px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-[10px] text-amber-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Crown className="w-3 h-3" /> Segnalini
                </button>
              </div>

              {/* Big Life Stepper */}
              <div className="flex items-center justify-between gap-1 bg-slate-900 rounded-xl p-1.5 border border-slate-800">
                <button
                  type="button"
                  onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: -5 })}
                  className="px-2 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 text-xs font-bold cursor-pointer"
                >
                  -5
                </button>
                <button
                  type="button"
                  onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: -1 })}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-600/30 hover:bg-rose-600/50 text-rose-100 text-xs font-extrabold cursor-pointer"
                >
                  -1
                </button>
                <span className="font-mono font-extrabold text-2xl text-white px-2">{me.life}</span>
                <button
                  type="button"
                  onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: 1 })}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600/30 hover:bg-emerald-600/50 text-emerald-100 text-xs font-extrabold cursor-pointer"
                >
                  +1
                </button>
                <button
                  type="button"
                  onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: 5 })}
                  className="px-2 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 text-xs font-bold cursor-pointer"
                >
                  +5
                </button>
              </div>

              {/* Active special counters summary */}
              {(me.poison > 0 || me.energy > 0 || me.storm > 0 || state.monarchUid === me.uid || state.initiativeUid === me.uid) && (
                <div className="flex flex-wrap gap-1 text-[10px]">
                  {me.poison > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-bold">
                      ☠️ Veleno {me.poison}
                    </span>
                  )}
                  {me.energy > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 font-bold">
                      ⚡ {me.energy}
                    </span>
                  )}
                  {me.storm > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-200 font-bold">
                      🌪️ Storm {me.storm}
                    </span>
                  )}
                  {state.monarchUid === me.uid && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-bold">
                      👑 Monarca
                    </span>
                  )}
                  {state.initiativeUid === me.uid && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-bold">
                      🧭 Iniziativa
                    </span>
                  )}
                </div>
              )}

              {/* Floating Mana Pool */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span className="font-semibold uppercase">Riserva Mana</span>
                  {Object.values(me.manaPool).some((v) => v > 0) && (
                    <button
                      type="button"
                      onClick={() => onAction({ type: 'clear_mana' })}
                      className="text-indigo-300 hover:underline cursor-pointer"
                    >
                      Svuota
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-6 gap-1">
                  {MANA_ORDER.map((color) => {
                    const qty = me.manaPool[color] || 0;
                    return (
                      <button
                        key={color}
                        type="button"
                        onClick={() => onAction({ type: 'adjust_mana', color, delta: 1 })}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          onAction({ type: 'adjust_mana', color, delta: -1 });
                        }}
                        title={`Clic: +1 mana ${color} · Tasto destro: -1`}
                        className={`flex flex-col items-center py-1 rounded-lg border text-[10px] font-mono font-bold cursor-pointer transition ${
                          qty > 0
                            ? 'bg-indigo-600/30 border-indigo-400/60 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <ManaPip symbol={color} size="xs" />
                        <span className="mt-0.5">{qty}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* CENTER: My Private Hand */}
            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-indigo-200">
                  🖐️ La Tua Mano Privata ({myHandCards.length})
                  {me.landPlayedThisTurn > 0 && (
                    <span className="ml-2 text-[10px] text-emerald-300 font-normal">
                      · Terre giocate questo turno: {me.landPlayedThisTurn}
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'toggle_reveal_hand' })}
                    className="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Eye className="w-3 h-3" /> Rivela/Nascondi Mano
                  </button>
                </div>
              </div>

              {myHandCards.length === 0 ? (
                <div className="py-8 rounded-xl bg-slate-950/60 border border-dashed border-slate-800 text-center text-xs text-slate-500">
                  Mano vuota — clicca sul Grimorio a destra per pescare!
                </div>
              ) : (
                <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
                  {myHandCards.map((inst) => {
                    const isLand = isLandTypeLine(inst.card.typeLine);
                    const isMdfc = !isLand && isMdfcLandCard(inst.card);
                    return (
                      <div
                        key={inst.uid}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openMenuAt({ kind: 'hand', cardInst: inst }, e.clientX, e.clientY);
                        }}
                        className={`relative w-[96px] sm:w-[108px] shrink-0 rounded-xl p-1 border flex flex-col gap-1 transition ${
                          me.pendingBottomCount > 0
                            ? 'bg-amber-950/30 border-amber-400/70 hover:border-amber-300'
                            : inst.revealed
                              ? 'bg-indigo-950/40 border-sky-400/60'
                              : 'bg-slate-900/90 border-slate-800 hover:border-indigo-400'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleHandCardClick(inst)}
                          className="text-left flex flex-col gap-1 cursor-pointer group"
                        >
                          <img
                            src={getCardImageUrl(inst.card)}
                            alt={inst.card.name}
                            loading="lazy"
                            onError={(e) => handleCardImgError(e, inst.card.name, inst.card.scryfallId)}
                            className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.03] transition"
                          />
                          <span className="text-[10px] font-semibold text-slate-200 truncate w-full text-center">
                            {me.pendingBottomCount > 0 ? `↓ Fondo: ${inst.card.name}` : inst.card.printedName || inst.card.name}
                          </span>
                        </button>

                        {/* Accessible Menu Button on every hand card */}
                        <button
                          type="button"
                          aria-label={`Azioni mano per ${inst.card.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            const r = e.currentTarget.getBoundingClientRect();
                            openMenuAt({ kind: 'hand', cardInst: inst }, r.left, r.top - 260);
                          }}
                          className="absolute top-1.5 right-1.5 w-6 h-6 rounded-lg bg-black/80 hover:bg-indigo-600 text-slate-200 hover:text-white flex items-center justify-center border border-white/15 cursor-pointer"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>

                        {inst.revealed && (
                          <span className="absolute top-1.5 left-1.5 px-1 py-0.5 rounded bg-sky-500 text-slate-950 text-[8px] font-extrabold">
                            RIV
                          </span>
                        )}

                        {isMdfc && me.pendingBottomCount === 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              onAction({
                                type: 'cast_spell',
                                cardUid: inst.uid,
                                fromZone: 'hand',
                                asLand: true,
                              })
                            }
                            className="w-full py-0.5 rounded-md bg-emerald-600/25 hover:bg-emerald-600/45 border border-emerald-500/40 text-emerald-200 text-[9px] font-bold cursor-pointer"
                          >
                            🏔️ Come Terra
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* RIGHT: Library, Command Zone, Graveyard & Exile */}
            <div className="rounded-xl bg-slate-950/85 border border-slate-800 p-2.5 space-y-2 text-xs">
              {/* Library primary button + quick tools */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'draw_cards', count: 1 })}
                    className="flex-1 py-2 px-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold flex items-center justify-between cursor-pointer"
                  >
                    <span>📚 Pesca 1</span>
                    <span className="px-1.5 py-0.5 rounded-md bg-black/30 font-mono text-[11px]">
                      {me.libraryCount}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLibraryMenuOpen((v) => !v)}
                    aria-expanded={libraryMenuOpen}
                    aria-label="Altre azioni grimorio"
                    className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                </div>

                {/* Quick Scry / Tutor / Shuffle row */}
                <div className="grid grid-cols-3 gap-1 text-[10px]">
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'start_scry', count: 2, mode: 'scry' })}
                    className="py-1.5 rounded-lg bg-slate-900 hover:bg-indigo-500/20 border border-slate-800 text-indigo-200 font-semibold cursor-pointer"
                  >
                    🔮 Scry 2
                  </button>
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'start_tutor' })}
                    className="py-1.5 rounded-lg bg-slate-900 hover:bg-indigo-500/20 border border-slate-800 text-sky-200 font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                  >
                    <Search className="w-3 h-3" /> Tutor
                  </button>
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'shuffle_library' })}
                    className="py-1.5 rounded-lg bg-slate-900 hover:bg-indigo-500/20 border border-slate-800 text-slate-200 font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                  >
                    <Shuffle className="w-3 h-3" /> Mescola
                  </button>
                </div>

                {libraryMenuOpen && (
                  <div className="p-2 rounded-xl bg-slate-900 border border-slate-700 grid grid-cols-2 gap-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'start_scry', count: 1, mode: 'scry' });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    >
                      Scry 1
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'start_scry', count: 3, mode: 'scry' });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    >
                      Scry 3
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'start_scry', count: 2, mode: 'surveil' });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-purple-500/20 hover:bg-purple-500/35 text-purple-200 cursor-pointer"
                    >
                      Surveil 2
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'start_scry', count: 4, mode: 'look' });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    >
                      Guarda 4
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'mill_cards', count: 1 });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    >
                      Macina 1
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'mill_cards', count: 3 });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    >
                      Macina 3
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'draw_cards', count: 3 });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    >
                      Pesca 3
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAction({ type: 'toggle_reveal_top' });
                        setLibraryMenuOpen(false);
                      }}
                      className="py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-200 cursor-pointer"
                    >
                      {me.revealTopLibrary ? 'Nascondi Cima' : 'Rivela Cima'}
                    </button>
                  </div>
                )}

                {me.topLibraryCard && (
                  <button
                    type="button"
                    onClick={() => setZoomItem(me.topLibraryCard!)}
                    className="w-full px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-400/35 text-[10px] text-sky-200 truncate text-left cursor-pointer"
                  >
                    👁️ Cima: {me.topLibraryCard.card.name}
                  </button>
                )}
              </div>

              {/* Command Zone */}
              {me.commandZone.length > 0 && (
                <div className="space-y-1 pt-1 border-t border-slate-800">
                  <div className="text-[10px] font-bold uppercase text-amber-300 flex items-center gap-1">
                    <Crown className="w-3 h-3" /> Zona Comando
                  </div>
                  {me.commandZone.map((cz) => {
                    const casts = me.commandCastCounts[cz.uid] || 0;
                    return (
                      <div key={cz.uid} className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            onAction({ type: 'cast_spell', cardUid: cz.uid, fromZone: 'command' })
                          }
                          className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 text-[11px] font-semibold truncate text-left cursor-pointer"
                        >
                          👑 {cz.card.name}
                          {casts > 0 && ` (+${casts * 2})`}
                        </button>
                        <button
                          type="button"
                          aria-label={`Azioni comandante ${cz.card.name}`}
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            openMenuAt({ kind: 'command', cardInst: cz }, r.left - 180, r.top - 120);
                          }}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Graveyard & Exile buttons */}
              <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setZoneViewer({ playerUid: me.uid, zone: 'graveyard' })}
                  className="py-2 px-2 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/35 text-purple-200 font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Skull className="w-3.5 h-3.5" /> Cim. ({me.graveyard.length})
                </button>
                <button
                  type="button"
                  onClick={() => setZoneViewer({ playerUid: me.uid, zone: 'exile' })}
                  className="py-2 px-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 text-sky-200 font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Esilio ({me.exile.length})
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* ================================================================ */}
        {/* COLLAPSIBLE CHAT, EMOTES & ACTION LOG DRAWER                     */}
        {/* ================================================================ */}
        {chatOpen && (
          <aside className="w-full lg:w-80 rounded-2xl bg-[#101322] border border-slate-800 flex flex-col max-h-[68vh] lg:max-h-[calc(100vh-11rem)] overflow-hidden">
            <div className="px-3 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 text-[11px] font-semibold">
                {(['all', 'chat', 'log'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setChatFilter(f)}
                    className={`px-2 py-1 rounded-lg cursor-pointer ${
                      chatFilter === f
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    {f === 'all' ? 'Tutto' : f === 'chat' ? 'Chat' : 'Log'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setChatOpen(false)}
                aria-label="Chiudi Chat e Log"
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Log / Chat Stream */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 text-xs select-text">
              {filteredLog.slice(-80).map((entry) => (
                <div
                  key={entry.id}
                  className={`px-2.5 py-1.5 rounded-xl leading-snug ${
                    entry.kind === 'chat'
                      ? 'bg-indigo-600/20 border border-indigo-400/35 text-slate-100'
                      : entry.kind === 'emote'
                        ? 'bg-amber-500/15 border border-amber-400/35 text-amber-100 font-semibold'
                        : entry.kind === 'combat'
                          ? 'bg-rose-500/10 border border-rose-500/25 text-rose-100'
                          : entry.kind === 'dice'
                            ? 'bg-emerald-500/10 border border-emerald-500/25 text-emerald-100'
                            : 'bg-slate-900/75 text-slate-300'
                  }`}
                >
                  {(entry.kind === 'chat' || entry.kind === 'emote') && entry.actorName && (
                    <span className="font-bold mr-1.5" style={{ color: entry.actorColor || '#a5b4fc' }}>
                      {entry.actorName}:
                    </span>
                  )}
                  <span>{entry.text}</span>
                </div>
              ))}
            </div>

            {/* Quick Emotes */}
            <div className="px-2.5 py-1.5 border-t border-slate-800/80 flex flex-wrap gap-1">
              {ARENA_QUICK_EMOTES.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => onAction({ type: 'send_chat', text: em, isEmote: true })}
                  className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-indigo-600/25 border border-slate-800 text-[10px] text-slate-300 hover:text-white cursor-pointer"
                >
                  {em}
                </button>
              ))}
            </div>

            {/* Chat Input */}
            <form
              className="p-2.5 border-t border-slate-800 flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const txt = chatInput.trim();
                if (!txt) return;
                onAction({ type: 'send_chat', text: txt, isEmote: false });
                setChatInput('');
              }}
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                maxLength={240}
                placeholder="Scrivi al tavolo..."
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
              />
              <button
                type="submit"
                aria-label="Invia messaggio chat"
                className="px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </aside>
        )}
      </div>

      {/* ================================================================ */}
      {/* OVERLAYS & MODALS                                                 */}
      {/* ================================================================ */}
      <ArenaCardMenu
        target={menuState?.target || null}
        anchorPoint={menuState?.anchor || null}
        players={state.players}
        myUid={myUid}
        onAction={onAction}
        onInspect={(item) => setZoomItem(item)}
        onClose={() => setMenuState(null)}
      />

      <ArenaCardZoomModal
        item={zoomItem}
        onPing={
          zoomItem && 'controllerUid' in zoomItem
            ? () =>
                onAction({
                  type: 'ping_target',
                  targetType: 'permanent',
                  targetId: zoomItem.uid,
                  label: zoomItem.card.name,
                })
            : undefined
        }
        onClose={() => setZoomItem(null)}
      />

      {me.pendingReveal && ['scry', 'surveil', 'look'].includes(me.pendingReveal.mode) && (
        <ArenaScryModal
          pending={me.pendingReveal}
          onResolve={(topUids, bottomUids, graveyardUids) =>
            onAction({ type: 'resolve_scry', topUids, bottomUids, graveyardUids })
          }
          onCancel={() => onAction({ type: 'cancel_library_modal' })}
        />
      )}

      {me.pendingReveal && me.pendingReveal.mode === 'tutor' && (
        <ArenaTutorModal
          pending={me.pendingReveal}
          onResolve={(params) => onAction({ type: 'resolve_tutor', ...params })}
          onCancel={() => onAction({ type: 'cancel_library_modal' })}
        />
      )}

      <ArenaTokenModal
        open={tokenOpen}
        onCreate={(act) => onAction(act)}
        onClose={() => setTokenOpen(false)}
      />

      {zoneViewerPlayer && zoneViewer && (
        <ArenaZoneViewerModal
          player={zoneViewerPlayer}
          zone={zoneViewer.zone}
          isMine={zoneViewerPlayer.uid === myUid}
          onAction={onAction}
          onInspect={(c) => setZoomItem(c)}
          onClose={() => setZoneViewer(null)}
        />
      )}

      {countersTargetPlayer && (
        <ArenaPlayerCountersModal
          state={state}
          targetPlayer={countersTargetPlayer}
          onAction={onAction}
          onClose={() => setCountersTargetUid(null)}
        />
      )}

      <ArenaDiceModal
        open={diceOpen}
        onAction={onAction}
        onClose={() => setDiceOpen(false)}
      />

      <ArenaStackAbilityModal
        open={abilityOpen}
        onAdd={(label, targetDesc) =>
          onAction({ type: 'add_ability_to_stack', label, targetDesc })
        }
        onClose={() => setAbilityOpen(false)}
      />

      {state.status === 'finished' && (
        <ArenaMatchSummaryModal
          state={state}
          isHost={isHost}
          saved={historySaved}
          onSaveHistory={async (entry) => {
            await onSaveHistory(entry);
            setHistorySaved(true);
          }}
          onRematch={() => onAction({ type: 'rematch' })}
          onExit={onExit}
        />
      )}

      {confirmConcedeOpen && (
        <ConfirmModal
          open={true}
          title={state.soloMode ? 'Esci dalla Pratica' : 'Concedi Partita'}
          message={
            state.soloMode
              ? 'Vuoi chiudere il tavolo di pratica e tornare alla Lobby Arena?'
              : 'Sei sicuro di voler concedere questa partita online?'
          }
          confirmLabel={state.soloMode ? 'Esci dal Tavolo' : 'Concedi'}
          danger={!state.soloMode}
          onConfirm={() => {
            setConfirmConcedeOpen(false);
            if (state.soloMode) {
              onExit();
            } else {
              onAction({ type: 'concede' });
            }
          }}
          onCancel={() => setConfirmConcedeOpen(false)}
        />
      )}
    </div>
  );
};
