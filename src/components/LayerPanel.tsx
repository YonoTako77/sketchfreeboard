import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertTriangle,
  AlignJustify,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  Grid3x3,
  Grip,
  GripVertical,
  ImagePlus,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  BoardGridSettings,
  BoardGridType,
  CANVAS_BG_PRESETS,
  GRID_COLOR_PRESETS,
  LayerConfig,
  LayerId,
  MAX_LAYERS,
  MIN_LAYERS,
  isLayerEditable,
} from '../types/board';

const GRID_TYPE_OPTIONS: ReadonlyArray<{
  id: BoardGridType;
  label: string;
  icon: React.FC<{className?: string}>;
}> = [
  {id: 'grid', label: '方眼', icon: Grid3x3},
  {id: 'ruled', label: '横罫', icon: AlignJustify},
  {id: 'dot', label: 'ドット', icon: Grip},
];

const DRAG_ACTIVATION_DISTANCE_PX = 4;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_SPEED_PX = 9;

interface ActiveDragSession {
  pointerId: number;
  sourceId: LayerId;
  sourceDisplayIdx: number;
  startX: number;
  startY: number;
  rowLeft: number;
  offsetY: number;
  rowWidth: number;
  currentX: number;
  currentY: number;
  activated: boolean;
  insertDisplayIdx: number;
  captureTarget: HTMLElement | null;
}

interface DragUiState {
  sourceId: LayerId;
  sourceDisplayIdx: number;
  insertDisplayIdx: number;
  ghostLeft: number;
  ghostTop: number;
  ghostWidth: number;
}

interface LayerPanelProps {
  layers: readonly LayerConfig[];
  activeLayerId: LayerId;
  backgroundColor: string;
  grid: BoardGridSettings;
  onSelectLayer: (id: LayerId) => void;
  onAddLayer: () => void;
  onDeleteLayer: (id: LayerId) => void;
  onMoveLayer: (id: LayerId, direction: 'up' | 'down') => void;
  onReorderLayer: (sourceId: LayerId, targetIndex: number) => void;
  hasLayerPixels: (id: LayerId) => boolean;
  onToggleVisibility: (id: LayerId) => void;
  onToggleLock: (id: LayerId) => void;
  onChangeOpacity: (id: LayerId, opacity: number) => void;
  onRenameLayer: (id: LayerId, newName: string) => void;
  onClearLayer: (id: LayerId) => void;
  onRequestInsertImage: (id: LayerId) => void;
  onDropImagesOnLayer: (id: LayerId, files: FileList) => void;
  onChangeBackgroundColor: (color: string) => void;
  onUpdateGrid: (partial: Partial<BoardGridSettings>) => void;
  maxLayers?: number;
  memoryAdvisory?: string | null;
  onMergeLayerDown?: (id: LayerId) => void;
  onClose?: () => void;
}

