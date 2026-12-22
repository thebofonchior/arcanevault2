import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Check, Flame, X } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { useArenaStore } from '../store/useArenaStore';
import { registerSessionCleanupHook } from '../lib/sessionCleanup';

/**
 * Global headless tracker mounted in Layout:
 * 1) Keeps real-time Firestore listener on incoming/outgoing `arena_invites` for verified users.
 * 2) Renders a non-blocking live challenge toast banner when a friend invites you to an Arena table
 *    (suppressed while already seated inside that room).
 */
export const ArenaInviteTracker: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const isDemo = useVaultStore((s) => s.isDemo);
  const addToast = useVaultStore((s) => s.addToast);

  const startInvitesListening = useArenaStore((s) => s.startInvitesListening);
  const stopInvitesListening = useArenaStore((s) => s.stopInvitesListening);
  const incomingInvites = useArenaStore((s) => s.incomingInvites);
  const dismissedBannerIds = useArenaStore((s) => s.dismissedBannerIds);
  const dismissInviteBanner = useArenaStore((s) => s.dismissInviteBanner);
  const acceptInvite = useArenaStore((s) => s.acceptInvite);
  const declineInvite = useArenaStore((s) => s.declineInvite);
  const activeRoomCode = useArenaStore((s) => s.roomCode);
  const resetArenaStore = useArenaStore((s) => s.reset);

  const [busyId, setBusyId] = useState<string | null>(null);

  const isEligible = !isDemo && Boolean(user) && emailVerified;
  const userUid = user?.uid ?? null;

  useEffect(() => {
    const unregister = registerSessionCleanupHook(() => {
      resetArenaStore();
    });
    return unregister;
  }, [resetArenaStore]);

  useEffect(() => {
    if (!isEligible || !userUid) {
      stopInvitesListening();
      return;
    }
    startInvitesListening(userUid);
    return () => {
      stopInvitesListening();
    };
  }, [isEligible, userUid, startInvitesListening, stopInvitesListening]);

  if (!isEligible) return null;

  const visibleInvite = incomingInvites.find(
    (inv) =>
      !dismissedBannerIds.includes(inv.id) &&
      inv.roomCode !== activeRoomCode &&
      !location.pathname.includes(inv.roomCode)
  );

  if (!visibleInvite) return null;

  const handleAccept = async () => {
    if (busyId) return;
    setBusyId(visibleInvite.id);
    try {
      await acceptInvite(visibleInvite.id);
      navigate(`/arena/${encodeURIComponent(visibleInvite.roomCode)}`);
    } catch {
      addToast('Impossibile accettare la sfida. Riprova dalla sezione Arena.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async () => {
    if (busyId) return;
    setBusyId(visibleInvite.id);
    try {
      await declineInvite(visibleInvite.id);
      addToast(`Sfida di ${visibleInvite.hostName} rifiutata.`, 'info');
    } catch {
      dismissInviteBanner(visibleInvite.id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-[4.4rem] right-4 max-lg:left-3 max-lg:right-3 max-lg:top-[3.85rem] z-[75] max-w-sm rounded-2xl bg-[#111426]/95 border border-amber-400/50 shadow-2xl shadow-amber-950/40 backdrop-blur-md p-3.5 text-xs text-slate-100 no-print animate-in fade-in slide-in-from-top-2"
    >
      <div className="flex items-start gap-2.5">
        <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/45 flex items-center justify-center shrink-0">
          <Flame className="w-4 h-4 text-amber-300" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display font-bold text-amber-200 text-xs">
              Sfida Magic Online!
            </span>
            <button
              type="button"
              onClick={() => dismissInviteBanner(visibleInvite.id)}
              aria-label="Nascondi avviso sfida"
              className="text-slate-400 hover:text-white p-0.5 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-slate-200 leading-snug">
            <strong className="text-white">{visibleInvite.hostName}</strong> ti sfida a{' '}
            <strong className="text-indigo-200">{visibleInvite.format}</strong>
            {visibleInvite.maxPlayers > 2 ? ` (Pod ${visibleInvite.maxPlayers}P)` : ' (1v1)'}
            {visibleInvite.hostDeckName ? ` con "${visibleInvite.hostDeckName}"` : ''}.
          </p>
          <div className="flex items-center gap-2 pt-1.5">
            <button
              type="button"
              disabled={busyId === visibleInvite.id}
              onClick={handleAccept}
              className="flex-1 py-1.5 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-1 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" /> Accetta &amp; Entra
            </button>
            <button
              type="button"
              disabled={busyId === visibleInvite.id}
              onClick={handleDecline}
              className="py-1.5 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-300 font-semibold cursor-pointer"
            >
              Rifiuta
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
