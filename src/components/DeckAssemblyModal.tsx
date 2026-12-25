import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Layers,
  Loader2,
  Star,
  AlertTriangle,
  X,
} from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import { useDeviceMode } from '../lib/useDeviceMode';
import { ACCENT_COLORS, formatEur, resolveColorHex } from '../lib/mtgUtils';
import { flattenFolderTreeOptions, getFolderPathLabel } from '../lib/folderTree';
import { planDeckAssemblyFromCollection } from '../lib/deckCollectionSync';

export interface DeckAssemblyModalProps {
  open: boolean;
  deck: DeckRecord;
  onClose: () => void;
  onCompleted?: (result: {
    albumId: string;
    albumName: string;
    movedCopies: number;
    missingCopies: number;
    wishlistAddedCount: number;
  }) => void;
}

/**
 * Native `<dialog className="vault-modal">` modal allowing a player to physically
 * assemble a deck from their collection into a dedicated (new or existing) collection album/subfolder,
 * moving exact printings first (atomically splitting/merging stacks) and optionally adding missing cards to Wishlist.
 */
export const DeckAssemblyModal: React.FC<DeckAssemblyModalProps> = ({
  open,
  deck,
  onClose,
  onCompleted,
}) => {
  const albums = useVaultStore((s) => s.meta.albums);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const collection = useVaultStore((s) => s.collection);
  const decks = useVaultStore((s) => s.decks);
  const assembleDeckToAlbum = useVaultStore((s) => s.assembleDeckToAlbum);
  const addToast = useVaultStore((s) => s.addToast);
  const tradeBinderAlbumId = useFriendsStore((s) =>
    s.myProfile?.shareTradeBinder ? s.myProfile.tradeBinderAlbumId : undefined
  );
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();

  const atAlbumLimit = albums.length >= 100;
  const linkedAlbum = useMemo(
    () => (deck.linkedAlbumId ? albums.find((a) => a.id === deck.linkedAlbumId) || null : null),
    [albums, deck.linkedAlbumId]
  );

  const [albumMode, setAlbumMode] = useState<'new' | 'existing'>(
    linkedAlbum || atAlbumLimit ? 'existing' : 'new'
  );
  const [existingAlbumId, setExistingAlbumId] = useState<string>(linkedAlbum?.id || albums[0]?.id || '');
  const [newName, setNewName] = useState<string>(deck.name);
  const [newParentId, setNewParentId] = useState<string>('');
  const [newColor, setNewColor] = useState<string>('#6366f1');
  const [includeSideboard, setIncludeSideboard] = useState<boolean>((deck.sideboard?.length || 0) > 0);
  const [addMissingToWishlist, setAddMissingToWishlist] = useState<boolean>(false);
  const [targetWishlistId, setTargetWishlistId] = useState<string>(wishlists[0]?.id || 'wish_main');
  const [showMovesDetail, setShowMovesDetail] = useState<boolean>(false);
  const [showMissingDetail, setShowMissingDetail] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const mountedRef = useRef(true);
  const wasOpenRef = useRef(false);
  const createdAlbumIdRef = useRef<string | null>(null);
  const titleId = useId();
  const albumNameId = useId();
  const parentSelectId = useId();
  const existingSelectId = useId();
  const wishlistSelectId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Initialize form defaults ONLY when opening (transition false -> true) or switching deck while idle
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      createdAlbumIdRef.current = null;
      return;
    }
    if (wasOpenRef.current && busy) return;
    wasOpenRef.current = true;
    createdAlbumIdRef.current = null;
    const latestAlbums = useVaultStore.getState().meta.albums;
    const latestWishlists = useVaultStore.getState().meta.wishlists;
    const linked = deck.linkedAlbumId
      ? latestAlbums.find((a) => a.id === deck.linkedAlbumId) || null
      : null;
    const limitReached = latestAlbums.length >= 100;
    setAlbumMode(linked || limitReached ? 'existing' : 'new');
    // Prefer a non-album_main album when defaulting existing selection if possible
    const nonMain = latestAlbums.find((a) => a.id !== 'album_main');
    setExistingAlbumId(linked?.id || nonMain?.id || latestAlbums[0]?.id || '');
    setNewName(deck.name);
    setNewParentId('');
    setNewColor('#6366f1');
    setIncludeSideboard((deck.sideboard?.length || 0) > 0);
    setAddMissingToWishlist(false);
    setTargetWishlistId(latestWishlists[0]?.id || 'wish_main');
    setShowMovesDetail(false);
    setShowMissingDetail(false);
    setBusy(false);
  }, [open, deck.id]);

  // Keep selected IDs valid if remote snapshots delete an album or wishlist while the modal is open
  useEffect(() => {
    if (!open || busy) return;
    if (existingAlbumId && !albums.some((a) => a.id === existingAlbumId)) {
      setExistingAlbumId(albums[0]?.id || '');
    }
    if (newParentId && !albums.some((a) => a.id === newParentId)) {
      setNewParentId('');
    }
    if (atAlbumLimit && albumMode === 'new' && !createdAlbumIdRef.current) {
      setAlbumMode('existing');
    }
  }, [open, busy, albums, existingAlbumId, newParentId, atAlbumLimit, albumMode]);

  useEffect(() => {
    if (!open || busy) return;
    if (targetWishlistId && !wishlists.some((w) => w.id === targetWishlistId)) {
      setTargetWishlistId(wishlists[0]?.id || 'wish_main');
    }
  }, [open, busy, wishlists, targetWishlistId]);

  // Manage native top-layer <dialog> lifecycle
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // Ignore if already open
        }
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  const albumOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);

  const otherDeckAlbumIds = useMemo(
    () =>
      new Set(
        decks
          .filter(
            (d) =>
              d.id !== deck.id &&
              d.linkedAlbumId &&
              (albumMode === 'new' || d.linkedAlbumId !== existingAlbumId)
          )
          .map((d) => d.linkedAlbumId!)
      ),
    [decks, deck.id, albumMode, existingAlbumId]
  );

  const plan = useMemo(() => {
    if (!open) return null;
    return planDeckAssemblyFromCollection({
      deck,
      collection,
      targetAlbumId: albumMode === 'existing' ? existingAlbumId : null,
      otherDeckAlbumIds,
      includeSideboard,
    });
  }, [open, deck, collection, albumMode, existingAlbumId, otherDeckAlbumIds, includeSideboard]);

  const selectedExistingAlbum = useMemo(
    () => (albumMode === 'existing' ? albums.find((a) => a.id === existingAlbumId) || null : null),
    [albumMode, albums, existingAlbumId]
  );

  const unrelatedCardsInExistingAlbum = useMemo(() => {
    if (!selectedExistingAlbum || !plan) return 0;
    const totalInAlbum = collection
      .filter((c) => c.albumId === selectedExistingAlbum.id)
      .reduce((sum, c) => sum + (c.qty || 1), 0);
    return Math.max(0, totalInAlbum - plan.alreadyInTargetCopies);
  }, [selectedExistingAlbum, plan, collection]);

  const existingAlbumWarning = useMemo(() => {
    if (!selectedExistingAlbum) return null;
    if (selectedExistingAlbum.id === 'album_main') {
      return `Attenzione: stai collegando il mazzo direttamente a "${selectedExistingAlbum.name}". Se in futuro userai "Smonta Mazzo", sposterai tutte le carte presenti in questo album. Ti consigliamo invece di creare una cartella dedicata per il mazzo.`;
    }
    const otherLinkedDeck = decks.find(
      (d) => d.id !== deck.id && d.linkedAlbumId === selectedExistingAlbum.id
    );
    if (otherLinkedDeck) {
      return `Attenzione: "${selectedExistingAlbum.name}" è già collegata al mazzo "${otherLinkedDeck.name}". Collegarla anche a questo mazzo mescolerà le loro carte fisiche nella stessa cartella.`;
    }
    if (tradeBinderAlbumId && selectedExistingAlbum.id === tradeBinderAlbumId) {
      return `Attenzione: "${selectedExistingAlbum.name}" è il tuo Trade Binder condiviso con gli Amici. Spostare qui le carte del mazzo le renderà visibili come carte scambiabili.`;
    }
    if (unrelatedCardsInExistingAlbum > 0 && selectedExistingAlbum.id !== deck.linkedAlbumId) {
      return `Questa cartella contiene già ${unrelatedCardsInExistingAlbum} copie estranee al mazzo: un futuro "Smonta Mazzo" sposterebbe tutte le carte contenute nell’album.`;
    }
    return null;
  }, [selectedExistingAlbum, decks, deck.id, tradeBinderAlbumId, unrelatedCardsInExistingAlbum, deck.linkedAlbumId]);

  const fromOtherDecksCount = useMemo(
    () => (plan ? plan.moves.filter((m) => m.fromOtherDeckAlbum).reduce((s, m) => s + m.moveQty, 0) : 0),
    [plan]
  );

  const missingEur = useMemo(
    () =>
      plan
        ? plan.missing.reduce((sum, m) => sum + (m.card.priceEur || 0) * m.missingQty, 0)
        : 0,
    [plan]
  );

  const selectedWishlistName = useMemo(
    () => wishlists.find((w) => w.id === targetWishlistId)?.name || wishlists[0]?.name || 'Wishlist',
    [wishlists, targetWishlistId]
  );

  const handleCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
    if (!busy) onClose();
  };

  // Sync React state if browser CloseWatcher / double-Esc forcibly closes native <dialog>
  const handleNativeClose = () => {
    if (busy) {
      const dlg = dialogRef.current;
      if (dlg && !dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // Fallback if cannot reopen
        }
      }
      return;
    }
    if (open) onClose();
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialogRef.current && isMobileOrTablet && !busy) {
      onClose();
    }
  };

  const handleConfirm = async (withWishlistOverride?: boolean) => {
    if (busy) return;
    // Reuse album already created on a previous attempt if step 3/5 failed (retry safety)
    const retryAlbumId =
      albumMode === 'new' &&
      createdAlbumIdRef.current &&
      useVaultStore.getState().meta.albums.some((a) => a.id === createdAlbumIdRef.current)
        ? createdAlbumIdRef.current
        : null;

    if (albumMode === 'new' && !retryAlbumId && !newName.trim()) {
      addToast('Inserisci un nome per la cartella del mazzo.', 'warning');
      return;
    }
    if (albumMode === 'existing' && !existingAlbumId) {
      addToast('Seleziona un album di destinazione.', 'warning');
      return;
    }
    const wantWishlist = withWishlistOverride ?? addMissingToWishlist;
    const albumsBefore = new Set(useVaultStore.getState().meta.albums.map((a) => a.id));
    setBusy(true);
    try {
      const res = await assembleDeckToAlbum({
        deckId: deck.id,
        targetAlbumId: albumMode === 'existing' ? existingAlbumId : retryAlbumId,
        newAlbum:
          albumMode === 'new' && !retryAlbumId
            ? {
                name: newName.trim(),
                color: newColor,
                icon: '🃏',
                parentId: newParentId || undefined,
              }
            : undefined,
        includeSideboard,
        addMissingToWishlist: wantWishlist,
        targetWishlistId,
      });

      createdAlbumIdRef.current = null;
      const parts: string[] = [];
      if (res.movedCopies > 0) parts.push(`${res.movedCopies} copie spostate in "${res.albumName}"`);
      else parts.push(`Cartella "${res.albumName}" collegata al mazzo`);
      if (res.wishlistAddedCount > 0) parts.push(`${res.wishlistAddedCount} mancanti aggiunte in Wishlist`);
      addToast(parts.join(' • '), 'success');
      onCompleted?.(res);
      onClose();
    } catch (err) {
      // Capture newly created album if addAlbum succeeded before a downstream error so retry won't duplicate it
      if (albumMode === 'new' && !retryAlbumId) {
        const newlyCreated = useVaultStore
          .getState()
          .meta.albums.find((a) => !albumsBefore.has(a.id));
        if (newlyCreated) {
          createdAlbumIdRef.current = newlyCreated.id;
        }
      }
      const msg = (err as Error).message || 'Errore durante la creazione della cartella del mazzo.';
      if (!msg.includes('Limite massimo di 100 album')) {
        addToast(msg, 'error');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onClick={handleBackdropClick}
      className="vault-modal vault-panel max-w-2xl w-[min(42rem,calc(100vw-2rem))] max-h-[90dvh] border border-slate-700/80 shadow-2xl"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirm();
        }}
        className="flex flex-col max-h-[90dvh] min-h-0"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-300 flex items-center justify-center shrink-0">
              <ArrowRightLeft className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="font-display text-base sm:text-lg font-bold text-white truncate">
                Sposta da Collezione a questo Mazzo
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Crea o collega una cartella in Collezione per &ldquo;{deck.name}&rdquo; e sposta lì le tue carte possedute.
              </p>
            </div>
          </div>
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

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1 min-h-0">
          {/* Destination Folder Mode */}
          <div className="space-y-3 p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Modalità cartella di destinazione">
              <button
                type="button"
                aria-pressed={albumMode === 'new'}
                disabled={busy || (atAlbumLimit && !createdAlbumIdRef.current)}
                title={atAlbumLimit ? 'Limite massimo di 100 album raggiunto: scegli una cartella esistente' : undefined}
                onClick={() => setAlbumMode('new')}
                className={`px-3 py-1.5 rounded-xl font-semibold border flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  albumMode === 'new'
                    ? 'bg-indigo-600/25 border-indigo-400 text-indigo-100'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" /> Nuova Cartella Mazzo
              </button>
              <button
                type="button"
                aria-pressed={albumMode === 'existing'}
                disabled={busy || albums.length === 0}
                onClick={() => setAlbumMode('existing')}
                className={`px-3 py-1.5 rounded-xl font-semibold border flex items-center gap-1.5 cursor-pointer disabled:opacity-40 ${
                  albumMode === 'existing'
                    ? 'bg-indigo-600/25 border-indigo-400 text-indigo-100'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                {linkedAlbum ? `Cartella Collegata (${linkedAlbum.name})` : 'Usa Cartella Esistente'}
              </button>
            </div>

            {atAlbumLimit && !createdAlbumIdRef.current && (
              <p className="text-[11px] text-amber-300">
                Hai raggiunto il limite massimo di 100 album: seleziona una cartella esistente.
              </p>
            )}

            {albumMode === 'new' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor={albumNameId} className="block text-slate-400 mb-1">
                      Nome Cartella in Collezione *
                    </label>
                    <input
                      id={albumNameId}
                      type="text"
                      required
                      maxLength={80}
                      autoFocus={!isTouchDevice}
                      disabled={busy}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Es. Atraxa Commander"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor={parentSelectId} className="block text-slate-400 mb-1">
                      Cartella Padre (opzionale)
                    </label>
                    <select
                      id={parentSelectId}
                      disabled={busy}
                      value={newParentId}
                      onChange={(e) => setNewParentId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                    >
                      <option value="">Nessuna (livello principale)</option>
                      {albumOptions.map(({ item, pathLabel }) => (
                        <option key={item.id} value={item.id}>
                          {item.icon || '📚'} {pathLabel}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div role="group" aria-label="Colore cartella mazzo">
                  <span className="block text-slate-400 mb-1.5">Colore</span>
                  <div className="flex flex-wrap gap-1.5">
                    {ACCENT_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        aria-pressed={newColor === c.hex}
                        disabled={busy}
                        onClick={() => setNewColor(c.hex)}
                        className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer ${
                          newColor === c.hex
                            ? 'border-white text-white bg-white/10'
                            : 'border-slate-700 text-slate-400'
                        }`}
                      >
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c.hex }} />
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div>
                  <label htmlFor={existingSelectId} className="block text-slate-400 mb-1">
                    Seleziona Album / Sottocartella di Destinazione
                  </label>
                  <select
                    id={existingSelectId}
                    disabled={busy}
                    value={existingAlbumId}
                    onChange={(e) => setExistingAlbumId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    {albumOptions.map(({ item, pathLabel }) => (
                      <option key={item.id} value={item.id}>
                        {item.icon || '📚'} {pathLabel}
                      </option>
                    ))}
                  </select>
                </div>
                {existingAlbumWarning && (
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-200 text-[11px] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
                    <span>{existingAlbumWarning}</span>
                  </div>
                )}
              </div>
            )}

            {(deck.sideboard?.length || 0) > 0 && (
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={includeSideboard}
                  onChange={(e) => setIncludeSideboard(e.target.checked)}
                />
                Includi anche le carte in Sideboard ({deck.sideboard.reduce((s, c) => s + (c.qty || 1), 0)} copie)
              </label>
            )}
          </div>

          {/* Summary KPIs */}
          {plan && (
            <div className="grid grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                <div className="text-[11px] text-emerald-300 font-semibold">Da spostare</div>
                <div className="text-lg font-display font-bold text-white">{plan.moveTotalCopies}</div>
                <div className="text-[10px] text-slate-400">
                  copie dalla collezione
                  {plan.alreadyInTargetCopies > 0 ? ` (+${plan.alreadyInTargetCopies} già lì)` : ''}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30">
                <div className="text-[11px] text-indigo-300 font-semibold">Totale nel Mazzo</div>
                <div className="text-lg font-display font-bold text-white">{plan.requestedTotalCopies}</div>
                <div className="text-[10px] text-slate-400">
                  {plan.requestedTotalCopies > 0
                    ? `${Math.round(((plan.moveTotalCopies + plan.alreadyInTargetCopies) / plan.requestedTotalCopies) * 100)}% coperte`
                    : '0%'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30">
                <div className="text-[11px] text-amber-300 font-semibold">Mancanti</div>
                <div className="text-lg font-display font-bold text-white">{plan.missingTotalCopies}</div>
                <div className="text-[10px] text-slate-400">
                  {plan.missing.length} carte ({formatEur(missingEur)})
                </div>
              </div>
            </div>
          )}

          {/* Warning if taking cards from other assembled decks */}
          {fromOtherDecksCount > 0 && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
              <div>
                <strong>{fromOtherDecksCount} copie</strong> verranno prelevate da cartelle già collegate ad altri mazzi
                montati (non erano disponibili copie libere nei raccoglitori). Controlla i dettagli qui sotto prima di confermare.
              </div>
            </div>
          )}

          {/* Expandable Moves Preview */}
          {plan && plan.moves.length > 0 && (
            <div className="rounded-xl bg-slate-900/70 border border-slate-800 overflow-hidden">
              <button
                type="button"
                aria-expanded={showMovesDetail}
                onClick={() => setShowMovesDetail((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-white/5 cursor-pointer"
              >
                <span className="font-semibold text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Anteprima spostamenti ({plan.moves.length} righe, {plan.moveTotalCopies} copie)
                </span>
                {showMovesDetail ? (
                  <ChevronDown className="w-4 h-4 text-slate-400" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-400" aria-hidden="true" />
                )}
              </button>
              {showMovesDetail && (
                <div className="max-h-48 overflow-y-auto border-t border-slate-800 divide-y divide-slate-800/60">
                  {plan.moves.map((m, i) => {
                    const srcPath = getFolderPathLabel(albums, m.sourceAlbumId) || 'Album';
                    return (
                      <div
                        key={`${m.sourceCardId}_${i}`}
                        className="px-3.5 py-2 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-white">
                            {m.moveQty}× {m.cardName}
                          </span>{' '}
                          <span className="text-slate-400">
                            ({m.setCode}
                            {m.collectorNumber ? ` #${m.collectorNumber}` : ''}
                            {m.foil ? ' ✨' : ''})
                          </span>
                          <div className="text-[10px] text-slate-400 truncate">
                            Da: <strong className="text-slate-300">{srcPath}</strong>
                            {m.isSplit &&
                              ` (preleva ${m.moveQty} di ${m.sourceOriginalQty}, restano ${m.remainingAfterMove})`}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {m.exactPrinting && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold">
                              ✓ Versione
                            </span>
                          )}
                          {m.fromOtherDeckAlbum && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px] font-semibold">
                              Altro mazzo
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Missing Cards + Add to Wishlist Option */}
          {plan && plan.missing.length > 0 && (
            <div className="rounded-xl bg-amber-500/5 border border-amber-500/30 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-amber-100 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={addMissingToWishlist}
                    onChange={(e) => setAddMissingToWishlist(e.target.checked)}
                  />
                  <Star className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
                  Metti anche le {plan.missingTotalCopies} copie mancanti in Wishlist
                </label>
                <button
                  type="button"
                  aria-expanded={showMissingDetail}
                  onClick={() => setShowMissingDetail((v) => !v)}
                  className="text-[11px] text-amber-300 hover:underline cursor-pointer"
                >
                  {showMissingDetail ? 'Nascondi lista' : `Vedi ${plan.missing.length} mancanti`}
                </button>
              </div>

              {wishlists.length > 1 && (
                <div>
                  <label htmlFor={wishlistSelectId} className="block text-[11px] text-slate-400 mb-1">
                    Wishlist di destinazione
                  </label>
                  <select
                    id={wishlistSelectId}
                    disabled={busy}
                    value={targetWishlistId}
                    onChange={(e) => setTargetWishlistId(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    {wishlists.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.icon || '⭐'} {w.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {showMissingDetail && (
                <div className="max-h-40 overflow-y-auto rounded-lg bg-slate-950/70 border border-slate-800 divide-y divide-slate-800/60">
                  {plan.missing.map((m, idx) => (
                    <div
                      key={`${m.card.id}_${idx}`}
                      className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="text-slate-200 truncate">
                        {m.missingQty}× {m.card.name}
                      </span>
                      <span className="text-amber-300 font-semibold shrink-0">
                        {formatEur((m.card.priceEur || 0) * m.missingQty)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2 shrink-0 bg-slate-950/40">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 disabled:opacity-40 cursor-pointer"
          >
            Annulla
          </button>
          {plan && plan.missing.length > 0 && !addMissingToWishlist && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirm(true)}
              title={`Sposta le carte possedute e aggiungi le mancanti in "${selectedWishlistName}"`}
              className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-100 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
            >
              <Star className="w-3.5 h-3.5" aria-hidden="true" />
              Sposta + Metti in Wishlist
            </button>
          )}
          <button
            type="submit"
            disabled={busy}
            style={albumMode === 'new' ? { backgroundColor: resolveColorHex(newColor) } : undefined}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {busy
              ? 'Spostamento in corso...'
              : plan && plan.moveTotalCopies > 0
                ? `Sposta ${plan.moveTotalCopies} copie nel Mazzo`
                : 'Crea / Collega Cartella'}
          </button>
        </div>
      </form>
    </dialog>
  );
};
