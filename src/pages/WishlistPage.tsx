import React, { Suspense, lazy, useEffect, useId, useMemo, useState } from 'react';
import {
  Star,
  Plus,
  Trash2,
  ArrowRightCircle,
  ExternalLink,
  X,
  Tag,
  Edit3,
  ArrowLeft,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import type { WishlistMeta } from '../types/mtg';
import {
  ACCENT_COLORS,
  buildCardmarketSearchUrl,
  computePriceDelta,
  formatEur,
  getCardImageUrl,
  handleCardImgError,
  resolveColorHex,
  sanitizeExternalUrl,
} from '../lib/mtgUtils';
import { CardAddModal } from '../components/CardAddModal';
import { CardDetailModal } from '../components/CardDetailModal';
import { ConfirmModal } from '../components/ConfirmModal';
import { FocusTrapDialog } from '../components/FocusTrapDialog';
import { ManaCost } from '../components/ManaSymbol';
import { useDeviceMode } from '../lib/useDeviceMode';

const CardmarketDealsModal = lazy(() =>
  import('../components/CardmarketDealsModal').then((m) => ({ default: m.CardmarketDealsModal }))
);

export const WishlistPage: React.FC = () => {
  const wishlist = useVaultStore((s) => s.wishlist);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const addWishlistMeta = useVaultStore((s) => s.addWishlistMeta);
  const updateWishlistMeta = useVaultStore((s) => s.updateWishlistMeta);
  const deleteWishlistMeta = useVaultStore((s) => s.deleteWishlistMeta);
  const updateWishlistItem = useVaultStore((s) => s.updateWishlistItem);
  const deleteWishlistItem = useVaultStore((s) => s.deleteWishlistItem);
  const moveWishlistToCollection = useVaultStore((s) => s.moveWishlistToCollection);
  const addToast = useVaultStore((s) => s.addToast);

  const [activeList, setActiveList] = useState<string>('ALL');
  const [visibleCount, setVisibleCount] = useState(60);
  const [movingIds, setMovingIds] = useState<Set<string>>(() => new Set());
  const [savingWl, setSavingWl] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const wlNameId = useId();
  const wlDescId = useId();
  const wlColorLabelId = useId();

  useEffect(() => {
    setVisibleCount(60);
  }, [activeList]);

  useEffect(() => {
    if (metaHydrated && activeList !== 'ALL' && !wishlists.some((w) => w.id === activeList)) {
      setActiveList('ALL');
    }
  }, [metaHydrated, activeList, wishlists]);
  const [dealsOpen, setDealsOpen] = useState(false);
  const [inspectItemId, setInspectItemId] = useState<string | null>(null);
  const inspectItem = useMemo(
    () => (inspectItemId ? wishlist.find((w) => w.id === inspectItemId) || null : null),
    [inspectItemId, wishlist]
  );

  // Create/Edit Wishlist Modal
  const [wlModalOpen, setWlModalOpen] = useState(false);
  const [editingWl, setEditingWl] = useState<WishlistMeta | null>(null);
  const [wlName, setWlName] = useState('');
  const [wlDesc, setWlDesc] = useState('');
  const [wlColor, setWlColor] = useState('#f59e0b');
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();

  useEffect(() => {
    if (!wlModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingWl) setWlModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wlModalOpen, savingWl]);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  const filtered = useMemo(
    () => wishlist.filter((w) => activeList === 'ALL' || w.wishlistId === activeList),
    [wishlist, activeList]
  );

  const visibleItems = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  const wishlistStatsById = useMemo(() => {
    const map = new Map<string, { copies: number; cost: number; previews: typeof wishlist }>();
    for (const w of wishlist) {
      let bucket = map.get(w.wishlistId);
      if (!bucket) {
        bucket = { copies: 0, cost: 0, previews: [] };
        map.set(w.wishlistId, bucket);
      }
      const q = w.qty || 1;
      bucket.copies += q;
      bucket.cost += (w.priceEur || 0) * q;
      if (bucket.previews.length < 3) bucket.previews.push(w);
    }
    return map;
  }, [wishlist]);

  const totalCopies = useMemo(() => filtered.reduce((s, w) => s + (w.qty || 1), 0), [filtered]);
  const totalCost = useMemo(
    () => filtered.reduce((s, w) => s + (w.priceEur || 0) * (w.qty || 1), 0),
    [filtered]
  );

  const activeWlObj = wishlists.find((w) => w.id === activeList) || null;

  const openWlModal = (wl: WishlistMeta | null) => {
    setEditingWl(wl);
    setWlName(wl?.name || '');
    setWlDesc(wl?.description || '');
    setWlColor(resolveColorHex(wl?.color || '#f59e0b'));
    setWlModalOpen(true);
  };

  const handleSaveWl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wlName.trim() || savingWl) return;
    setSavingWl(true);
    try {
      if (editingWl) {
        await updateWishlistMeta({
          ...editingWl,
          name: wlName.trim(),
          description: wlDesc.trim(),
          color: wlColor,
        });
        addToast(`Wishlist "${wlName.trim()}" aggiornata!`, 'success');
      } else {
        const created = await addWishlistMeta({
          name: wlName.trim(),
          description: wlDesc.trim(),
          color: wlColor,
          icon: '⭐',
        });
        setActiveList(created.id);
        addToast(`Wishlist "${created.name}" creata!`, 'success');
      }
      setWlModalOpen(false);
    } catch (err) {
      addToast((err as Error).message || 'Errore salvataggio wishlist.', 'error');
    } finally {
      setSavingWl(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
              <Star className="w-6 h-6 text-amber-400" /> Multi-Wishlist
            </h1>
            <p className="text-xs text-slate-400">
              {totalCopies} copie ({filtered.length} carte) • Budget stimato:{' '}
              <strong className="text-amber-300">{formatEur(totalCost)}</strong>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setDealsOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Tag className="w-3.5 h-3.5" /> Offerte Cardmarket
            </button>
            <button
              type="button"
              onClick={() => openWlModal(null)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              + Nuova Wishlist
            </button>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Aggiungi Carta
            </button>
          </div>
        </div>

        {/* Visual Wishlists Shelf when ALL, or Active Wishlist Banner */}
        {activeList === 'ALL' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {wishlists.map((wl) => {
              const st = wishlistStatsById.get(wl.id);
              const copies = st?.copies || 0;
              const cost = st?.cost || 0;
              const previews = st?.previews || [];
              return (
                <article
                  key={wl.id}
                  className="relative rounded-2xl bg-slate-900/85 border border-slate-800 hover:border-amber-500/50 overflow-hidden transition flex flex-col focus-within:ring-2 focus-within:ring-amber-400"
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: resolveColorHex(wl.color) }} />
                  <div className="p-3.5 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      aria-label={`Apri wishlist ${wl.name}`}
                      onClick={() => setActiveList(wl.id)}
                      className="min-w-0 flex-1 text-left space-y-1 cursor-pointer focus:outline-none after:absolute after:inset-0 after:content-['']"
                    >
                      <div className="font-display text-sm font-bold text-white truncate">
                        {wl.icon || '⭐'} {wl.name}
                      </div>
                      {wl.description && (
                        <div className="text-[11px] text-slate-400 truncate">{wl.description}</div>
                      )}
                      <div className="text-xs text-slate-300">
                        {copies} copie • <strong className="text-amber-300">{formatEur(cost)}</strong>
                      </div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="flex -space-x-4 pr-1 pointer-events-none">
                        {previews.map((p) => (
                          <img
                            key={p.id}
                            src={getCardImageUrl(p)}
                            alt={p.name}
                            loading="lazy"
                            decoding="async"
                            onError={(e) => handleCardImgError(e, p.name, p.scryfallId)}
                            className="w-8 h-11 rounded object-cover border border-slate-700"
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        aria-label={`Modifica wishlist ${wl.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openWlModal(wl);
                        }}
                        className="relative z-10 p-1.5 mobile-tablet:p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : activeWlObj ? (
          <div
            className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderLeftWidth: 4, borderLeftColor: resolveColorHex(activeWlObj.color) }}
          >
            <div>
              <button
                type="button"
                onClick={() => setActiveList('ALL')}
                className="text-xs text-amber-300 hover:underline flex items-center gap-1 cursor-pointer mobile-tablet:py-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Tutte le Wishlist
              </button>
              <div className="font-display text-lg font-bold text-white">
                {activeWlObj.icon || '⭐'} {activeWlObj.name}
              </div>
              {activeWlObj.description && (
                <div className="text-xs text-slate-400">{activeWlObj.description}</div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openWlModal(activeWlObj)}
                className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" /> Modifica
              </button>
              {wishlists.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Elimina Wishlist',
                      message: `Eliminare "${activeWlObj.name}"? Le sue carte verranno spostate automaticamente in un'altra wishlist.`,
                      onConfirm: async () => {
                        try {
                          await deleteWishlistMeta(activeWlObj.id);
                          setActiveList('ALL');
                        } catch (err) {
                          addToast((err as Error).message || 'Errore eliminazione wishlist.', 'error');
                        } finally {
                          setConfirmState(null);
                        }
                      },
                    })
                  }
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs cursor-pointer"
                >
                  ✕ Elimina
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Wishlist Items Grid (Clickable -> Detail Modal!) */}
      {filtered.length === 0 ? (
        <div className="vault-panel rounded-2xl p-12 text-center text-sm text-slate-500">
          Nessuna carta in questa wishlist. Clicca <strong>+ Aggiungi Carta</strong> per iniziare!
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {visibleItems.map((item) => {
            const dealAlert = Boolean(item.priceEur > 0 && item.targetPriceEur && item.targetPriceEur > 0 && item.priceEur <= item.targetPriceEur);
            const delta = computePriceDelta(item.priceEur, item.initialPrice, 1);
            return (
              <article
                key={item.id}
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 180px' }}
                className={`vault-panel rounded-2xl p-3 flex flex-col gap-2.5 hover:border-amber-500/50 transition ${
                  dealAlert ? 'border-emerald-500/60' : ''
                }`}
              >
                <button
                  type="button"
                  aria-label={`Dettagli ${item.printedName || item.name}`}
                  onClick={() => setInspectItemId(item.id)}
                  className="flex gap-3 text-left w-full cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <div className={`w-20 h-28 rounded-xl overflow-hidden shrink-0 ${item.foil ? 'foil-shimmer' : ''}`}>
                    <img
                      src={getCardImageUrl(item)}
                      alt={item.name}
                      onError={(e) => handleCardImgError(e, item.name, item.scryfallId)}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover shadow"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-semibold text-sm text-white truncate" title={item.name}>
                      {item.printedName || item.name}
                    </div>
                    <ManaCost cost={item.manaCost} size="xs" />
                    <div className="text-[11px] text-slate-400 font-mono">
                      {item.setCode || 'ANY'} · {item.condition || 'NM'} · {item.language || 'IT'} • {item.qty}x
                    </div>
                    <div className="flex items-baseline gap-2">
                      <span className="text-sm font-bold text-emerald-300">{formatEur(item.priceEur)}</span>
                      {delta.hasDelta && (
                        <span
                          className={`text-[10px] font-bold ${
                            delta.diff <= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {delta.diff > 0 ? '+' : ''}
                          {formatEur(delta.diff)}
                        </span>
                      )}
                    </div>
                    {dealAlert && (
                      <span className="inline-block px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                        🔥 Sotto target ({formatEur(item.targetPriceEur)})
                      </span>
                    )}
                  </div>
                </button>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
                  <select
                    value={item.priority || 'media'}
                    aria-label={`Priorità per ${item.printedName || item.name}`}
                    disabled={movingIds.has(item.id)}
                    onChange={async (e) => {
                      try {
                        await updateWishlistItem({
                          ...item,
                          priority: e.target.value as 'alta' | 'media' | 'bassa',
                        });
                      } catch (err) {
                        addToast((err as Error).message || 'Errore aggiornamento priorità.', 'error');
                      }
                    }}
                    className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-slate-200 disabled:opacity-50"
                  >
                    <option value="alta">🔴 Alta</option>
                    <option value="media">🟡 Media</option>
                    <option value="bassa">🟢 Bassa</option>
                  </select>

                  <div className="flex items-center gap-1.5 mobile-tablet:gap-2">
                    <a
                      href={sanitizeExternalUrl(item.cardmarketUrl) || buildCardmarketSearchUrl(item.name, item.setName)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Cerca ${item.name} su Cardmarket`}
                      title="Cerca su Cardmarket"
                      className="p-1.5 mobile-tablet:p-2.5 rounded-lg bg-blue-500/15 text-blue-300 hover:bg-blue-500/25"
                    >
                      <ExternalLink className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                    </a>
                    <button
                      type="button"
                      disabled={movingIds.has(item.id)}
                      aria-label={`Sposta ${item.printedName || item.name} in Collezione`}
                      title="Acquistata! Sposta in Collezione"
                      onClick={async () => {
                        if (movingIds.has(item.id)) return;
                        setMovingIds((prev) => {
                          const next = new Set(prev);
                          next.add(item.id);
                          return next;
                        });
                        try {
                          await moveWishlistToCollection(item.id);
                        } catch (err) {
                          addToast((err as Error).message || 'Errore spostamento in Collezione.', 'error');
                        } finally {
                          setMovingIds((prev) => {
                            if (!prev.has(item.id)) return prev;
                            const next = new Set(prev);
                            next.delete(item.id);
                            return next;
                          });
                        }
                      }}
                      className="px-2 py-1 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/40 disabled:opacity-50 text-emerald-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowRightCircle className="w-3.5 h-3.5" /> Vault
                    </button>
                    <button
                      type="button"
                      disabled={movingIds.has(item.id)}
                      aria-label={`Rimuovi ${item.name} dalla wishlist`}
                      title="Rimuovi"
                      onClick={() =>
                        setConfirmState({
                          title: 'Rimuovi dalla Wishlist',
                          message: `Eliminare "${item.name}" dalla wishlist?`,
                          onConfirm: async () => {
                            try {
                              await deleteWishlistItem(item.id);
                            } catch {
                              // Error toast already emitted by useVaultStore.deleteWishlistItem
                            } finally {
                              setConfirmState(null);
                            }
                          },
                        })
                      }
                      className="p-1.5 mobile-tablet:p-2.5 rounded-lg text-slate-500 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        {filtered.length > visibleCount && (
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => setVisibleCount((n) => n + 60)}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Mostra altri ({filtered.length - visibleCount} rimanenti)
            </button>
            {filtered.length <= 500 && (
              <button
                type="button"
                onClick={() => setVisibleCount(filtered.length)}
                className="px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-xs font-semibold text-amber-200 cursor-pointer"
              >
                Mostra tutte ({filtered.length})
              </button>
            )}
          </div>
        )}
        </>
      )}

      {/* Create / Edit Wishlist Modal */}
      {wlModalOpen && (
        <FocusTrapDialog
          aria-label={editingWl ? 'Modifica Wishlist' : 'Nuova Wishlist'}
          onClick={(e) => {
            if (e.target === e.currentTarget && isMobileOrTablet && !savingWl) setWlModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <form onSubmit={handleSaveWl} className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">
                {editingWl ? 'Modifica Wishlist' : 'Nuova Wishlist'}
              </h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={savingWl}
                onClick={() => setWlModalOpen(false)}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label htmlFor={wlNameId} className="block text-slate-400 mb-1">Nome *</label>
              <input
                id={wlNameId}
                type="text"
                required
                maxLength={80}
                autoFocus={!isTouchDevice}
                disabled={savingWl}
                value={wlName}
                onChange={(e) => setWlName(e.target.value)}
                placeholder="Es. Upgrade Commander Atraxa"
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor={wlDescId} className="block text-slate-400 mb-1">Descrizione</label>
              <input
                id={wlDescId}
                type="text"
                maxLength={300}
                disabled={savingWl}
                value={wlDesc}
                onChange={(e) => setWlDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
              />
            </div>
            <div>
              <span id={wlColorLabelId} className="block text-slate-400 mb-1.5">Colore</span>
              <div role="group" aria-labelledby={wlColorLabelId} className="flex flex-wrap gap-1.5">
                {ACCENT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={wlColor === c.hex}
                    disabled={savingWl}
                    onClick={() => setWlColor(c.hex)}
                    className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg border flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                      wlColor === c.hex ? 'border-white text-white bg-white/10' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c.hex }} />
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={savingWl}
                onClick={() => setWlModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={savingWl}
                className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
              >
                {savingWl ? 'Salvataggio...' : 'Salva Wishlist'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}

      {addOpen && (
        <CardAddModal
          open={true}
          onClose={() => setAddOpen(false)}
          defaultTarget="wishlist"
          defaultWishlistId={activeList !== 'ALL' ? activeList : undefined}
        />
      )}
      {inspectItem && (() => {
        const idx = filtered.findIndex((w) => w.id === inspectItem.id);
        return (
          <CardDetailModal
            card={null}
            wishlistItem={inspectItem}
            onClose={() => setInspectItemId(null)}
            hasPrev={idx > 0}
            hasNext={idx >= 0 && idx < filtered.length - 1}
            positionLabel={idx >= 0 ? `${idx + 1} / ${filtered.length}` : undefined}
            onPrev={() => idx > 0 && setInspectItemId(filtered[idx - 1].id)}
            onNext={() =>
              idx >= 0 && idx < filtered.length - 1 && setInspectItemId(filtered[idx + 1].id)
            }
          />
        );
      })()}
      {dealsOpen && (
        <Suspense fallback={null}>
          <CardmarketDealsModal open={true} onClose={() => setDealsOpen(false)} />
        </Suspense>
      )}
      {confirmState && (
        <ConfirmModal
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel="Elimina"
          onConfirm={() => confirmState.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};
