import React, { useEffect, useId, useRef, useState } from 'react';
import { X, Settings2, RefreshCw } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import type { PriceSourceMode } from '../types/mtg';

interface PriceSourceModalProps {
  open: boolean;
  onClose: () => void;
}

export const PriceSourceModal: React.FC<PriceSourceModalProps> = ({ open, onClose }) => {
  const settings = useVaultStore((s) => s.meta.priceSettings);
  const priceSyncRunning = useVaultStore((s) => s.priceSyncRunning);
  const updatePriceSettings = useVaultStore((s) => s.updatePriceSettings);
  const runGlobalPriceSync = useVaultStore((s) => s.runGlobalPriceSync);
  const addToast = useVaultStore((s) => s.addToast);

  const [source, setSource] = useState<PriceSourceMode>(settings.priceSource || 'hybrid');
  const [rate, setRate] = useState(String(settings.usdToEurRate || 0.92));
  const [autoSync, setAutoSync] = useState(Boolean(settings.autoSyncEnabled));
  const [saving, setSaving] = useState(false);
  const { isMobileOrTablet } = useDeviceMode();
  const titleId = useId();
  const sourceId = useId();
  const rateId = useId();
  const autoSyncId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef, {
    onEscape: () => {
      if (!saving) onClose();
    },
  });

  useEffect(() => {
    if (!open) return;
    setSource(settings.priceSource || 'hybrid');
    setRate(String(settings.usdToEurRate || 0.92));
    setAutoSync(Boolean(settings.autoSyncEnabled));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleSave = async (syncNow: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      const numRate = parseFloat(rate.replace(',', '.')) || 0.92;
      await updatePriceSettings({
        priceSource: source,
        usdToEurRate: Math.max(0.5, Math.min(1.5, numRate)),
        autoSyncEnabled: autoSync,
      });
      addToast('Impostazioni quotazioni Cardmarket salvate!', 'success');
      setSaving(false);
      onClose();
      if (syncNow && !priceSyncRunning) {
        // Trigger background sync after closing cleanly so reopening modal never stays locked
        void runGlobalPriceSync(false);
      }
      return;
    } catch (err) {
      addToast((err as Error).message || 'Errore salvataggio impostazioni prezzi.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !saving) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel max-w-lg w-full rounded-2xl p-5 space-y-4 av-modal-panel">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h3 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2 min-w-0">
            <Settings2 className="w-5 h-5 text-emerald-400 shrink-0" /> Fonti Prezzi Cardmarket & Auto-Sync
          </h3>
          <button
            type="button"
            disabled={saving}
            aria-label="Chiudi"
            onClick={onClose}
            className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label htmlFor={sourceId} className="block text-slate-400 mb-1 font-semibold">Fonte Quotazioni Principale</label>
            <select
              id={sourceId}
              value={source}
              onChange={(e) => setSource(e.target.value as PriceSourceMode)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-100"
            >
              <option value="hybrid">Ibrido (Cardmarket EUR + Fallback TCGplayer USD → EUR)</option>
              <option value="cardmarket_live">Solo Cardmarket EUR (dati Scryfall)</option>
              <option value="tcgplayer">TCGplayer (USD convertito in EUR)</option>
            </select>
          </div>

          <div>
            <label htmlFor={rateId} className="block text-slate-400 mb-1 font-semibold">Tasso di Cambio USD → EUR</label>
            <input
              id={rateId}
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.50"
              max="1.50"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <p className="text-[11px] text-slate-400 mt-1">
              Usato quando il prezzo Cardmarket EUR non è disponibile per una specifica stampa o foil. Quotazioni indicative fornite da terze parti (Scryfall), non offerte vincolanti.
            </p>
          </div>

          <label htmlFor={autoSyncId} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-900/80 border border-slate-800 cursor-pointer">
            <div>
              <div className="font-semibold text-slate-100">⏱ Auto-Sync Cardmarket ogni 2 ore</div>
              <div className="text-[11px] text-slate-400">
                Aggiorna automaticamente in background Collezione, Wishlist e Mazzi.
              </div>
            </div>
            <input
              id={autoSyncId}
              type="checkbox"
              checked={autoSync}
              onChange={(e) => setAutoSync(e.target.checked)}
              className="w-4 h-4 mobile-tablet:w-5 mobile-tablet:h-5 accent-emerald-500 shrink-0"
            />
          </label>
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800">
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(false)}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            Salva
          </button>
          <button
            type="button"
            disabled={saving || priceSyncRunning}
            onClick={() => handleSave(true)}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${saving || priceSyncRunning ? 'animate-spin' : ''}`} />
            {priceSyncRunning ? 'Sync in corso...' : 'Salva e Aggiorna Ora'}
          </button>
        </div>
      </div>
    </div>
  );
};
