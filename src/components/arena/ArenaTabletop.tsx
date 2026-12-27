import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crown,
  Dices,
  Eye,
  Flag,
  Flame,
  Layers,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  MoreVertical,
  Move,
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
  ZoomIn,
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
import { getCardImageUrl, handleCardImgError, sanitizeScryfallImageUrl } from '../../lib/mtgUtils';
import { ManaCost, ManaPip } from '../ManaSymbol';
import { ConfirmModal } from '../ConfirmModal';
import { ArenaCardMenu, type ArenaCardMenuTarget } from './ArenaCardMenu';
import { ArenaHoverZoom, type ArenaHoverZoomTarget } from './ArenaHoverZoom';
import { MtgCardBack, MtgCustomTokenFallback } from './MtgCardBack';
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
  ArenaCardSnapshot,
  ArenaManaColor,
  ArenaPermanent,
  ArenaPlayerState,
  ArenaProjectedState,
} from '../../types/arena';
import type { ArenaConnectionStatus } from '../../store/useArenaStore';
import type { MatchHistoryEntry } from '../../types/mtg';

const MANA_ORDER: ArenaManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

const COMMAND_ZONE_FORMATS = new Set([
  'Commander',
  'Duel Commander',
  'Pauper Commander',
  'Brawl',
  'Historic Brawl',
  'Oathbreaker',
]);

let sharedArenaAudioCtx: AudioContext | null = null;

function playArenaChime(kind: 'turn' | 'ping' | 'spell', muted: boolean): void {
  if (muted || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedArenaAudioCtx || sharedArenaAudioCtx.state === 'closed') {
      sharedArenaAudioCtx = new AudioCtx();
    }
    const ctx = sharedArenaAudioCtx;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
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

/** Isolated 1Hz leaf clock so the full 2900-line Arena tabletop never re-renders every second */
const ArenaElapsedClock: React.FC<{ startedAt?: number | null; turnStartedAt?: number | null }> = React.memo(
  ({ startedAt, turnStartedAt }) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
      if (!startedAt && !turnStartedAt) return;
      const id = window.setInterval(() => setNow(Date.now()), 1000);
      return () => window.clearInterval(id);
    }, [startedAt, turnStartedAt]);
    const matchSec = startedAt ? Math.max(0, (now - startedAt) / 1000) : 0;
    const turnSec = turnStartedAt ? Math.max(0, (now - turnStartedAt) / 1000) : 0;
    return <>⏱️ {formatClock(matchSec)} · T {formatClock(turnSec)}</>;
  }
);
ArenaElapsedClock.displayName = 'ArenaElapsedClock';

function isFineHoverPointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function resolvePermanentCoords(
  perm: ArenaPermanent,
  idx: number,
  allPerms: ArenaPermanent[]
): { x: number; y: number; z: number } {
  if (typeof perm.posX === 'number' && typeof perm.posY === 'number') {
    return {
      x: Math.max(5, Math.min(95, perm.posX)),
      y: Math.max(10, Math.min(90, perm.posY)),
      z: perm.zIndex || idx + 1,
    };
  }
  const sameRow = allPerms.filter((p) => p.row === perm.row);
  const rowIdx = Math.max(0, sameRow.findIndex((p) => p.uid === perm.uid));
  const col = rowIdx % 8;
  const subRow = Math.floor(rowIdx / 8);
  const baseY = perm.row === 'lands' ? 80 : perm.row === 'other' ? 50 : 22;
  return {
    x: Math.min(92, 9 + col * 11.5),
    y: Math.max(12, Math.min(88, baseY + subRow * 14)),
    z: perm.zIndex || idx + 1,
  };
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
  const myPlaymatRef = useRef<HTMLDivElement | null>(null);
  const oppPlaymatRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const dockPopoverRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const suppressClickUidRef = useRef<string | null>(null);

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
  const [hoverZoomEnabled, setHoverZoomEnabled] = useState(true);
  const [hoverZoomTarget, setHoverZoomTarget] = useState<ArenaHoverZoomTarget | null>(null);
  const [hoveredHandUid, setHoveredHandUid] = useState<string | null>(null);
  const [hoveredCmdUid, setHoveredCmdUid] = useState<string | null>(null);

  const [tokenOpen, setTokenOpen] = useState(false);
  const [diceOpen, setDiceOpen] = useState(false);
  const [abilityOpen, setAbilityOpen] = useState(false);
  const [zoneViewer, setZoneViewer] = useState<{ playerUid: string; zone: 'graveyard' | 'exile' } | null>(null);
  const [countersTargetUid, setCountersTargetUid] = useState<string | null>(null);
  const [dockPopover, setDockPopover] = useState<{
    kind: 'hand' | 'library';
    anchor: { left: number; right: number; top: number; bottom: number };
  } | null>(null);
  const [dockPopoverPos, setDockPopoverPos] = useState<{ left: number; top: number }>({ left: 16, top: 16 });
  const [battlefieldLayout, setBattlefieldLayout] = useState<'free' | 'grid'>('free');
  const [draggingPermUid, setDraggingPermUid] = useState<string | null>(null);
  const [optimisticPos, setOptimisticPos] = useState<
    Record<string, { x: number; y: number; z: number; ts: number }>
  >({});
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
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

  // Schedule ping expiry tick ONLY when active pings exist (zero idle 1Hz re-renders!)
  const [pingNow, setPingNow] = useState(() => Date.now());
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (state.pings.length === 0) return;
    const now = Date.now();
    const futureExpiries = state.pings.map((p) => p.expiresAt).filter((ts) => ts > now);
    if (futureExpiries.length === 0) return;
    const nextExpiry = Math.min(...futureExpiries);
    const delayMs = Math.max(50, nextExpiry - now + 40);
    const t = window.setTimeout(() => setPingNow(Date.now()), delayMs);
    return () => window.clearTimeout(t);
  }, [state.pings, pingNow]);

  // Reset historySaved on rematch
  useEffect(() => {
    if (state.status === 'playing') {
      setHistorySaved(false);
    }
  }, [state.status, state.startedAt]);

  // Reconcile optimistic drag coordinates without rubber-banding on unrelated chat/ping revisions
  useEffect(() => {
    setOptimisticPos((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const now = Date.now();
      const permByUid = new Map<string, ArenaPermanent>();
      for (const p of state.players) {
        for (const perm of p.battlefield) {
          permByUid.set(perm.uid, perm);
        }
      }
      let changed = false;
      const next: Record<string, { x: number; y: number; z: number; ts: number }> = {};
      for (const uid of keys) {
        const opt = prev[uid];
        const live = permByUid.get(uid);
        const serverConfirmed =
          live &&
          typeof live.posX === 'number' &&
          typeof live.posY === 'number' &&
          Math.abs(live.posX - opt.x) < 0.25 &&
          Math.abs(live.posY - opt.y) < 0.25;
        if (!live || serverConfirmed || now - opt.ts > 2500) {
          changed = true;
        } else {
          next[uid] = opt;
        }
      }
      return changed ? next : prev;
    });
  }, [state.revision, state.players]);

  // Clear live region announcement after screen readers read it
  useEffect(() => {
    if (!liveAnnouncement) return;
    const t = window.setTimeout(() => setLiveAnnouncement(''), 1200);
    return () => window.clearTimeout(t);
  }, [liveAnnouncement]);

  // Viewport-aware floating position for Hand / Library popovers (never clipped by overflow-x-auto!)
  useEffect(() => {
    if (!dockPopover) return;
    const computePos = () => {
      const el = dockPopoverRef.current;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = el ? el.offsetWidth : 244;
      const h = el ? el.offsetHeight : 320;
      const pad = 10;
      const preferredLeft =
        dockPopover.kind === 'library'
          ? dockPopover.anchor.right - w
          : dockPopover.anchor.left;
      const left = Math.max(pad, Math.min(preferredLeft, vw - w - pad));
      const aboveTop = dockPopover.anchor.top - h - 8;
      const belowTop = dockPopover.anchor.bottom + 8;
      const rawTop = aboveTop >= pad ? aboveTop : belowTop + h <= vh - pad ? belowTop : aboveTop;
      const top = Math.max(pad, Math.min(rawTop, vh - h - pad));
      setDockPopoverPos({ left, top });
    };
    const raf = requestAnimationFrame(computePos);
    window.addEventListener('resize', computePos, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', computePos);
    };
  }, [dockPopover]);

  // Close dock popover on click-outside or Escape
  useEffect(() => {
    if (!dockPopover) return;
    const onDocDown = (e: PointerEvent) => {
      const targetNode = e.target as Node;
      if (dockPopoverRef.current && !dockPopoverRef.current.contains(targetNode)) {
        const trigger = (e.target as HTMLElement | null)?.closest?.('[data-dock-popover-trigger="true"]');
        if (!trigger) setDockPopover(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDockPopover(null);
      }
    };
    document.addEventListener('pointerdown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [dockPopover]);

  // Hover Zoom lifecycle
  const anyOverlayOpen = Boolean(
    menuState ||
      zoomItem ||
      tokenOpen ||
      diceOpen ||
      abilityOpen ||
      zoneViewer ||
      countersTargetUid ||
      dockPopover ||
      draggingPermUid ||
      me?.pendingReveal ||
      state.status === 'finished'
  );

  const clearHoverZoom = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverZoomTarget(null);
  }, []);

  useEffect(() => {
    if (anyOverlayOpen || !hoverZoomEnabled) {
      clearHoverZoom();
    }
  }, [anyOverlayOpen, hoverZoomEnabled, clearHoverZoom]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const hoverZoomOpenRef = useRef(false);
  hoverZoomOpenRef.current = Boolean(hoverZoomTarget);

  const scheduleHoverZoom = useCallback(
    (
      el: HTMLElement | null,
      payload: {
        card: ArenaCardSnapshot;
        perm?: ArenaPermanent;
        faceDownHidden?: boolean;
        commandTax?: number;
        zoneLabel?: string;
      }
    ) => {
      if (!hoverZoomEnabled || anyOverlayOpen || !el || !isFineHoverPointer()) return;
      const rect = el.getBoundingClientRect();
      const next: ArenaHoverZoomTarget = {
        ...payload,
        anchorRect: {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
      };
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      // Instant swap when moving card-to-card; gentle 110ms delay on initial entry
      if (hoverZoomOpenRef.current) {
        setHoverZoomTarget(next);
      } else {
        hoverTimerRef.current = window.setTimeout(() => {
          hoverTimerRef.current = null;
          setHoverZoomTarget(next);
        }, 110);
      }
    },
    [hoverZoomEnabled, anyOverlayOpen]
  );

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
      if (
        !selectedAttackerForBlock ||
        !state.combat.attackers.some((a) => a.attackerUid === selectedAttackerForBlock)
      ) {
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
      clearHoverZoom();
      setDockPopover(null);
      setMenuState({ target, anchor: { x, y } });
    },
    [clearHoverZoom]
  );

  const toggleDockPopover = useCallback(
    (kind: 'hand' | 'library', triggerEl: HTMLElement) => {
      clearHoverZoom();
      setMenuState(null);
      const r = triggerEl.getBoundingClientRect();
      setDockPopover((prev) =>
        prev?.kind === kind
          ? null
          : {
              kind,
              anchor: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
            }
      );
    },
    [clearHoverZoom]
  );

  const handleShuffleLibrary = useCallback(() => {
    onAction({ type: 'shuffle_library' });
    onToast('Mazzo rimescolato!', 'info');
  }, [onAction, onToast]);

  const activePingMap = useMemo(() => {
    const map = new Map<string, (typeof state.pings)[number]>();
    for (const p of state.pings) {
      if (p.expiresAt > pingNow) {
        map.set(`${p.targetType}:${p.targetId}`, p);
      }
    }
    return map;
  }, [state.pings, pingNow]);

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

  // Derive live ArenaCardMenu target from current room state so +1/-1 counters update immediately while menu stays open
  const liveMenuTarget = useMemo<ArenaCardMenuTarget | null>(() => {
    if (!menuState) return null;
    const t = menuState.target;
    if (t.kind === 'battlefield') {
      for (const pl of state.players) {
        const livePerm = pl.battlefield.find((p) => p.uid === t.perm.uid);
        if (livePerm) {
          return { kind: 'battlefield', perm: livePerm, isMine: livePerm.controllerUid === myUid };
        }
      }
      return null;
    }
    const mePlayer = state.players.find((p) => p.uid === myUid);
    if (!mePlayer) return null;
    if (t.kind === 'hand') {
      const liveCard = mePlayer.hand.find((c) => c.uid === t.cardInst.uid);
      return liveCard && 'card' in liveCard ? { kind: 'hand', cardInst: liveCard } : null;
    }
    const liveCmd = mePlayer.commandZone.find((c) => c.uid === t.cardInst.uid);
    return liveCmd ? { kind: 'command', cardInst: liveCmd } : null;
  }, [menuState, state.players, myUid]);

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
    if (suppressClickUidRef.current === perm.uid) {
      suppressClickUidRef.current = null;
      return;
    }
    clearHoverZoom();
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
      if (attackersByUid.has(perm.uid)) {
        setSelectedAttackerForBlock(perm.uid);
        return;
      }
    }
    if (isMine || (state.soloMode && ownerIsDummy)) {
      onAction({ type: 'tap_permanent', permanentUid: perm.uid });
    } else {
      setZoomItem(perm);
    }
  };

  const handleHandCardClick = (inst: ArenaCardInstance) => {
    clearHoverZoom();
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

  const startPermanentDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    perm: ArenaPermanent,
    coords: { x: number; y: number; z: number },
    getContainerEl: () => HTMLDivElement | null,
    displayName: string
  ) => {
    const containerEl = getContainerEl();
    if (e.button !== 0 || !containerEl) return;
    if ((e.target as HTMLElement | null)?.closest?.('[data-card-menu-trigger="true"]')) return;

    const rect = containerEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    activeDragCleanupRef.current?.();

    const cardEl = e.currentTarget;
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const minDx = ((7 - coords.x) / 100) * rect.width;
    const maxDx = ((93 - coords.x) / 100) * rect.width;
    const minDy = ((12 - coords.y) / 100) * rect.height;
    const maxDy = ((88 - coords.y) / 100) * rect.height;

    let didDrag = false;
    let lastDx = 0;
    let lastDy = 0;
    let rafId: number | null = null;

    const applyDomTransform = () => {
      rafId = null;
      cardEl.style.transform = `translate(-50%, -50%) translate3d(${lastDx}px, ${lastDy}px, 0) scale(1.05)`;
    };

    const onMove = (ev: PointerEvent) => {
      const rawDx = ev.clientX - startClientX;
      const rawDy = ev.clientY - startClientY;
      if (!didDrag && Math.hypot(rawDx, rawDy) < 6) return;
      if (!didDrag) {
        didDrag = true;
        clearHoverZoom();
        setDraggingPermUid(perm.uid);
      }
      lastDx = Math.max(minDx, Math.min(maxDx, rawDx));
      lastDy = Math.max(minDy, Math.min(maxDy, rawDy));
      if (rafId === null) {
        rafId = requestAnimationFrame(applyDomTransform);
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      cardEl.style.transform = 'translate(-50%, -50%)';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };
    activeDragCleanupRef.current = cleanup;

    const onUp = () => {
      cleanup();
      setDraggingPermUid(null);
      if (didDrag) {
        const nextX = Math.round(Math.max(7, Math.min(93, coords.x + (lastDx / rect.width) * 100)) * 10) / 10;
        const nextY = Math.round(Math.max(12, Math.min(88, coords.y + (lastDy / rect.height) * 100)) * 10) / 10;
        suppressClickUidRef.current = perm.uid;
        window.setTimeout(() => {
          if (suppressClickUidRef.current === perm.uid) suppressClickUidRef.current = null;
        }, 80);
        setOptimisticPos((prev) => ({
          ...prev,
          [perm.uid]: { x: nextX, y: nextY, z: 75, ts: Date.now() },
        }));
        onAction({
          type: 'move_permanent_pos',
          permanentUid: perm.uid,
          posX: nextX,
          posY: nextY,
          bringToFront: true,
        });
        setLiveAnnouncement(`${displayName} riposizionata sul campo di battaglia.`);
      }
    };

    const onCancel = () => {
      cleanup();
      setDraggingPermUid(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const renderPermanentCard = (
    perm: ArenaPermanent,
    isMine: boolean,
    compact = false,
    ownerIsDummy = false,
    freeCanvas?: {
      coords: { x: number; y: number; z: number };
      getContainerEl: () => HTMLDivElement | null;
      canDrag: boolean;
    }
  ) => {
    const ping = activePingMap.get(`permanent:${perm.uid}`);
    const atkInfo = attackersByUid.get(perm.uid);
    const blkInfo = blockersByUid.get(perm.uid);
    const stats = getPermanentEffectiveStats(perm);
    const kws = extractCardKeywords(perm.card, perm.faceDown, perm.note);
    const counterEntries = Object.entries(perm.counters || {}).filter(([, v]) => v > 0);
    const safeBackUrl = sanitizeScryfallImageUrl(perm.card.imageBack);
    const showingBack = perm.flipped && Boolean(safeBackUrl);
    const faceDownHidden = perm.faceDown && !isMine;
    const displayName = perm.faceDown
      ? isMine
        ? `Coperta (${perm.card.name})`
        : 'Carta a faccia in giù'
      : perm.card.printedName || perm.card.name;
    const isSelectedAtkTarget = state.phase === 'combat_blockers' && selectedAttackerForBlock === perm.uid;
    const isDragging = draggingPermUid === perm.uid;
    const effectiveCoords = freeCanvas
      ? optimisticPos[perm.uid] || freeCanvas.coords
      : null;

    const wrapperStyle: React.CSSProperties | undefined = freeCanvas && effectiveCoords
      ? {
          position: 'absolute',
          left: `${effectiveCoords.x}%`,
          top: `${effectiveCoords.y}%`,
          zIndex: isDragging ? 85 : ping ? 70 : Math.min(60, effectiveCoords.z),
          transform: 'translate(-50%, -50%)',
          willChange: isDragging ? 'transform' : undefined,
          WebkitUserSelect: 'none',
          userSelect: 'none',
        }
      : undefined;

    return (
      <div
        key={perm.uid}
        style={wrapperStyle}
        onPointerDown={
          freeCanvas?.canDrag && effectiveCoords
            ? (e) => startPermanentDrag(e, perm, effectiveCoords, freeCanvas.getContainerEl, displayName)
            : undefined
        }
        onMouseEnter={(e) => {
          if (draggingPermUid) return;
          scheduleHoverZoom(e.currentTarget, {
            card: perm.card,
            perm,
            faceDownHidden,
            zoneLabel: isMine ? 'Il Tuo Campo' : 'Campo Avversario',
          });
        }}
        onMouseLeave={clearHoverZoom}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt({ kind: 'battlefield', perm, isMine }, e.clientX, e.clientY);
        }}
        className={`${freeCanvas ? 'touch-none select-none' : 'relative'} group flex flex-col items-center shrink-0 ${
          isDragging ? 'transition-none cursor-grabbing' : freeCanvas ? 'transition-[left,top] duration-200' : 'transition-transform duration-200'
        } ${
          compact ? 'w-[76px] sm:w-[88px]' : 'w-[90px] sm:w-[104px] xl:w-[112px]'
        } ${!freeCanvas && perm.tapped ? 'mx-2' : ''} ${
          freeCanvas?.canDrag && !isDragging ? 'cursor-grab' : ''
        }`}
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
          onKeyDown={
            freeCanvas?.canDrag && effectiveCoords
              ? (e) => {
                  const step = e.shiftKey ? 1 : 3.5;
                  let nx = effectiveCoords.x;
                  let ny = effectiveCoords.y;
                  let dirLabel = '';
                  if (e.key === 'ArrowLeft') {
                    nx = Math.max(5, Math.round((nx - step) * 10) / 10);
                    dirLabel = 'a sinistra';
                  } else if (e.key === 'ArrowRight') {
                    nx = Math.min(95, Math.round((nx + step) * 10) / 10);
                    dirLabel = 'a destra';
                  } else if (e.key === 'ArrowUp') {
                    ny = Math.max(10, Math.round((ny - step) * 10) / 10);
                    dirLabel = 'in alto';
                  } else if (e.key === 'ArrowDown') {
                    ny = Math.min(90, Math.round((ny + step) * 10) / 10);
                    dirLabel = 'in basso';
                  } else {
                    return;
                  }
                  e.preventDefault();
                  onAction({
                    type: 'move_permanent_pos',
                    permanentUid: perm.uid,
                    posX: nx,
                    posY: ny,
                    bringToFront: true,
                  });
                  setLiveAnnouncement(`${displayName} spostata ${dirLabel}.`);
                }
              : undefined
          }
          aria-label={`${displayName}${perm.tapped ? ' (TAPpata)' : ''}${
            freeCanvas?.canDrag ? '. Trascina o usa i tasti freccia per spostare sul campo.' : ''
          }`}
          className={`relative w-full aspect-[5/7] rounded-xl overflow-hidden border-2 transition-all duration-200 ${
            isDragging ? 'cursor-grabbing ring-2 ring-sky-400/80 border-sky-300 shadow-2xl shadow-sky-950/80' : freeCanvas?.canDrag ? 'cursor-grab' : 'cursor-pointer'
          } bg-slate-950 shadow-md ${
            isDragging
              ? ''
              : ping
                ? 'border-amber-400 ring-4 ring-amber-400/60 scale-[1.04]'
                : isSelectedAtkTarget
                  ? 'border-rose-400 ring-4 ring-rose-500/50 scale-[1.04]'
                  : atkInfo
                    ? 'border-rose-500 ring-2 ring-rose-500/50 -translate-y-1'
                    : blkInfo
                      ? 'border-sky-400 ring-2 ring-sky-400/50 -translate-y-1'
                      : perm.isCommander
                        ? 'border-amber-400/80 hover:border-amber-300'
                        : 'border-slate-700/85 hover:border-sky-400'
          } ${perm.tapped ? 'rotate-[16deg] opacity-80 scale-95' : ''}`}
        >
          {perm.faceDown ? (
            <div className="relative w-full h-full">
              <MtgCardBack label={displayName} />
              {isMine && (
                <div className="absolute inset-x-1 bottom-6 px-1.5 py-0.5 rounded bg-black/80 border border-amber-400/35 text-[8px] font-semibold text-amber-200 truncate text-center pointer-events-none">
                  {perm.card.name}
                </div>
              )}
            </div>
          ) : perm.isToken && !perm.card.image ? (
            <MtgCustomTokenFallback
              name={perm.card.name}
              typeLine={perm.card.typeLine}
              colors={perm.card.colors}
              oracleText={perm.card.oracleText}
              compact={compact}
              showCenterBadge={!atkInfo && !blkInfo}
            />
          ) : (
            <>
              <img
                src={showingBack && safeBackUrl ? safeBackUrl : getCardImageUrl(perm.card)}
                alt={perm.card.name}
                loading="lazy"
                decoding="async"
                onError={(e) => handleCardImgError(e, perm.card.name, perm.card.scryfallId)}
                className="w-full h-full object-cover"
              />
              {perm.isToken && !atkInfo && !blkInfo && (
                <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-2.5 py-0.5 rounded-md bg-black/80 border border-white/15 text-white text-[10px] font-bold tracking-wide shadow-md pointer-events-none">
                  Token
                </span>
              )}
            </>
          )}

          {/* Top-left badges */}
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

          {stats.isCreature && (
            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md bg-black/90 border border-slate-600 text-[10px] font-mono font-extrabold text-white leading-none pointer-events-none">
              {stats.power}/{stats.toughness}
            </span>
          )}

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

        {/* Accessible Context Menu Trigger */}
        <button
          type="button"
          data-card-menu-trigger="true"
          aria-label={`Azioni per ${displayName}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            openMenuAt({ kind: 'battlefield', perm, isMine }, r.left, r.bottom + 4);
          }}
          className="absolute top-1 right-1 z-10 w-6 h-6 touch-device:w-7 touch-device:h-7 touch-device:opacity-100 rounded-lg bg-black/80 hover:bg-indigo-600 text-slate-200 hover:text-white flex items-center justify-center shadow border border-white/15 cursor-pointer"
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>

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
                ? 'bg-[#121629]/85 border-indigo-400/60 shadow-lg shadow-indigo-950/40'
                : 'bg-[#0e1120]/80 border-slate-800/90'
        } ${isExpanded ? 'col-span-full' : ''}`}
      >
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
              onMouseEnter={(e) => {
                if (opp.graveyard[0]) {
                  scheduleHoverZoom(e.currentTarget, {
                    card: opp.graveyard[0].card,
                    zoneLabel: `Cimitero di ${opp.name} (cima)`,
                  });
                }
              }}
              onMouseLeave={clearHoverZoom}
              className="px-2 py-1 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/30 text-[11px] text-purple-200 cursor-pointer"
            >
              🪦 {opp.graveyard.length}
            </button>
            <button
              type="button"
              onClick={() => setZoneViewer({ playerUid: opp.uid, zone: 'exile' })}
              onMouseEnter={(e) => {
                const topEx = opp.exile[0];
                if (topEx && 'card' in topEx) {
                  scheduleHoverZoom(e.currentTarget, {
                    card: topEx.card,
                    zoneLabel: `Esilio di ${opp.name} (cima)`,
                  });
                }
              }}
              onMouseLeave={clearHoverZoom}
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

        {(opp.commandZone.length > 0 || opp.topLibraryCard || opp.hand.some((h) => !('hidden' in h))) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            {opp.commandZone.map((cz) => (
              <button
                key={cz.uid}
                type="button"
                onMouseEnter={(e) =>
                  scheduleHoverZoom(e.currentTarget, {
                    card: cz.card,
                    commandTax: (opp.commandCastCounts[cz.uid] || 0) * 2,
                    zoneLabel: `Zona Comando di ${opp.name}`,
                  })
                }
                onMouseLeave={clearHoverZoom}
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
                onMouseEnter={(e) =>
                  scheduleHoverZoom(e.currentTarget, {
                    card: opp.topLibraryCard!.card,
                    zoneLabel: `Cima Mazzo di ${opp.name}`,
                  })
                }
                onMouseLeave={clearHoverZoom}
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
                  onMouseEnter={(e) =>
                    scheduleHoverZoom(e.currentTarget, {
                      card: rev.card,
                      zoneLabel: `Mano di ${opp.name} (rivelata)`,
                    })
                  }
                  onMouseLeave={clearHoverZoom}
                  onClick={() => setZoomItem(rev)}
                  className="px-2 py-1 rounded-lg bg-indigo-500/15 border border-indigo-400/40 text-indigo-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="w-3 h-3" /> Mano: {rev.card.name}
                </button>
              ))}
          </div>
        )}

        {opp.battlefield.length === 0 ? (
          <div className="py-4 text-center text-[11px] text-slate-600">
            Campo di battaglia di {opp.name} vuoto
          </div>
        ) : battlefieldLayout === 'free' && !compact ? (
          <div
            ref={(el) => {
              oppPlaymatRefs.current[opp.uid] = el;
            }}
            className="relative w-full min-h-[210px] sm:min-h-[250px] rounded-xl bg-slate-950/35 border border-slate-800/60 overflow-hidden"
          >
            {opp.battlefield.map((perm, idx) =>
              renderPermanentCard(perm, false, false, Boolean(opp.isDummy), {
                coords: resolvePermanentCoords(perm, idx, opp.battlefield),
                getContainerEl: () => oppPlaymatRefs.current[opp.uid] || null,
                canDrag: Boolean(state.soloMode && opp.isDummy),
              })
            )}
          </div>
        ) : (
          <div className="space-y-2 min-h-[76px]">
            {lands.length > 0 && (
              <div className="flex flex-wrap gap-1.5 items-start">
                {lands.map((perm) => renderPermanentCard(perm, false, compact, Boolean(opp.isDummy)))}
              </div>
            )}
            {nonLands.length > 0 && (
              <div className="flex flex-wrap gap-2 items-start">
                {nonLands.map((perm) => renderPermanentCard(perm, false, compact, Boolean(opp.isDummy)))}
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  if (!me) return null;

  const myLands = me.battlefield.filter((p) => p.row === 'lands');
  const myNonLands = me.battlefield.filter((p) => p.row !== 'lands');
  const myHandCards = me.hand.filter((h): h is ArenaCardInstance => !('hidden' in h));
  const topGraveyard = me.graveyard[0] || null;
  const topExile = me.exile[0] || null;
  const showCommandSlot =
    COMMAND_ZONE_FORMATS.has(state.settings.format) ||
    me.commandZone.length > 0 ||
    Boolean(me.commanderName) ||
    me.battlefield.some((b) => b.isCommander);

  // Adaptive Moxfield-style horizontal overlap for Hand cards
  const handOverlapPx =
    myHandCards.length <= 5
      ? 0
      : myHandCards.length <= 7
        ? 22
        : myHandCards.length <= 10
          ? 34
          : 46;

  const filteredLog = state.log.filter((entry) => {
    if (chatFilter === 'chat') return entry.kind === 'chat' || entry.kind === 'emote';
    if (chatFilter === 'log') return entry.kind !== 'chat' && entry.kind !== 'emote';
    return true;
  });

  const freeFirstMull = state.settings.freeFirstMulligan;
  const maxMulligans = freeFirstMull ? 7 : 6;
  const nextPenalty = freeFirstMull ? Math.max(0, me.mulligans) : me.mulligans + 1;
  const nextKeepSize = Math.max(1, 7 - nextPenalty);
  const myCmdDamageTotal = Object.values(me.commanderDamage || {}).reduce((s, n) => s + (Number(n) || 0), 0);

  return (
    <div
      ref={rootRef}
      className="min-h-[calc(100vh-4.25rem)] flex flex-col gap-2 bg-[#080a12] rounded-2xl border border-slate-800/80 p-2 sm:p-2.5 text-slate-100 select-none"
    >
      {/* ================================================================ */}
      {/* TOP HUD BAR: Room, Life Counter (Moxfield-style), Turn & Tools   */}
      {/* ================================================================ */}
      <header className="rounded-2xl bg-[#101322] border border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        {/* Left: Room Code + My Life Counter + Counters + Turn */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={copyRoomCode}
            title="Copia link stanza"
            className="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 font-mono text-[11px] text-indigo-200 flex items-center gap-1.5 cursor-pointer"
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

          {/* Compact Moxfield-style My Life Stepper in Top Bar */}
          <div className="flex items-center gap-1 px-1.5 py-1 rounded-xl bg-slate-950 border border-slate-700/90">
            <button
              type="button"
              aria-label="Rimuovi 5 punti vita"
              onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: -5 })}
              className="px-1.5 py-0.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/35 text-rose-300 text-[10px] font-bold cursor-pointer hidden sm:inline-block"
            >
              -5
            </button>
            <button
              type="button"
              aria-label="Rimuovi 1 punto vita"
              onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: -1 })}
              className="w-6 h-6 rounded-lg bg-rose-600/25 hover:bg-rose-600/45 text-rose-100 font-extrabold flex items-center justify-center cursor-pointer"
            >
              −
            </button>
            <span className="font-mono font-extrabold text-base text-white min-w-[2.4rem] text-center">
              {me.life}
            </span>
            <button
              type="button"
              aria-label="Aggiungi 1 punto vita"
              onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: 1 })}
              className="w-6 h-6 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/45 text-emerald-100 font-extrabold flex items-center justify-center cursor-pointer"
            >
              +
            </button>
            <button
              type="button"
              aria-label="Aggiungi 5 punti vita"
              onClick={() => onAction({ type: 'adjust_life', targetUid: me.uid, delta: 5 })}
              className="px-1.5 py-0.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/35 text-emerald-300 text-[10px] font-bold cursor-pointer hidden sm:inline-block"
            >
              +5
            </button>
          </div>

          {/* Segnalini / Comandante Button */}
          <button
            type="button"
            onClick={() => setCountersTargetUid(me.uid)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Crown className="w-3.5 h-3.5 text-amber-300" />
            <span>Segnalini</span>
            {(me.poison > 0 || myCmdDamageTotal > 0 || me.storm > 0 || state.monarchUid === me.uid) && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-400/20 text-amber-200 text-[10px] font-bold">
                {[
                  me.poison > 0 ? `☠️${me.poison}` : '',
                  myCmdDamageTotal > 0 ? `👑${myCmdDamageTotal}` : '',
                  me.storm > 0 ? `🌪️${me.storm}` : '',
                  state.monarchUid === me.uid ? 'Monarca' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </span>
            )}
            <ChevronDown className="w-3 h-3 text-slate-400" />
          </button>

          <span className="px-2.5 py-1.5 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-indigo-100 font-bold">
            Turno {state.turnNumber} · {activePlayer?.name}
          </span>

          <span className="hidden xl:inline-flex items-center gap-1.5 px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-400">
            <ArenaElapsedClock startedAt={state.startedAt} turnStartedAt={state.turnStartedAt} />
          </span>
        </div>

        {/* Right: Quick Tabletop Tools */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setHoverZoomEnabled((v) => !v)}
            title={hoverZoomEnabled ? 'Zoom al passaggio cursore attivo (clicca per disattivare)' : 'Attiva zoom carte al passaggio cursore'}
            className={`hidden md:inline-flex px-2 py-1.5 rounded-xl border font-semibold items-center gap-1 cursor-pointer transition ${
              hoverZoomEnabled
                ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
          >
            <ZoomIn className="w-3.5 h-3.5" />
            <span className="text-[11px]">Zoom</span>
          </button>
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
            <span className="hidden md:inline">+ Abilità</span>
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
            className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" /> Passa Turno
          </button>
        </div>
      </div>

      {/* ================================================================ */}
      {/* PLAYMAT AREA + OPTIONAL COLLAPSIBLE CHAT/LOG SIDEBAR             */}
      {/* ================================================================ */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_auto] gap-2 min-h-0">
        <div className="flex flex-col gap-2 min-w-0">
          {/* OPPONENTS AREA */}
          {opponents.length > 0 ? (
            <div
              className={`grid gap-2 ${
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
            <div className="rounded-2xl bg-[#0e1120]/70 border border-dashed border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>Modalità Pratica Solo — nessun avversario seduto.</span>
              {state.soloMode && (
                <button
                  type="button"
                  onClick={() => onAction({ type: 'add_dummy_opponent', name: 'Avversario Allenamento' })}
                  className="px-3 py-1 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/40 text-indigo-200 font-semibold cursor-pointer"
                >
                  + Aggiungi Avversario Bot
                </button>
              )}
            </div>
          )}

          {/* LONDON MULLIGAN BANNER */}
          {state.status === 'playing' && !me.mulliganDone && (
            <div className="rounded-2xl bg-amber-950/40 border border-amber-400/50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <div className="font-display font-bold text-amber-200 text-sm">
                  {me.pendingBottomCount > 0
                    ? `London Mulligan: clicca ${me.pendingBottomCount} ${
                        me.pendingBottomCount === 1 ? 'carta' : 'carte'
                      } nella tua mano da mettere in fondo al mazzo`
                    : `Mano Iniziale (${me.handCount} carte) — Vuoi tenere o fare Mulligan?`}
                </div>
                <p className="text-[11px] text-amber-100/75">
                  {freeFirstMull && me.mulligans === 0
                    ? 'Questo formato include 1 London Mulligan gratuito a 7 carte.'
                    : 'Puoi anche iniziare direttamente giocando una carta dalla mano.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {me.pendingBottomCount === 0 && (
                  <button
                    type="button"
                    onClick={() => onAction({ type: 'keep_hand' })}
                    className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> Tieni Mano ({me.handCount})
                  </button>
                )}
                <button
                  type="button"
                  disabled={me.mulligans >= maxMulligans}
                  onClick={() => onAction({ type: 'mulligan' })}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-600/80 hover:bg-amber-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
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
                <button
                  type="button"
                  onClick={() => onAction({ type: 'resolve_stack_top' })}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" /> Risolvi Cima
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {[...state.stack].reverse().map((item, idx) => {
                  const isTop = idx === 0;
                  return (
                    <div
                      key={item.id}
                      onMouseEnter={(e) => {
                        if (item.cardInstance) {
                          scheduleHoverZoom(e.currentTarget, {
                            card: item.cardInstance.card,
                            faceDownHidden: Boolean(item.faceDown && item.controllerUid !== myUid),
                            zoneLabel: 'In Pila (Stack)',
                          });
                        }
                      }}
                      onMouseLeave={clearHoverZoom}
                      className={`flex items-center gap-2.5 p-2 rounded-xl border text-xs ${
                        isTop
                          ? 'bg-indigo-600/30 border-indigo-300/70'
                          : 'bg-slate-900/90 border-slate-700'
                      }`}
                    >
                      {item.cardInstance && (
                        item.faceDown ? (
                          <div className="w-10 h-14 rounded-lg overflow-hidden border border-slate-700 shrink-0 shadow">
                            <MtgCardBack label="Magia a faccia in giù" />
                          </div>
                        ) : (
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
                        )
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
                  Clicca sulle tue creature STAPpate qui sotto per dichiararle attaccanti.
                </p>
              )}

              {state.phase === 'combat_blockers' && (
                <div className="space-y-1.5">
                  <p className="text-[11px] text-sky-200">
                    1) Seleziona un attaccante · 2) Clicca una creatura STAPpata per assegnare il blocco.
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
                            {kws.includes('menace') && <span className="text-amber-300 font-bold">[Minaccia]</span>}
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
          {/* MY BATTLEFIELD PLAYMAT (Free-Form Draggable Moxfield-style Grid) */}
          {/* ================================================================ */}
          <section
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(148,163,184,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.045) 1px, transparent 1px)',
              backgroundSize: '28px 28px',
            }}
            className={`flex-1 flex flex-col rounded-2xl border p-3 gap-2 min-h-[340px] sm:min-h-[400px] transition ${
              isMyTurn
                ? 'bg-[#121520] border-indigo-500/45 shadow-inner'
                : 'bg-[#0e1019] border-slate-800/90'
            }`}
          >
            {/* Battlefield Header + Layout & Arrange Controls + Inline Mana Pool + STAPPA Tutto */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5" /> Campo ({me.battlefield.length})
                </span>
                <span className="text-slate-500 hidden xl:inline">
                  {myNonLands.length} permanenti · {myLands.length} terre
                </span>

                {/* Free-Form vs Grid Toggle */}
                <div className="inline-flex items-center rounded-lg bg-slate-950/90 border border-slate-800 p-0.5">
                  <button
                    type="button"
                    onClick={() => setBattlefieldLayout('free')}
                    title="Trascina liberamente le carte ovunque sul tappetino"
                    className={`px-2 py-0.5 rounded-md text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition ${
                      battlefieldLayout === 'free'
                        ? 'bg-sky-600/35 text-sky-100 border border-sky-400/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Move className="w-3 h-3" /> Libero
                  </button>
                  <button
                    type="button"
                    onClick={() => setBattlefieldLayout('grid')}
                    title="Disponi automaticamente le carte in righe ordinate"
                    className={`px-2 py-0.5 rounded-md text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition ${
                      battlefieldLayout === 'grid'
                        ? 'bg-indigo-600/35 text-indigo-100 border border-indigo-400/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <LayoutGrid className="w-3 h-3" /> Griglia
                  </button>
                </div>

                {/* 1-Click Auto-Arrange & Stack Lands/Tokens */}
                {battlefieldLayout === 'free' && me.battlefield.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => onAction({ type: 'arrange_battlefield', mode: 'auto' })}
                      title="Riordina automaticamente Creature, Permanenti e Terre"
                      className="px-2 py-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700/90 text-slate-200 text-[10px] font-semibold cursor-pointer"
                    >
                      Riordina
                    </button>
                    <button
                      type="button"
                      onClick={() => onAction({ type: 'arrange_battlefield', mode: 'stack_same' })}
                      title="Impila terre e pedine con lo stesso nome in mazzetti ordinati"
                      className="px-2 py-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700/90 text-slate-200 text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Layers className="w-3 h-3 text-sky-300" /> Impila Uguali
                    </button>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Compact Inline Mana Pool */}
                <div className="flex items-center gap-1 px-2 py-0.5 rounded-xl bg-slate-950/85 border border-slate-800">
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
                        title={`Riserva Mana ${color} — clic: +1, tasto destro: -1`}
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold cursor-pointer transition ${
                          qty > 0
                            ? 'bg-indigo-600/35 text-white ring-1 ring-indigo-400/50'
                            : 'text-slate-500 hover:text-slate-200 hover:bg-white/5'
                        }`}
                      >
                        <ManaPip symbol={color} size="xs" />
                        <span>{qty}</span>
                      </button>
                    );
                  })}
                  {Object.values(me.manaPool).some((v) => v > 0) && (
                    <button
                      type="button"
                      onClick={() => onAction({ type: 'clear_mana' })}
                      title="Svuota riserva mana"
                      className="ml-0.5 text-[10px] text-slate-400 hover:text-white px-1 cursor-pointer"
                    >
                      ×
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onAction({ type: 'untap_all' })}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/35 text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> STAPPA Tutto
                </button>
              </div>
            </div>

            {me.battlefield.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-12 text-center text-xs text-slate-500 gap-1">
                <span>
                  Il tuo campo è vuoto. Clicca le carte in basso per giocarle e trascinale dove preferisci!
                </span>
                <span className="text-[11px] text-slate-600">
                  Trascina = Sposta carta liberamente · Clic = TAP/STAP · Tasto destro / ⋯ = Menu azioni
                </span>
              </div>
            ) : battlefieldLayout === 'free' ? (
              <div
                ref={myPlaymatRef}
                className="relative flex-1 w-full min-h-[300px] sm:min-h-[350px] lg:min-h-[380px] rounded-xl overflow-hidden"
              >
                {/* Subtle non-blocking horizontal visual guide separating frontline & lands */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-3 top-[66%] border-t border-dashed border-slate-700/35"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2 top-1 text-[9px] uppercase tracking-widest text-slate-600/65 font-semibold"
                >
                  Creature &amp; Permanenti · trascina liberamente
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2 top-[67.5%] text-[9px] uppercase tracking-widest text-slate-600/65 font-semibold"
                >
                  Terre
                </span>

                {me.battlefield.map((perm, idx) =>
                  renderPermanentCard(perm, true, false, false, {
                    coords: resolvePermanentCoords(perm, idx, me.battlefield),
                    getContainerEl: () => myPlaymatRef.current,
                    canDrag: true,
                  })
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {myNonLands.length > 0 && (
                  <div className="flex flex-wrap gap-2.5 items-start">
                    {myNonLands.map((perm) => renderPermanentCard(perm, true, false))}
                  </div>
                )}
                {myLands.length > 0 && (
                  <div className="pt-2.5 border-t border-slate-800/75 flex flex-wrap gap-2 items-start">
                    {myLands.map((perm) => renderPermanentCard(perm, true, false))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ================================================================ */}
          {/* MOXFIELD-STYLE BOTTOM DOCK: Hand | Library | Graveyard | Exile | Command */}
          {/* ================================================================ */}
          <section className="rounded-2xl bg-[#11131d] border border-slate-800/95 px-3 sm:px-4 pt-2.5 pb-3 shadow-2xl">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
              {/* LEFT: HAND (overlapping horizontal full-art row) */}
              <div className="flex-1 min-w-0">
                {/* Hand Header with Viewport-Aware Popover Trigger */}
                <div className="relative flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-dock-popover-trigger="true"
                      onClick={(e) => toggleDockPopover('hand', e.currentTarget)}
                      aria-expanded={dockPopover?.kind === 'hand'}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
                    >
                      <span>Mano ({myHandCards.length})</span>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    </button>
                    {me.landPlayedThisTurn > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300 font-semibold">
                        🏔️ Terre: {me.landPlayedThisTurn}
                      </span>
                    )}
                    {me.pendingBottomCount > 0 && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-[10px] text-amber-200 font-bold">
                        Scegli {me.pendingBottomCount} da mettere in fondo
                      </span>
                    )}
                  </div>
                </div>

                {/* Overlapping Horizontal Hand Row */}
                {myHandCards.length === 0 ? (
                  <div className="h-[142px] sm:h-[148px] rounded-xl border border-dashed border-slate-800 bg-slate-950/50 flex items-center justify-center text-xs text-slate-500 px-4 text-center">
                    Mano vuota — clicca sul Mazzo a destra per pescare una carta
                  </div>
                ) : (
                  <div
                    onScroll={clearHoverZoom}
                    className="flex items-end overflow-x-auto pt-6 pb-1 px-1 min-h-[168px] sm:min-h-[176px]"
                  >
                    {myHandCards.map((inst, idx) => {
                      const isLand = isLandTypeLine(inst.card.typeLine);
                      const isMdfc = !isLand && isMdfcLandCard(inst.card);
                      const isHovered = hoveredHandUid === inst.uid;
                      return (
                        <div
                          key={inst.uid}
                          style={{
                            marginLeft: idx === 0 ? 0 : `-${handOverlapPx}px`,
                            zIndex: isHovered ? 35 : idx + 1,
                          }}
                          onMouseEnter={(e) => {
                            setHoveredHandUid(inst.uid);
                            scheduleHoverZoom(e.currentTarget, {
                              card: inst.card,
                              zoneLabel: me.pendingBottomCount > 0 ? 'Mano (clicca → fondo mazzo)' : 'Mano',
                            });
                          }}
                          onMouseLeave={() => {
                            setHoveredHandUid((cur) => (cur === inst.uid ? null : cur));
                            clearHoverZoom();
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            openMenuAt({ kind: 'hand', cardInst: inst }, e.clientX, e.clientY);
                          }}
                          className="relative w-[100px] h-[140px] sm:w-[106px] sm:h-[148px] shrink-0 transition-all duration-150"
                        >
                          {/* Floating Mana Cost above card on hover (Moxfield touch!) */}
                          {isHovered && inst.card.manaCost && (
                            <div className="absolute -top-5 left-1/2 -translate-x-1/2 z-40 px-1.5 py-0.5 rounded-full bg-black/90 border border-slate-700 shadow-lg pointer-events-none flex items-center">
                              <ManaCost cost={inst.card.manaCost} size="xs" />
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => handleHandCardClick(inst)}
                            aria-label={
                              me.pendingBottomCount > 0
                                ? `Metti ${inst.card.name} in fondo al mazzo`
                                : `Gioca ${inst.card.name}`
                            }
                            className={`w-full h-full rounded-lg overflow-hidden border-2 bg-slate-950 shadow-lg transition-all duration-150 cursor-pointer block ${
                              me.pendingBottomCount > 0
                                ? 'border-amber-400/80 hover:border-amber-300 ring-1 ring-amber-400/40'
                                : isHovered
                                  ? 'border-sky-400 ring-2 ring-sky-400/50 shadow-sky-950/60'
                                  : inst.revealed
                                    ? 'border-sky-400/70'
                                    : 'border-slate-700/85'
                            }`}
                          >
                            <img
                              src={getCardImageUrl(inst.card)}
                              alt={inst.card.name}
                              loading="lazy"
                              decoding="async"
                              onError={(e) => handleCardImgError(e, inst.card.name, inst.card.scryfallId)}
                              className="w-full h-full object-cover"
                            />
                          </button>

                          {/* Top-left dark translucent ⋮ menu pill (Moxfield style + always accessible!) */}
                          <button
                            type="button"
                            aria-label={`Menu azioni per ${inst.card.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              const r = e.currentTarget.getBoundingClientRect();
                              openMenuAt({ kind: 'hand', cardInst: inst }, r.left, r.top - 260);
                            }}
                            className={`absolute top-1.5 left-1.5 z-20 w-6 h-6 rounded-md bg-black/80 hover:bg-indigo-600 text-slate-100 flex items-center justify-center border border-white/15 cursor-pointer transition-opacity ${
                              isHovered ? 'opacity-100' : 'opacity-70 sm:opacity-0 focus:opacity-100'
                            }`}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>

                          {inst.revealed && (
                            <span className="absolute top-1.5 right-1.5 px-1 py-0.5 rounded bg-sky-500 text-slate-950 text-[8px] font-extrabold pointer-events-none">
                              RIV
                            </span>
                          )}

                          {isMdfc && me.pendingBottomCount === 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                clearHoverZoom();
                                onAction({
                                  type: 'cast_spell',
                                  cardUid: inst.uid,
                                  fromZone: 'hand',
                                  asLand: true,
                                });
                              }}
                              className="absolute inset-x-1 bottom-1 z-20 py-0.5 rounded bg-emerald-700/95 hover:bg-emerald-600 text-white text-[9px] font-bold shadow cursor-pointer"
                            >
                              🏔️ Terra
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* RIGHT: 4 UNIFORM CARD-SIZED PILES (Library, Graveyard, Exile, Command) */}
              <div
                onScroll={clearHoverZoom}
                className="shrink-0 flex items-end gap-3 sm:gap-4 overflow-x-auto pt-6 pb-1"
              >
                {/* 1. LIBRARY (Mazzo) with direct 1-click Search & Shuffle + Unclipped Viewport Popover */}
                <div className="relative flex flex-col items-start shrink-0">
                  <button
                    type="button"
                    data-dock-popover-trigger="true"
                    onClick={(e) => toggleDockPopover('library', e.currentTarget)}
                    aria-expanded={dockPopover?.kind === 'library'}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-slate-200 hover:text-white mb-2 whitespace-nowrap cursor-pointer"
                  >
                    <span>Mazzo ({me.libraryCount})</span>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  </button>

                  {/* Library Card-Pile Visual */}
                  <div
                    className="relative group w-[100px] h-[140px] sm:w-[106px] sm:h-[148px]"
                    onMouseEnter={(e) => {
                      if (me.topLibraryCard) {
                        scheduleHoverZoom(e.currentTarget, {
                          card: me.topLibraryCard.card,
                          zoneLabel: 'Cima del Mazzo (rivelata)',
                        });
                      }
                    }}
                    onMouseLeave={clearHoverZoom}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      toggleDockPopover('library', e.currentTarget);
                    }}
                  >
                    {/* Realistic physical deck stack depth layers */}
                    {me.libraryCount > 4 && (
                      <div className="absolute inset-0 translate-x-[3.5px] translate-y-[3.5px] rounded-lg bg-[#1a1008] border border-[#4a2e16]/75 pointer-events-none" />
                    )}
                    {me.libraryCount > 1 && (
                      <div className="absolute inset-0 translate-x-[1.75px] translate-y-[1.75px] rounded-lg bg-[#26160a] border border-[#5e3b1c]/75 pointer-events-none" />
                    )}

                    <button
                      type="button"
                      onClick={() => onAction({ type: 'draw_cards', count: 1 })}
                      title="Clicca per pescare 1 carta · Tasto destro o ⋮ per tutte le opzioni"
                      className="relative w-full h-full rounded-lg overflow-hidden border border-slate-700/90 hover:border-sky-400 transition shadow-lg cursor-pointer block bg-slate-950"
                    >
                      {me.libraryCount === 0 ? (
                        <div className="w-full h-full bg-[#090b14] flex flex-col items-center justify-center text-slate-600 text-[11px] font-semibold">
                          Vuoto
                        </div>
                      ) : me.topLibraryCard ? (
                        <>
                          <img
                            src={getCardImageUrl(me.topLibraryCard.card)}
                            alt={me.topLibraryCard.card.name}
                            onError={(e) =>
                              handleCardImgError(e, me.topLibraryCard!.card.name, me.topLibraryCard!.card.scryfallId)
                            }
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-1 inset-x-1 py-0.5 rounded bg-sky-500/90 text-slate-950 text-[9px] font-extrabold text-center">
                            👁️ CIMA
                          </span>
                        </>
                      ) : (
                        /* Classic Realistic Magic Card Back */
                        <div className="relative w-full h-full">
                          <MtgCardBack label={`Mazzo (${me.libraryCount} carte)`} />
                          <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/80 border border-sky-400/40 text-sky-200 text-[9px] font-bold opacity-0 group-hover:opacity-100 transition pointer-events-none">
                            Pesca
                          </span>
                          <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 border border-amber-400/40 text-amber-100 font-mono text-[10px] font-extrabold pointer-events-none">
                            {me.libraryCount}
                          </span>
                        </div>
                      )}
                    </button>

                    {/* Top-left ⋮ menu button */}
                    <button
                      type="button"
                      data-dock-popover-trigger="true"
                      aria-label="Menu azioni Mazzo"
                      aria-expanded={dockPopover?.kind === 'library'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleDockPopover('library', e.currentTarget);
                      }}
                      className="absolute top-1.5 left-1.5 z-20 w-6 h-6 rounded-md bg-black/80 hover:bg-indigo-600 text-slate-100 flex items-center justify-center border border-white/15 cursor-pointer opacity-85 group-hover:opacity-100 transition"
                    >
                      <MoreVertical className="w-3.5 h-3.5" />
                    </button>

                    {/* Top-right 1-click Search (Tutor) & Shuffle buttons */}
                    <div className="absolute top-1.5 right-1.5 z-20 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          clearHoverZoom();
                          setDockPopover(null);
                          onAction({ type: 'start_tutor' });
                        }}
                        title="Cerca carta nel Mazzo (Tutor)"
                        aria-label="Cerca carta nel Mazzo"
                        className="w-6 h-6 rounded-md bg-black/80 hover:bg-sky-600 text-sky-200 hover:text-white flex items-center justify-center border border-sky-400/35 cursor-pointer transition"
                      >
                        <Search className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDockPopover(null);
                          handleShuffleLibrary();
                        }}
                        title="Rimescola il Mazzo"
                        aria-label="Rimescola il Mazzo"
                        className="w-6 h-6 rounded-md bg-black/80 hover:bg-emerald-600 text-emerald-200 hover:text-white flex items-center justify-center border border-emerald-400/35 cursor-pointer transition"
                      >
                        <Shuffle className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. GRAVEYARD (Cimitero) */}
                <div className="flex flex-col items-start shrink-0">
                  <button
                    type="button"
                    onClick={() => setZoneViewer({ playerUid: me.uid, zone: 'graveyard' })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-slate-200 hover:text-white mb-2 cursor-pointer"
                  >
                    <span>Cimitero ({me.graveyard.length})</span>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  </button>

                  <div
                    className="relative w-[100px] h-[140px] sm:w-[106px] sm:h-[148px]"
                    onMouseEnter={(e) => {
                      if (topGraveyard) {
                        scheduleHoverZoom(e.currentTarget, {
                          card: topGraveyard.card,
                          zoneLabel: `Cimitero (${me.graveyard.length} carte)`,
                        });
                      }
                    }}
                    onMouseLeave={clearHoverZoom}
                  >
                    {me.graveyard.length > 1 && (
                      <div className="absolute inset-0 translate-x-[2px] translate-y-[2px] rounded-lg bg-purple-950/50 border border-purple-500/30 pointer-events-none" />
                    )}
                    <button
                      type="button"
                      onClick={() => setZoneViewer({ playerUid: me.uid, zone: 'graveyard' })}
                      aria-label={`Apri Cimitero (${me.graveyard.length} carte)`}
                      className={`relative w-full h-full rounded-lg overflow-hidden border transition cursor-pointer flex items-center justify-center ${
                        topGraveyard
                          ? 'border-purple-400/55 hover:border-sky-400 bg-slate-950 shadow-lg'
                          : 'border-slate-700/80 hover:border-slate-500 bg-[#0b0d15]'
                      }`}
                    >
                      {topGraveyard ? (
                        <>
                          <img
                            src={getCardImageUrl(topGraveyard.card)}
                            alt={topGraveyard.card.name}
                            onError={(e) =>
                              handleCardImgError(e, topGraveyard.card.name, topGraveyard.card.scryfallId)
                            }
                            className="w-full h-full object-cover opacity-90 hover:opacity-100 transition"
                          />
                          <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/85 border border-purple-400/40 text-purple-200 font-mono text-[10px] font-bold">
                            {me.graveyard.length}
                          </span>
                        </>
                      ) : (
                        <Skull className="w-6 h-6 text-slate-700" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 3. EXILE (Esilio) */}
                <div className="flex flex-col items-start shrink-0">
                  <button
                    type="button"
                    onClick={() => setZoneViewer({ playerUid: me.uid, zone: 'exile' })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-slate-200 hover:text-white mb-2 cursor-pointer"
                  >
                    <span>Esilio ({me.exile.length})</span>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  </button>

                  <div
                    className="relative w-[100px] h-[140px] sm:w-[106px] sm:h-[148px]"
                    onMouseEnter={(e) => {
                      if (topExile && 'card' in topExile) {
                        scheduleHoverZoom(e.currentTarget, {
                          card: topExile.card,
                          zoneLabel: `Esilio (${me.exile.length} carte)`,
                        });
                      }
                    }}
                    onMouseLeave={clearHoverZoom}
                  >
                    {me.exile.length > 1 && (
                      <div className="absolute inset-0 translate-x-[2px] translate-y-[2px] rounded-lg bg-sky-950/50 border border-sky-500/30 pointer-events-none" />
                    )}
                    <button
                      type="button"
                      onClick={() => setZoneViewer({ playerUid: me.uid, zone: 'exile' })}
                      aria-label={`Apri Esilio (${me.exile.length} carte)`}
                      className={`relative w-full h-full rounded-lg overflow-hidden border transition cursor-pointer flex items-center justify-center ${
                        topExile
                          ? 'border-sky-400/55 hover:border-sky-300 bg-slate-950 shadow-lg'
                          : 'border-slate-700/80 hover:border-slate-500 bg-[#0b0d15]'
                      }`}
                    >
                      {topExile ? (
                        'card' in topExile ? (
                          <>
                            <img
                              src={getCardImageUrl(topExile.card)}
                              alt={topExile.card.name}
                              onError={(e) =>
                                handleCardImgError(e, topExile.card.name, topExile.card.scryfallId)
                              }
                              className="w-full h-full object-cover opacity-90 hover:opacity-100 transition"
                            />
                            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/85 border border-sky-400/40 text-sky-200 font-mono text-[10px] font-bold">
                              {me.exile.length}
                            </span>
                          </>
                        ) : (
                          <div className="relative w-full h-full">
                            <MtgCardBack label={`Carta esiliata coperta (${me.exile.length})`} />
                            <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded bg-black/80 border border-white/15 text-[9px] font-bold text-slate-100 pointer-events-none">
                              Coperta
                            </span>
                            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/85 border border-sky-400/40 text-sky-200 font-mono text-[10px] font-bold pointer-events-none">
                              {me.exile.length}
                            </span>
                          </div>
                        )
                      ) : (
                        <Sparkles className="w-6 h-6 text-slate-700" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 4. COMMAND ZONE (Zona di Comando) */}
                {showCommandSlot && (
                  <div className="flex flex-col items-start shrink-0">
                    <div className="text-xs font-semibold text-amber-200 mb-2 h-[18px] flex items-center gap-1">
                      <span>Comando</span>
                    </div>

                    {me.commandZone.length === 0 ? (
                      <div className="w-[100px] h-[140px] sm:w-[106px] sm:h-[148px] rounded-lg border border-amber-500/25 bg-[#0b0d15] flex flex-col items-center justify-center text-[10px] text-slate-500 gap-1 px-2 text-center">
                        <Crown className="w-5 h-5 text-amber-500/40" aria-hidden="true" />
                        <span>In campo</span>
                      </div>
                    ) : (
                      <div className="flex items-end">
                        {me.commandZone.map((cz, idx) => {
                          const casts = me.commandCastCounts[cz.uid] || 0;
                          const isHovered = hoveredCmdUid === cz.uid;
                          return (
                            <div
                              key={cz.uid}
                              style={{
                                marginLeft: idx === 0 ? 0 : '-36px',
                                zIndex: isHovered ? 35 : idx + 1,
                              }}
                              onMouseEnter={(e) => {
                                setHoveredCmdUid(cz.uid);
                                scheduleHoverZoom(e.currentTarget, {
                                  card: cz.card,
                                  commandTax: casts * 2,
                                  zoneLabel: 'Zona di Comando',
                                });
                              }}
                              onMouseLeave={() => {
                                setHoveredCmdUid((cur) => (cur === cz.uid ? null : cur));
                                clearHoverZoom();
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                openMenuAt({ kind: 'command', cardInst: cz }, e.clientX, e.clientY);
                              }}
                              className="relative w-[100px] h-[140px] sm:w-[106px] sm:h-[148px] shrink-0"
                            >
                              {isHovered && cz.card.manaCost && (
                                <div className="absolute -top-5 left-1/2 -translate-x-1/2 z-40 px-1.5 py-0.5 rounded-full bg-black/90 border border-amber-400/50 shadow-lg pointer-events-none flex items-center">
                                  <ManaCost cost={cz.card.manaCost} size="xs" />
                                </div>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  clearHoverZoom();
                                  onAction({ type: 'cast_spell', cardUid: cz.uid, fromZone: 'command' });
                                }}
                                aria-label={`Lancia Comandante ${cz.card.name}`}
                                className={`w-full h-full rounded-lg overflow-hidden border-2 transition cursor-pointer shadow-lg bg-slate-950 block ${
                                  isHovered
                                    ? 'border-sky-400 ring-2 ring-sky-400/50'
                                    : 'border-amber-400/75'
                                }`}
                              >
                                <img
                                  src={getCardImageUrl(cz.card)}
                                  alt={cz.card.name}
                                  onError={(e) => handleCardImgError(e, cz.card.name, cz.card.scryfallId)}
                                  className="w-full h-full object-cover"
                                />
                              </button>

                              <button
                                type="button"
                                aria-label={`Azioni Comandante ${cz.card.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const r = e.currentTarget.getBoundingClientRect();
                                  openMenuAt({ kind: 'command', cardInst: cz }, r.left - 180, r.top - 140);
                                }}
                                className={`absolute top-1.5 left-1.5 z-20 w-6 h-6 rounded-md bg-black/80 hover:bg-indigo-600 text-slate-100 flex items-center justify-center border border-white/15 cursor-pointer transition-opacity ${
                                  isHovered ? 'opacity-100' : 'opacity-75 sm:opacity-0 focus:opacity-100'
                                }`}
                              >
                                <MoreVertical className="w-3.5 h-3.5" />
                              </button>

                              {casts > 0 && (
                                <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 font-mono text-[10px] font-extrabold shadow pointer-events-none">
                                  +{casts * 2}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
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

      {/* Screen reader live region for drag & keyboard card positioning */}
      <div className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* ================================================================ */}
      {/* VIEWPORT-AWARE FLOATING DOCK POPOVERS (NEVER CLIPPED!)           */}
      {/* ================================================================ */}
      {dockPopover && (
        <div
          ref={dockPopoverRef}
          style={{ left: `${dockPopoverPos.left}px`, top: `${dockPopoverPos.top}px` }}
          className="fixed z-[96] w-60 max-h-[calc(100vh-20px)] overflow-y-auto rounded-2xl bg-[#101322]/98 border border-slate-700/95 shadow-2xl shadow-black/80 backdrop-blur-md p-2 text-xs text-slate-100 space-y-1.5"
        >
          {dockPopover.kind === 'hand' ? (
            <>
              <div className="flex items-center justify-between px-2 py-1 border-b border-slate-800">
                <span className="font-bold text-white">Mano ({myHandCards.length} carte)</span>
                <button
                  type="button"
                  onClick={() => setDockPopover(null)}
                  aria-label="Chiudi azioni Mano"
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  onAction({ type: 'toggle_reveal_hand' });
                  setDockPopover(null);
                }}
                className="w-full px-2.5 py-2 rounded-xl hover:bg-white/10 text-left text-slate-200 flex items-center gap-2 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5 text-sky-300" /> Rivela / Nascondi Mano
              </button>
              <button
                type="button"
                onClick={() => {
                  onAction({ type: 'draw_cards', count: 1 });
                  setDockPopover(null);
                }}
                className="w-full px-2.5 py-2 rounded-xl hover:bg-white/10 text-left text-slate-200 flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-indigo-300" /> Pesca 1 Carta
              </button>
              {!me.mulliganDone && (
                <button
                  type="button"
                  onClick={() => {
                    onAction({ type: 'mulligan' });
                    setDockPopover(null);
                  }}
                  className="w-full px-2.5 py-2 rounded-xl hover:bg-amber-500/15 text-left text-amber-200 flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> London Mulligan
                </button>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between px-2 py-1 border-b border-slate-800">
                <span className="font-bold text-white">Mazzo ({me.libraryCount} carte)</span>
                <button
                  type="button"
                  onClick={() => setDockPopover(null)}
                  aria-label="Chiudi azioni Mazzo"
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Primary Search & Shuffle Actions */}
              <button
                type="button"
                onClick={() => {
                  onAction({ type: 'start_tutor' });
                  setDockPopover(null);
                }}
                className="w-full px-2.5 py-2 rounded-xl bg-sky-600/25 hover:bg-sky-600/40 border border-sky-400/45 text-left text-sky-100 font-bold flex items-center gap-2 cursor-pointer"
              >
                <Search className="w-4 h-4 text-sky-300" /> Cerca carta nel Mazzo (Tutor)
              </button>
              <button
                type="button"
                onClick={() => {
                  handleShuffleLibrary();
                  setDockPopover(null);
                }}
                className="w-full px-2.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-400/40 text-left text-emerald-100 font-bold flex items-center gap-2 cursor-pointer"
              >
                <Shuffle className="w-4 h-4 text-emerald-300" /> Rimescola Mazzo
              </button>

              <div className="border-t border-slate-800 my-1" />

              {/* Draw Shortcuts */}
              <div className="space-y-1">
                <div className="px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Pesca
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {[1, 3, 7].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        onAction({ type: 'draw_cards', count: n });
                        setDockPopover(null);
                      }}
                      className="py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/45 border border-indigo-400/35 text-indigo-100 text-[11px] font-semibold cursor-pointer"
                    >
                      Pesca {n}
                    </button>
                  ))}
                </div>
              </div>

              {/* Scry / Surveil / Look */}
              <div className="space-y-1">
                <div className="px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Manipola Cima
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {[1, 2, 3].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        onAction({ type: 'start_scry', count: n, mode: 'scry' });
                        setDockPopover(null);
                      }}
                      className="py-1.5 rounded-lg bg-slate-800 hover:bg-indigo-600/35 text-indigo-200 text-[11px] font-semibold cursor-pointer"
                    >
                      Scry {n}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onAction({ type: 'start_scry', count: 2, mode: 'surveil' });
                      setDockPopover(null);
                    }}
                    className="py-1.5 rounded-lg bg-purple-500/20 hover:bg-purple-500/35 text-purple-200 text-[11px] font-semibold cursor-pointer"
                  >
                    Surveil 2
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onAction({ type: 'start_scry', count: 4, mode: 'look' });
                      setDockPopover(null);
                    }}
                    className="py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer"
                  >
                    Guarda 4
                  </button>
                </div>
              </div>

              {/* Mill & Reveal Top */}
              <div className="space-y-1 pt-0.5">
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onAction({ type: 'mill_cards', count: 1 });
                      setDockPopover(null);
                    }}
                    className="py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] cursor-pointer"
                  >
                    Macina 1
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onAction({ type: 'mill_cards', count: 3 });
                      setDockPopover(null);
                    }}
                    className="py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] cursor-pointer"
                  >
                    Macina 3
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onAction({ type: 'toggle_reveal_top' });
                    setDockPopover(null);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl hover:bg-sky-500/15 text-left text-sky-200 flex items-center gap-2 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  {me.revealTopLibrary ? 'Nascondi Prima Carta' : 'Rivela Prima Carta'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ================================================================ */}
      {/* FLOATING HOVER CARD ZOOM PREVIEW                                 */}
      {/* ================================================================ */}
      <ArenaHoverZoom target={hoverZoomTarget} onDismiss={clearHoverZoom} />

      {/* ================================================================ */}
      {/* OVERLAYS & MODALS                                                 */}
      {/* ================================================================ */}
      <ArenaCardMenu
        target={liveMenuTarget}
        anchorPoint={liveMenuTarget ? menuState?.anchor || null : null}
        players={state.players}
        myUid={myUid}
        soloMode={state.soloMode}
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