export const LayerPanel: React.FC<LayerPanelProps> = ({
  layers,
  activeLayerId,
  backgroundColor,
  grid,
  onSelectLayer,
  onAddLayer,
  onDeleteLayer,
  onMoveLayer,
  onReorderLayer,
  hasLayerPixels,
  onToggleVisibility,
  onToggleLock,
  onChangeOpacity,
  onRenameLayer,
  onClearLayer,
  onRequestInsertImage,
  onDropImagesOnLayer,
  onChangeBackgroundColor,
  onUpdateGrid,
  maxLayers,
  memoryAdvisory,
  onMergeLayerDown,
  onClose,
}) => {
  const [editingId, setEditingId] = useState<LayerId | null>(null);
  const [draftName, setDraftName] = useState('');
  const [confirmClearId, setConfirmClearId] = useState<LayerId | null>(null);
  const [deleteConfirmLayerId, setDeleteConfirmLayerId] =
    useState<LayerId | null>(null);
  const [dragOverLayerId, setDragOverLayerId] = useState<LayerId | null>(null);
  const [dragUi, setDragUi] = useState<DragUiState | null>(null);

  const effectiveMaxLayers = maxLayers ?? MAX_LAYERS;

  // Display top-to-bottom: Top layer (N) -> ... -> Bottom layer (1)
  const orderedLayers = [...layers].reverse();
  const activeLayer =
    layers.find((l) => l.id === activeLayerId) ?? layers[0];
  const activeLayerIdx = layers.findIndex((l) => l.id === activeLayer.id);
  const activeLayerEditable = isLayerEditable(activeLayer);
  const isActiveLocked = Boolean(activeLayer.locked);
  const canAddLayer = layers.length < effectiveMaxLayers;
  const canMoveUp =
    !isActiveLocked && activeLayerIdx >= 0 && activeLayerIdx < layers.length - 1;
  const canMoveDown = !isActiveLocked && activeLayerIdx > 0;
  const lowerLayer = activeLayerIdx > 0 ? layers[activeLayerIdx - 1] : null;
  const canMergeDown =
    Boolean(onMergeLayerDown) &&
    !isActiveLocked &&
    lowerLayer !== null &&
    !lowerLayer.locked;
  const canDeleteActive =
    layers.length > MIN_LAYERS && !isActiveLocked;
  const deleteTargetLayer = deleteConfirmLayerId
    ? layers.find((l) => l.id === deleteConfirmLayerId) ?? null
    : null;
  const deleteTargetHasPixels = deleteTargetLayer
    ? hasLayerPixels(deleteTargetLayer.id)
    : false;

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<LayerId, HTMLDivElement>>(new Map());
  const orderedLayersRef = useRef<LayerConfig[]>(orderedLayers);
  orderedLayersRef.current = orderedLayers;
  const onReorderLayerRef = useRef(onReorderLayer);
  onReorderLayerRef.current = onReorderLayer;

  const dragSessionRef = useRef<ActiveDragSession | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const justDraggedRef = useRef(false);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const bodyPrevStyleRef = useRef<{
    userSelect: string;
    cursor: string;
  } | null>(null);

  const computeInsertDisplayIndex = useCallback((clientY: number): number => {
    const items = orderedLayersRef.current;
    for (let i = 0; i < items.length; i++) {
      const el = rowRefs.current.get(items[i].id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (clientY < midY) {
        return i;
      }
    }
    return items.length;
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const restoreBodyDragStyles = useCallback(() => {
    if (bodyPrevStyleRef.current && typeof document !== 'undefined') {
      document.body.style.userSelect = bodyPrevStyleRef.current.userSelect;
      document.body.style.cursor = bodyPrevStyleRef.current.cursor;
      bodyPrevStyleRef.current = null;
    }
  }, []);

  const cancelLayerDrag = useCallback(() => {
    stopAutoScroll();
    const session = dragSessionRef.current;
    if (session?.captureTarget) {
      try {
        if (session.captureTarget.hasPointerCapture(session.pointerId)) {
          session.captureTarget.releasePointerCapture(session.pointerId);
        }
      } catch {
        // Ignore if capture was already released or unsupported
      }
    }
    dragSessionRef.current = null;
    if (cleanupListenersRef.current) {
      const teardown = cleanupListenersRef.current;
      cleanupListenersRef.current = null;
      teardown();
    }
    restoreBodyDragStyles();
    setDragUi(null);
  }, [restoreBodyDragStyles, stopAutoScroll]);

  useEffect(() => {
    return () => {
      cancelLayerDrag();
    };
  }, [cancelLayerDrag]);

  const startAutoScrollLoop = useCallback(() => {
    if (autoScrollRafRef.current !== null) return;
    const step = () => {
      const session = dragSessionRef.current;
      if (!session || !session.activated) {
        autoScrollRafRef.current = null;
        return;
      }
      const listEl = listContainerRef.current;
      if (listEl && listEl.scrollHeight > listEl.clientHeight + 1) {
        const rect = listEl.getBoundingClientRect();
        let delta = 0;
        if (session.currentY < rect.top + AUTO_SCROLL_EDGE_PX) {
          const intensity = Math.min(
            1,
            Math.max(0, (rect.top + AUTO_SCROLL_EDGE_PX - session.currentY) / AUTO_SCROLL_EDGE_PX)
          );
          if (listEl.scrollTop > 0) {
            delta = -Math.max(2, intensity * AUTO_SCROLL_MAX_SPEED_PX);
          }
        } else if (session.currentY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
          const intensity = Math.min(
            1,
            Math.max(
              0,
              (session.currentY - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX
            )
          );
          if (listEl.scrollTop < listEl.scrollHeight - listEl.clientHeight) {
            delta = Math.max(2, intensity * AUTO_SCROLL_MAX_SPEED_PX);
          }
        }
        if (delta !== 0) {
          listEl.scrollTop += delta;
          const nextInsert = computeInsertDisplayIndex(session.currentY);
          if (nextInsert !== session.insertDisplayIdx) {
            session.insertDisplayIdx = nextInsert;
            setDragUi((prev) =>
              prev ? {...prev, insertDisplayIdx: nextInsert} : prev
            );
          }
        }
      }
      autoScrollRafRef.current = requestAnimationFrame(step);
    };
    autoScrollRafRef.current = requestAnimationFrame(step);
  }, [computeInsertDisplayIndex]);

  const handleGripPointerDown = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      layer: LayerConfig,
      displayIdx: number
    ) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (layer.locked || editingId === layer.id || orderedLayersRef.current.length <= 1) {
        return;
      }
      e.stopPropagation();
      cancelLayerDrag();

      const rowEl = rowRefs.current.get(layer.id);
      const rowRect = rowEl?.getBoundingClientRect();
      const gripTarget = e.currentTarget;

      try {
        gripTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }

      const session: ActiveDragSession = {
        pointerId: e.pointerId,
        sourceId: layer.id,
        sourceDisplayIdx: displayIdx,
        startX: e.clientX,
        startY: e.clientY,
        rowLeft: rowRect ? rowRect.left : e.clientX - 16,
        offsetY: rowRect ? e.clientY - rowRect.top : 23,
        rowWidth: rowRect ? rowRect.width : 256,
        currentX: e.clientX,
        currentY: e.clientY,
        activated: false,
        insertDisplayIdx: displayIdx,
        captureTarget: gripTarget,
      };
      dragSessionRef.current = session;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const cur = dragSessionRef.current;
        if (!cur || moveEvent.pointerId !== cur.pointerId) return;

        cur.currentX = moveEvent.clientX;
        cur.currentY = moveEvent.clientY;

        if (!cur.activated) {
          const dist = Math.hypot(
            moveEvent.clientX - cur.startX,
            moveEvent.clientY - cur.startY
          );
          if (dist < DRAG_ACTIVATION_DISTANCE_PX) return;
          cur.activated = true;
          if (typeof document !== 'undefined' && !bodyPrevStyleRef.current) {
            bodyPrevStyleRef.current = {
              userSelect: document.body.style.userSelect,
              cursor: document.body.style.cursor,
            };
            document.body.style.userSelect = 'none';
            document.body.style.cursor = 'grabbing';
          }
          startAutoScrollLoop();
        }

        const nextInsert = computeInsertDisplayIndex(moveEvent.clientY);
        cur.insertDisplayIdx = nextInsert;
        const subtleDx = (moveEvent.clientX - cur.startX) * 0.15;
        setDragUi({
          sourceId: cur.sourceId,
          sourceDisplayIdx: cur.sourceDisplayIdx,
          insertDisplayIdx: nextInsert,
          ghostLeft: cur.rowLeft + subtleDx,
          ghostTop: moveEvent.clientY - cur.offsetY,
          ghostWidth: cur.rowWidth,
        });
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const cur = dragSessionRef.current;
        if (!cur || upEvent.pointerId !== cur.pointerId) return;

        const wasActivated = cur.activated;
        const sourceId = cur.sourceId;
        const fromDisplayIdx = cur.sourceDisplayIdx;
        const finalInsertDisplayIdx = wasActivated
          ? computeInsertDisplayIndex(upEvent.clientY)
          : fromDisplayIdx;

        cancelLayerDrag();

        if (!wasActivated) return;

        justDraggedRef.current = true;
        requestAnimationFrame(() => {
          justDraggedRef.current = false;
        });

        const currentOrdered = orderedLayersRef.current;
        const n = currentOrdered.length;
        const sourceLayer = currentOrdered.find((l) => l.id === sourceId);
        if (!sourceLayer || sourceLayer.locked) return;

        const liveFromDisplayIdx = currentOrdered.findIndex(
          (l) => l.id === sourceId
        );
        const effectiveFrom =
          liveFromDisplayIdx >= 0 ? liveFromDisplayIdx : fromDisplayIdx;

        if (
          finalInsertDisplayIdx === effectiveFrom ||
          finalInsertDisplayIdx === effectiveFrom + 1
        ) {
          return;
        }

        const nextDisplayIdx =
          finalInsertDisplayIdx > effectiveFrom
            ? finalInsertDisplayIdx - 1
            : finalInsertDisplayIdx;
        const targetDataIndex = n - 1 - nextDisplayIdx;
        onReorderLayerRef.current(sourceId, targetDataIndex);
      };

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        const cur = dragSessionRef.current;
        if (!cur || cancelEvent.pointerId !== cur.pointerId) return;
        cancelLayerDrag();
      };

      const handleKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          cancelLayerDrag();
        }
      };

      const handleWindowBlur = () => {
        cancelLayerDrag();
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerCancel);
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('blur', handleWindowBlur);

      cleanupListenersRef.current = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerCancel);
        window.removeEventListener('keydown', handleKeyDown);
        window.removeEventListener('blur', handleWindowBlur);
      };
    },
    [cancelLayerDrag, computeInsertDisplayIndex, editingId, startAutoScrollLoop]
  );

  const isValidDropSlot =
    dragUi !== null &&
    dragUi.insertDisplayIdx !== dragUi.sourceDisplayIdx &&
    dragUi.insertDisplayIdx !== dragUi.sourceDisplayIdx + 1;

  const draggedLayer = dragUi
    ? orderedLayers.find((l) => l.id === dragUi.sourceId) ?? null
    : null;

  const startEditing = (layer: LayerConfig) => {
    setEditingId(layer.id);
    setDraftName(layer.name);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const trimmed = draftName.trim();
    if (trimmed.length > 0) {
      onRenameLayer(editingId, trimmed.slice(0, 24));
    }
    setEditingId(null);
  };

  return (
    <div className="w-[288px] sm:w-[304px] max-h-[calc(100dvh-112px)] flex flex-col overflow-hidden rounded-2xl bg-white/96 backdrop-blur-md border border-zinc-200/90 shadow-xl shadow-zinc-900/10 text-zinc-900">
      <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-zinc-100 bg-white/96">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-zinc-900">
              レイヤー
            </h2>
            <span className="text-[11px] font-mono tabular-nums text-zinc-500">
              {layers.length} / {effectiveMaxLayers}
            </span>
          </div>
          <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
            左端ドラッグで並び替え・画像ドロップ可
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={!canAddLayer}
            onClick={onAddLayer}
            title={
              canAddLayer
                ? '新しいレイヤーを上に追加'
                : `レイヤーは最大 ${effectiveMaxLayers} 枚までです`
            }
            aria-label="新しいレイヤーを追加"
            className={`min-h-[36px] px-2.5 flex items-center justify-center gap-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              canAddLayer
                ? 'bg-zinc-900 text-white hover:bg-zinc-800 active:scale-[0.98]'
                : 'bg-zinc-100 text-zinc-400 cursor-not-allowed'
            }`}
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>追加</span>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="レイヤーパネルを閉じる"
              className="min-w-[40px] min-h-[40px] -mr-1.5 flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pt-2.5 pb-4">
        {/* High-Resolution / High-Layer Memory Advisory */}
        {memoryAdvisory && (
          <div className="mb-2 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-2.5 py-2 text-[11px] leading-snug text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span>{memoryAdvisory}</span>
          </div>
        )}

        {/* Dynamic layers stack (top to bottom, scrollable for 5+ layers) */}
        <div
          ref={listContainerRef}
          className={`flex flex-col gap-1.5 py-1 max-h-[268px] overflow-y-auto overscroll-contain pr-0.5 ${
            dragUi ? 'select-none' : ''
          }`}
        >
        {orderedLayers.map((layer, displayIdx) => {
          const isActive = layer.id === activeLayerId;
          const isEditing = editingId === layer.id;
          const editable = isLayerEditable(layer);
          const isDragOver = dragOverLayerId === layer.id;
          const isBeingDragged = dragUi?.sourceId === layer.id;
          const canDragRow =
            !layer.locked && !isEditing && orderedLayers.length > 1;
          const showTopInsertLine =
            isValidDropSlot && dragUi?.insertDisplayIdx === displayIdx;
          const showBottomInsertLine =
            isValidDropSlot &&
            displayIdx === orderedLayers.length - 1 &&
            dragUi?.insertDisplayIdx === orderedLayers.length;

          return (
            <div
              key={layer.id}
              ref={(el) => {
                if (el) {
                  rowRefs.current.set(layer.id, el);
                } else {
                  rowRefs.current.delete(layer.id);
                }
              }}
              className="relative"
            >
              {showTopInsertLine && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-[4px] left-1 right-1 z-20 flex items-center"
                >
                  <span className="w-[7px] h-[7px] rounded-full bg-blue-600 ring-2 ring-white shrink-0 -ml-0.5" />
                  <span className="flex-1 h-[2px] rounded-full bg-blue-600" />
                </div>
              )}

              <div
                onClick={() => {
                  if (justDraggedRef.current || isEditing) return;
                  onSelectLayer(layer.id);
                }}
                onDragOver={(e) => {
                  if (!e.dataTransfer?.types?.includes('Files')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = editable ? 'copy' : 'none';
                  if (dragOverLayerId !== layer.id) {
                    setDragOverLayerId(layer.id);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragOverLayerId((cur) => (cur === layer.id ? null : cur));
                  }
                }}
                onDrop={(e) => {
                  if (!e.dataTransfer?.files?.length) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOverLayerId(null);
                  onDropImagesOnLayer(layer.id, e.dataTransfer.files);
                }}
                className={`group flex items-center gap-1 rounded-xl pl-1 pr-1.5 py-1.5 min-h-[46px] border transition-colors cursor-pointer ${
                  isBeingDragged ? 'opacity-40' : ''
                } ${
                  isDragOver
                    ? editable
                      ? 'bg-blue-50 text-blue-950 border-blue-500 ring-2 ring-blue-500/25'
                      : 'bg-amber-50 text-amber-950 border-amber-400 ring-2 ring-amber-400/25'
                    : isActive
                      ? 'bg-zinc-900 text-white border-zinc-900'
                      : 'bg-zinc-50/70 text-zinc-800 border-transparent hover:bg-zinc-100'
                }`}
              >
                {/* Left-Edge Drag Reorder Grip Handle (Touch / Pen / Mouse) */}
                <div
                  role="button"
                  tabIndex={canDragRow ? 0 : -1}
                  aria-disabled={!canDragRow}
                  aria-label={
                    layer.locked
                      ? `${layer.name}はロック中のためドラッグ移動不可`
                      : `${layer.name}をドラッグして並び替え`
                  }
                  title={
                    layer.locked
                      ? 'ロック中のためドラッグ移動不可'
                      : orderedLayers.length <= 1
                        ? 'レイヤーが1枚のため移動不可'
                        : 'ドラッグして並び替え'
                  }
                  onPointerDown={(e) =>
                    handleGripPointerDown(e, layer, displayIdx)
                  }
                  onKeyDown={(e) => {
                    if (!canDragRow) return;
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      e.stopPropagation();
                      onMoveLayer(layer.id, 'up');
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      e.stopPropagation();
                      onMoveLayer(layer.id, 'down');
                    }
                  }}
                  className={`w-6 self-stretch min-h-[36px] shrink-0 flex items-center justify-center rounded-lg touch-none select-none transition-colors ${
                    canDragRow
                      ? isActive
                        ? 'text-white/55 hover:text-white hover:bg-white/10 cursor-grab active:cursor-grabbing'
                        : 'text-zinc-400 hover:text-zinc-700 hover:bg-zinc-200/70 cursor-grab active:cursor-grabbing'
                      : isActive
                        ? 'text-white/25 cursor-not-allowed'
                        : 'text-zinc-300 opacity-50 cursor-not-allowed'
                  }`}
                >
                  <GripVertical className="w-3.5 h-3.5 shrink-0" />
                </div>

                {/* Fixed Layer Number */}
                <span
                  className={`w-[22px] h-[22px] shrink-0 rounded-md flex items-center justify-center text-[11px] font-mono font-semibold tabular-nums ${
                    isDragOver
                      ? editable
                        ? 'bg-blue-600 text-white'
                        : 'bg-amber-500 text-white'
                      : isActive
                        ? 'bg-white/15 text-white'
                        : 'bg-zinc-200/80 text-zinc-700'
                  }`}
                >
                  {layer.index}
                </span>

                {/* Layer Name or Inline Rename Input */}
                <div className="flex-1 min-w-0 pl-0.5">
                  {isEditing ? (
                    <div
                      className="flex items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitEdit();
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        onBlur={commitEdit}
                        autoFocus
                        maxLength={24}
                        className="w-full rounded-md bg-white px-2 py-1 text-xs text-zinc-900 border border-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={commitEdit}
                        aria-label="名称を確定"
                        className="p-1 rounded-md bg-blue-600 text-white hover:bg-blue-700"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div
                      className="flex items-center gap-1 min-w-0"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startEditing(layer);
                      }}
                    >
                      <span
                        className={`text-xs font-medium truncate ${
                          !layer.visible ? 'opacity-45 line-through' : ''
                        }`}
                      >
                        {layer.name}
                      </span>
                      <span
                        className={`text-[10px] font-mono tabular-nums shrink-0 ${
                          isActive ? 'text-zinc-300' : 'text-zinc-400'
                        }`}
                      >
                        {Math.round(layer.opacity * 100)}%
                      </span>
                    </div>
                  )}
                </div>

                {/* Quick Per-Layer Image Insert Trigger */}
                {!isEditing && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRequestInsertImage(layer.id);
                    }}
                    aria-label={`${layer.name}に画像を挿入`}
                    title={
                      editable
                        ? `${layer.name}に画像を挿入（ドロップも可）`
                        : !layer.visible
                          ? '非表示のため画像挿入不可'
                          : 'ロック中のため画像挿入不可'
                    }
                    className={`min-w-[28px] min-h-[34px] flex items-center justify-center rounded-lg transition-colors shrink-0 ${
                      !editable
                        ? isActive
                          ? 'text-zinc-500 opacity-50'
                          : 'text-zinc-300 opacity-60'
                        : isDragOver
                          ? 'text-blue-700 bg-blue-100'
                          : isActive
                            ? 'text-zinc-300 hover:text-white hover:bg-white/10'
                            : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/70'
                    }`}
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                  </button>
                )}

                {/* Rename Trigger */}
                {!isEditing && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      startEditing(layer);
                    }}
                    aria-label={`${layer.name}の名称を変更`}
                    title="名称を変更"
                    className={`min-w-[26px] min-h-[34px] flex items-center justify-center rounded-lg transition-colors shrink-0 ${
                      isActive && !isDragOver
                        ? 'text-zinc-300 hover:text-white hover:bg-white/10'
                        : 'text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/70'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}

                {/* Lock Toggle */}
                {!isEditing && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleLock(layer.id);
                    }}
                    aria-label={
                      layer.locked
                        ? `${layer.name}のロックを解除`
                        : `${layer.name}をロック`
                    }
                    aria-pressed={Boolean(layer.locked)}
                    title={
                      layer.locked
                        ? 'ロック中（編集・並び替え・複数選択の対象外）'
                        : 'タップでロック'
                    }
                    className={`min-w-[28px] min-h-[34px] flex items-center justify-center rounded-lg transition-colors shrink-0 ${
                      layer.locked
                        ? isActive
                          ? 'text-amber-300 bg-white/10 hover:bg-white/15'
                          : 'text-amber-700 bg-amber-50 hover:bg-amber-100'
                        : isActive
                          ? 'text-zinc-400 hover:text-white hover:bg-white/10'
                          : 'text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/70'
                    }`}
                  >
                    {layer.locked ? (
                      <Lock className="w-3.5 h-3.5" />
                    ) : (
                      <LockOpen className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}

                {/* Visibility Toggle */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleVisibility(layer.id);
                  }}
                  aria-label={
                    layer.visible
                      ? `${layer.name}を非表示`
                      : `${layer.name}を表示`
                  }
                  title={layer.visible ? '表示中（タップで非表示）' : '非表示'}
                  className={`min-w-[30px] min-h-[34px] flex items-center justify-center rounded-lg transition-colors shrink-0 ${
                    isActive
                      ? layer.visible
                        ? 'text-white hover:bg-white/10'
                        : 'text-zinc-400 hover:bg-white/10'
                      : layer.visible
                        ? 'text-zinc-700 hover:bg-zinc-200/70'
                        : 'text-zinc-400 hover:bg-zinc-200/70'
                  }`}
                >
                  {layer.visible ? (
                    <Eye className="w-4 h-4" />
                  ) : (
                    <EyeOff className="w-4 h-4" />
                  )}
                </button>
              </div>

              {showBottomInsertLine && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -bottom-[4px] left-1 right-1 z-20 flex items-center"
                >
                  <span className="w-[7px] h-[7px] rounded-full bg-blue-600 ring-2 ring-white shrink-0 -ml-0.5" />
                  <span className="flex-1 h-[2px] rounded-full bg-blue-600" />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Selected Layer Order, Merge & Delete Controls */}
      <div className="mt-2 pt-2.5 border-t border-zinc-100">
        <div
          className={`grid ${onMergeLayerDown ? 'grid-cols-4' : 'grid-cols-3'} gap-1.5`}
        >
          <button
            type="button"
            disabled={!canMoveUp}
            onClick={() => onMoveLayer(activeLayer.id, 'up')}
            title={
              isActiveLocked
                ? 'ロック中のため移動できません'
                : canMoveUp
                  ? `${activeLayer.name}を1つ上に移動`
                  : '最上位のレイヤーです'
            }
            aria-label="選択レイヤーを1つ上に移動"
            className={`min-h-[38px] px-1.5 flex items-center justify-center gap-1 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
              canMoveUp
                ? 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 active:scale-[0.98]'
                : 'border-zinc-100 bg-zinc-50 text-zinc-300 cursor-not-allowed'
            }`}
          >
            <ArrowUp className="w-3.5 h-3.5 shrink-0" />
            <span>上へ</span>
          </button>

          <button
            type="button"
            disabled={!canMoveDown}
            onClick={() => onMoveLayer(activeLayer.id, 'down')}
            title={
              isActiveLocked
                ? 'ロック中のため移動できません'
                : canMoveDown
                  ? `${activeLayer.name}を1つ下に移動`
                  : '最下位のレイヤーです'
            }
            aria-label="選択レイヤーを1つ下に移動"
            className={`min-h-[38px] px-1.5 flex items-center justify-center gap-1 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
              canMoveDown
                ? 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 active:scale-[0.98]'
                : 'border-zinc-100 bg-zinc-50 text-zinc-300 cursor-not-allowed'
            }`}
          >
            <ArrowDown className="w-3.5 h-3.5 shrink-0" />
            <span>下へ</span>
          </button>

          {onMergeLayerDown && (
            <button
              type="button"
              disabled={!canMergeDown}
              onClick={() => onMergeLayerDown(activeLayer.id)}
              title={
                isActiveLocked
                  ? 'ロック中のため結合できません'
                  : !lowerLayer
                    ? '結合先の下レイヤーがありません'
                    : lowerLayer.locked
                      ? '下のレイヤーがロック中のため結合できません'
                      : `${activeLayer.name}を下のレイヤー（${lowerLayer.name}）と結合`
              }
              aria-label="下のレイヤーと結合"
              className={`min-h-[38px] px-1.5 flex items-center justify-center gap-1 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                canMergeDown
                  ? 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 active:scale-[0.98]'
                  : 'border-zinc-100 bg-zinc-50 text-zinc-300 cursor-not-allowed'
              }`}
            >
              <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
              <span>結合</span>
            </button>
          )}

          <button
            type="button"
            disabled={!canDeleteActive}
            onClick={() => setDeleteConfirmLayerId(activeLayer.id)}
            title={
              layers.length <= MIN_LAYERS
                ? '最低1枚のレイヤーが必要です'
                : activeLayer.locked
                  ? 'ロック中のため削除できません'
                  : `${activeLayer.name}を削除`
            }
            aria-label="選択レイヤーを削除"
            className={`min-h-[38px] px-1.5 flex items-center justify-center gap-1 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
              canDeleteActive
                ? 'border-zinc-200 bg-white text-zinc-700 hover:text-red-600 hover:border-red-200 hover:bg-red-50/50 active:scale-[0.98]'
                : 'border-zinc-100 bg-zinc-50 text-zinc-300 cursor-not-allowed'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>削除</span>
          </button>
        </div>
      </div>

      {/* Selected Layer Opacity & Clear Controls */}
      <div className="mt-3 pt-3 border-t border-zinc-100 space-y-3">
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-zinc-600 font-medium truncate pr-2">
              {activeLayer.name} の不透明度
            </span>
            <span className="font-mono tabular-nums text-zinc-900 font-medium">
              {Math.round(activeLayer.opacity * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(activeLayer.opacity * 100)}
            onChange={(e) =>
              onChangeOpacity(activeLayer.id, Number(e.target.value) / 100)
            }
            className="studio-slider w-full"
            aria-label="選択レイヤーの不透明度"
          />
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => onRequestInsertImage(activeLayer.id)}
            className={`w-full min-h-[40px] px-3 flex items-center justify-center gap-1.5 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
              activeLayerEditable
                ? 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 active:scale-[0.99]'
                : 'border-zinc-200 bg-zinc-50 text-zinc-400 hover:bg-zinc-100'
            }`}
          >
            <ImagePlus className="w-3.5 h-3.5 shrink-0" />
            <span>
              {activeLayerEditable
                ? 'このレイヤーに画像を挿入'
                : !activeLayer.visible
                  ? '非表示のため画像挿入不可'
                  : 'ロック中のため画像挿入不可'}
            </span>
          </button>

          {confirmClearId === activeLayer.id && !activeLayer.locked ? (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2">
              <span className="text-[11px] font-medium text-red-700">
                描画をすべて消去しますか？
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmClearId(null)}
                  className="px-2 py-1 text-[11px] font-medium text-zinc-700 rounded-md hover:bg-white transition-colors"
                >
                  戻る
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClearLayer(activeLayer.id);
                    setConfirmClearId(null);
                  }}
                  className="px-2.5 py-1 text-[11px] font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors"
                >
                  消去
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={Boolean(activeLayer.locked)}
              onClick={() => setConfirmClearId(activeLayer.id)}
              className={`w-full min-h-[38px] flex items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition-colors ${
                activeLayer.locked
                  ? 'border-zinc-200 text-zinc-400 bg-zinc-50 cursor-not-allowed'
                  : 'border-zinc-200 text-zinc-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50/50'
              }`}
            >
              {activeLayer.locked ? (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  <span>ロック中のためクリア不可</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>このレイヤーの描画をクリア</span>
                </>
              )}
            </button>
          )}

          <p className="text-[11px] text-zinc-400 leading-relaxed">
            画像はキャンバス全面や各レイヤー行へのドラッグ＆ドロップでも挿入できます。
          </p>
        </div>
      </div>

      {/* Board Background Color (Paper Base — Non-Drawable) */}
      <div className="mt-3.5 pt-3 border-t border-zinc-100">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-zinc-700">
            背景カラー
          </span>
          <label
            className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-600 hover:text-zinc-900 cursor-pointer"
            title="自由な背景色を選択"
          >
            <span>{backgroundColor.toUpperCase()}</span>
            <input
              type="color"
              value={backgroundColor}
              onChange={(e) => onChangeBackgroundColor(e.target.value)}
              aria-label="自由な背景カラーを選択"
              className="w-6 h-6 rounded-md border border-zinc-200 cursor-pointer bg-transparent p-0"
            />
          </label>
        </div>

        <div className="flex items-center justify-between gap-1.5">
          {CANVAS_BG_PRESETS.map((preset) => {
            const selected =
              backgroundColor.toLowerCase() === preset.color.toLowerCase();
            return (
              <button
                key={preset.color}
                type="button"
                onClick={() => onChangeBackgroundColor(preset.color)}
                title={preset.name}
                aria-label={`背景色を${preset.name}に変更`}
                aria-pressed={selected}
                className={`w-7 h-7 rounded-full border transition-transform active:scale-95 ${
                  selected
                    ? 'ring-2 ring-offset-2 ring-zinc-900 border-zinc-400 scale-105'
                    : 'border-zinc-300/90 hover:scale-105'
                }`}
                style={{backgroundColor: preset.color}}
              />
            );
          })}
        </div>
      </div>

      {/* Board Ruling Lines / Grid Guide (Per-Board, Non-Destructive) */}
      <div className="mt-3.5 pt-3 border-t border-zinc-100 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-zinc-700">罫線</span>
            <span className="ml-2 text-[11px] text-zinc-400">
              {grid.visible ? '表示中' : '非表示'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={grid.visible}
            aria-label="ボードの罫線表示を切り替え"
            onClick={() => onUpdateGrid({visible: !grid.visible})}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              grid.visible ? 'bg-zinc-900' : 'bg-zinc-200'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                grid.visible ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {grid.visible && (
          <div className="space-y-3">
            {/* Pattern Type Selector */}
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-zinc-100">
              {GRID_TYPE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = grid.type === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onUpdateGrid({type: opt.id})}
                    className={`min-h-[38px] px-1.5 flex items-center justify-center gap-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-white text-zinc-900 shadow-xs'
                        : 'text-zinc-600 hover:text-zinc-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Ruling Line Color */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-medium text-zinc-500">
                  罫線カラー
                </span>
                <label
                  className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-600 hover:text-zinc-900 cursor-pointer"
                  title="自由な罫線カラーを選択"
                >
                  <span>{grid.color.toUpperCase()}</span>
                  <input
                    type="color"
                    value={grid.color}
                    onChange={(e) => onUpdateGrid({color: e.target.value})}
                    aria-label="自由な罫線カラーを選択"
                    className="w-6 h-6 rounded-md border border-zinc-200 cursor-pointer bg-transparent p-0"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                {GRID_COLOR_PRESETS.map((preset) => {
                  const selected =
                    grid.color.toLowerCase() === preset.color.toLowerCase();
                  return (
                    <button
                      key={preset.color}
                      type="button"
                      onClick={() => onUpdateGrid({color: preset.color})}
                      title={preset.name}
                      aria-label={`罫線カラーを${preset.name}に変更`}
                      aria-pressed={selected}
                      className={`w-7 h-7 rounded-full border transition-transform active:scale-95 ${
                        selected
                          ? 'ring-2 ring-offset-2 ring-zinc-900 border-zinc-400 scale-105'
                          : 'border-zinc-300/90 hover:scale-105'
                      }`}
                      style={{backgroundColor: preset.color}}
                    />
                  );
                })}
              </div>
            </div>

            {/* Ruling Line Opacity */}
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-zinc-600 font-medium">透明度</span>
                <span className="font-mono tabular-nums text-zinc-900 font-medium">
                  {Math.round(grid.opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                value={Math.round(grid.opacity * 100)}
                onChange={(e) =>
                  onUpdateGrid({opacity: Number(e.target.value) / 100})
                }
                className="studio-slider w-full"
                aria-label="罫線の透明度"
              />
            </div>

            {/* Ruling Line Spacing */}
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-zinc-600 font-medium">間隔</span>
                <span className="font-mono tabular-nums text-zinc-900 font-medium">
                  {grid.spacing}px
                </span>
              </div>
              <input
                type="range"
                min={16}
                max={160}
                step={4}
                value={grid.spacing}
                onChange={(e) => onUpdateGrid({spacing: Number(e.target.value)})}
                className="studio-slider w-full"
                aria-label="罫線の間隔"
              />
            </div>
          </div>
        )}
      </div>
      </div>

      {/* Delete Layer Confirmation Dialog (Portal to body to avoid popover clipping) */}
      {deleteTargetLayer &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-layer-dialog-title"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setDeleteConfirmLayerId(null)}
            className="fixed inset-0 z-50 bg-zinc-950/40 backdrop-blur-[2px] flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[344px] rounded-2xl bg-white border border-zinc-200 shadow-2xl shadow-zinc-950/20 p-5 text-zinc-900 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <h3
                    id="delete-layer-dialog-title"
                    className="text-sm font-semibold text-zinc-900"
                  >
                    レイヤーを削除しますか？
                  </h3>
                  <div className="flex items-center gap-1.5 text-xs text-zinc-600">
                    <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-800 font-mono tabular-nums text-[11px] font-semibold shrink-0">
                      L{deleteTargetLayer.index}
                    </span>
                    <span className="font-medium truncate">
                      {deleteTargetLayer.name}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteConfirmLayerId(null)}
                  aria-label="閉じる"
                  className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {deleteTargetHasPixels ? (
                <div className="flex items-start gap-2.5 rounded-xl bg-red-50 border border-red-200/80 p-3 text-red-800">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <p className="text-xs leading-relaxed">
                    このレイヤーには描画データがあります。削除すると描画内容も完全に消去され、元に戻せません。
                  </p>
                </div>
              ) : (
                <div className="rounded-xl bg-zinc-50 border border-zinc-200/80 p-3 text-zinc-600">
                  <p className="text-xs leading-relaxed">
                    このレイヤーは空です。削除しても他のレイヤーの描画には影響しません。
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setDeleteConfirmLayerId(null)}
                  className="min-h-[42px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50 transition-colors"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetId = deleteTargetLayer.id;
                    setDeleteConfirmLayerId(null);
                    setConfirmClearId(null);
                    onDeleteLayer(targetId);
                  }}
                  className="min-h-[42px] px-3 rounded-xl bg-red-600 text-xs font-semibold text-white hover:bg-red-700 active:scale-[0.99] transition-colors"
                >
                  レイヤーを削除
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Floating Drag Ghost Preview (Portal to body so it is never clipped) */}
      {dragUi &&
        draggedLayer &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            style={{
              width: `${dragUi.ghostWidth}px`,
              transform: `translate3d(${dragUi.ghostLeft}px, ${dragUi.ghostTop}px, 0)`,
            }}
            className={`fixed left-0 top-0 z-[70] pointer-events-none flex items-center gap-1.5 rounded-xl pl-1.5 pr-2.5 py-1.5 min-h-[46px] border shadow-xl shadow-zinc-950/15 backdrop-blur-md ${
              draggedLayer.id === activeLayerId
                ? 'bg-zinc-900/95 text-white border-zinc-800'
                : 'bg-white/95 text-zinc-900 border-zinc-300'
            }`}
          >
            <span
              className={`w-5 flex items-center justify-center shrink-0 ${
                draggedLayer.id === activeLayerId
                  ? 'text-white/75'
                  : 'text-zinc-500'
              }`}
            >
              <GripVertical className="w-3.5 h-3.5" />
            </span>
            <span
              className={`w-[22px] h-[22px] shrink-0 rounded-md flex items-center justify-center text-[11px] font-mono font-semibold tabular-nums ${
                draggedLayer.id === activeLayerId
                  ? 'bg-white/15 text-white'
                  : 'bg-zinc-200/80 text-zinc-700'
              }`}
            >
              {draggedLayer.index}
            </span>
            <span
              className={`flex-1 min-w-0 text-xs font-medium truncate ${
                !draggedLayer.visible ? 'opacity-45 line-through' : ''
              }`}
            >
              {draggedLayer.name}
            </span>
            <span
              className={`text-[10px] font-mono tabular-nums shrink-0 ${
                draggedLayer.id === activeLayerId
                  ? 'text-zinc-300'
                  : 'text-zinc-500'
              }`}
            >
              {Math.round(draggedLayer.opacity * 100)}%
            </span>
            {!draggedLayer.visible && (
              <EyeOff className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
