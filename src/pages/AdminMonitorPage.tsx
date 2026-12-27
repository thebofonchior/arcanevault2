import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  Clock,
  Eye,
  EyeOff,
  Filter,
  Layers,
  Library,
  LogIn,
  Monitor,
  Navigation,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Smartphone,
  Star,
  Swords,
  Tablet,
  Trash2,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { waitForFirestoreReady } from '../lib/firebase';
import { checkIsAdminUser, isAdminUser } from '../lib/adminConfig';
import {
  computeEffectivePresenceStatus,
  deleteActivityLogsBatch,
  deleteActivityLogsOlderThan,
  formatRelativeTimeIt,
  formatSessionDuration,
  subscribeActivityLogs,
  subscribeAllUserPresence,
} from '../lib/activityTracker';
import { ConfirmModal } from '../components/ConfirmModal';
import { sanitizeDomainHttpsUrl } from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import type {
  ActivityCategory,
  ActivityLogRecord,
  DeviceType,
  PresenceStatus,
  UserPresenceRecord,
} from '../types/monitoring';

type AdminTab = 'live' | 'users' | 'feed';
type StatusFilter = 'all' | PresenceStatus;

const CATEGORY_META: Record<
  ActivityCategory,
  { label: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  auth: {
    label: 'Accesso',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    icon: LogIn,
  },
  navigation: {
    label: 'Navigazione',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    icon: Navigation,
  },
  collection: {
    label: 'Collezione',
    badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    icon: Library,
  },
  deck: {
    label: 'Mazzi',
    badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    icon: Layers,
  },
  wishlist: {
    label: 'Wishlist',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    icon: Star,
  },
  search: {
    label: 'Ricerca',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    icon: Search,
  },
  companion: {
    label: 'Companion',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    icon: Swords,
  },
  import_export: {
    label: 'Import/Export',
    badgeClass: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
    icon: ArrowLeftRight,
  },
  price_sync: {
    label: 'Prezzi',
    badgeClass: 'bg-lime-500/15 text-lime-300 border-lime-500/30',
    icon: RefreshCw,
  },
  profile: {
    label: 'Profilo',
    badgeClass: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30',
    icon: UserIcon,
  },
};

const ALL_CATEGORIES = Object.keys(CATEGORY_META) as ActivityCategory[];

function DeviceIcon({ type, className = 'w-3.5 h-3.5' }: { type: DeviceType; className?: string }) {
  if (type === 'mobile') return <Smartphone className={className} />;
  if (type === 'tablet') return <Tablet className={className} />;
  return <Monitor className={className} />;
}

function StatusBadge({ status }: { status: PresenceStatus }) {
  if (status === 'online') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
        </span>
        Online
      </span>
    );
  }
  if (status === 'idle') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
        <span className="h-2 w-2 rounded-full bg-amber-400" />
        Inattivo
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800/80 text-slate-400 border border-slate-700">
      <span className="h-2 w-2 rounded-full bg-slate-500" />
      Offline
    </span>
  );
}

function formatClockTime(ts: number): string {
  if (!ts) return '--:--:--';
  try {
    return new Date(ts).toLocaleTimeString('it-IT', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}

function formatDateTimeShort(ts: number): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

// Lightweight shared 5s visibility-aware ticker so ONLY timestamp leaf nodes re-render every 5s
const clockListeners = new Set<() => void>();
let clockTimer: number | null = null;
let clockVisBound = false;

function notifyClockListeners(): void {
  for (const fn of clockListeners) fn();
}

function handleClockVisibility(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    notifyClockListeners();
  }
}

function subscribeLiveClock(fn: () => void): () => void {
  clockListeners.add(fn);
  if (typeof window !== 'undefined' && clockTimer === null) {
    clockTimer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        notifyClockListeners();
      }
    }, 5000);
    if (!clockVisBound && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleClockVisibility);
      clockVisBound = true;
    }
  }
  return () => {
    clockListeners.delete(fn);
    if (clockListeners.size === 0 && clockTimer !== null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
      if (clockVisBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleClockVisibility);
        clockVisBound = false;
      }
    }
  };
}

const LiveRelativeTime: React.FC<{ ts: number }> = React.memo(({ ts }) => {
  const [, setTick] = useState(0);
  useEffect(() => subscribeLiveClock(() => setTick((n) => n + 1)), []);
  return <>{formatRelativeTimeIt(ts, Date.now())}</>;
});

const LiveSessionDuration: React.FC<{ startedAt: number }> = React.memo(({ startedAt }) => {
  const [, setTick] = useState(0);
  useEffect(() => subscribeLiveClock(() => setTick((n) => n + 1)), []);
  return <>{formatSessionDuration(startedAt, Date.now())}</>;
});

