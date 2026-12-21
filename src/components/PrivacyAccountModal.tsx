import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Download,
  Mail,
  RefreshCw,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import {
  FIREBASE_CONFIG,
  getCurrentUserAuthProviders,
  reloadCurrentAuthUser,
  sendCurrentUserVerificationEmail,
  translateFirebaseAuthError,
} from '../lib/firebase';
import { translateFirestoreSyncError } from '../lib/firestoreVault';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import { useVaultStore } from '../store/useVaultStore';

interface PrivacyAccountModalProps {
  open: boolean;
  onClose: () => void;
}

export const PrivacyAccountModal: React.FC<PrivacyAccountModalProps> = ({ open, onClose }) => {
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  useVaultStore((s) => s.authRefreshNonce);
  const isDemo = useVaultStore((s) => s.isDemo);
  const telemetryConsent = useVaultStore((s) => Boolean(s.meta.telemetryConsent));
  const collectionCount = useVaultStore((s) => s.collection.length);
  const decksCount = useVaultStore((s) => s.decks.length);
  const syncStatus = useVaultStore((s) => s.syncStatus);
  const syncFromCache = useVaultStore((s) => s.syncFromCache);
  const syncHasPendingWrites = useVaultStore((s) => s.syncHasPendingWrites);
  const lastServerSyncAt = useVaultStore((s) => s.lastServerSyncAt);
  const manualSyncRunning = useVaultStore((s) => s.manualSyncRunning);
  const forceCloudSync = useVaultStore((s) => s.forceCloudSync);
  const setAuthUser = useVaultStore((s) => s.setAuthUser);
  const setTelemetryConsent = useVaultStore((s) => s.setTelemetryConsent);
  const deleteUserAccount = useVaultStore((s) => s.deleteUserAccount);
  const addToast = useVaultStore((s) => s.addToast);

  const [verifying, setVerifying] = useState(false);
  const [reloadingAuth, setReloadingAuth] = useState(false);
  const [copiedUid, setCopiedUid] = useState(false);
  const [togglingConsent, setTogglingConsent] = useState(false);
  const [showDeleteZone, setShowDeleteZone] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  useModalFocusTrap(open, panelRef, {
    onEscape: () => {
      if (!deleting) onClose();
    },
  });

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setShowDeleteZone(false);
      setDeleteConfirmText('');
      setDeletePassword('');
      setErrorMsg(null);
    }
  }, [open]);

  if (!open) return null;

  const telemetryEnabled = telemetryConsent;
  const authProviders = getCurrentUserAuthProviders();
  const hasPasswordProvider = authProviders.includes('password');
  const authProviderLabel = authProviders.length
    ? authProviders
        .map((p) => (p === 'google.com' ? 'Google' : p === 'password' ? 'Email & Password' : p))
        .join(' + ')
    : 'Firebase Auth';

  const handleCopyUid = async () => {
    if (!user?.uid) return;
    try {
      await navigator.clipboard.writeText(user.uid);
      setCopiedUid(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedUid(false);
        copiedTimerRef.current = null;
      }, 1800);
    } catch {
      addToast(`ID Account: ${user.uid}`, 'info');
    }
  };

  const handleSendVerification = async () => {
    if (verifying) return;
    setVerifying(true);
    setErrorMsg(null);
    try {
      await sendCurrentUserVerificationEmail();
      addToast('Email di verifica inviata! Controlla la tua casella (anche Spam).', 'success');
    } catch (err) {
      setErrorMsg(translateFirebaseAuthError(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleRefreshVerification = async () => {
    if (reloadingAuth) return;
    setReloadingAuth(true);
    setErrorMsg(null);
    try {
      const refreshed = await reloadCurrentAuthUser();
      if (refreshed) {
        setAuthUser(refreshed);
        if (refreshed.emailVerified) {
          addToast('Email verificata con successo!', 'success');
        } else {
          addToast('Email non ancora verificata. Apri il link ricevuto via mail.', 'info');
        }
      }
    } catch (err) {
      setErrorMsg(translateFirebaseAuthError(err));
    } finally {
      setReloadingAuth(false);
    }
  };

  const handleToggleTelemetry = async () => {
    if (togglingConsent || isDemo) return;
    setTogglingConsent(true);
    setErrorMsg(null);
    try {
      await setTelemetryConsent(!telemetryEnabled);
    } catch {
      setErrorMsg('Impossibile aggiornare la preferenza di diagnostica. Riprova.');
    } finally {
      setTogglingConsent(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deleting || deleteConfirmText.trim().toUpperCase() !== 'ELIMINA') return;
    if (hasPasswordProvider && deletePassword.length === 0) {
      setErrorMsg('Inserisci la tua password attuale per confermare l’eliminazione.');
      return;
    }
    setDeleting(true);
    setErrorMsg(null);
    try {
      await deleteUserAccount(hasPasswordProvider ? deletePassword : undefined);
      addToast('Account e tutti i dati cloud eliminati definitivamente.', 'info');
      onClose();
    } catch (err) {
      const rawMsg = (err as Error)?.message || '';
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login') {
        setErrorMsg(
          rawMsg || 'Per sicurezza, conferma le credenziali o accedi nuovamente prima di eliminare l’account.'
        );
      } else if (code.startsWith('auth/')) {
        setErrorMsg(translateFirebaseAuthError(err));
      } else if (rawMsg && /impossibile|parzial|eliminaz|riprova|dati/i.test(rawMsg)) {
        // Preserve detailed Art. 17 partial-wipe recovery instructions emitted by deleteUserAccount
        setErrorMsg(rawMsg);
      } else {
        setErrorMsg(translateFirestoreSyncError(err));
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) onClose();
      }}
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="vault-panel w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-2xl p-5 sm:p-6 space-y-5 shadow-2xl border-indigo-500/35 av-modal-panel"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h2 id={titleId} className="font-display text-lg font-bold text-white">
                Account &amp; Privacy
              </h2>
              <p className="text-[11px] text-slate-400">
                Controllo verifica email, consenso diagnostica GDPR e gestione dati
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            aria-label="Chiudi impostazioni account e privacy"
            className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Section 1: Email Verification Status */}
        <section className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <Mail className="w-4 h-4 text-indigo-400" /> Stato Account
            </div>
            {isDemo ? (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[10px] font-bold">
                Modalità Demo Locale
              </span>
            ) : emailVerified ? (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> Email Verificata
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-bold">
                Verifica Email Richiesta
              </span>
            )}
          </div>

          {isDemo ? (
            <p className="text-xs text-slate-400 leading-relaxed">
              Stai usando la Modalità Demo: i dati sono salvati solo nel browser locale e nessuna informazione viene inviata al cloud.
            </p>
          ) : (
            <>
              <div className="text-xs text-slate-300">
                Email: <strong className="text-white">{user?.email || '—'}</strong>
              </div>
              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800/90 space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-400 inline-flex items-center gap-1.5 font-semibold">
                    {syncStatus === 'error' || syncStatus === 'offline' ? (
                      <CloudOff className="w-3.5 h-3.5 text-amber-300" />
                    ) : (
                      <Cloud className="w-3.5 h-3.5 text-emerald-300" />
                    )}
                    Sincronizzazione Cloud
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      syncStatus === 'synced'
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : syncStatus === 'pending' || syncStatus === 'offline'
                        ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                        : syncStatus === 'syncing'
                        ? 'bg-indigo-500/15 border-indigo-500/35 text-indigo-200'
                        : 'bg-rose-500/15 border-rose-500/35 text-rose-200'
                    }`}
                  >
                    {syncStatus === 'synced'
                      ? 'Confermata dal server'
                      : syncStatus === 'pending'
                      ? 'Scritture locali in coda'
                      : syncStatus === 'offline'
                      ? 'Solo cache locale'
                      : syncStatus === 'syncing'
                      ? 'Sincronizzazione...'
                      : 'Errore sincronizzazione'}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-slate-400">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span>ID Account:</span>
                    <code className="text-slate-200 font-mono text-[10px] truncate" title={user?.uid || ''}>
                      {user?.uid ? `${user.uid.slice(0, 8)}…${user.uid.slice(-6)}` : '—'}
                    </code>
                    {user?.uid && (
                      <button
                        type="button"
                        onClick={handleCopyUid}
                        aria-label="Copia ID Account"
                        title="Copia ID Account completo"
                        className="p-0.5 text-slate-400 hover:text-white cursor-pointer shrink-0"
                      >
                        {copiedUid ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      </button>
                    )}
                  </div>
                  <div>
                    Accesso: <strong className="text-slate-200">{authProviderLabel}</strong>
                  </div>
                  <div>
                    Progetto Cloud:{' '}
                    <code className="text-slate-200 font-mono text-[10px]">
                      {FIREBASE_CONFIG.projectId || 'non configurato'}
                    </code>
                  </div>
                  <div>
                    Vault locale: <strong className="text-slate-200">{collectionCount} carte · {decksCount} mazzi</strong>
                  </div>
                </div>
                {lastServerSyncAt && (
                  <div className="text-[10px] text-slate-500">
                    Ultimo sync confermato dal server:{' '}
                    <span className="text-slate-300">
                      {new Date(lastServerSyncAt).toLocaleTimeString('it-IT')}
                    </span>
                    {syncHasPendingWrites ? ' · invio modifiche in corso' : syncFromCache ? ' · cache locale' : ''}
                  </div>
                )}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={manualSyncRunning}
                    onClick={() => void forceCloudSync({ resetConnection: true })}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/40 disabled:opacity-50 text-indigo-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${manualSyncRunning ? 'animate-spin' : ''}`} />
                    {manualSyncRunning ? 'Sincronizzazione...' : 'Forza sincronizzazione Cloud'}
                  </button>
                  <span className="text-[10px] text-slate-500">
                    Mobile e PC devono avere stesso ID Account e Progetto Cloud.
                  </span>
                </div>
              </div>
              {!emailVerified && (
                <div className="space-y-2 pt-1">
                  <p className="text-[11px] text-amber-200/90 leading-relaxed">
                    Verifica il tuo indirizzo email per sbloccare gli strumenti AI (Deck Coach e AI Deck Builder) e la condivisione pubblica dei mazzi.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={verifying}
                      onClick={handleSendVerification}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                    >
                      {verifying ? 'Invio...' : 'Invia email di verifica'}
                    </button>
                    <button
                      type="button"
                      disabled={reloadingAuth}
                      onClick={handleRefreshVerification}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reloadingAuth ? 'animate-spin' : ''}`} />
                      Aggiorna stato
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {/* Section 2: Opt-In Telemetry (GDPR Art. 7) */}
        {!isDemo && user && (
          <section className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-white">
                  Diagnostica e Presenza Live (Opzionale)
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Disattivata per impostazione predefinita. Se abilitata, registra nei documenti tecnici{' '}
                  <code className="text-slate-300">user_presence</code> e{' '}
                  <code className="text-slate-300">activity_logs</code> (per il monitoraggio amministrativo) il tuo indirizzo{' '}
                  <code className="text-slate-300">email</code>, l’eventuale avatar Google (
                  <code className="text-slate-300">photoUrl</code> se presente), i conteggi di collezione, mazzi e wishlist, lo stato di sessione e azioni generiche (mai query di ricerca né titoli dei tuoi mazzi privati; i log scadono dopo 14 giorni). Puoi revocarla in qualsiasi momento.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={telemetryEnabled}
                aria-label="Attiva o disattiva diagnostica e presenza live"
                disabled={togglingConsent}
                onClick={handleToggleTelemetry}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-50 ${
                  telemetryEnabled
                    ? 'bg-emerald-600 border-emerald-400/50'
                    : 'bg-slate-800 border-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    telemetryEnabled ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            <div className="text-[10px] text-slate-500">
              Stato attuale:{' '}
              <strong className={telemetryEnabled ? 'text-emerald-300' : 'text-slate-300'}>
                {telemetryEnabled ? 'Attiva (Opt-In)' : 'Disattiva (Nessun dato diagnostico inviato)'}
              </strong>
            </div>
          </section>
        )}

        {/* Section 3: Data Portability & Legal Docs */}
        <section className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <Download className="w-4 h-4 text-emerald-400" /> Esportazione &amp; Documenti
            </div>
            <p className="text-[11px] text-slate-400">
              Scarica in ogni momento tutti i tuoi dati (Art. 20 GDPR) o consulta l’informativa.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <Link
              to="/import-export"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
            >
              Esporta Dati
            </Link>
            <Link
              to="/privacy"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-indigo-300 font-semibold"
            >
              Privacy Policy
            </Link>
          </div>
        </section>

        {/* Section 4: GDPR Art. 17 Self-Service Account Deletion */}
        {!isDemo && user && (
          <section className="p-4 rounded-xl bg-rose-950/20 border border-rose-500/30 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-rose-200 flex items-center gap-1.5">
                  <Trash2 className="w-4 h-4 text-rose-400" /> Elimina Account e Tutti i Dati (Art. 17 GDPR)
                </div>
                <p className="text-[11px] text-rose-200/80 leading-relaxed">
                  Rimuove definitivamente collezione, wishlist, mazzi, link pubblici condivisi, lista amici, codice amico, snapshot condivisi, profilo, presenza, log diagnostici associati al tuo account e credenziali di accesso. Azione irreversibile.
                </p>
              </div>
              {!showDeleteZone && (
                <button
                  type="button"
                  onClick={() => setShowDeleteZone(true)}
                  className="px-3 py-1.5 rounded-lg bg-rose-600/25 hover:bg-rose-600/40 border border-rose-500/40 text-rose-200 text-xs font-semibold shrink-0 cursor-pointer"
                >
                  Procedi
                </button>
              )}
            </div>

            {showDeleteZone && (
              <form onSubmit={handleDeleteAccount} className="space-y-2.5 pt-2 border-t border-rose-500/20">
                {hasPasswordProvider ? (
                  <div className="space-y-1">
                    <label
                      htmlFor="delete-account-password"
                      className="block text-[11px] text-rose-200 font-medium"
                    >
                      Password attuale (verifica identità richiesta prima della cancellazione):
                    </label>
                    <input
                      id="delete-account-password"
                      type="password"
                      value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                      placeholder="Inserisci la tua password"
                      autoComplete="current-password"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-rose-500/40 text-xs text-white focus:outline-none focus:border-rose-400"
                    />
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-200/90">
                    Prima di eliminare i dati verrà richiesta una rapida conferma del tuo account Google.
                  </p>
                )}
                <label
                  htmlFor="delete-account-confirm"
                  className="block text-[11px] text-rose-200 font-medium"
                >
                  Digita <strong className="font-mono text-white">ELIMINA</strong> per confermare la cancellazione definitiva:
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="delete-account-confirm"
                    type="text"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="ELIMINA"
                    autoComplete="off"
                    className="flex-1 min-w-[160px] px-3 py-2 rounded-xl bg-slate-950 border border-rose-500/40 text-xs text-white focus:outline-none focus:border-rose-400"
                  />
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => {
                      setShowDeleteZone(false);
                      setDeleteConfirmText('');
                      setDeletePassword('');
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                  >
                    Annulla
                  </button>
                  <button
                    type="submit"
                    disabled={
                      deleting ||
                      deleteConfirmText.trim().toUpperCase() !== 'ELIMINA' ||
                      (hasPasswordProvider && deletePassword.length === 0)
                    }
                    className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                  >
                    {deleting ? 'Eliminazione...' : 'Elimina Definitivamente'}
                  </button>
                </div>
              </form>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
