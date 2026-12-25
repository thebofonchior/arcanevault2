import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Copy, Sparkles, BookMarked } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import type { CardRecord } from '../types/mtg';
import { formatEur, normalizeCardName } from '../lib/mtgUtils';
import { normalizeCollectorNumberForLookup } from '../lib/scryfall';
import { getFolderPathLabel } from '../lib/folderTree';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

interface DuplicatesModalProps {
  open: boolean;
  onClose: () => void;
}

export const DuplicatesModal: React.FC<DuplicatesModalProps> = ({ open, onClose }) => {
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const mergeDuplicateGroups = useVaultStore((s) => s.mergeDuplicateGroups);
  const addToast = useVaultStore((s) => s.addToast);

  const [merging, setMerging] = useState(false);
  const [exactVisible, setExactVisible] = useState(40);
  const [spreadVisible, setSpreadVisible] = useState(60);
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) {
      setExactVisible(40);
      setSpreadVisible(60);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !merging) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, merging, onClose]);

  const albumNameById = useMemo(
    () => new Map(albums.map((a) => [a.id, getFolderPathLabel(albums, a.id) || a.name])),
    [albums]
  );

  const { exactGroups, spreadCards } = useMemo(() => {
    if (!open) return { exactGroups: [] as CardRecord[][], spreadCards: [] };
    // 1. Exact duplicate rows matching useVaultStore's 7-field key (includes albumId so Trade Binder stays separate!)
    const exactMap = new Map<string, CardRecord[]>();
    const byNameAlbums = new Map<string, { displayName: string; totalQty: number; albums: Map<string, number> }>();

    for (const c of collection) {
      const cnNorm = normalizeCollectorNumberForLookup(
        (c.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
      );
      const exactKey = [
        normalizeCardName(c.name),
        (c.setCode || '').toUpperCase(),
        cnNorm,
        c.foil ? '1' : '0',
        c.condition || 'NM',
        (c.language || 'IT').toUpperCase(),
        c.albumId || 'album_main',
        c.priceLocked ? '1' : '0',
      ].join('|');
      if (!exactMap.has(exactKey)) exactMap.set(exactKey, []);
      exactMap.get(exactKey)!.push(c);

      const nKey = normalizeCardName(c.name);
      if (!byNameAlbums.has(nKey)) {
        byNameAlbums.set(nKey, { displayName: c.name, totalQty: 0, albums: new Map() });
      }
      const entry = byNameAlbums.get(nKey)!;
      const aId = c.albumId || 'album_main';
      entry.totalQty += c.qty || 1;
      entry.albums.set(aId, (entry.albums.get(aId) || 0) + (c.qty || 1));
    }

    const exact = Array.from(exactMap.values()).filter((g) => g.length >= 2);
    const spread = Array.from(byNameAlbums.values())
      .filter((x) => x.albums.size >= 2)
      .sort((a, b) => b.totalQty - a.totalQty);

    return { exactGroups: exact, spreadCards: spread };
  }, [open, collection]);

  if (!open) return null;

  const handleMergeOne = async (group: CardRecord[]) => {
    if (merging) return;
    setMerging(true);
    try {
      const removed = await mergeDuplicateGroups([group]);
      if (removed > 0) addToast(`Unite ${group.length} righe di "${group[0].name}" in 1!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante la fusione duplicati.', 'error');
    } finally {
      setMerging(false);
    }
  };

  const handleMergeAll = async () => {
    if (merging) return;
    setMerging(true);
    try {
      const removed = await mergeDuplicateGroups(exactGroups);
      if (removed > 0) addToast(`Uniti tutti i duplicati esatti (${removed} righe consolidate)!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante la fusione duplicati.', 'error');
    } finally {
      setMerging(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicates-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !merging) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel max-w-3xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell">
        <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3 id="duplicates-modal-title" className="font-display text-lg phone:text-base font-bold text-white flex items-center gap-2">
              <Copy className="w-5 h-5 text-amber-400 shrink-0" /> Rilevatore Duplicati & Unione
            </h3>
            <p className="text-[11px] text-slate-400">
              Trova righe duplicate della stessa stampa nello stesso album e carte sparse in più album.
            </p>
          </div>
          <button
            type="button"
            disabled={merging}
            aria-label="Chiudi"
            onClick={onClose}
            className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 phone:p-4 phone:pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] overflow-y-auto space-y-6">
          {/* Exact Duplicates Section */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                Righe Duplicate Esatte ({exactGroups.length} gruppi)
              </h4>
              {exactGroups.length > 0 && (
                <button
                  type="button"
                  disabled={merging}
                  onClick={handleMergeAll}
                  className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> {merging ? 'Unione...' : 'Unisci Tutti i Duplicati'}
                </button>
              )}
            </div>

            {exactGroups.length === 0 ? (
              <p className="text-xs text-slate-500 p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-center">
                ✓ Nessuna riga duplicata esatta rilevata!
              </p>
            ) : (
              <div className="space-y-2">
                {exactGroups.slice(0, exactVisible).map((group) => {
                  const first = group[0];
                  const totQty = group.reduce((s, c) => s + (c.qty || 1), 0);
                  const bestPrice = group.reduce(
                    (max, c) => ((c.priceEur || 0) > max ? c.priceEur || 0 : max),
                    0
                  );
                  return (
                    <div
                      key={first.id}
                      className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 text-xs">
                        <div className="font-bold text-white">
                          {first.name}{' '}
                          <span className="font-mono text-slate-400">
                            ({first.setCode}
                            {first.collectorNumber ? ` #${first.collectorNumber}` : ''} · {first.condition || 'NM'} · {first.language || 'IT'}
                            {first.foil ? ' · ✨ Foil' : ''})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {group.length} righe → <strong>{totQty} copie totali</strong> (
                          {group
                            .map((c) => `${albumNameById.get(c.albumId || 'album_main') || 'Album'}: ${c.qty || 1}x`)
                            .join(' + ')}
                          ) • {formatEur(bestPrice)} cad.
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={merging}
                        onClick={() => handleMergeOne(group)}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                      >
                        Unisci in 1 riga
                      </button>
                    </div>
                  );
                })}
                {exactGroups.length > exactVisible && (
                  <div className="pt-2 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setExactVisible((n) => n + 40)}
                      className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                    >
                      + Mostra altri 40 gruppi ({exactGroups.length - exactVisible} rimanenti)
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Cross-Album Spread Section */}
          <section className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
              <BookMarked className="w-4 h-4" /> Carte Sparse in Più Album ({spreadCards.length})
            </h4>
            {spreadCards.length === 0 ? (
              <p className="text-xs text-slate-500 p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-center">
                Nessuna carta risulta divisa su più album contemporaneamente.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/70 rounded-xl bg-slate-900/70 border border-slate-800">
                {spreadCards.slice(0, spreadVisible).map((sp) => (
                  <div key={sp.displayName} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-white">
                      {sp.displayName} <span className="text-slate-400">({sp.totalQty}x totali)</span>
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {Array.from(sp.albums.entries()).map(([aId, q]) => (
                        <span
                          key={aId}
                          className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-[10px]"
                        >
                          {albumNameById.get(aId) || aId}: {q}x
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
                {spreadCards.length > spreadVisible && (
                  <div className="p-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setSpreadVisible((n) => n + 60)}
                      className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                    >
                      + Mostra altre 60 carte ({spreadCards.length - spreadVisible} rimanenti)
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