export const AdminMonitorPage: React.FC = () => {
  const user = useVaultStore((s) => s.user);
  const authRefreshNonce = useVaultStore((s) => s.authRefreshNonce);
  const isDemo = useVaultStore((s) => s.isDemo);
  const addToast = useVaultStore((s) => s.addToast);

  const [authorized, setAuthorized] = useState<boolean>(() => !isDemo && isAdminUser(user));
  const [checkingAuth, setCheckingAuth] = useState<boolean>(() => Boolean(!isDemo && user));

  useEffect(() => {
    let alive = true;
    if (isDemo || !user) {
      setAuthorized(false);
      setCheckingAuth(false);
      return;
    }
    setCheckingAuth(true);
    checkIsAdminUser(user, true)
      .then((ok) => {
        if (alive) {
          setAuthorized(ok);
          setCheckingAuth(false);
        }
      })
      .catch(() => {
        if (alive) {
          setAuthorized(false);
          setCheckingAuth(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [isDemo, user, authRefreshNonce]);

  const [tab, setTab] = useState<AdminTab>('live');
  const [presenceList, setPresenceList] = useState<UserPresenceRecord[]>([]);
  const [liveLogs, setLiveLogs] = useState<ActivityLogRecord[]>([]);
  const [pausedLogs, setPausedLogs] = useState<ActivityLogRecord[] | null>(null);
  const [streamPaused, setStreamPaused] = useState(false);

  const [presenceError, setPresenceError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Filters
  const [hideSelf, setHideSelf] = useState(false);
  const [selectedUid, setSelectedUid] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ActivityCategory>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [clearModalMode, setClearModalMode] = useState<'old' | 'all' | null>(null);
  const [clearing, setClearing] = useState(false);
  const [brokenAvatarUids, setBrokenAvatarUids] = useState<Set<string>>(() => new Set());
  const { isPhone } = useDeviceMode();

  // Coarse 30s tick for presence status/KPI rollups; per-item relative timestamps tick in isolated leaf spans every 5s
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!authorized) return;
    const id = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    }, 30_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') setNowMs(Date.now());
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [authorized]);

  // Firestore real-time listeners (strictly only when authorized; wipe state if revoked)
  useEffect(() => {
    if (!authorized) {
      setPresenceList([]);
      setLiveLogs([]);
      setPausedLogs(null);
      setStreamPaused(false);
      setPresenceError(null);
      setLogsError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    let alive = true;
    let unsubPresence: (() => void) | null = null;
    let unsubLogs: (() => void) | null = null;
    let presenceLoaded = false;
    let logsLoaded = false;
    const checkDone = () => {
      if (alive && presenceLoaded && logsLoaded) setLoading(false);
    };

    void waitForFirestoreReady().finally(() => {
      if (!alive) return;
      unsubPresence = subscribeAllUserPresence(
        (users) => {
          if (!alive) return;
          presenceLoaded = true;
          setPresenceError(null);
          setPresenceList(users);
          checkDone();
        },
        (err) => {
          if (!alive) return;
          presenceLoaded = true;
          setPresenceError(err.message || 'Errore lettura user_presence');
          checkDone();
        }
      );

      unsubLogs = subscribeActivityLogs(
        250,
        (logs) => {
          if (!alive) return;
          logsLoaded = true;
          setLogsError(null);
          setLiveLogs(logs);
          checkDone();
        },
        (err) => {
          if (!alive) return;
          logsLoaded = true;
          setLogsError(err.message || 'Errore lettura activity_logs');
          checkDone();
        }
      );
    });

    return () => {
      alive = false;
      unsubPresence?.();
      unsubLogs?.();
    };
  }, [authorized]);

  const togglePause = () => {
    if (!streamPaused) {
      setPausedLogs(liveLogs);
      setStreamPaused(true);
    } else {
      setPausedLogs(null);
      setStreamPaused(false);
    }
  };

  const displayedLogsRaw = streamPaused && pausedLogs ? pausedLogs : liveLogs;
  const bufferedNewCount = useMemo(() => {
    if (!streamPaused || !pausedLogs) return 0;
    const seen = new Set(pausedLogs.map((l) => l.id));
    return liveLogs.filter((l) => !seen.has(l.id)).length;
  }, [streamPaused, pausedLogs, liveLogs]);

  // Enrich presence records with effective real-time status
  const enrichedUsers = useMemo(() => {
    const rank: Record<PresenceStatus, number> = { online: 0, idle: 1, offline: 2 };
    return presenceList
      .filter((u) => !(hideSelf && user && u.uid === user.uid))
      .map((u) => ({
        ...u,
        effectiveStatus: computeEffectivePresenceStatus(u, nowMs),
      }))
      .sort(
        (a, b) =>
          rank[a.effectiveStatus] - rank[b.effectiveStatus] ||
          b.lastSeenAt - a.lastSeenAt
      );
  }, [presenceList, hideSelf, user, nowMs]);

  // Prevent ghost filter when hideSelf hides the currently selected admin account
  useEffect(() => {
    if (hideSelf && user && selectedUid === user.uid) {
      setSelectedUid('ALL');
    }
  }, [hideSelf, user, selectedUid]);

  const activeUsers = useMemo(
    () => enrichedUsers.filter((u) => u.effectiveStatus !== 'offline'),
    [enrichedUsers]
  );

  const filteredActiveUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeUsers;
    return activeUsers.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.currentSection.toLowerCase().includes(q) ||
        (u.currentDetail || '').toLowerCase().includes(q) ||
        (u.lastAction || '').toLowerCase().includes(q)
    );
  }, [activeUsers, searchQuery]);

  const filteredOfflineUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedUsers.filter((u) => {
      if (u.effectiveStatus !== 'offline') return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.lastAction || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedUsers, searchQuery]);

  const onlineCount = useMemo(
    () => enrichedUsers.filter((u) => u.effectiveStatus === 'online').length,
    [enrichedUsers]
  );
  const idleCount = useMemo(
    () => enrichedUsers.filter((u) => u.effectiveStatus === 'idle').length,
    [enrichedUsers]
  );
  const activeLast24hCount = useMemo(
    () => enrichedUsers.filter((u) => nowMs - u.lastSeenAt <= 86_400_000).length,
    [enrichedUsers, nowMs]
  );

  const visibleLogsBase = useMemo(
    () =>
      displayedLogsRaw.filter(
        (l) => !(hideSelf && user && l.uid === user.uid)
      ),
    [displayedLogsRaw, hideSelf, user]
  );

  const liveLogsVisibleBase = useMemo(
    () => liveLogs.filter((l) => !(hideSelf && user && l.uid === user.uid)),
    [liveLogs, hideSelf, user]
  );

  const eventsLastHour = useMemo(
    () => liveLogsVisibleBase.filter((l) => nowMs - l.timestamp <= 3_600_000).length,
    [liveLogsVisibleBase, nowMs]
  );

  const topLiveSection = useMemo(() => {
    const source = activeUsers.length > 0 ? activeUsers : enrichedUsers.slice(0, 15);
    if (!source.length) return 'Nessuna';
    const counts = new Map<string, number>();
    for (const u of source) {
      const label = u.currentSection || 'Home';
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    let best = 'Home';
    let max = 0;
    for (const [k, v] of counts) {
      if (v > max) {
        max = v;
        best = k;
      }
    }
    return best;
  }, [activeUsers, enrichedUsers]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedUsers.filter((u) => {
      if (statusFilter !== 'all' && u.effectiveStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.currentSection.toLowerCase().includes(q) ||
        (u.currentDetail || '').toLowerCase().includes(q) ||
        (u.lastAction || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedUsers, statusFilter, searchQuery]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return visibleLogsBase.filter((l) => {
      if (selectedUid !== 'ALL' && l.uid !== selectedUid) return false;
      if (categoryFilter !== 'ALL' && l.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        l.displayName.toLowerCase().includes(q) ||
        l.email.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q) ||
        (l.detail || '').toLowerCase().includes(q) ||
        l.path.toLowerCase().includes(q)
      );
    });
  }, [visibleLogsBase, selectedUid, categoryFilter, searchQuery]);

  const selectedUserInfo = useMemo(() => {
    if (selectedUid === 'ALL') return null;
    const fromPresence = enrichedUsers.find((u) => u.uid === selectedUid);
    if (fromPresence) {
      return { uid: fromPresence.uid, displayName: fromPresence.displayName, email: fromPresence.email };
    }
    const fromLog = liveLogs.find((l) => l.uid === selectedUid);
    if (fromLog) {
      return { uid: fromLog.uid, displayName: fromLog.displayName, email: fromLog.email };
    }
    return { uid: selectedUid, displayName: selectedUid, email: '' };
  }, [selectedUid, enrichedUsers, liveLogs]);

  const handleClearLogs = async () => {
    if (clearing || !clearModalMode) return;
    setClearing(true);
    try {
      if (clearModalMode === 'old') {
        const cutoff = Date.now() - 7 * 86_400_000;
        const deletedCount = await deleteActivityLogsOlderThan(cutoff);
        if (deletedCount === 0) {
          addToast('Nessun evento più vecchio di 7 giorni da eliminare.', 'info');
        } else {
          setPausedLogs((prev) => (prev ? prev.filter((l) => l.timestamp >= cutoff) : prev));
          addToast(`Eliminati ${deletedCount} eventi più vecchi di 7 giorni.`, 'success');
        }
      } else {
        const idsToDelete = liveLogs.map((l) => l.id).filter(Boolean);
        const deletedCount = idsToDelete.length > 0 ? await deleteActivityLogsBatch(idsToDelete) : 0;
        if (deletedCount === 0) {
          addToast('Nessun evento caricato da eliminare.', 'info');
        } else {
          const deletedSet = new Set(idsToDelete);
          setPausedLogs((prev) => (prev ? prev.filter((l) => !deletedSet.has(l.id)) : prev));
          addToast(`Eliminati ${deletedCount} eventi caricati dal log attività.`, 'success');
        }
      }
    } catch {
      addToast('Errore durante la pulizia dei log attività.', 'error');
    } finally {
      setClearing(false);
      setClearModalMode(null);
    }
  };

  if (checkingAuth) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4 text-xs text-slate-400">
        Verifica autorizzazioni amministratore...
      </div>
    );
  }

  if (!authorized) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full vault-panel rounded-2xl p-6 text-center space-y-3 border border-rose-500/30">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6 text-rose-400" />
          </div>
          <h1 className="font-display text-lg font-bold text-white">Accesso Riservato</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Questa sezione è riservata esclusivamente agli amministratori autorizzati tramite Firebase Custom Claims (<code className="text-slate-300">admin: true</code>).
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="vault-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-indigo-500/25">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center">
              <Radio className="w-5 h-5 text-emerald-300" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-lg sm:text-xl font-bold text-white">
                  Monitoraggio Utenti Live
                </h1>
                {!streamPaused ? (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                    </span>
                    REAL-TIME
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                    IN PAUSA {bufferedNewCount > 0 ? `(+${bufferedNewCount})` : ''}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                Presenza in tempo reale e log diagnostici minimizzati solo per gli utenti che hanno attivato volontariamente il consenso opt-in (TTL 14 giorni).
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setHideSelf((v) => !v)}
            className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition cursor-pointer ${
              hideSelf
                ? 'bg-indigo-600/25 border-indigo-400/40 text-indigo-200'
                : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:text-white'
            }`}
            title="Nascondi il tuo account dalla vista live e dal feed"
          >
            {hideSelf ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {hideSelf ? 'Tu: Nascosto' : 'Nascondi me stesso'}
          </button>

          <button
            type="button"
            onClick={togglePause}
            className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition cursor-pointer ${
              streamPaused
                ? 'bg-emerald-600 hover:bg-emerald-500 border-emerald-400/40 text-white'
                : 'bg-slate-800/80 hover:bg-slate-700 border-slate-700 text-slate-200'
            }`}
          >
            {streamPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {streamPaused
              ? `Riprendi${bufferedNewCount > 0 ? ` (+${bufferedNewCount})` : ''}`
              : 'Pausa Stream'}
          </button>

          <button
            type="button"
            onClick={() => setClearModalMode('old')}
            className="px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 bg-slate-800/80 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-200 transition cursor-pointer"
            title="Elimina eventi più vecchi di 7 giorni"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Pulisci &gt;7g
          </button>
        </div>
      </div>

      {/* Firestore Rules Warning Banner if permission denied */}
      {(presenceError || logsError) && (
        <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 space-y-1">
          <div className="font-bold flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            Errore sincronizzazione Admin Firestore
          </div>
          <p className="text-rose-200/90">
            {presenceError || logsError} — verifica le autorizzazioni dell’account amministratore o riprova tra poco.
          </p>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="vault-panel rounded-2xl p-4 border border-emerald-500/20">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
            <span>Attivi Adesso</span>
            <Radio className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-2xl font-extrabold text-white">{onlineCount + idleCount}</span>
            <span className="text-[11px] text-emerald-300 font-semibold">
              {onlineCount} online
            </span>
            {idleCount > 0 && (
              <span className="text-[11px] text-amber-300 font-medium">
                · {idleCount} idle
              </span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
            <span>Utenti Rilevati</span>
            <Users className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-2xl font-extrabold text-white">{enrichedUsers.length}</span>
            <span className="text-[11px] text-slate-400">
              {activeLast24hCount} nelle ultime 24h
            </span>
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
            <span>Azioni Ultima Ora</span>
            <Activity className="w-4 h-4 text-sky-400" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-2xl font-extrabold text-white">{eventsLastHour}</span>
            <span className="text-[11px] text-slate-400">
              su {liveLogsVisibleBase.length} eventi recenti
            </span>
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
            <span>Sezione Più Attiva</span>
            <Navigation className="w-4 h-4 text-purple-400" />
          </div>
          <div className="mt-1.5 text-base sm:text-lg font-bold text-white truncate" title={topLiveSection}>
            {topLiveSection}
          </div>
        </div>
      </div>

      {/* Navigation Tabs + Global Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-xl bg-slate-900/90 border border-slate-800 self-start overflow-x-auto max-w-full av-scroll-tabs">
          {[
            { id: 'live' as const, label: 'Vista Live', count: filteredActiveUsers.length },
            { id: 'users' as const, label: 'Tutti gli Utenti', count: enrichedUsers.length },
            { id: 'feed' as const, label: 'Feed Completo', count: filteredLogs.length },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 mobile-tablet:py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
                tab === t.id
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <span>{t.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                  tab === t.id ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-400'
                }`}
              >
                {t.count}
              </span>
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cerca utente, email, pagina, azione..."
            className="w-full pl-8 pr-8 py-2 rounded-xl bg-slate-900/90 border border-slate-700/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer av-hit-expand"
              aria-label="Cancella ricerca"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Selected User Filter Banner */}
      {selectedUserInfo && (
        <div className="px-3.5 py-2.5 rounded-xl bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Filter className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
            <span className="text-indigo-100 truncate">
              Stai filtrando il feed per:{' '}
              <strong>{selectedUserInfo.displayName}</strong>{' '}
              {selectedUserInfo.email && (
                <span className="text-indigo-300/80">({selectedUserInfo.email})</span>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedUid('ALL')}
            className="px-2 py-1 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/40 text-indigo-100 font-semibold shrink-0 cursor-pointer"
          >
            Mostra tutti
          </button>
        </div>
      )}

      {/* TAB 1: SPLIT LIVE VIEW (Real-time presence cards + Live Activity Stream) */}
      {tab === 'live' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* Left: Real-Time Active Users */}
          <section className="xl:col-span-7 space-y-3" aria-label="Utenti attivi in tempo reale">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                Chi è collegato ora ({filteredActiveUsers.length})
              </h2>
              <span className="text-[11px] text-slate-400">
                Aggiornamento live automatico
              </span>
            </div>

            {loading ? (
              <div className="vault-panel rounded-2xl p-8 text-center text-xs text-slate-400">
                Connessione allo stream Firestore...
              </div>
            ) : filteredActiveUsers.length === 0 ? (
              <div className="vault-panel rounded-2xl p-8 text-center space-y-2">
                <Users className="w-8 h-8 text-slate-600 mx-auto" />
                <div className="text-sm font-semibold text-slate-200">
                  {searchQuery.trim()
                    ? 'Nessun utente attivo corrisponde alla ricerca'
                    : 'Nessun altro utente attivo in questo momento'}
                </div>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Non appena un utente apre Arcane Vault, apparirà qui istantaneamente con la sezione e l&apos;azione corrente.
                  {hideSelf && ' (Hai attivato "Nascondi me stesso".)'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredActiveUsers.map((u) => {
                  const isSelected = selectedUid === u.uid;
                  const safeAvatarUrl = sanitizeDomainHttpsUrl(u.photoUrl, ['googleusercontent.com']);
                  return (
                    <article
                      key={u.uid}
                      className={`vault-panel rounded-2xl p-4 space-y-3 transition border ${
                        isSelected
                          ? 'border-indigo-400/60 ring-1 ring-indigo-400/40'
                          : u.effectiveStatus === 'online'
                            ? 'border-emerald-500/25 hover:border-emerald-400/40'
                            : 'border-amber-500/25 hover:border-amber-400/40'
                      }`}
                    >
                      {/* Top row: identity + status */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {safeAvatarUrl && !brokenAvatarUids.has(u.uid) ? (
                            <img
                              src={safeAvatarUrl}
                              alt={u.displayName}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenAvatarUids((prev) => {
                                  const next = new Set(prev);
                                  next.add(u.uid);
                                  return next;
                                })
                              }
                              className="w-9 h-9 rounded-xl object-cover border border-slate-700 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-xs font-bold text-indigo-200 shrink-0">
                              {(u.displayName || 'U').slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white truncate">
                              {u.displayName}
                              {user && u.uid === user.uid && (
                                <span className="ml-1.5 text-[10px] font-semibold text-indigo-300">
                                  (Tu)
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">{u.email}</div>
                          </div>
                        </div>
                        <StatusBadge status={u.effectiveStatus} />
                      </div>

                      {/* Live Activity Box */}
                      <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 p-2.5 space-y-1">
                        <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                          Sta guardando ora
                        </div>
                        <div className="text-xs font-bold text-indigo-200 truncate" title={u.currentSection}>
                          {u.currentSection}
                        </div>
                        {u.currentDetail && (
                          <div className="text-[11px] text-slate-300 truncate" title={u.currentDetail}>
                            {u.currentDetail}
                          </div>
                        )}
                        <div className="text-[10px] font-mono text-slate-500 truncate">
                          {u.currentPath}
                        </div>
                      </div>

                      {/* Last Action */}
                      {u.lastAction && (
                        <div className="text-[11px] text-slate-300 flex items-start gap-1.5">
                          <Activity className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <span className="text-slate-200">{u.lastAction}</span>
                            {Boolean(u.lastActionAt) && (
                              <span className="text-slate-500 ml-1.5">
                                (<LiveRelativeTime ts={u.lastActionAt!} />)
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Footer stats & device */}
                      <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                        <div className="flex items-center gap-2.5">
                          <span title="Carte totali in collezione">
                            📚 <strong className="text-slate-200">{u.cardsCount}</strong>
                          </span>
                          <span title="Mazzi">
                            🃏 <strong className="text-slate-200">{u.decksCount}</strong>
                          </span>
                          <span title="Wishlist">
                            ⭐ <strong className="text-slate-200">{u.wishlistCount}</strong>
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-flex items-center gap-1"
                            title={`Dispositivo ${u.deviceType} (${u.viewport})`}
                          >
                            <DeviceIcon type={u.deviceType} className="w-3 h-3" />
                            <span><LiveSessionDuration startedAt={u.sessionStartedAt} /></span>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedUid((prev) => (prev === u.uid ? 'ALL' : u.uid))
                            }
                            className={`px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                              isSelected
                                ? 'bg-indigo-600 text-white'
                                : 'bg-indigo-500/15 hover:bg-indigo-500/30 text-indigo-200'
                            }`}
                          >
                            {isSelected ? 'Filtrato' : 'Filtra log'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Recently offline compact strip */}
            {filteredOfflineUsers.length > 0 && (
              <div className="vault-panel rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    Ultimi utenti offline
                  </h3>
                  <button
                    type="button"
                    onClick={() => setTab('users')}
                    className="text-[11px] text-indigo-300 hover:underline font-semibold cursor-pointer"
                  >
                    Vedi tutti ({enrichedUsers.length}) →
                  </button>
                </div>
                <div className="divide-y divide-slate-800/70">
                  {filteredOfflineUsers
                    .slice(0, 5)
                    .map((u) => (
                      <div
                        key={u.uid}
                        className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-1.5 min-w-0">
                            <span className="font-semibold text-slate-200 truncate">{u.displayName}</span>
                            <span className="text-slate-500 text-[11px] truncate">{u.email}</span>
                          </div>
                          {u.lastAction && (
                            <div className="text-[11px] text-slate-400 truncate">
                              Ultima azione: {u.lastAction}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] text-slate-400">
                            <LiveRelativeTime ts={u.lastSeenAt} />
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedUid((prev) => (prev === u.uid ? 'ALL' : u.uid))
                            }
                            className="px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 font-semibold cursor-pointer"
                          >
                            Log
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </section>

          {/* Right: Live Activity Feed */}
          <section className="xl:col-span-5 vault-panel rounded-2xl overflow-hidden flex flex-col max-h-[760px] mobile-tablet:max-h-none" aria-label="Stream attività in tempo reale">
            <div className="p-3.5 border-b border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-sky-400" />
                  Stream Attività Live
                </h2>
                <span className="text-[11px] text-slate-400">
                  {filteredLogs.length} eventi
                </span>
              </div>

              {/* Category Filter Chips */}
              <div className="flex items-center gap-1 overflow-x-auto pb-1 av-scroll-tabs">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('ALL')}
                  className={`px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg text-[10px] font-semibold whitespace-nowrap cursor-pointer border transition ${
                    categoryFilter === 'ALL'
                      ? 'bg-indigo-600 text-white border-indigo-500'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  Tutte
                </button>
                {ALL_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter((prev) => (prev === cat ? 'ALL' : cat))}
                    className={`px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg text-[10px] font-semibold whitespace-nowrap cursor-pointer border transition ${
                      categoryFilter === cat
                        ? 'bg-indigo-600 text-white border-indigo-500'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                    }`}
                  >
                    {CATEGORY_META[cat].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-y-auto mobile-tablet:overflow-visible divide-y divide-slate-800/70 flex-1">
              {filteredLogs.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  Nessuna attività corrisponde ai filtri selezionati.
                </div>
              ) : (
                filteredLogs.slice(0, 120).map((log) => {
                  const catInfo = CATEGORY_META[log.category] || CATEGORY_META.navigation;
                  const CatIcon = catInfo.icon;
                  return (
                    <div key={log.id} className="p-3 hover:bg-white/[0.03] transition space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 ${catInfo.badgeClass}`}
                          >
                            <CatIcon className="w-2.5 h-2.5" />
                            {catInfo.label}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedUid((prev) => (prev === log.uid ? 'ALL' : log.uid))
                            }
                            className="text-xs font-bold text-white hover:text-indigo-300 truncate cursor-pointer"
                            title={`Filtra per ${log.email}`}
                          >
                            {log.displayName}
                          </button>
                        </div>
                        <span
                          className="text-[10px] text-slate-500 shrink-0 tabular-nums"
                          title={formatDateTimeShort(log.timestamp)}
                        >
                          {formatClockTime(log.timestamp)} · <LiveRelativeTime ts={log.timestamp} />
                        </span>
                      </div>

                      <div className="text-xs text-slate-200">{log.summary}</div>

                      {(log.detail || log.path) && (
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-slate-500">
                          <span className="truncate">{log.detail || ''}</span>
                          <span className="font-mono shrink-0">{log.path}</span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: ALL USERS DIRECTORY TABLE */}
      {tab === 'users' && (
        <section className="vault-panel rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-400" />
              Elenco Completo Utenti ({filteredUsers.length})
            </h2>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: 'Tutti' },
                  { id: 'online', label: 'Online' },
                  { id: 'idle', label: 'Inattivi' },
                  { id: 'offline', label: 'Offline' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-2.5 py-1 mobile-tablet:py-1.5 mobile-tablet:px-3 rounded-lg text-[11px] font-semibold cursor-pointer transition ${
                    statusFilter === f.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Render EITHER Phone Stacked Cards (< 768px) OR Desktop Table to avoid duplicate DOM trees */}
          {isPhone ? (
          <div className="divide-y divide-slate-800/70">
            {filteredUsers.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                Nessun utente trovato con i filtri attuali.
              </div>
            ) : (
              filteredUsers.map((u) => (
                <div key={u.uid} className="p-3.5 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate">{u.displayName}</div>
                      <div className="text-[11px] text-slate-400 truncate">{u.email}</div>
                    </div>
                    <StatusBadge status={u.effectiveStatus} />
                  </div>
                  <div className="text-[11px] text-indigo-200 font-semibold truncate">
                    {u.currentSection}
                    {(u.currentDetail || u.currentPath) && (
                      <span className="text-slate-400 font-normal"> · {u.currentDetail || u.currentPath}</span>
                    )}
                  </div>
                  {u.lastAction && (
                    <div className="text-[11px] text-slate-300 truncate">
                      {u.lastAction}
                      {Boolean(u.lastActionAt) && (
                        <span className="text-slate-500"> · <LiveRelativeTime ts={u.lastActionAt!} /></span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
                    <span className="tabular-nums">
                      {u.cardsCount} carte · {u.decksCount} mazzi · {u.wishlistCount} wish
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-[10px]">
                        <DeviceIcon type={u.deviceType} className="w-3 h-3" />
                        <LiveRelativeTime ts={u.lastSeenAt} />
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedUid(u.uid);
                          setTab('feed');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-indigo-500/20 text-indigo-200 font-semibold cursor-pointer"
                      >
                        Cronologia
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
          ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Elenco completo utenti"
            className="overflow-x-auto av-table-scroll"
          >
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] text-slate-400 uppercase tracking-wider">
                  <th scope="col" className="py-2.5 px-4 font-semibold whitespace-nowrap av-sticky-col">Utente</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Stato</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Posizione Attuale / Ultima</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Ultima Azione</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">Vault</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Dispositivo</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Ultimo Segnale</th>
                  <th scope="col" className="py-2.5 px-4 font-semibold text-right whitespace-nowrap">Azioni</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-400">
                      Nessun utente trovato con i filtri attuali.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => (
                    <tr key={u.uid} className="hover:bg-white/[0.03] transition">
                      <td className="py-3 px-4 av-sticky-col">
                        <div className="font-bold text-white">{u.displayName}</div>
                        <div className="text-[11px] text-slate-400">{u.email}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <StatusBadge status={u.effectiveStatus} />
                      </td>
                      <td className="py-3 px-3 max-w-[220px]">
                        <div className="font-semibold text-indigo-200 truncate">{u.currentSection}</div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {u.currentDetail || u.currentPath}
                        </div>
                      </td>
                      <td className="py-3 px-3 max-w-[240px]">
                        <div className="text-slate-200 truncate">{u.lastAction || '—'}</div>
                        {Boolean(u.lastActionAt) && (
                          <div className="text-[10px] text-slate-500">
                            <LiveRelativeTime ts={u.lastActionAt!} />
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap text-[11px] text-slate-300 tabular-nums">
                        {u.cardsCount} carte · {u.decksCount} mazzi · {u.wishlistCount} wish
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <DeviceIcon type={u.deviceType} className="w-3.5 h-3.5" />
                          {u.viewport || u.deviceType}
                        </span>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-[11px] text-slate-400">
                        <div><LiveRelativeTime ts={u.lastSeenAt} /></div>
                        <div className="text-[10px] text-slate-500">
                          {formatDateTimeShort(u.lastSeenAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedUid(u.uid);
                            setTab('feed');
                          }}
                          className="px-2.5 py-1 mobile-tablet:py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/30 text-indigo-200 text-[11px] font-semibold cursor-pointer"
                        >
                          Cronologia
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          )}
        </section>
      )}

      {/* TAB 3: FULL ACTIVITY LOG TABLE */}
      {tab === 'feed' && (
        <section className="vault-panel rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-sky-400" />
                Storico Eventi ({filteredLogs.length})
              </h2>

              <select
                value={selectedUid}
                onChange={(e) => setSelectedUid(e.target.value)}
                aria-label="Filtra per utente"
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-full min-w-0 phone:w-full"
              >
                <option value="ALL">Tutti gli utenti</option>
                {selectedUserInfo && !enrichedUsers.some((u) => u.uid === selectedUserInfo.uid) && (
                  <option value={selectedUserInfo.uid}>
                    {selectedUserInfo.displayName}
                    {selectedUserInfo.email ? ` (${selectedUserInfo.email})` : ''}
                  </option>
                )}
                {enrichedUsers.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.displayName} ({u.email})
                  </option>
                ))}
              </select>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | ActivityCategory)}
                aria-label="Filtra per categoria"
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-full phone:w-full"
              >
                <option value="ALL">Tutte le categorie</option>
                {ALL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_META[cat].label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setClearModalMode('all')}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Svuota log caricati
            </button>
          </div>

          {/* Render EITHER Phone Stacked Activity Cards (< 768px) OR Desktop Table to avoid duplicate DOM trees */}
          {isPhone ? (
          <div className="divide-y divide-slate-800/70">
            {filteredLogs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">Nessun evento trovato.</div>
            ) : (
              filteredLogs.map((log) => {
                const catInfo = CATEGORY_META[log.category] || CATEGORY_META.navigation;
                const CatIcon = catInfo.icon;
                return (
                  <div key={log.id} className="p-3.5 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${catInfo.badgeClass}`}
                      >
                        <CatIcon className="w-3 h-3" />
                        {catInfo.label}
                      </span>
                      <span className="text-[10px] text-slate-400 tabular-nums">
                        {formatClockTime(log.timestamp)} · {formatDateTimeShort(log.timestamp)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedUid((prev) => (prev === log.uid ? 'ALL' : log.uid))}
                      className="text-left font-bold text-white hover:text-indigo-300 cursor-pointer block truncate max-w-full"
                    >
                      {log.displayName} <span className="text-[10px] font-normal text-slate-400">{log.email}</span>
                    </button>
                    <div className="text-slate-100 font-medium">{log.summary}</div>
                    {(log.detail || log.path) && (
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500">
                        <span className="truncate">{log.detail || ''}</span>
                        <span className="font-mono">{log.path}</span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Storico eventi attività"
            className="overflow-x-auto av-table-scroll"
          >
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] text-slate-400 uppercase tracking-wider">
                  <th scope="col" className="py-2.5 px-4 font-semibold whitespace-nowrap av-sticky-col">Orario</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Utente</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Categoria</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Azione</th>
                  <th scope="col" className="py-2.5 px-3 font-semibold whitespace-nowrap">Dettaglio</th>
                  <th scope="col" className="py-2.5 px-4 font-semibold whitespace-nowrap">Percorso</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      Nessun evento trovato.
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((log) => {
                    const catInfo = CATEGORY_META[log.category] || CATEGORY_META.navigation;
                    const CatIcon = catInfo.icon;
                    return (
                      <tr key={log.id} className="hover:bg-white/[0.03] transition">
                        <td className="py-2.5 px-4 whitespace-nowrap tabular-nums text-slate-400 av-sticky-col">
                          <div className="text-slate-200 font-medium">
                            {formatClockTime(log.timestamp)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {formatDateTimeShort(log.timestamp)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedUid((prev) => (prev === log.uid ? 'ALL' : log.uid))
                            }
                            className="text-left hover:underline cursor-pointer"
                          >
                            <div className="font-bold text-white">{log.displayName}</div>
                            <div className="text-[10px] text-slate-400">{log.email}</div>
                          </button>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${catInfo.badgeClass}`}
                          >
                            <CatIcon className="w-3 h-3" />
                            {catInfo.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-100 font-medium">{log.summary}</td>
                        <td className="py-2.5 px-3 text-slate-400 max-w-[240px] truncate">
                          {log.detail || '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {log.path}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          )}
        </section>
      )}

      <ConfirmModal
        open={clearModalMode !== null}
        title={
          clearModalMode === 'old'
            ? 'Pulire i log più vecchi di 7 giorni?'
            : 'Svuotare tutti i log attività caricati?'
        }
        message={
          clearModalMode === 'old'
            ? 'Verranno eliminati da Firestore solo gli eventi registrati più di 7 giorni fa. La presenza degli utenti non verrà toccata.'
            : `Verranno eliminati definitivamente ${liveLogs.length} eventi attività da Firestore. La lista utenti e i loro Vault non verranno toccati.`
        }
        confirmLabel={clearing ? 'Eliminazione...' : 'Conferma eliminazione'}
        danger
        onCancel={() => {
          if (!clearing) setClearModalMode(null);
        }}
        onConfirm={handleClearLogs}
      />
    </div>
  );
};
