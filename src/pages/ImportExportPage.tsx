import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Upload,
  Download,
  Loader2,
  FileJson,
  FileSpreadsheet,
  FolderUp,
  Trash2,
  Sparkles,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import {
  MAX_JSON_BACKUP_BYTES,
  MAX_JSON_BACKUP_MB,
  validateBackupPayload,
} from '../lib/firestoreVault';
import {
  SAMPLE_COLLECTION_CSV,
  exportCollectionToCsv,
  parseImportContentAuto,
} from '../lib/parsers';
import {
  findResolvedCard,
  isAbortError,
  resolveScryfallEntriesBatch,
  scryfallToCardBase,
  scryfallToWishlistBase,
} from '../lib/scryfall';
import { downloadTextFile, generateId } from '../lib/mtgUtils';
import type { CardRecord, WishlistRecord } from '../types/mtg';
import { ConfirmModal } from '../components/ConfirmModal';
import { useDeviceMode } from '../lib/useDeviceMode';

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

export const ImportExportPage: React.FC = () => {
  const meta = useVaultStore((s) => s.meta);
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);
  const addCardsBulk = useVaultStore((s) => s.addCardsBulk);
  const addWishlistBulk = useVaultStore((s) => s.addWishlistBulk);
  const restoreJsonBackup = useVaultStore((s) => s.restoreJsonBackup);
  const clearAllCollection = useVaultStore((s) => s.clearAllCollection);
  const loadDemoDataIntoVault = useVaultStore((s) => s.loadDemoDataIntoVault);
  const addToast = useVaultStore((s) => s.addToast);

  // Bulk CSV/TXT Import (Destination: Collection OR Wishlist + Drag & Drop + Visual Progress!)
  const [importDest, setImportDest] = useState<'collection' | 'wishlist'>('collection');
  const [targetAlbum, setTargetAlbum] = useState(meta.albums[0]?.id || 'album_main');
  const [targetWishlist, setTargetWishlist] = useState(meta.wishlists[0]?.id || 'wish_main');
  const { isTouchDevice } = useDeviceMode();

  useEffect(() => {
    if (!meta.albums.some((a) => a.id === targetAlbum) && meta.albums[0]) {
      setTargetAlbum(meta.albums[0].id);
    }
  }, [meta.albums, targetAlbum]);

  useEffect(() => {
    if (!meta.wishlists.some((w) => w.id === targetWishlist) && meta.wishlists[0]) {
      setTargetWishlist(meta.wishlists[0].id);
    }
  }, [meta.wishlists, targetWishlist]);
  const [bulkText, setBulkText] = useState('');
  const [fileName, setFileName] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [readingJson, setReadingJson] = useState(false);
  const [restoringJson, setRestoringJson] = useState(false);
  const [restoreProgressPct, setRestoreProgressPct] = useState(0);
  const [restoreProgressLabel, setRestoreProgressLabel] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');

  // Confirm modal (JSON Restore / Clear / Load Demo)
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  const usdToEurRate = meta.priceSettings?.usdToEurRate;
  const deferredBulkText = useDeferredValue(bulkText);
  const parsedPreview = useMemo(() => {
    if (!deferredBulkText.trim()) return null;
    return parseImportContentAuto(deferredBulkText, fileName, { usdToEurRate });
  }, [deferredBulkText, fileName, usdToEurRate]);

  const mountedRef = useRef(true);
  const fileReaderRef = useRef<FileReader | null>(null);
  const jsonFileReaderRef = useRef<FileReader | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const destSelectId = useId();
  const targetSelectId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try {
        fileReaderRef.current?.abort();
      } catch {
        // ignore
      }
      fileReaderRef.current = null;
      try {
        jsonFileReaderRef.current?.abort();
      } catch {
        // ignore
      }
      jsonFileReaderRef.current = null;
      importAbortRef.current?.abort();
    };
  }, []);

  const anyBusy = importing || readingJson || restoringJson || actionBusy;

  const readFileIntoImport = (file: File) => {
    if (anyBusy) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      addToast('File troppo grande (massimo 10 MB).', 'warning');
      return;
    }
    setFileName(file.name);
    try {
      fileReaderRef.current?.abort();
    } catch {
      // ignore
    }
    const r = new FileReader();
    fileReaderRef.current = r;
    r.onload = () => {
      if (mountedRef.current && fileReaderRef.current === r) {
        setBulkText(String(r.result || ''));
      }
    };
    r.onerror = () => {
      if (mountedRef.current && fileReaderRef.current === r) {
        addToast('Errore lettura file selezionato.', 'error');
      }
    };
    r.readAsText(file);
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (anyBusy) return;
    // Parse live bulkText synchronously so immediate submit after paste/drop never uses stale useDeferredValue preview
    const liveParsed = bulkText.trim()
      ? parseImportContentAuto(bulkText, fileName, { usdToEurRate })
      : null;
    if (!liveParsed || !liveParsed.entries.length) {
      addToast('Nessuna carta riconosciuta nel testo o file.', 'warning');
      return;
    }

    const controller = new AbortController();
    importAbortRef.current?.abort();
    importAbortRef.current = controller;

    setImporting(true);
    setProgressPct(10);
    setProgressLabel(`Risoluzione Scryfall (${liveParsed.entries.length} righe)...`);

    try {
      // Exact printing resolver (id -> set+cn -> name+set -> name + Pass 2 + Pass 3 multilingual!)
      const lookup = await resolveScryfallEntriesBatch(
        liveParsed.entries,
        (done, total) => {
          if (!mountedRef.current || controller.signal.aborted) return;
          const pct = 10 + Math.round((done / Math.max(1, total)) * 70);
          setProgressPct(pct);
          setProgressLabel(`Risoluzione carte su Scryfall (${done}/${total})...`);
        },
        { signal: controller.signal }
      );
      if (!mountedRef.current || controller.signal.aborted) return;

      setProgressPct(85);
      setProgressLabel('Salvataggio su Cloud...');

      if (importDest === 'collection') {
        const albumByLowerName = new Map(
          meta.albums.map((a) => [a.name.trim().toLowerCase(), a.id])
        );
        const fallbackAlbumId = targetAlbum || meta.albums[0]?.id || 'album_main';
        const records: CardRecord[] = liveParsed.entries.map((p) => {
          const sc = findResolvedCard(p, lookup);
          const tags = p.customGroups?.length ? p.customGroups.slice(0, 50) : undefined;
          const safeNotes = p.notes?.trim().slice(0, 2000) || undefined;
          const safeQty = Math.max(1, Math.min(9999, Math.round(Number(p.qty) || 1)));
          const matchedAlbumId = p.albumName
            ? albumByLowerName.get(p.albumName.trim().toLowerCase()) || fallbackAlbumId
            : fallbackAlbumId;
          if (sc) {
            const base = scryfallToCardBase(sc, Boolean(p.foil), meta.priceSettings);
            const finalPrice = base.priceEur > 0 ? base.priceEur : p.priceEur || 0;
            return {
              ...base,
              id: generateId('card'),
              condition: p.condition || 'NM',
              language: p.language || 'IT',
              qty: safeQty,
              priceEur: finalPrice,
              initialPrice: p.priceEur && p.priceEur > 0 ? p.priceEur : finalPrice,
              albumId: matchedAlbumId,
              ...(tags ? { tags } : {}),
              ...(safeNotes ? { notes: safeNotes } : {}),
              addedAt: Date.now(),
            };
          }
          return {
            id: generateId('card'),
            scryfallId: p.scryfallId,
            name: (p.name || 'Carta').trim().slice(0, 200) || 'Carta',
            setCode: (p.setCode || '???').slice(0, 20),
            collectorNumber: p.collectorNumber,
            foil: Boolean(p.foil),
            condition: p.condition || 'NM',
            language: p.language || 'IT',
            qty: safeQty,
            priceEur: p.priceEur || 0,
            initialPrice: p.priceEur || 0,
            albumId: matchedAlbumId,
            ...(tags ? { tags } : {}),
            ...(safeNotes ? { notes: safeNotes } : {}),
            addedAt: Date.now(),
          };
        });
        await addCardsBulk(records);
        addToast(`Importate ${records.length} carte nella Collezione!`, 'success');
      } else {
        const wlId = targetWishlist || meta.wishlists[0]?.id || 'wish_main';
        const items: WishlistRecord[] = liveParsed.entries.map((p) => {
          const sc = findResolvedCard(p, lookup);
          const tags = p.customGroups?.length ? p.customGroups.slice(0, 50) : undefined;
          const safeNotes = p.notes?.trim().slice(0, 2000) || undefined;
          const safeQty = Math.max(1, Math.min(9999, Math.round(Number(p.qty) || 1)));
          if (sc) {
            const base = scryfallToWishlistBase(sc, wlId, safeQty, meta.priceSettings, Boolean(p.foil));
            const finalPrice = base.priceEur > 0 ? base.priceEur : p.priceEur || 0;
            return {
              ...base,
              id: generateId('wish'),
              foil: Boolean(p.foil),
              condition: p.condition || 'NM',
              language: p.language || 'IT',
              priceEur: finalPrice,
              initialPrice: p.priceEur && p.priceEur > 0 ? p.priceEur : finalPrice,
              ...(tags ? { tags } : {}),
              ...(safeNotes ? { notes: safeNotes } : {}),
              addedAt: Date.now(),
            };
          }
          return {
            id: generateId('wish'),
            scryfallId: p.scryfallId,
            name: (p.name || 'Carta').trim().slice(0, 200) || 'Carta',
            setCode: p.setCode?.slice(0, 20),
            collectorNumber: p.collectorNumber,
            foil: Boolean(p.foil),
            condition: p.condition || 'NM',
            language: p.language || 'IT',
            qty: safeQty,
            priceEur: p.priceEur || 0,
            initialPrice: p.priceEur || 0,
            wishlistId: wlId,
            priority: 'media',
            ...(tags ? { tags } : {}),
            ...(safeNotes ? { notes: safeNotes } : {}),
            addedAt: Date.now(),
          };
        });
        await addWishlistBulk(items);
        addToast(`Importate ${items.length} carte nella Wishlist!`, 'success');
      }

      if (mountedRef.current) {
        setProgressPct(100);
        setBulkText('');
        setFileName('');
      }
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      addToast((err as Error).message || 'Errore durante l\'importazione massiva.', 'error');
    } finally {
      if (importAbortRef.current === controller) {
        importAbortRef.current = null;
      }
      if (mountedRef.current) {
        setImporting(false);
        setProgressPct(0);
        setProgressLabel('');
      }
    }
  };

  const readJsonFileAsText = (file: File): Promise<string | null> =>
    new Promise((resolve, reject) => {
      try {
        jsonFileReaderRef.current?.abort();
      } catch {
        // ignore
      }
      const reader = new FileReader();
      jsonFileReaderRef.current = reader;
      reader.onload = () => {
        if (jsonFileReaderRef.current === reader) jsonFileReaderRef.current = null;
        if (!mountedRef.current) {
          resolve(null);
          return;
        }
        resolve(String(reader.result || ''));
      };
      reader.onerror = () => {
        if (jsonFileReaderRef.current === reader) jsonFileReaderRef.current = null;
        if (!mountedRef.current) {
          resolve(null);
          return;
        }
        reject(reader.error || new Error('Errore lettura file'));
      };
      reader.onabort = () => {
        if (jsonFileReaderRef.current === reader) jsonFileReaderRef.current = null;
        resolve(null);
      };
      reader.readAsText(file);
    });

  const handleJsonRestoreFile = async (file: File) => {
    if (anyBusy) return;
    if (file.size > MAX_JSON_BACKUP_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      addToast(
        `File backup JSON troppo grande (${sizeMb} MB — massimo ${MAX_JSON_BACKUP_MB} MB).`,
        'warning'
      );
      return;
    }

    setReadingJson(true);
    // Let the browser paint the loading state before reading & parsing large JSON files
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!mountedRef.current) return;

    let parsed: Record<string, unknown>;
    try {
      const rawText = await readJsonFileAsText(file);
      if (rawText === null || !mountedRef.current) return;
      const cleanText = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
      parsed = JSON.parse(cleanText) as Record<string, unknown>;
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof RangeError) {
        addToast(
          'Memoria del browser insufficiente per aprire questo file JSON così grande.',
          'error'
        );
      } else if (err instanceof SyntaxError) {
        addToast('File JSON non valido o corrotto.', 'error');
      } else {
        addToast('Errore lettura file backup JSON.', 'error');
      }
      return;
    } finally {
      if (mountedRef.current) setReadingJson(false);
    }

    if (!mountedRef.current) return;
    const validation = validateBackupPayload(parsed);
    if (!validation.valid) {
      addToast(validation.reason || 'File JSON non riconosciuto come backup Arcane Vault.', 'error');
      return;
    }
    const colCnt = Array.isArray(parsed.collection) ? parsed.collection.length : 0;
    const wishCnt = Array.isArray(parsed.wishlist) ? parsed.wishlist.length : 0;
    const deckCnt = Array.isArray(parsed.decks) ? parsed.decks.length : 0;
    const sizeLabel =
      file.size >= 1024 * 1024 ? ` — ${(file.size / (1024 * 1024)).toFixed(1)} MB` : '';

    setConfirmState({
      title: 'Ripristina Backup JSON',
      message: `Ripristinare "${file.name}" (${colCnt} carte, ${wishCnt} wishlist, ${deckCnt} mazzi${sizeLabel})? I dati attuali del tuo Vault verranno sostituiti con quelli del file JSON.`,
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        setRestoringJson(true);
        setRestoreProgressPct(5);
        setRestoreProgressLabel('Preparazione ripristino...');
        try {
          const res = await restoreJsonBackup(parsed, (pct, label) => {
            if (!mountedRef.current) return;
            setRestoreProgressPct(pct);
            setRestoreProgressLabel(label);
          });
          addToast(
            `Backup ripristinato! ${res.cards} carte, ${res.wishlist} wishlist, ${res.decks} mazzi.`,
            'success'
          );
        } catch (err) {
          addToast((err as Error).message || 'Errore durante il ripristino del backup JSON.', 'error');
        } finally {
          if (mountedRef.current) {
            setRestoringJson(false);
            setRestoreProgressPct(0);
            setRestoreProgressLabel('');
          }
        }
      },
    });
  };

  const handleExportJsonBackup = () => {
    const payload = {
      version: '2.0',
      exportedAt: new Date().toISOString(),
      meta,
      collection,
      wishlist,
      decks,
    };
    const compactJson = collection.length + wishlist.length > 1500 || decks.length > 15;
    downloadTextFile(
      `arcane-vault-v2-backup-${new Date().toISOString().slice(0, 10)}.json`,
      compactJson ? JSON.stringify(payload) : JSON.stringify(payload, null, 2),
      'application/json'
    );
    addToast('Backup JSON scaricato!', 'success');
  };

  const handleExportCsv = () => {
    downloadTextFile(
      `arcane-vault-collezione-${new Date().toISOString().slice(0, 10)}.csv`,
      exportCollectionToCsv(collection, meta.albums),
      'text/csv;charset=utf-8'
    );
    addToast('Collezione esportata in CSV (con Lingua e Album)!', 'success');
  };

  return (
    <div className="space-y-6">
      <div className="vault-panel rounded-2xl p-5">
        <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
          <ArrowLeftRight className="w-6 h-6 text-indigo-400" /> Importa, Esporta &amp; Backup
        </h1>
        <p className="text-xs text-slate-400 mt-1">
          Importa collezioni o wishlist da CSV/TXT con drag &amp; drop, esporta in CSV o ripristina backup JSON v1/v2.
        </p>
      </div>

      {/* Bulk CSV/TXT Import & Backup/Restore */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <form onSubmit={handleBulkImport} className="vault-panel rounded-2xl p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Upload className="w-4 h-4 text-emerald-400 shrink-0" /> Importazione Massiva (CSV / TXT)
            </h2>
            <button
              type="button"
              onClick={() => downloadTextFile('esempio-arcane-vault.csv', SAMPLE_COLLECTION_CSV, 'text/csv')}
              className="text-[11px] text-indigo-300 hover:underline cursor-pointer mobile-tablet:py-1.5 mobile-tablet:px-2"
            >
              ↓ Scarica CSV di esempio
            </button>
          </div>

          {/* Destination Selector: Collection (Album) OR Wishlist */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={destSelectId} className="block text-slate-400 mb-1">Destinazione</label>
              <select
                id={destSelectId}
                aria-label="Destinazione importazione"
                disabled={anyBusy}
                value={importDest}
                onChange={(e) => setImportDest(e.target.value as typeof importDest)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
              >
                <option value="collection">📚 Collezione (Album)</option>
                <option value="wishlist">⭐ Wishlist</option>
              </select>
            </div>

            <div>
              <label htmlFor={targetSelectId} className="block text-slate-400 mb-1">
                {importDest === 'collection' ? 'Album Target' : 'Wishlist Target'}
              </label>
              {importDest === 'collection' ? (
                <select
                  id={targetSelectId}
                  aria-label="Album di destinazione per l'importazione"
                  disabled={anyBusy}
                  value={targetAlbum}
                  onChange={(e) => setTargetAlbum(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
                >
                  {meta.albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.icon || '📚'} {a.name}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  id={targetSelectId}
                  aria-label="Wishlist di destinazione per l'importazione"
                  disabled={anyBusy}
                  value={targetWishlist}
                  onChange={(e) => setTargetWishlist(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
                >
                  {meta.wishlists.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.icon || '⭐'} {w.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Drag & Drop Zone */}
          <label
            onDragOver={(e) => {
              e.preventDefault();
              if (!anyBusy) setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (anyBusy) return;
              const f = e.dataTransfer.files?.[0];
              if (f) readFileIntoImport(f);
            }}
            className={`block p-5 rounded-2xl border-2 border-dashed text-center transition focus-within:ring-2 focus-within:ring-indigo-400 ${
              anyBusy
                ? 'border-slate-800 bg-slate-900/40 opacity-50 pointer-events-none'
                : dragOver
                ? 'border-indigo-400 bg-indigo-500/15 cursor-pointer'
                : 'border-slate-700 hover:border-indigo-500/60 bg-slate-900/60 cursor-pointer'
            }`}
          >
            <input
              type="file"
              aria-label="Seleziona file CSV o TXT da importare"
              accept=".csv,.txt,.dec,text/csv,text/plain"
              disabled={anyBusy}
              onChange={(e) => {
                if (e.target.files?.[0]) readFileIntoImport(e.target.files[0]);
                e.target.value = '';
              }}
              className="sr-only"
            />
            <FolderUp className="w-6 h-6 text-indigo-300 mx-auto mb-1.5" />
            <div className="font-semibold text-slate-200">
              {fileName
                ? `📄 ${fileName}`
                : isTouchDevice
                ? 'Tocca qui per scegliere un file .CSV / .TXT dal dispositivo'
                : 'Trascina qui un file .CSV / .TXT oppure clicca per selezionarlo'}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Compatibile con ManaBox, Moxfield, Cardmarket, TCGplayer, Dragon Shield, Archidekt
            </div>
          </label>

          <textarea
            rows={6}
            aria-label="Incolla lista carte in formato CSV o TXT"
            disabled={anyBusy}
            value={bulkText}
            onChange={(e) => {
              const nextVal = e.target.value;
              if (
                nextVal.length * 4 > MAX_IMPORT_FILE_BYTES &&
                new Blob([nextVal]).size > MAX_IMPORT_FILE_BYTES
              ) {
                addToast('Testo incollato troppo grande (limite massimo 10 MB).', 'error');
                return;
              }
              if (fileName) setFileName('');
              setBulkText(nextVal);
            }}
            placeholder={`Oppure incolla qui CSV o lista carte...\nEs:\n1 Atraxa, Praetors' Voice (2XM)\n2 Sol Ring (CMM) *F*`}
            className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100 disabled:opacity-50"
          />

          {/* Pre-Import Preview Box */}
          {parsedPreview && parsedPreview.entries.length > 0 && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-1 text-[11px] text-emerald-100">
              <div>
                ✓ Riconosciute <strong>{parsedPreview.entries.length}</strong> carte ({parsedPreview.isCsv ? 'CSV' : 'Lista TXT'})
                {parsedPreview.recognizedCols.length > 0 && (
                  <span className="text-emerald-300"> — Colonne: {parsedPreview.recognizedCols.join(', ')}</span>
                )}
              </div>
              <div className="text-slate-300 font-mono text-[10px]">
                Anteprima:{' '}
                {parsedPreview.entries
                  .slice(0, 3)
                  .map((e) => `${e.qty}x ${e.name}${e.setCode ? ` (${e.setCode})` : ''}`)
                  .join(' • ')}
              </div>
            </div>
          )}

          {/* Visual Progress Bar */}
          {importing && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px] text-indigo-200">
                <span className="min-w-0 truncate">{progressLabel}</span>
                <span className="shrink-0 font-mono">{progressPct}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Avanzamento importazione carte"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
                className="h-2 rounded-full bg-slate-800 overflow-hidden"
              >
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={anyBusy || !parsedPreview?.entries.length}
            className="px-4 py-2.5 phone:w-full phone:justify-center rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {importing
              ? 'Importazione in corso...'
              : `Importa in ${importDest === 'collection' ? 'Collezione' : 'Wishlist'}`}
          </button>
        </form>

        {/* Right Column: Export, JSON Backup Restore & Danger Zone */}
        <div className="space-y-5">
          <section className="vault-panel rounded-2xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Download className="w-4 h-4 text-sky-400" /> Esporta & Ripristina Backup
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                disabled={anyBusy}
                onClick={handleExportJsonBackup}
                className="p-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-left space-y-1 cursor-pointer disabled:opacity-50"
              >
                <div className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                  <FileJson className="w-4 h-4" /> Esporta Backup JSON
                </div>
                <div className="text-[11px] text-slate-400">
                  Collezione + Mazzi + Wishlist + Storico (contiene dati profilo: non condividere pubblicamente)
                </div>
              </button>

              <label
                className={`p-3.5 rounded-xl bg-slate-900 border border-indigo-500/40 text-left space-y-1 block focus-within:ring-2 focus-within:ring-indigo-400 ${
                  anyBusy ? 'opacity-50 pointer-events-none' : 'hover:bg-slate-800 cursor-pointer'
                }`}
              >
                <input
                  type="file"
                  aria-label="Seleziona file di backup JSON da ripristinare"
                  accept=".json,application/json"
                  disabled={anyBusy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleJsonRestoreFile(f);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
                <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                  {readingJson || restoringJson ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FolderUp className="w-4 h-4" />
                  )}
                  {readingJson
                    ? 'Lettura file JSON...'
                    : restoringJson
                    ? 'Ripristino in corso...'
                    : 'Ripristina da JSON'}
                </div>
                <div className="text-[11px] text-slate-400">
                  Importa backup JSON v1 o v2 completo (fino a {MAX_JSON_BACKUP_MB} MB)
                </div>
              </label>

              {restoringJson && (
                <div className="sm:col-span-2 space-y-1 pt-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-amber-200">
                    <span className="min-w-0 truncate">{restoreProgressLabel || 'Ripristino in corso...'}</span>
                    <span className="shrink-0 font-mono">{restoreProgressPct}%</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Avanzamento ripristino backup JSON"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={restoreProgressPct}
                    className="h-2 rounded-full bg-slate-800 overflow-hidden"
                  >
                    <div
                      className="h-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-200"
                      style={{ width: `${restoreProgressPct}%` }}
                    />
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={anyBusy}
                onClick={handleExportCsv}
                className="sm:col-span-2 p-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 border border-slate-700 text-left space-y-1 cursor-pointer"
              >
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4" /> Esporta Collezione CSV (incl. Lingua &amp; Album)
                </div>
                <div className="text-[11px] text-slate-400">
                  Compatibile con Excel, Moxfield, ManaBox e Cardmarket
                </div>
              </button>
            </div>
          </section>

          {/* Demo & Danger Zone */}
          <section className="vault-panel rounded-2xl p-5 space-y-3 border-rose-500/20">
            <h2 className="font-display text-sm font-bold text-slate-200">Strumenti Rapidi &amp; Reset</h2>
            <div className="flex flex-wrap gap-2 mobile-tablet:gap-3 text-xs">
              <button
                type="button"
                disabled={anyBusy}
                onClick={() =>
                  setConfirmState({
                    title: 'Carica Dati Demo',
                    message: 'Aggiungere le carte, wishlist e il mazzo Atraxa dimostrativi al tuo Vault attuale?',
                    danger: false,
                    onConfirm: async () => {
                      setConfirmState(null);
                      setActionBusy(true);
                      try {
                        await loadDemoDataIntoVault();
                      } catch (err) {
                        addToast((err as Error).message || 'Errore caricamento dati demo.', 'error');
                      } finally {
                        if (mountedRef.current) setActionBusy(false);
                      }
                    },
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/35 disabled:opacity-50 border border-indigo-500/35 text-indigo-200 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> Carica Dati Demo
              </button>

              <button
                type="button"
                disabled={anyBusy}
                onClick={() =>
                  setConfirmState({
                    title: 'Svuota Intera Collezione',
                    message: 'ATTENZIONE: vuoi eliminare TUTTE le carte della tua collezione? (Consigliato scaricare prima un Backup JSON!)',
                    danger: true,
                    onConfirm: async () => {
                      setConfirmState(null);
                      setActionBusy(true);
                      try {
                        await clearAllCollection();
                        addToast('Collezione svuotata.', 'info');
                      } catch (err) {
                        addToast((err as Error).message || 'Errore svuotamento collezione.', 'error');
                      } finally {
                        if (mountedRef.current) setActionBusy(false);
                      }
                    },
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-500/35 text-rose-300 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Svuota Collezione
              </button>
            </div>
          </section>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        danger={confirmState?.danger ?? true}
        confirmLabel="Conferma"
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};
