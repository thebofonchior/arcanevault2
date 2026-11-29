import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CloudDownload,
  Upload,
  Download,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  FileJson,
  FileSpreadsheet,
  FolderUp,
  Trash2,
  Sparkles,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { LEGACY_V1_DEFAULT_VAULT_ID } from '../lib/firebase';
import { migrateLegacyV1VaultToUser } from '../lib/firestoreVault';
import {
  SAMPLE_COLLECTION_CSV,
  exportCollectionToCsv,
  parseImportContentAuto,
} from '../lib/parsers';
import {
  findResolvedCard,
  resolveScryfallEntriesBatch,
  scryfallToCardBase,
  scryfallToWishlistBase,
} from '../lib/scryfall';
import { downloadTextFile, generateId } from '../lib/mtgUtils';
import type { CardRecord, WishlistRecord } from '../types/mtg';
import { ConfirmModal } from '../components/ConfirmModal';

export const ImportExportPage: React.FC = () => {
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);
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

  // Legacy v1 Migration
  const [legacyVaultId, setLegacyVaultId] = useState(LEGACY_V1_DEFAULT_VAULT_ID);
  const [migrating, setMigrating] = useState(false);
  const [migResult, setMigResult] = useState<string | null>(null);

  // Bulk CSV/TXT Import (Destination: Collection OR Wishlist + Drag & Drop + Visual Progress!)
  const [importDest, setImportDest] = useState<'collection' | 'wishlist'>('collection');
  const [targetAlbum, setTargetAlbum] = useState(meta.albums[0]?.id || 'album_main');
  const [targetWishlist, setTargetWishlist] = useState(meta.wishlists[0]?.id || 'wish_main');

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
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');

  // Confirm modal (JSON Restore / Clear / Load Demo)
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  const parsedPreview = useMemo(() => {
    if (!bulkText.trim()) return null;
    return parseImportContentAuto(bulkText, fileName);
  }, [bulkText, fileName]);

  const handleMigrateV1 = async () => {
    if (!user) {
      addToast('Accedi con il tuo account Firebase (non Demo) per migrare i dati dal vecchio Arcane Vault v1.', 'warning');
      return;
    }
    setMigrating(true);
    setMigResult(null);
    try {
      const res = await migrateLegacyV1VaultToUser(user.uid, legacyVaultId, meta);
      const summary = `Migrazione completata! Importate ${res.cardsCount} carte, ${res.wishlistCount} wishlist, ${res.decksCount} mazzi e ${res.albumsCount} album nel tuo account personale.`;
      setMigResult(summary);
      addToast(summary, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante la migrazione da v1', 'error');
    } finally {
      setMigrating(false);
    }
  };

  const readFileIntoImport = (file: File) => {
    setFileName(file.name);
    const r = new FileReader();
    r.onload = () => setBulkText(String(r.result || ''));
    r.readAsText(file);
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedPreview || !parsedPreview.entries.length) {
      addToast('Nessuna carta riconosciuta nel testo o file.', 'warning');
      return;
    }

    setImporting(true);
    setProgressPct(10);
    setProgressLabel(`Risoluzione Scryfall (${parsedPreview.entries.length} righe)...`);

    try {
      // Exact printing resolver (id -> set+cn -> name+set -> name + Pass 2 + Pass 3 multilingual!)
      const lookup = await resolveScryfallEntriesBatch(parsedPreview.entries, (done, total) => {
        const pct = 10 + Math.round((done / Math.max(1, total)) * 70);
        setProgressPct(pct);
        setProgressLabel(`Risoluzione carte su Scryfall (${done}/${total})...`);
      });

      setProgressPct(85);
      setProgressLabel('Salvataggio su Cloud...');

      if (importDest === 'collection') {
        const records: CardRecord[] = parsedPreview.entries.map((p) => {
          const sc = findResolvedCard(p, lookup);
          if (sc) {
            const base = scryfallToCardBase(sc, Boolean(p.foil), meta.priceSettings);
            const finalPrice = base.priceEur > 0 ? base.priceEur : p.priceEur || 0;
            return {
              ...base,
              id: generateId('card'),
              condition: p.condition || 'NM',
              language: p.language || 'IT',
              qty: p.qty,
              priceEur: finalPrice,
              initialPrice: p.priceEur && p.priceEur > 0 ? p.priceEur : finalPrice,
              albumId: targetAlbum || meta.albums[0]?.id || 'album_main',
              addedAt: Date.now(),
            };
          }
          return {
            id: generateId('card'),
            name: p.name,
            setCode: p.setCode || '???',
            collectorNumber: p.collectorNumber,
            foil: Boolean(p.foil),
            condition: p.condition || 'NM',
            language: p.language || 'IT',
            qty: p.qty,
            priceEur: p.priceEur || 0,
            initialPrice: p.priceEur || 0,
            albumId: targetAlbum || meta.albums[0]?.id || 'album_main',
            addedAt: Date.now(),
          };
        });
        await addCardsBulk(records);
        addToast(`Importate ${records.length} carte nella Collezione!`, 'success');
      } else {
        const wlId = targetWishlist || meta.wishlists[0]?.id || 'wish_main';
        const items: WishlistRecord[] = parsedPreview.entries.map((p) => {
          const sc = findResolvedCard(p, lookup);
          if (sc) {
            const base = scryfallToWishlistBase(sc, wlId, p.qty, meta.priceSettings);
            const finalPrice = base.priceEur > 0 ? base.priceEur : p.priceEur || 0;
            return {
              ...base,
              id: generateId('wish'),
              foil: Boolean(p.foil),
              condition: p.condition || 'NM',
              language: p.language || 'IT',
              priceEur: finalPrice,
              initialPrice: p.priceEur && p.priceEur > 0 ? p.priceEur : finalPrice,
              addedAt: Date.now(),
            };
          }
          return {
            id: generateId('wish'),
            name: p.name,
            setCode: p.setCode,
            foil: Boolean(p.foil),
            condition: p.condition || 'NM',
            language: p.language || 'IT',
            qty: p.qty,
            priceEur: p.priceEur || 0,
            initialPrice: p.priceEur || 0,
            wishlistId: wlId,
            priority: 'media',
            addedAt: Date.now(),
          };
        });
        await addWishlistBulk(items);
        addToast(`Importate ${items.length} carte nella Wishlist!`, 'success');
      }

      setProgressPct(100);
      setBulkText('');
      setFileName('');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante l\'importazione massiva.', 'error');
    } finally {
      setImporting(false);
      setProgressPct(0);
      setProgressLabel('');
    }
  };

  const handleJsonRestoreFile = (file: File) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const parsed = JSON.parse(String(r.result || '{}')) as Record<string, unknown>;
        setConfirmState({
          title: 'Ripristina Backup JSON',
          message: `Vuoi ripristinare il backup "${file.name}"? I dati attuali del tuo Vault verranno sostituiti con quelli del file JSON (supporta sia backup v1 che v2).`,
          danger: true,
          onConfirm: async () => {
            setConfirmState(null);
            const res = await restoreJsonBackup(parsed);
            addToast(
              `Backup ripristinato! ${res.cards} carte, ${res.wishlist} wishlist, ${res.decks} mazzi.`,
              'success'
            );
          },
        });
      } catch {
        addToast('File JSON non valido.', 'error');
      }
    };
    r.readAsText(file);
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
    downloadTextFile(
      `arcane-vault-v2-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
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
          <ArrowLeftRight className="w-6 h-6 text-indigo-400" /> Importa, Esporta & Migrazione v1
        </h1>
        <p className="text-xs text-slate-400 mt-1">
          Importa collezioni o wishlist da CSV/TXT con drag &amp; drop, ripristina backup JSON v1/v2 o migra dal cloud v1 in 1 clic.
        </p>
      </div>

      {/* 1-Click Legacy v1 Migration Banner */}
      <section className="vault-panel rounded-2xl p-5 border-indigo-500/40 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold text-indigo-200 flex items-center gap-2">
              <CloudDownload className="w-5 h-5 text-indigo-400" /> Migra dal vecchio Arcane Vault v1
            </h2>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              Copia automaticamente tutte le carte (anche archivi v1 chunkati), album, wishlist, storico valori e mazzi da{' '}
              <code className="text-indigo-300">archivio_principale</code> nel tuo nuovo archivio privato 2.0 senza modificare il vecchio v1.
            </p>
          </div>
          {meta.migratedFromV1 && (
            <span className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-semibold flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> Già migrato
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={legacyVaultId}
            onChange={(e) => setLegacyVaultId(e.target.value)}
            placeholder="ID Archivio v1 (default: archivio_principale)"
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white w-64"
          />
          <button
            type="button"
            disabled={migrating || isDemo}
            onClick={handleMigrateV1}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {migrating ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudDownload className="w-4 h-4" />}
            {migrating ? 'Migrazione in corso...' : 'Avvia Migrazione 1-Clic'}
          </button>
          {isDemo && (
            <span className="text-[11px] text-amber-300">
              Accedi con Email o Google per migrare i tuoi dati reali da Firestore.
            </span>
          )}
        </div>

        {migResult && (
          <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200">
            {migResult}
          </div>
        )}
      </section>

      {/* Bulk CSV/TXT Import & Backup/Restore */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <form onSubmit={handleBulkImport} className="vault-panel rounded-2xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Upload className="w-4 h-4 text-emerald-400" /> Importazione Massiva (CSV / TXT)
            </h2>
            <button
              type="button"
              onClick={() => downloadTextFile('esempio-arcane-vault.csv', SAMPLE_COLLECTION_CSV, 'text/csv')}
              className="text-[11px] text-indigo-300 hover:underline cursor-pointer"
            >
              ↓ Scarica CSV di esempio
            </button>
          </div>

          {/* Destination Selector: Collection (Album) OR Wishlist */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Destinazione</label>
              <select
                value={importDest}
                onChange={(e) => setImportDest(e.target.value as typeof importDest)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              >
                <option value="collection">📚 Collezione (Album)</option>
                <option value="wishlist">⭐ Wishlist</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">
                {importDest === 'collection' ? 'Album Target' : 'Wishlist Target'}
              </label>
              {importDest === 'collection' ? (
                <select
                  value={targetAlbum}
                  onChange={(e) => setTargetAlbum(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  {meta.albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.icon || '📚'} {a.name}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  value={targetWishlist}
                  onChange={(e) => setTargetWishlist(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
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
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) readFileIntoImport(f);
            }}
            className={`block p-5 rounded-2xl border-2 border-dashed text-center cursor-pointer transition ${
              dragOver
                ? 'border-indigo-400 bg-indigo-500/15'
                : 'border-slate-700 hover:border-indigo-500/60 bg-slate-900/60'
            }`}
          >
            <input
              type="file"
              accept=".csv,.txt,.dec"
              onChange={(e) => e.target.files?.[0] && readFileIntoImport(e.target.files[0])}
              className="hidden"
            />
            <FolderUp className="w-6 h-6 text-indigo-300 mx-auto mb-1.5" />
            <div className="font-semibold text-slate-200">
              {fileName ? `📄 ${fileName}` : 'Trascina qui un file .CSV / .TXT oppure clicca per selezionarlo'}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Compatibile con ManaBox, Moxfield, Cardmarket, TCGplayer, Dragon Shield, Archidekt
            </div>
          </label>

          <textarea
            rows={6}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={`Oppure incolla qui CSV o lista carte...\nEs:\n1 Atraxa, Praetors' Voice (2XM)\n2 Sol Ring (CMM) *F*`}
            className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100"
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
              <div className="flex justify-between text-[11px] text-indigo-200">
                <span>{progressLabel}</span>
                <span>{progressPct}%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={importing || !parsedPreview?.entries.length}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {importing
              ? 'Importazione in corso...'
              : `Importa in ${importDest === 'collection' ? 'Collezione' : 'Wishlist'}`}
          </button>
        </form>

        {/* Right Column: Export, JSON Backup Restore, Danger Zone & Firebase Checklist */}
        <div className="space-y-5">
          <section className="vault-panel rounded-2xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Download className="w-4 h-4 text-sky-400" /> Esporta & Ripristina Backup
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={handleExportJsonBackup}
                className="p-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-left space-y-1 cursor-pointer"
              >
                <div className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                  <FileJson className="w-4 h-4" /> Esporta Backup JSON
                </div>
                <div className="text-[11px] text-slate-400">
                  Collezione + Mazzi + Wishlist + Storico
                </div>
              </button>

              <label className="p-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-indigo-500/40 text-left space-y-1 cursor-pointer block">
                <input
                  type="file"
                  accept=".json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleJsonRestoreFile(f);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                  <FolderUp className="w-4 h-4" /> Ripristina da JSON
                </div>
                <div className="text-[11px] text-slate-400">
                  Importa backup JSON v1 o v2 completo
                </div>
              </label>

              <button
                type="button"
                onClick={handleExportCsv}
                className="sm:col-span-2 p-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-left space-y-1 cursor-pointer"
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
            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    title: 'Carica Dati Demo',
                    message: 'Aggiungere le carte, wishlist e il mazzo Atraxa dimostrativi al tuo Vault attuale?',
                    danger: false,
                    onConfirm: async () => {
                      setConfirmState(null);
                      await loadDemoDataIntoVault();
                    },
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/35 text-indigo-200 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> Carica Dati Demo
              </button>

              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    title: 'Svuota Intera Collezione',
                    message: 'ATTENZIONE: vuoi eliminare TUTTE le carte della tua collezione? (Consigliato scaricare prima un Backup JSON!)',
                    danger: true,
                    onConfirm: async () => {
                      setConfirmState(null);
                      await clearAllCollection();
                      addToast('Collezione svuotata.', 'info');
                    },
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Svuota Collezione
              </button>
            </div>
          </section>

          <section className="vault-panel rounded-2xl p-5 space-y-2.5 border-emerald-500/20">
            <h2 className="font-display text-sm font-bold text-emerald-300 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" /> Checklist Firebase Multi-Utente
            </h2>
            <ol className="text-xs text-slate-300 space-y-1.5 list-decimal pl-4 leading-relaxed">
              <li>
                Su <strong>Firebase Console → Authentication → Sign-in method</strong> abilita <strong>Email/Password</strong> e <strong>Google</strong>.
              </li>
              <li>
                Su <strong>Firestore Database → Rules</strong> pubblica il file <code className="text-indigo-300">firestore.rules</code> del progetto v2.
              </li>
              <li>
                Per pubblicare online gratuitamente su Firebase Hosting: <code className="text-emerald-300">npx.cmd firebase-tools deploy</code>.
              </li>
            </ol>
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
