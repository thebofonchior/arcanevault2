import React, { useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Sparkles,
  Mail,
  Lock,
  User,
  LogIn,
  UserPlus,
  Play,
  KeyRound,
  RefreshCw,
  Eye,
  EyeOff,
  ArrowLeft,
} from 'lucide-react';
import {
  loginWithEmail,
  loginWithGoogle,
  registerWithEmail,
  resetPassword,
  translateFirebaseAuthError,
  wasLastRegistrationVerificationEmailSent,
} from '../lib/firebase';
import { MTG_LORE_QUOTES } from '../lib/mtgLoreQuotes';
import { parseInviteCodeFromSearch, readPendingFriendInvite } from '../lib/tradeMatch';
import { useVaultStore } from '../store/useVaultStore';
import { LegalFooter } from './LegalFooter';

function buildShuffledIndices(length: number, avoidFirst?: number): number[] {
  const arr = Array.from({ length }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  if (avoidFirst !== undefined && arr.length > 1 && arr[0] === avoidFirst) {
    [arr[0], arr[arr.length - 1]] = [arr[arr.length - 1], arr[0]];
  }
  return arr;
}

export const AuthGate: React.FC = () => {
  const enterDemoMode = useVaultStore((s) => s.enterDemoMode);
  const addToast = useVaultStore((s) => s.addToast);
  const authRedirectError = useVaultStore((s) => s.authRedirectError);
  const setAuthRedirectError = useVaultStore((s) => s.setAuthRedirectError);

  const [deckOrder, setDeckOrder] = useState<number[]>(() => buildShuffledIndices(MTG_LORE_QUOTES.length));
  const posRef = useRef<number>(0);
  const [quoteIdx, setQuoteIdx] = useState<number>(() => deckOrder[0]);
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const location = useLocation();
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const confirmPasswordId = useId();
  const pendingInviteCode =
    parseInviteCodeFromSearch(location.search) || readPendingFriendInvite();

  const currentQuote = MTG_LORE_QUOTES[quoteIdx];
  const nextQuote = () => {
    const nextPos = posRef.current + 1;
    if (nextPos >= deckOrder.length) {
      const reshuffled = buildShuffledIndices(MTG_LORE_QUOTES.length, deckOrder[posRef.current]);
      setDeckOrder(reshuffled);
      posRef.current = 0;
      setQuoteIdx(reshuffled[0]);
    } else {
      posRef.current = nextPos;
      setQuoteIdx(deckOrder[nextPos]);
    }
  };

  const switchMode = (nextMode: 'login' | 'register' | 'reset') => {
    setMode(nextMode);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setError(null);
    setAuthRedirectError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setAuthRedirectError(null);

    if (mode === 'register') {
      if (!displayName.trim()) {
        setError('Inserisci un nome profilo valido.');
        return;
      }
      if (password.length < 8) {
        setError('La password deve avere almeno 8 caratteri.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Le password non coincidono.');
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'login') {
        await loginWithEmail(email, password);
        addToast('Accesso effettuato! Sincronizzazione vault...', 'success');
      } else if (mode === 'register') {
        const createdUser = await registerWithEmail(email, password, displayName);
        const trimmedName = displayName.trim();
        useVaultStore.getState().setAuthUser(createdUser);
        if (trimmedName) {
          useVaultStore.setState((st) => ({
            meta: !st.meta.nicknameConfirmed
              ? { ...st.meta, displayName: trimmedName, nicknameConfirmed: true }
              : st.meta,
          }));
          void import('../lib/firestoreVault')
            .then(({ saveProfileMetaPatch }) =>
              saveProfileMetaPatch(createdUser.uid, { displayName: trimmedName, nicknameConfirmed: true })
            )
            .catch(() => {});
        }
        if (wasLastRegistrationVerificationEmailSent()) {
          addToast('Account creato! Ti abbiamo inviato un’email di verifica.', 'success');
        } else {
          addToast(
            'Account creato, ma non è stato possibile inviare l’email di verifica. Puoi reinviarla da Account & Privacy.',
            'warning'
          );
        }
      } else {
        await resetPassword(email);
        addToast('Email di recupero password inviata!', 'success');
        switchMode('login');
      }
    } catch (err) {
      setError(translateFirebaseAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setAuthRedirectError(null);
    setLoading(true);
    try {
      const signedInUser = await loginWithGoogle();
      if (signedInUser) {
        addToast('Accesso con Google completato!', 'success');
      }
    } catch (err) {
      setError(translateFirebaseAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all flex items-center justify-center p-4 bg-[radial-gradient(ellipse_at_top,_rgba(99,102,241,0.18),_transparent_55%),#0a0b10]">
      <div className="w-full max-w-md vault-panel rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="text-center space-y-2">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center shadow-lg shadow-indigo-500/15">
            <Sparkles className="w-7 h-7 text-indigo-300" />
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-wide text-white">
            Arcane Vault <span className="text-indigo-400">2.0</span>
          </h1>
          <button
            type="button"
            onClick={nextQuote}
            title="Clicca per cambiare citazione"
            className="group w-full px-3 py-2 rounded-xl bg-slate-900/50 hover:bg-slate-900/80 border border-slate-800/80 hover:border-indigo-500/30 transition cursor-pointer text-center space-y-1"
          >
            <p className="text-xs sm:text-[13px] italic text-slate-300 leading-relaxed">
              «{currentQuote.text}»
            </p>
            <div className="flex items-center justify-center gap-1.5 text-[11px] text-indigo-300/80 font-medium">
              <span>— {currentQuote.author}</span>
              <RefreshCw className="w-3 h-3 opacity-40 group-hover:opacity-100 group-hover:rotate-180 transition-all duration-300" />
            </div>
          </button>
        </div>

        {pendingInviteCode && (
          <div className="p-3 rounded-xl bg-indigo-500/15 border border-indigo-400/40 text-xs text-indigo-100 leading-relaxed flex items-start gap-2">
            <UserPlus className="w-4 h-4 text-indigo-300 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Hai aperto un <strong>link invito Amico</strong> (<span className="font-mono text-indigo-200">{pendingInviteCode}</span>). Accedi o registrati per inviare la richiesta di amicizia.
            </span>
          </div>
        )}

        {/* Mode tabs */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-900/90 border border-slate-800">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`py-2 rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              mode === 'login'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" /> Accedi
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            className={`py-2 rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              mode === 'register'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" /> Registrati
          </button>
        </div>

        {mode === 'reset' && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-200">
            <span>Recupero password via email</span>
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="inline-flex items-center gap-1 text-indigo-300 hover:text-white font-semibold cursor-pointer"
            >
              <ArrowLeft className="w-3 h-3" /> Accedi
            </button>
          </div>
        )}

        {(error || authRedirectError) && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 leading-relaxed"
          >
            {error || authRedirectError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'register' && (
            <div>
              <label htmlFor={nameId} className="block text-xs text-slate-400 mb-1">
                Nome Profilo
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id={nameId}
                  type="text"
                  required
                  maxLength={30}
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Es. Planeswalker"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor={emailId} className="block text-xs text-slate-400 mb-1">
              Email
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id={emailId}
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nome@esempio.it"
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {mode !== 'reset' && (
            <div>
              <label htmlFor={passwordId} className="block text-xs text-slate-400 mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id={passwordId}
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={mode === 'register' ? 8 : 6}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Almeno 8 caratteri' : 'La tua password'}
                  className="w-full pl-9 pr-10 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Nascondi password' : 'Mostra password'}
                  title={showPassword ? 'Nascondi password' : 'Mostra password'}
                  className="absolute right-2.5 mobile-tablet:right-1 top-1/2 -translate-y-1/2 p-1 mobile-tablet:min-h-[40px] mobile-tablet:min-w-[40px] mobile-tablet:inline-flex mobile-tablet:items-center mobile-tablet:justify-center rounded-lg text-slate-400 hover:text-slate-200 transition cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {mode === 'register' && (
            <div>
              <label htmlFor={confirmPasswordId} className="block text-xs text-slate-400 mb-1">
                Conferma Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id={confirmPasswordId}
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Ripeti la password"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-sm font-semibold transition shadow-lg shadow-indigo-600/25 cursor-pointer"
          >
            {loading
              ? 'Attendere...'
              : mode === 'login'
              ? 'Accedi al tuo Vault'
              : mode === 'register'
              ? 'Crea Account Personale'
              : 'Invia Link di Reset'}
          </button>

          {mode === 'login' && (
            <button
              type="button"
              onClick={() => switchMode('reset')}
              className="w-full text-center text-xs text-slate-400 hover:text-indigo-300 flex items-center justify-center gap-1 pt-1 mobile-tablet:min-h-[44px] mobile-tablet:py-2 cursor-pointer"
            >
              <KeyRound className="w-3 h-3" /> Password dimenticata?
            </button>
          )}
        </form>

        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-800" />
          </div>
          <div className="relative flex justify-center text-[11px] uppercase">
            <span className="bg-[#121521] px-2 text-slate-500">oppure</span>
          </div>
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            disabled={loading}
            onClick={handleGoogle}
            className="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-slate-700 text-sm font-medium text-slate-100 transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            </svg>
            Continua con Google
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={enterDemoMode}
            className="w-full py-2.5 px-4 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-50 border border-emerald-500/30 text-sm font-medium text-emerald-300 transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <Play className="w-4 h-4 shrink-0" /> Prova subito in Modalità Demo (senza login)
          </button>
        </div>

        <p className="text-[11px] text-center text-slate-400 leading-relaxed">
          Accedendo o registrandoti dichiari di aver preso visione dei{' '}
          <Link to="/terms" className="text-indigo-300 hover:underline">
            Termini di Servizio
          </Link>{' '}
          e della{' '}
          <Link to="/privacy" className="text-indigo-300 hover:underline">
            Privacy Policy
          </Link>
          .
        </p>

        <LegalFooter compact />
      </div>
    </div>
  );
};
