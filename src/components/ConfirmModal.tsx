import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  message,
  confirmLabel = 'Conferma',
  danger = true,
  onConfirm,
  onCancel,
}) => {
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) {
      setBusy(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } catch {
      // Caller handles user-facing toast; prevent unhandled rejection in React event handler
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !busy) onCancel();
      }}
      className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div ref={panelRef} tabIndex={-1} className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 av-modal-panel">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                danger ? 'bg-rose-500/20 text-rose-300' : 'bg-indigo-500/20 text-indigo-300'
              }`}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h3 id={titleId} className="font-display text-base font-bold text-white">
              {title}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Chiudi"
            onClick={onCancel}
            className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-4 h-4 mobile-tablet:w-5 mobile-tablet:h-5" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-line">{message}</p>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            autoFocus={!isTouchDevice}
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 mobile-tablet:py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            Annulla
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleConfirm}
            className={`px-4 py-2 mobile-tablet:py-2.5 rounded-xl disabled:opacity-50 text-xs font-semibold text-white cursor-pointer ${
              danger ? 'bg-rose-600 hover:bg-rose-500' : 'bg-indigo-600 hover:bg-indigo-500'
            }`}
          >
            {busy ? 'Attendere...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
