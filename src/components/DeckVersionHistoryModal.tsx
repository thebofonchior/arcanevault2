import React, { useEffect, useMemo, useState } from 'react';
import { X, History, Copy, Trash2, RotateCcw } from 'lucide-react';
import type { DeckCard, DeckRecord, DeckVersionSnapshot } from '../types/mtg';
import { formatEur, formatShortDate, normalizeCardName } from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';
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

  const versions = deck.versions || [];
  const [selectedId, setSelectedId] = useState<string>(versions[0]?.id || '');
  const [compareMode, setCompareMode] = useState<'current' | 'previous'>('current');
  const [verLabel, setVerLabel] = useState('');
  const [verNote, setVerNote] = useState('');
  const [confirmRestore, setConfirmRestore] = useState<DeckVersionSnapshot | null>(null);

  useEffect(() => {
    if (!open) return;
    if (!selectedId && versions[0]) setSelectedId(versions[0].id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmRestore) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, versions, selectedId, confirmRestore, onClose]);

  const currentMap = useMemo(() => flattenDeckZones(deck), [deck]);
  const selectedIdx = versions.findIndex((v) => v.id === selectedId);
  const selectedVer = selectedIdx >= 0 ? versions[selectedIdx] : versions[0] || null;
  const previousVer = selectedIdx >= 0 ? versions[selectedIdx + 1] || null : null;

  const activeDiff = useMemo(() => {
    if (!selectedVer) return null;
    const selMap = flattenDeckZones(selectedVer);
    if (compareMode === 'current') {
      return computeZoneDiff(currentMap, selMap);
    }
    if (previousVer) {
      return computeZoneDiff(selMap, flattenDeckZones(previousVer));
    }
    return computeZoneDiff(selMap, new Map());
  }, [selectedVer, previousVer, compareMode, currentMap]);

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
    await navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    addToast('Changelog copiato negli appunti!', 'success');
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
        <div className="vault-panel max-w-5xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <History className="w-5 h-5 text-indigo-400" /> Cronologia Versioni & Diff Viewer ({versions.length})
            </h3>
            <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-[300px_1fr] gap-5 flex-1">
            {/* Left Column: Save Snapshot + List */}
            <div className="space-y-4">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await saveDeckVersion(deck.id, verLabel.trim() || undefined, verNote.trim());
                  setVerLabel('');
                  setVerNote('');
                }}
                className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2 text-xs"
              >
                <div className="font-semibold text-indigo-300">Salva Snapshot Corrente</div>
                <input
                  type="text"
                  value={verLabel}
                  onChange={(e) => setVerLabel(e.target.value)}
                  placeholder="Etichetta (es. v2.1 Torneo)"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
                <input
                  type="text"
                  value={verNote}
                  onChange={(e) => setVerNote(e.target.value)}
                  placeholder="Note sulle modifiche..."
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
                <button
                  type="submit"
                  className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
                >
                  + Salva Nuova Versione
                </button>
              </form>

              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {versions.map((v) => {
                  const dNow = computeZoneDiff(currentMap, flattenDeckZones(v)).totalDiffs;
                  const isSel = selectedVer?.id === v.id;
                  return (
                    <div
                      key={v.id}
                      onClick={() => setSelectedId(v.id)}
                      className={`p-3 rounded-xl border transition cursor-pointer space-y-1 text-xs ${
                        isSel
                          ? 'bg-indigo-600/20 border-indigo-400'
                          : 'bg-slate-900/75 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-white">{v.label || `v${v.versionNumber}`}</span>
                        <div className="flex items-center gap-1.5">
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
                            title="Elimina versione"
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteDeckVersion(deck.id, v.id);
                            }}
                            className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="text-[10px] text-slate-400 flex items-center justify-between">
                        <span>
                          {formatShortDate(v.createdAt)} • {v.summary?.totalCards || v.mainboard.length} carte
                        </span>
                        {v.totalValueEur !== undefined && (
                          <span className="text-emerald-300 font-semibold">{formatEur(v.totalValueEur)}</span>
                        )}
                      </div>
                      {v.note && <p className="text-[11px] text-slate-300 truncate">{v.note}</p>}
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
                        onClick={() => setConfirmRestore(selectedVer)}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-semibold flex items-center gap-1 cursor-pointer"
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
                    <div className="space-y-4 text-xs max-h-[380px] overflow-y-auto pr-1">
                      {activeDiff.added.length > 0 && (
                        <div className="space-y-1">
                          <div className="font-bold text-emerald-300">
                            + Carte Aggiunte ({activeDiff.added.length})
                          </div>
                          {activeDiff.added.map((a) => (
                            <div
                              key={`${a.zone}_${a.name}`}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between"
                            >
                              <span className="text-emerald-100">
                                +{a.qty}x {a.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-black/40 text-[10px] font-mono text-emerald-300">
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
                              className="px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/25 flex items-center justify-between"
                            >
                              <span className="text-rose-100">
                                -{r.qty}x {r.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-black/40 text-[10px] font-mono text-rose-300">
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
                              className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/25 flex items-center justify-between"
                            >
                              <span className="text-amber-100">
                                {c.name}: {c.oldQty}x → {c.newQty}x
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-black/40 text-[10px] font-mono text-amber-300">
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
        message={`Ripristinare la versione "${confirmRestore?.label || ''}"? La lista corrente verrà sovrascritta (consigliato salvare prima uno snapshot).`}
        confirmLabel="Ripristina"
        danger={false}
        onConfirm={async () => {
          if (confirmRestore) await restoreDeckVersion(deck.id, confirmRestore.id);
          setConfirmRestore(null);
        }}
        onCancel={() => setConfirmRestore(null)}
      />
    </>
  );
};
