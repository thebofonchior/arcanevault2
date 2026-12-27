import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Crown,
  Eye,
  EyeOff,
  Flame,
  FlipHorizontal2,
  Hand,
  Layers,
  Minus,
  Plus,
  RefreshCw,
  RotateCw,
  Skull,
  Sparkles,
  StickyNote,
  Target,
  Trash2,
  Undo2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  ARENA_COUNTER_PRESETS,
  isLandTypeLine,
  isMdfcLandCard,
} from '../../lib/arenaEngine';
import { useModalFocusTrap } from '../../lib/useModalFocusTrap';
import type {
  ArenaActionPayload,
  ArenaCardInstance,
  ArenaPermanent,
  ArenaPlayerState,
} from '../../types/arena';

export type ArenaCardMenuTarget =
  | { kind: 'battlefield'; perm: ArenaPermanent; isMine: boolean }
  | { kind: 'hand'; cardInst: ArenaCardInstance }
  | { kind: 'command'; cardInst: ArenaCardInstance };

interface ArenaCardMenuProps {
  target: ArenaCardMenuTarget | null;
  anchorPoint: { x: number; y: number } | null;
  players: ArenaPlayerState[];
  myUid: string;
  soloMode?: boolean;
  onAction: (action: ArenaActionPayload) => void;
  onInspect: (permOrCard: ArenaPermanent | ArenaCardInstance) => void;
  onClose: () => void;
}

/**
 * Viewport-aware card action menu supporting both right-click (cursor-anchored) and
 * visible action-button trigger (Modern Web Guidance Context Menu pattern).
 */
