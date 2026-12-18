import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, History, Copy, Trash2, RotateCcw } from 'lucide-react';
import type { DeckCard, DeckRecord, DeckVersionSnapshot } from '../types/mtg';
import { formatEur, formatShortDate, normalizeCardName } from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import { ConfirmModal } from './ConfirmModal';

interface DeckVersionHistoryModalProps {
  open: boolean;
  deck: DeckRecord;
  onClose: () => void;
}

interface ZoneCardEntry {
  zone: 'CMD' | 'MAIN' | 'SIDE' | 'MAYBE';
  name: string;
  qty: number;
}

function flattenDeckZones(src: {
  commander?: DeckCard | null;
  partnerCommander?: DeckCard | null;
  mainboard: DeckCard[];
  sideboard: DeckCard[];
  maybeboard: DeckCard[];
}): Map<string, ZoneCardEntry> {
  const map = new Map<string, ZoneCardEntry>();
  const add = (zone: ZoneCardEntry['zone'], c: DeckCard) => {
    const k = `${zone}|${normalizeCardName(c.name)}`;
    const prev = map.get(k);
    if (prev) prev.qty += c.qty || 1;
    else map.set(k, { zone, name: c.name, qty: c.qty || 1 });
  };
  if (src.commander) add('CMD', src.commander);
  if (src.partnerCommander) add('CMD', src.partnerCommander);
  for (const c of src.mainboard || []) add('MAIN', c);
  for (const c of src.sideboard || []) add('SIDE', c);
  for (const c of src.maybeboard || []) add('MAYBE', c);
  return map;
}

function computeZoneDiff(
  newer: Map<string, ZoneCardEntry>,
  older: Map<string, ZoneCardEntry>
) {
  const added: ZoneCardEntry[] = [];
  const removed: ZoneCardEntry[] = [];
  const changed: Array<{ zone: ZoneCardEntry['zone']; name: string; oldQty: number; newQty: number }> = [];

  for (const [k, n] of newer) {
    const o = older.get(k);
    if (!o) added.push(n);
    else if (o.qty !== n.qty) changed.push({ zone: n.zone, name: n.name, oldQty: o.qty, newQty: n.qty });
  }
  for (const [k, o] of older) {
    if (!newer.has(k)) removed.push(o);
  }
  return { added, removed, changed, totalDiffs: added.length + removed.length + changed.length };
}

