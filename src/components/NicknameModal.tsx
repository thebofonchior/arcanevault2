import React, { useEffect, useId, useRef, useState } from 'react';
import { Sparkles, User, X, Check } from 'lucide-react';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

interface NicknameModalProps {
  open: boolean;
  initialName: string;
  isFirstLogin: boolean;
  onSave: (nickname: string) => Promise<void>;
  onClose?: () => void;
}

export const NicknameModal: React.FC<NicknameModalProps> = ({
  open,
  initialName,
  isFirstLogin,
  onSave,
  onClose,
}) => {
  const [value, setValue] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const inputId = useId();
  const errorId = useId();
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();
  useModalFocusTrap(open, panelRef, {
    onEscape: () => {
      if (!isFirstLogin && !saving) onClose?.();
    },
  });

  useEffect(() => {
    if (open) {
      setValue(initialName);
      setError(null);
    }
    // Intentionally reset draft only when modal opens (not when background snapshots update initialName)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const submitNickname = async (rawName: string) => {
    if (saving) return;
    const clean = rawName.trim();
    if (clean.length < 2) {
      setError('Inserisci un nickname di almeno 2 caratteri.');
      return;
    }
    if (clean.length > 30) {
      setError('Il nickname può avere al massimo 30 caratteri.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave(clean);
      onClose?.();
    } catch {
      setError('Errore durante il salvataggio del nickname. Riprova.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitNickname(value);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !isFirstLogin && !saving) onClose?.();
      }}
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div ref={panelRef} tabIndex={-1} className="vault-panel w-full max-w-md rounded-2xl p-6 space-y-5 shadow-2xl border-indigo-500/35 av-modal-panel">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h2 id={titleId} className="font-display text-lg font-bold text-white">
                {isFirstLogin ? 'Benvenuto su Arcane Vault 2.0!' : 'Modifica Nickname'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isFirstLogin
                  ? 'Scegli il nickname con cui vuoi apparire nel tuo Vault e nei mazzi condivisi.'
                  : 'Aggiorna il nome mostrato nel tuo profilo e nei mazzi condivisi.'}
              </p>
            </div>
          </div>

          {!isFirstLogin && onClose && (
            <button
              type="button"
              disabled={saving}
              aria-label="Chiudi"
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
            >
              <X className="w-4 h-4 mobile-tablet:w-5 mobile-tablet:h-5" />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor={inputId} className="block text-xs font-medium text-slate-300 mb-1.5">
              Il tuo Nickname
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                id={inputId}
                type="text"
                autoFocus={!isTouchDevice}
                maxLength={30}
                value={value}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Es. Riccardo, Diego..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700 focus:border-indigo-500 focus:outline-none text-sm text-white"
              />
            </div>
            <div className="flex items-center justify-between gap-2 mt-1.5 text-[11px]">
              {error ? (
                <span id={errorId} role="alert" className="text-rose-300">{error}</span>
              ) : (
                <span className="text-slate-500">Potrai cambiarlo quando vuoi cliccando sul nome in alto.</span>
              )}
              <span className="font-mono text-slate-500 shrink-0">{value.trim().length}/30</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {isFirstLogin ? (
              initialName.trim().length >= 2 && initialName.trim().length <= 30 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => submitNickname(initialName)}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  Mantieni «{initialName.trim()}»
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
              >
                Annulla
              </button>
            )}

            <button
              type="submit"
              disabled={saving || value.trim().length < 2}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-lg shadow-indigo-600/20 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? 'Salvataggio...' : isFirstLogin ? 'Conferma Nickname' : 'Salva'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
