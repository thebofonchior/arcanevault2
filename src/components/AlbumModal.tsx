import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { X, BookOpen, Upload, Loader2 } from 'lucide-react';
import type { Album, CardRecord } from '../types/mtg';
import { useVaultStore } from '../store/useVaultStore';
import {
  ACCENT_COLORS,
  generateId,
  isNonEnglishVintagePricingMismatch,
  mapScryfallLangToCardLanguage,
  resolveColorHex,
} from '../lib/mtgUtils';
import { flattenFolderTreeOptions } from '../lib/folderTree';
import { parseImportContentAuto } from '../lib/parsers';
import { findResolvedCard, resolveScryfallEntriesBatch, scryfallToCardBase } from '../lib/scryfall';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

interface AlbumModalProps {
  open: boolean;
  editAlbum?: Album | null;
  defaultParentId?: string;
  onClose: () => void;
  onSaved?: (albumId: string) => void;
}

export const AlbumModal: React.FC<AlbumModalProps> = ({
  open,
  editAlbum = null,
  defaultParentId = '',
  onClose,
  onSaved,
}) => {
  const albums = useVaultStore((s) => s.meta.albums);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addAlbum = useVaultStore((s) => s.addAlbum);
  const updateAlbum = useVaultStore((s) => s.updateAlbum);
  const addCardsBulk = useVaultStore((s) => s.addCardsBulk);
  const addToast = useVaultStore((s) => s.addToast);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#6366f1');
  const [parentId, setParentId] = useState('');
  const [importMode, setImportMode] = useState<'none' | 'text'>('none');
  const [importText, setImportText] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState('');
  const createdAlbumIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const fileReaderRef = useRef<FileReader | null>(null);
  const panelRef = useRef<HTMLFormElement | null>(null);
  const titleId = useId();
  const nameId = useId();
  const descId = useId();
  const parentIdInput = useId();
  const importFileId = useId();
  const importTextId = useId();

  const abortActiveFileReader = () => {
    const reader = fileReaderRef.current;
    fileReaderRef.current = null;
    if (reader && reader.readyState === FileReader.LOADING) {
      try {
        reader.abort();
      } catch {
        // ignore abort errors
      }
    }
  };

  useModalFocusTrap(open, panelRef, {
    onEscape: () => {
      if (!saving) onClose();
    },
  });
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveFileReader();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      abortActiveFileReader();
      return;
    }
    createdAlbumIdRef.current = null;
    setName(editAlbum?.name || '');
    setDescription(editAlbum?.description || '');
    setColor(resolveColorHex(editAlbum?.color || '#6366f1'));
    setParentId(editAlbum ? editAlbum.parentId || '' : defaultParentId || '');
    setImportMode('none');
    setImportText('');
    setImportFileName('');
    setProgress('');
  }, [open, editAlbum?.id, defaultParentId]);

  const parentOptions = useMemo(
    () => flattenFolderTreeOptions(albums, editAlbum?.id || createdAlbumIdRef.current || null),
    [albums, editAlbum?.id, saving]
  );

  const usdToEurRate = priceSettings?.usdToEurRate;
  const deferredImportText = useDeferredValue(importText);
  const parsedPreview = useMemo(
    () =>
      open && deferredImportText.trim()
        ? parseImportContentAuto(deferredImportText, importFileName, { usdToEurRate })
        : null,
    [open, deferredImportText, importFileName, usdToEurRate]
  );

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    try {
      let targetId: string;
      const existingCreated = !editAlbum && createdAlbumIdRef.current
        ? useVaultStore.getState().meta.albums.find((a) => a.id === createdAlbumIdRef.current)
        : undefined;
      if (editAlbum) {
        await updateAlbum({
          ...editAlbum,
          name: name.trim(),
          description: description.trim(),
          color,
          parentId: parentId || undefined,
        });
        targetId = editAlbum.id;
      } else if (existingCreated) {
        await updateAlbum({
          ...existingCreated,
          name: name.trim(),
          description: description.trim(),
          color,
          parentId: parentId || undefined,
        });
        targetId = existingCreated.id;
      } else {
        const created = await addAlbum({
          name: name.trim(),
          description: description.trim(),
          color,
          icon: parentId ? '📂' : '📚',
          parentId: parentId || undefined,
        });
        targetId = created.id;
        createdAlbumIdRef.current = created.id;
      }

      const liveImport =
        importMode === 'text' && importText.trim()
          ? parseImportContentAuto(importText, importFileName, { usdToEurRate })
          : null;
      if (liveImport && liveImport.entries.length > 0) {
        if (mountedRef.current) {
          setProgress(`Risoluzione Scryfall (${liveImport.entries.length} carte)...`);
        }
        const lookup = await resolveScryfallEntriesBatch(liveImport.entries, (done, total) => {
          if (mountedRef.current) setProgress(`Scryfall ${done}/${total}...`);
        });
        const records: CardRecord[] = liveImport.entries.map((p) => {
          const sc = findResolvedCard(p, lookup);
          const tags = p.customGroups?.length ? p.customGroups.slice(0, 50) : undefined;
          const safeNotes = p.notes?.trim().slice(0, 2000) || undefined;
          const safeQty = Math.max(1, Math.min(9999, Math.round(Number(p.qty) || 1)));
          if (sc) {
            const resolvedLang = p.language || mapScryfallLangToCardLanguage(sc.lang);
            const resolvedSet = (sc.set || p.setCode || '???').toUpperCase();
            const lockVintagePrice =
              isNonEnglishVintagePricingMismatch(resolvedSet, resolvedLang) &&
              typeof p.priceEur === 'number' &&
              p.priceEur > 0;
            const base = scryfallToCardBase(sc, Boolean(p.foil), priceSettings);
            const finalPrice = lockVintagePrice
              ? p.priceEur!
              : base.priceEur > 0
              ? base.priceEur
              : p.priceEur || 0;
            return {
              ...base,
              id: generateId('card'),
              condition: p.condition || 'NM',
              language: resolvedLang,
              qty: safeQty,
              priceEur: finalPrice,
              initialPrice: p.priceEur && p.priceEur > 0 ? p.priceEur : finalPrice,
              ...(lockVintagePrice ? { priceLocked: true } : {}),
              albumId: targetId,
              ...(safeNotes ? { notes: safeNotes } : {}),
              ...(tags ? { tags } : {}),
              addedAt: Date.now(),
            };
          }
          return {
            id: generateId('card'),
            name: (p.name || 'Carta').trim().slice(0, 200) || 'Carta',
            setCode: (p.setCode || '???').slice(0, 20),
            collectorNumber: p.collectorNumber,
            foil: Boolean(p.foil),
            condition: p.condition || 'NM',
            language: p.language || 'EN',
            qty: safeQty,
            priceEur: p.priceEur || 0,
            initialPrice: p.priceEur || 0,
            albumId: targetId,
            ...(safeNotes ? { notes: safeNotes } : {}),
            ...(tags ? { tags } : {}),
            addedAt: Date.now(),
          };
        });
        if (mountedRef.current) setProgress('Salvataggio carte...');
        await addCardsBulk(records);
        addToast(
          `Album "${name.trim()}" salvato con ${records.length} carte importate!`,
          'success'
        );
      } else {
        addToast(`Album "${name.trim()}" ${editAlbum ? 'aggiornato' : 'creato'}!`, 'success');
      }

      onSaved?.(targetId);
      if (mountedRef.current) onClose();
    } catch (err) {
      addToast((err as Error).message || 'Errore durante il salvataggio dell\'album.', 'error');
    } finally {
      if (mountedRef.current) {
        setSaving(false);
        setProgress('');
      }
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
      <form ref={panelRef} onSubmit={handleSubmit} className="vault-panel max-w-lg w-full max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-4 av-modal-panel">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h3 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2 min-w-0">
            <BookOpen className="w-5 h-5 text-indigo-400 shrink-0" />
            {editAlbum ? 'Modifica Album' : 'Nuovo Album'}
          </h3>
          <button
            type="button"
            disabled={saving}
            aria-label="Chiudi"
            onClick={onClose}
            className="text-slate-400 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label htmlFor={nameId} className="block text-slate-400 mb-1">Nome Album *</label>
            <input
              id={nameId}
              type="text"
              required
              maxLength={80}
              autoFocus={!isTouchDevice}
              disabled={saving}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Es. Raccoglitore Commander Foil"
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-50"
            />
          </div>

          <div>
            <label htmlFor={descId} className="block text-slate-400 mb-1">Descrizione (opzionale)</label>
            <input
              id={descId}
              type="text"
              maxLength={300}
              disabled={saving}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Es. Staple blu/nero, terre fetch e shock..."
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white disabled:opacity-50"
            />
          </div>

          {parentOptions.length > 0 && (
            <div>
              <label htmlFor={parentIdInput} className="block text-slate-400 mb-1">
                Cartella / Album Padre (opzionale)
              </label>
              <select
                id={parentIdInput}
                disabled={saving}
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white disabled:opacity-50"
              >
                <option value="">Nessuno (livello principale)</option>
                {parentOptions.map(({ item, pathLabel }) => (
                  <option key={item.id} value={item.id}>
                    {item.icon || '📚'} {pathLabel}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Scegli un album padre per creare una sottocartella (es. Mazzi Montati / Atraxa o Raccoglitori / Foil).
              </p>
            </div>
          )}

          <div role="group" aria-label="Colore Copertina">
            <span className="block text-slate-400 mb-1.5">Colore Copertina</span>
            <div className="flex flex-wrap gap-2">
              {ACCENT_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  disabled={saving}
                  onClick={() => setColor(c.hex)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    color === c.hex ? 'border-white text-white bg-white/10' : 'border-slate-700 text-slate-400'
                  }`}
                >
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: c.hex }} />
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* Optional inline import into album */}
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-300 font-semibold flex items-center gap-1.5">
                <Upload className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> Importa carte subito in questo album
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={() => setImportMode((m) => (m === 'none' ? 'text' : 'none'))}
                className="text-indigo-300 hover:underline cursor-pointer disabled:opacity-50 mobile-tablet:py-1.5 mobile-tablet:px-2"
              >
                {importMode === 'none' ? '+ Carica CSV / TXT' : 'Nascondi import'}
              </button>
            </div>

            {importMode === 'text' && (
              <div className="space-y-2">
                <label htmlFor={importFileId} className="sr-only">
                  Seleziona file CSV o TXT da importare
                </label>
                <input
                  id={importFileId}
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  disabled={saving}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    if (file.size > MAX_IMPORT_FILE_BYTES) {
                      addToast('File troppo grande (massimo 5 MB).', 'warning');
                      return;
                    }
                    setImportFileName(file.name);
                    if (!name) setName(file.name.replace(/\.(csv|txt)$/i, ''));
                    abortActiveFileReader();
                    const r = new FileReader();
                    fileReaderRef.current = r;
                    r.onload = () => {
                      if (!mountedRef.current || fileReaderRef.current !== r) return;
                      fileReaderRef.current = null;
                      setImportText(String(r.result || ''));
                    };
                    r.onerror = () => {
                      if (!mountedRef.current || fileReaderRef.current !== r) return;
                      fileReaderRef.current = null;
                      addToast('Errore lettura file selezionato.', 'error');
                    };
                    r.onabort = () => {
                      if (fileReaderRef.current === r) fileReaderRef.current = null;
                    };
                    r.readAsText(file);
                  }}
                  className="block w-full text-xs text-slate-300 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600/25 file:text-indigo-200 disabled:opacity-50"
                />
                <label htmlFor={importTextId} className="sr-only">
                  Incolla contenuto CSV o lista TXT
                </label>
                <textarea
                  id={importTextId}
                  rows={5}
                  disabled={saving}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder="Incolla CSV ManaBox/Moxfield o lista TXT..."
                  className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white disabled:opacity-50"
                />
                {parsedPreview && (
                  <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200">
                    ✓ Riconosciute <strong>{parsedPreview.entries.length}</strong> carte
                    {parsedPreview.recognizedCols.length > 0 && (
                      <span> (colonne: {parsedPreview.recognizedCols.join(', ')})</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            Annulla
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {saving ? progress || 'Salvataggio...' : editAlbum ? 'Salva Album' : 'Crea Album'}
          </button>
        </div>
      </form>
    </div>
  );
};