export const DeckVersionHistoryModal: React.FC<DeckVersionHistoryModalProps> = ({
  open,
  deck,
  onClose,
}) => {
  const saveDeckVersion = useVaultStore((s) => s.saveDeckVersion);
  const restoreDeckVersion = useVaultStore((s) => s.restoreDeckVersion);
  const deleteDeckVersion = useVaultStore((s) => s.deleteDeckVersion);
  const addToast = useVaultStore((s) => s.addToast);

  const versions = useMemo(() => deck.versions || [], [deck.versions]);
  const [selectedId, setSelectedId] = useState<string>(versions[0]?.id || '');
  const [compareMode, setCompareMode] = useState<'current' | 'previous'>('current');
  const [verLabel, setVerLabel] = useState('');
  const [verNote, setVerNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<DeckVersionSnapshot | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DeckVersionSnapshot | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) {
      setVerLabel('');
      setVerNote('');
      setCompareMode('current');
      return;
    }
    if (versions.length === 0) {
      if (selectedId) setSelectedId('');
    } else if (!versions.some((v) => v.id === selectedId)) {
      setSelectedId(versions[0].id);
    }
  }, [open, versions, selectedId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmRestore && !confirmDelete && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, confirmRestore, confirmDelete, busy, onClose]);

  const currentMap = useMemo(() => (open ? flattenDeckZones(deck) : new Map()), [open, deck]);
  const versionDiffCounts = useMemo(() => {
    if (!open) return new Map<string, number>();
    const counts = new Map<string, number>();
    for (const v of versions) {
      counts.set(v.id, computeZoneDiff(currentMap, flattenDeckZones(v)).totalDiffs);
    }
    return counts;
  }, [open, versions, currentMap]);
  const selectedIdx = versions.findIndex((v) => v.id === selectedId);
  const effectiveIdx = selectedIdx >= 0 ? selectedIdx : versions.length > 0 ? 0 : -1;
  const selectedVer = effectiveIdx >= 0 ? versions[effectiveIdx] : null;
  const previousVer = effectiveIdx >= 0 ? versions[effectiveIdx + 1] || null : null;

  const activeDiff = useMemo(() => {
    if (!open || !selectedVer) return null;
    const selMap = flattenDeckZones(selectedVer);
    if (compareMode === 'current') {
      return computeZoneDiff(currentMap, selMap);
    }
    if (previousVer) {
      return computeZoneDiff(selMap, flattenDeckZones(previousVer));
    }
    return computeZoneDiff(selMap, new Map());
  }, [open, selectedVer, previousVer, compareMode, currentMap]);

  if (!open) return null;

  const handleCopyChangelog = async () => {
    if (!selectedVer || !activeDiff) return;
    const header = `Changelog ${deck.name} — ${selectedVer.label || `v${selectedVer.versionNumber}`} (${
      compareMode === 'current' ? 'vs Lista Attuale' : 'vs Versione Precedente'
    })`;
    const lines = [
      header,
      ...activeDiff.added.map((a) => `+ ${a.qty}x ${a.name} [${a.zone}]`),
      ...activeDiff.removed.map((r) => `- ${r.qty}x ${r.name} [${r.zone}]`),
      ...activeDiff.changed.map((c) => `~ ${c.name}: ${c.oldQty}x → ${c.newQty}x [${c.zone}]`),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      addToast('Changelog copiato negli appunti!', 'success');
    } catch {
      addToast('Impossibile copiare negli appunti.', 'warning');
    }
  };

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cronologia Versioni"
        onClick={(e) => {
          if (e.target === e.currentTarget && isMobileOrTablet && !busy) onClose();
        }}
        className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
      >
        <div ref={panelRef} className="vault-panel max-w-5xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell">
          <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <h3 className="font-display text-lg phone:text-base font-bold text-white flex items-center gap-2 min-w-0">
              <History className="w-5 h-5 text-indigo-400 shrink-0" /> Cronologia Versioni & Diff Viewer ({versions.length})
            </h3>
            <button
              type="button"
              disabled={busy}
              aria-label="Chiudi"
              onClick={onClose}
              className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-5 phone:p-4 phone:pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] overflow-y-auto grid grid-cols-1 md:grid-cols-[300px_1fr] max-lg:grid-cols-1 gap-5 flex-1">
            {/* Left Column: Save Snapshot + List */}
            <div className="space-y-4">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  setBusy(true);
                  try {
                    await saveDeckVersion(deck.id, verLabel.trim() || undefined, verNote.trim());
                    if (mountedRef.current) {
                      setVerLabel('');
                      setVerNote('');
                      setSelectedId('');
                    }
                  } catch (err) {
                    addToast((err as Error).message || 'Errore salvataggio versione.', 'error');
                  } finally {
                    if (mountedRef.current) setBusy(false);
                  }
                }}
                className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2 text-xs"
              >
                <div className="font-semibold text-indigo-300">Salva Snapshot Corrente</div>
                <input
                  type="text"
                  aria-label="Etichetta versione snapshot"
                  maxLength={80}
                  value={verLabel}
                  onChange={(e) => setVerLabel(e.target.value)}
                  placeholder="Etichetta (es. v2.1 Torneo)"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
                <input
                  type="text"
                  aria-label="Note sulle modifiche versione"
                  maxLength={300}
                  value={verNote}
                  onChange={(e) => setVerNote(e.target.value)}
                  placeholder="Note sulle modifiche..."
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  + Salva Nuova Versione
                </button>
              </form>

              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1 av-untrap-scroll">
                {versions.map((v) => {
                  const dNow = versionDiffCounts.get(v.id) ?? 0;
                  const fallbackTotalCards =
                    (v.commander ? 1 : 0) +
                    (v.partnerCommander ? 1 : 0) +
                    (v.mainboard || []).reduce((sum, c) => sum + (c.qty || 1), 0);
                  const isSel = selectedVer?.id === v.id;
                  return (
                    <div
                      key={v.id}
                      className={`p-3 rounded-xl border transition space-y-1 text-xs ${
                        isSel
                          ? 'bg-indigo-600/20 border-indigo-400'
                          : 'bg-slate-900/75 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedId(v.id)}
                          className="font-bold text-white text-left flex-1 truncate hover:text-indigo-200 cursor-pointer"
                        >
                          {v.label || `v${v.versionNumber}`}
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              dNow === 0
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-amber-500/20 text-amber-200'
                            }`}
                          >
                            {dNow === 0 ? '✓ Attuale' : `${dNow} diff`}
                          </span>
                          <button
                            type="button"
                            aria-label="Elimina versione"
                            title="Elimina versione"
                            disabled={busy}
                            onClick={() => setConfirmDelete(v)}
                            className="p-1 mobile-tablet:p-2 text-slate-500 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedId(v.id)}
                        className="w-full text-left space-y-1 cursor-pointer"
                      >
                        <div className="text-[10px] text-slate-400 flex items-center justify-between">
                          <span>
                            {formatShortDate(v.createdAt)} • {v.summary?.totalCards ?? fallbackTotalCards} carte
                          </span>
                          {v.totalValueEur !== undefined && (
                            <span className="text-emerald-300 font-semibold">{formatEur(v.totalValueEur)}</span>
                          )}
                        </div>
                        {v.note && <p className="text-[11px] text-slate-300 truncate">{v.note}</p>}
                      </button>
                    </div>
                  );
                })}
                {versions.length === 0 && (
                  <p className="text-xs text-slate-500 text-center py-6">
                    Nessuna versione salvata ancora. Salva il primo snapshot sopra!
                  </p>
                )}
              </div>
            </div>

            {/* Right Column: Interactive Diff Viewer */}
            <div className="rounded-2xl bg-slate-900/75 border border-slate-800 p-4 space-y-4">
              {selectedVer && activeDiff ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                    <div>
                      <div className="font-display text-base font-bold text-white">
                        {selectedVer.label || `v${selectedVer.versionNumber}`}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {compareMode === 'current'
                          ? 'Differenze per arrivare alla Lista Attuale'
                          : previousVer
                          ? `Cambiamenti rispetto a ${previousVer.label || `v${previousVer.versionNumber}`}`
                          : 'Prima versione registrata'}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <div className="inline-flex rounded-lg bg-slate-950 p-0.5 border border-slate-800">
                        <button
                          type="button"
                          onClick={() => setCompareMode('current')}
                          className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                            compareMode === 'current' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                          }`}
                        >
                          vs Attuale
                        </button>
                        <button
                          type="button"
                          onClick={() => setCompareMode('previous')}
                          className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                            compareMode === 'previous' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                          }`}
                        >
                          vs Precedente
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleCopyChangelog}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" /> Copia Changelog
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmRestore(selectedVer)}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-45 border border-amber-500/40 text-amber-200 font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Ripristina
                      </button>
                    </div>
                  </div>

                  {activeDiff.totalDiffs === 0 ? (
                    <div className="py-12 text-center text-xs text-emerald-300">
                      ✓ Nessuna differenza: questa versione coincide perfettamente!
                    </div>
                  ) : (
                    <div className="space-y-4 text-xs max-h-[380px] overflow-y-auto pr-1 av-untrap-scroll">
                      {activeDiff.added.length > 0 && (
                        <div className="space-y-1">
                          <div className="font-bold text-emerald-300">
                            + Carte Aggiunte ({activeDiff.added.length})
                          </div>
                          {activeDiff.added.map((a) => (
                            <div
                              key={`${a.zone}_${a.name}`}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between gap-2"
                            >
                              <span className="text-emerald-100 min-w-0 truncate">
                                +{a.qty}x {a.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-black/40 text-[10px] font-mono text-emerald-300 shrink-0">
                                {a.zone}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {activeDiff.removed.length > 0 && (
                        <div className="space-y-1">
                          <div className="font-bold text-rose-300">
                            - Carte Rimosse ({activeDiff.removed.length})
                          </div>
                          {activeDiff.removed.map((r) => (
                            <div
                              key={`${r.zone}_${r.name}`}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/25 flex items-center justify-between gap-2"
                            >
                              <span className="text-rose-100 min-w-0 truncate">
                                -{r.qty}x {r.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-black/40 text-[10px] font-mono text-rose-300 shrink-0">
                                {r.zone}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {activeDiff.changed.length > 0 && (
                        <div className="space-y-1">
                          <div className="font-bold text-amber-300">
                            ~ Quantità Modificate ({activeDiff.changed.length})
                          </div>
                          {activeDiff.changed.map((c) => (
                            <div
                              key={`${c.zone}_${c.name}`}
                              className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2"
                            >
                              <span className="text-amber-100 min-w-0 truncate">
                                {c.name}: {c.oldQty}x → {c.newQty}x
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-black/40 text-[10px] font-mono text-amber-300 shrink-0">
                                {c.zone}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="py-16 text-center text-xs text-slate-500">
                  Seleziona o salva una versione a sinistra per ispezionare il changelog completo.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(confirmRestore)}
        title="Ripristina Versione Mazzo"
        message={`Ripristinare la versione "${confirmRestore?.label || (confirmRestore ? `v${confirmRestore.versionNumber}` : '')}"? La lista corrente verrà sovrascritta (consigliato salvare prima uno snapshot).`}
        confirmLabel="Ripristina"
        danger={false}
        onConfirm={async () => {
          if (!confirmRestore || busy) return;
          setBusy(true);
          try {
            await restoreDeckVersion(deck.id, confirmRestore.id);
          } catch (err) {
            addToast((err as Error).message || 'Errore ripristino versione.', 'error');
          } finally {
            if (mountedRef.current) {
              setBusy(false);
              setConfirmRestore(null);
            }
          }
        }}
        onCancel={() => setConfirmRestore(null)}
      />

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="Elimina Snapshot"
        message={`Eliminare definitivamente la versione "${confirmDelete?.label || (confirmDelete ? `v${confirmDelete.versionNumber}` : '')}"?`}
        confirmLabel="Elimina"
        danger={true}
        onConfirm={async () => {
          if (!confirmDelete || busy) return;
          setBusy(true);
          try {
            await deleteDeckVersion(deck.id, confirmDelete.id);
          } catch (err) {
            addToast((err as Error).message || 'Errore eliminazione versione.', 'error');
          } finally {
            if (mountedRef.current) {
              setBusy(false);
              setConfirmDelete(null);
            }
          }
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </>
  );
};