export const ArenaCardMenu: React.FC<ArenaCardMenuProps> = ({
  target,
  anchorPoint,
  players,
  myUid,
  soloMode = false,
  onAction,
  onInspect,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [noteMode, setNoteMode] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [customCounter, setCustomCounter] = useState('');
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 16, top: 16 });

  useEffect(() => {
    if (!target) {
      setNoteMode(false);
      setNoteDraft('');
      setCustomCounter('');
      return;
    }
    if (target.kind === 'battlefield') {
      setNoteDraft(target.perm.note || '');
    }
  }, [target]);

  useEffect(() => {
    if (!target || !anchorPoint) return;
    const raf = requestAnimationFrame(() => {
      const el = menuRef.current;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = el ? el.offsetWidth : 260;
      const h = el ? el.offsetHeight : 340;
      const left = Math.max(10, Math.min(anchorPoint.x, vw - w - 10));
      const top = Math.max(10, Math.min(anchorPoint.y, vh - h - 10));
      setPos({ left, top });
    });
    return () => cancelAnimationFrame(raf);
  }, [target, anchorPoint, noteMode]);

  useModalFocusTrap(Boolean(target && anchorPoint), menuRef, { onEscape: onClose });

  useEffect(() => {
    if (!target) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [target, onClose]);

  if (!target || !anchorPoint) return null;

  const run = (action: ArenaActionPayload, keepOpen = false) => {
    onAction(action);
    if (!keepOpen) onClose();
  };

  const title =
    target.kind === 'battlefield'
      ? target.perm.faceDown && !target.isMine
        ? 'Carta a faccia in giù (2/2)'
        : target.perm.card.printedName || target.perm.card.name
      : target.cardInst.card.printedName || target.cardInst.card.name;

  const hasBackFace =
    target.kind === 'battlefield' &&
    Boolean(target.perm.card.imageBack || target.perm.card.name.includes('//'));

  const otherPlayers = players.filter((p) => p.uid !== myUid);
  const bfController =
    target.kind === 'battlefield'
      ? players.find((p) => p.uid === target.perm.controllerUid)
      : undefined;
  const canMutateBattlefieldPerm =
    target.kind === 'battlefield' &&
    (target.isMine || Boolean(soloMode && bfController?.isDummy));
  const canTakeControlBattlefieldPerm =
    target.kind === 'battlefield' &&
    !target.isMine &&
    (target.perm.ownerUid === myUid || Boolean(soloMode && bfController?.isDummy));

  return (
    <div
      ref={menuRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Azioni per ${title}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="fixed z-[95] w-64 max-h-[82vh] overflow-y-auto rounded-2xl bg-[#101322]/98 border border-slate-700/90 shadow-2xl shadow-black/70 backdrop-blur-md text-xs text-slate-100 p-2 space-y-1.5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-2 py-1 border-b border-slate-800">
        <span className="font-semibold text-white truncate" title={title}>
          {title}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Chiudi menu carta"
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Inspect + Ping */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          onClick={() => {
            onInspect(target.kind === 'battlefield' ? target.perm : target.cardInst);
            onClose();
          }}
          className="px-2 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 text-slate-200 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5 text-sky-300" /> Dettagli
        </button>
        {target.kind === 'battlefield' && (
          <button
            type="button"
            onClick={() =>
              run({
                type: 'ping_target',
                targetType: 'permanent',
                targetId: target.perm.uid,
                label: title,
              })
            }
            className="px-2 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Target className="w-3.5 h-3.5" /> Ping / Bers.
          </button>
        )}
      </div>

      {/* HAND ACTIONS */}
      {target.kind === 'hand' && (
        <div className="space-y-1 pt-0.5">
          {!isLandTypeLine(target.cardInst.card.typeLine) && (
            <button
              type="button"
              onClick={() => run({ type: 'cast_spell', cardUid: target.cardInst.uid, fromZone: 'hand' })}
              className="w-full px-2.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-2 cursor-pointer"
            >
              <Flame className="w-3.5 h-3.5" /> Lancia in Pila (Stack)
            </button>
          )}
          {(isLandTypeLine(target.cardInst.card.typeLine) || isMdfcLandCard(target.cardInst.card)) && (
            <button
              type="button"
              onClick={() =>
                run({
                  type: 'cast_spell',
                  cardUid: target.cardInst.uid,
                  fromZone: 'hand',
                  asLand: true,
                })
              }
              className="w-full px-2.5 py-2 rounded-xl bg-emerald-600/85 hover:bg-emerald-500 text-white font-semibold flex items-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> Gioca come Terra
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              run({
                type: 'cast_spell',
                cardUid: target.cardInst.uid,
                fromZone: 'hand',
                bypassStack: true,
              })
            }
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-emerald-300" /> Metti in Campo (diretto)
          </button>
          <button
            type="button"
            onClick={() =>
              run({
                type: 'cast_spell',
                cardUid: target.cardInst.uid,
                fromZone: 'hand',
                faceDown: true,
              })
            }
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5 text-slate-400" /> Gioca Faccia in Giù (2/2)
          </button>
          <button
            type="button"
            onClick={() => run({ type: 'toggle_reveal_hand', cardUid: target.cardInst.uid })}
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-amber-300" />
            {target.cardInst.revealed ? 'Nascondi carta' : 'Rivela al tavolo'}
          </button>
          <div className="border-t border-slate-800 my-1" />
          <button
            type="button"
            onClick={() =>
              run({
                type: 'move_card',
                cardUid: target.cardInst.uid,
                fromZone: 'hand',
                toZone: 'graveyard',
              })
            }
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-purple-500/15 text-purple-200 flex items-center gap-2 cursor-pointer"
          >
            <Skull className="w-3.5 h-3.5" /> Scarta al Cimitero
          </button>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() =>
                run({
                  type: 'move_card',
                  cardUid: target.cardInst.uid,
                  fromZone: 'hand',
                  toZone: 'exile',
                })
              }
              className="px-2 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 text-[11px] text-center cursor-pointer"
            >
              Esilia
            </button>
            <button
              type="button"
              onClick={() =>
                run({
                  type: 'move_card',
                  cardUid: target.cardInst.uid,
                  fromZone: 'hand',
                  toZone: 'exile_face_down',
                })
              }
              className="px-2 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 text-[11px] text-center cursor-pointer"
            >
              Esilia coperta
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() =>
                run({
                  type: 'move_card',
                  cardUid: target.cardInst.uid,
                  fromZone: 'hand',
                  toZone: 'library_top',
                })
              }
              className="px-2 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 text-[11px] flex items-center justify-center gap-1 cursor-pointer"
            >
              <ArrowUpToLine className="w-3 h-3" /> Cima Grim.
            </button>
            <button
              type="button"
              onClick={() =>
                run({
                  type: 'move_card',
                  cardUid: target.cardInst.uid,
                  fromZone: 'hand',
                  toZone: 'library_bottom',
                })
              }
              className="px-2 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 text-[11px] flex items-center justify-center gap-1 cursor-pointer"
            >
              <ArrowDownToLine className="w-3 h-3" /> Fondo Grim.
            </button>
          </div>
        </div>
      )}

      {/* COMMAND ZONE ACTIONS */}
      {target.kind === 'command' && (
        <div className="space-y-1 pt-0.5">
          <button
            type="button"
            onClick={() => run({ type: 'cast_spell', cardUid: target.cardInst.uid, fromZone: 'command' })}
            className="w-full px-2.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold flex items-center gap-2 cursor-pointer"
          >
            <Crown className="w-3.5 h-3.5" /> Lancia in Pila
          </button>
          <button
            type="button"
            onClick={() =>
              run({
                type: 'cast_spell',
                cardUid: target.cardInst.uid,
                fromZone: 'command',
                bypassStack: true,
              })
            }
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-emerald-300" /> Metti in Campo (diretto)
          </button>
          <button
            type="button"
            onClick={() =>
              run({
                type: 'move_card',
                cardUid: target.cardInst.uid,
                fromZone: 'command',
                toZone: 'hand',
              })
            }
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
          >
            <Hand className="w-3.5 h-3.5 text-indigo-300" /> Metti in Mano
          </button>
        </div>
      )}

      {/* BATTLEFIELD ACTIONS */}
      {target.kind === 'battlefield' && (
        <div className="space-y-1.5 pt-0.5">
          {target.isMine && (
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => run({ type: 'tap_permanent', permanentUid: target.perm.uid })}
                className="px-2 py-1.5 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/35 text-indigo-100 font-semibold flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" /> {target.perm.tapped ? 'STAPpa' : 'TAPpa'}
              </button>
              <button
                type="button"
                onClick={() => run({ type: 'toggle_face_down', permanentUid: target.perm.uid })}
                className="px-2 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium flex items-center justify-center gap-1 cursor-pointer"
              >
                <EyeOff className="w-3.5 h-3.5" /> {target.perm.faceDown ? 'Scopri' : 'Copri 2/2'}
              </button>
            </div>
          )}

          {target.isMine &&
            typeof target.perm.posX === 'number' &&
            typeof target.perm.posY === 'number' && (
              <button
                type="button"
                onClick={() =>
                  run({
                    type: 'move_permanent_pos',
                    permanentUid: target.perm.uid,
                    posX: target.perm.posX!,
                    posY: target.perm.posY!,
                    bringToFront: true,
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-sky-300" /> Porta in Primo Piano
              </button>
            )}

          {target.isMine && hasBackFace && (
            <button
              type="button"
              onClick={() => run({ type: 'flip_permanent', permanentUid: target.perm.uid })}
              className="w-full px-2.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 text-sky-200 font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FlipHorizontal2 className="w-3.5 h-3.5" /> Trasforma / Gira Retro (DFC)
            </button>
          )}

          {/* Counters (shown interactively only when server permits mutation) */}
          {canMutateBattlefieldPerm && (
          <div className="p-2 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Segnalini
            </div>
            <div className="grid grid-cols-2 gap-1">
              {ARENA_COUNTER_PRESETS.slice(0, 6).map((cp) => {
                const val = target.perm.counters[cp.key] || 0;
                return (
                  <div
                    key={cp.key}
                    className="flex items-center justify-between gap-1 px-1.5 py-1 rounded-lg bg-slate-950/90 border border-slate-800"
                  >
                    <span className="text-[10px] text-slate-300 truncate">
                      {cp.label}
                      {val > 0 && <strong className="text-white ml-1">{val}</strong>}
                    </span>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        aria-label={`Rimuovi segnalino ${cp.label}`}
                        onClick={() =>
                          run(
                            {
                              type: 'modify_counter',
                              permanentUid: target.perm.uid,
                              counterType: cp.key,
                              delta: -1,
                            },
                            true
                          )
                        }
                        className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <Minus className="w-2.5 h-2.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Aggiungi segnalino ${cp.label}`}
                        onClick={() =>
                          run(
                            {
                              type: 'modify_counter',
                              permanentUid: target.perm.uid,
                              counterType: cp.key,
                              delta: 1,
                            },
                            true
                          )
                        }
                        className="p-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white cursor-pointer"
                      >
                        <Plus className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const name = customCounter.trim();
                if (!name) return;
                run(
                  {
                    type: 'modify_counter',
                    permanentUid: target.perm.uid,
                    counterType: name,
                    delta: 1,
                  },
                  true
                );
                setCustomCounter('');
              }}
            >
              <input
                type="text"
                value={customCounter}
                onChange={(e) => setCustomCounter(e.target.value)}
                placeholder="Altro segnalino (es. Olio)"
                maxLength={24}
                className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-[11px] text-white"
              />
              <button
                type="submit"
                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-indigo-300 font-bold cursor-pointer"
              >
                +1
              </button>
            </form>
          </div>
          )}

          {/* Note (editable only for controller or dummy in solo mode) */}
          {canMutateBattlefieldPerm && (noteMode ? (
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                run({ type: 'set_permanent_note', permanentUid: target.perm.uid, note: noteDraft });
              }}
            >
              <input
                type="text"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Es. Indistruttibile, Goaded..."
                maxLength={60}
                autoFocus
                className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-slate-950 border border-indigo-500/50 text-[11px] text-white"
              />
              <button
                type="submit"
                className="px-2 py-1 rounded-lg bg-indigo-600 text-white font-semibold cursor-pointer"
              >
                OK
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setNoteMode(true)}
              className="w-full px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center gap-2 cursor-pointer"
            >
              <StickyNote className="w-3.5 h-3.5 text-amber-300" />
              {target.perm.note ? `Nota: "${target.perm.note}"` : 'Aggiungi etichetta / nota'}
            </button>
          ))}

          {/* Zone moves for own permanent */}
          {target.isMine && (
            <>
              <div className="border-t border-slate-800 my-1" />
              {target.perm.isCommander && (
                <button
                  type="button"
                  onClick={() =>
                    run({
                      type: 'move_card',
                      cardUid: target.perm.uid,
                      fromZone: 'battlefield',
                      toZone: 'command',
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <Crown className="w-3.5 h-3.5" /> Rimetti in Zona Comando
                </button>
              )}
              {target.perm.isToken ? (
                <button
                  type="button"
                  onClick={() => run({ type: 'delete_token', permanentUid: target.perm.uid })}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Rimuovi Pedina
                </button>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        run({
                          type: 'move_card',
                          cardUid: target.perm.uid,
                          fromZone: 'battlefield',
                          toZone: 'hand',
                        })
                      }
                      className="px-2 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Undo2 className="w-3 h-3 text-indigo-300" /> In Mano
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        run({
                          type: 'move_card',
                          cardUid: target.perm.uid,
                          fromZone: 'battlefield',
                          toZone: 'graveyard',
                        })
                      }
                      className="px-2 py-1.5 rounded-xl hover:bg-purple-500/15 text-purple-200 flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Skull className="w-3 h-3" /> Cimitero
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        run({
                          type: 'move_card',
                          cardUid: target.perm.uid,
                          fromZone: 'battlefield',
                          toZone: 'exile',
                        })
                      }
                      className="px-1.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer"
                    >
                      Esilia
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        run({
                          type: 'move_card',
                          cardUid: target.perm.uid,
                          fromZone: 'battlefield',
                          toZone: 'library_top',
                        })
                      }
                      className="px-1.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer"
                    >
                      Cima Gr.
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        run({
                          type: 'move_card',
                          cardUid: target.perm.uid,
                          fromZone: 'battlefield',
                          toZone: 'library_bottom',
                        })
                      }
                      className="px-1.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer"
                    >
                      Fondo Gr.
                    </button>
                  </div>
                </>
              )}
              {otherPlayers.length > 0 && (
                <div className="pt-1 border-t border-slate-800 space-y-1">
                  <div className="text-[10px] text-slate-400 px-1 flex items-center gap-1">
                    <RefreshCw className="w-3 h-3" /> Dona / Passa controllo a:
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {otherPlayers.map((op) => (
                      <button
                        key={op.uid}
                        type="button"
                        onClick={() =>
                          run({
                            type: 'change_controller',
                            permanentUid: target.perm.uid,
                            newControllerUid: op.uid,
                          })
                        }
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                      >
                        {op.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Opponent permanent: reclaim control option (only when permitted by server: own card or solo dummy) */}
          {canTakeControlBattlefieldPerm && (
            <button
              type="button"
              onClick={() =>
                run({
                  type: 'change_controller',
                  permanentUid: target.perm.uid,
                  newControllerUid: myUid,
                })
              }
              className="w-full px-2.5 py-1.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-indigo-200 font-semibold flex items-center gap-2 cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5" /> Riprendi il Controllo
            </button>
          )}
        </div>
      )}
    </div>
  );
};
