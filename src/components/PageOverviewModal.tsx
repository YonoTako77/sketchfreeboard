import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Copy,
  FilePlus2,
  GripVertical,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {SketchbookRecord} from '../types/sketchbook';
import {SketchbookStorageAdapter} from '../storage/sketchbookStorage';

interface PageOverviewModalProps {
  isOpen: boolean;
  book: SketchbookRecord;
  activePageId: string;
  activePageThumbnail?: string;
  adapter: SketchbookStorageAdapter | null;
  onClose: () => void;
  onSelectPage: (pageId: string) => void;
  onAddPageAtEnd: () => void;
  onInsertPageAfter: (pageId: string) => void;
  onDuplicatePage: (pageId: string) => void;
  onDeletePage: (pageId: string) => void;
  onReorderPages: (fromIndex: number, toIndex: number) => void;
}

export const PageOverviewModal: React.FC<PageOverviewModalProps> = ({
  isOpen,
  book,
  activePageId,
  activePageThumbnail,
  adapter,
  onClose,
  onSelectPage,
  onAddPageAtEnd,
  onInsertPageAfter,
  onDuplicatePage,
  onDeletePage,
  onReorderPages,
}) => {
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragSessionRef = useRef<{
    pointerId: number;
    fromIndex: number;
    currentOverIndex: number;
  } | null>(null);

  // Lazy-load persisted thumbnails for pages in the book
  useEffect(() => {
    if (!isOpen || !adapter) return;
    let cancelled = false;
    setConfirmDeleteId(null);

    const loadAllThumbnails = async () => {
      const nextMap: Record<string, string> = {};
      if (activePageThumbnail) {
        nextMap[activePageId] = activePageThumbnail;
      }
      for (const pageId of book.pageIds) {
        if (cancelled) return;
        if (pageId === activePageId && activePageThumbnail) continue;
        const page = await adapter.loadPage(book.id, pageId);
        if (cancelled) return;
        if (page?.thumbnailDataUrl) {
          nextMap[pageId] = page.thumbnailDataUrl;
        }
      }
      if (!cancelled) {
        setThumbnails((prev) => ({...prev, ...nextMap}));
      }
    };

    void loadAllThumbnails();
    return () => {
      cancelled = true;
    };
  }, [activePageId, activePageThumbnail, adapter, book.id, book.pageIds, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const hitTestCardIndex = useCallback(
    (clientX: number, clientY: number): number | null => {
      for (let i = 0; i < book.pageIds.length; i++) {
        const el = cardRefs.current.get(book.pageIds[i]);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (
          clientX >= r.left &&
          clientX <= r.right &&
          clientY >= r.top &&
          clientY <= r.bottom
        ) {
          return i;
        }
      }
      return null;
    },
    [book.pageIds]
  );

  const handleDragGripDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, fromIndex: number) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (book.pageIds.length <= 1) return;
      e.stopPropagation();
      e.preventDefault();

      dragSessionRef.current = {
        pointerId: e.pointerId,
        fromIndex,
        currentOverIndex: fromIndex,
      };
      setDragFromIdx(fromIndex);
      setDragOverIdx(fromIndex);

      const onMove = (me: PointerEvent) => {
        const cur = dragSessionRef.current;
        if (!cur || me.pointerId !== cur.pointerId) return;
        const over = hitTestCardIndex(me.clientX, me.clientY);
        if (over !== null && over !== cur.currentOverIndex) {
          cur.currentOverIndex = over;
          setDragOverIdx(over);
        }
      };

      const finish = (ue: PointerEvent, commit: boolean) => {
        const cur = dragSessionRef.current;
        if (!cur || ue.pointerId !== cur.pointerId) return;
        const from = cur.fromIndex;
        const to = cur.currentOverIndex;
        dragSessionRef.current = null;
        setDragFromIdx(null);
        setDragOverIdx(null);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        if (commit && from !== to) {
          onReorderPages(from, to);
        }
      };

      const onUp = (ue: PointerEvent) => finish(ue, true);
      const onCancel = (ce: PointerEvent) => finish(ce, false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [book.pageIds.length, hitTestCardIndex, onReorderPages]
  );

  if (!isOpen) return null;

  const aspectRatio = `${book.pageWidth} / ${book.pageHeight}`;
  const canDelete = book.pageIds.length > 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/35 backdrop-blur-[2px] p-3 sm:p-6"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="ページ一覧"
        onPointerDown={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[88dvh] flex flex-col rounded-2xl bg-white border border-zinc-200 shadow-2xl shadow-zinc-950/15 overflow-hidden text-zinc-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-zinc-200/80 shrink-0">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight text-zinc-900 truncate">
                {book.title}
              </h2>
              <span className="font-mono text-xs tabular-nums text-zinc-500 shrink-0">
                全 {book.pageIds.length} ページ
              </span>
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
              タップで移動・左上のグリップをドラッグでページ順を入れ替え
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onAddPageAtEnd();
                onClose();
              }}
              className="min-h-[40px] px-3 flex items-center gap-1.5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 active:scale-[0.98] transition-all whitespace-nowrap"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>末尾に白紙追加</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="ページ一覧を閉じる"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Page Grid */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-zinc-50/70">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
            {book.pageIds.map((pageId, index) => {
              const isCurrent = pageId === activePageId;
              const thumb =
                pageId === activePageId && activePageThumbnail
                  ? activePageThumbnail
                  : thumbnails[pageId];
              const isDragged = dragFromIdx === index;
              const isDropTarget =
                dragFromIdx !== null &&
                dragOverIdx === index &&
                dragFromIdx !== index;

              return (
                <div
                  key={pageId}
                  ref={(el) => {
                    if (el) cardRefs.current.set(pageId, el);
                    else cardRefs.current.delete(pageId);
                  }}
                  className={`group flex flex-col rounded-xl bg-white border transition-all overflow-hidden ${
                    isDropTarget
                      ? 'border-blue-600 ring-2 ring-blue-500/30 scale-[1.01]'
                      : isCurrent
                        ? 'border-zinc-900 ring-2 ring-zinc-900/15'
                        : 'border-zinc-200 hover:border-zinc-300'
                  } ${isDragged ? 'opacity-45' : ''}`}
                >
                  {/* Top Bar: Drag Grip + Page Number */}
                  <div className="flex items-center justify-between gap-1 px-2 py-1.5 border-b border-zinc-100 bg-zinc-50/70">
                    <div className="flex items-center gap-1 min-w-0">
                      <div
                        role="button"
                        tabIndex={book.pageIds.length > 1 ? 0 : -1}
                        title="ドラッグしてページ順を入れ替え"
                        aria-label={`P.${index + 1}をドラッグして移動`}
                        onPointerDown={(e) => handleDragGripDown(e, index)}
                        className={`w-6 h-6 flex items-center justify-center rounded-md touch-none select-none ${
                          book.pageIds.length > 1
                            ? 'text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/70 cursor-grab active:cursor-grabbing'
                            : 'text-zinc-200 cursor-not-allowed'
                        }`}
                      >
                        <GripVertical className="w-3.5 h-3.5" />
                      </div>
                      <span
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          isCurrent ? 'text-zinc-900' : 'text-zinc-600'
                        }`}
                      >
                        P.{index + 1}
                      </span>
                    </div>
                    {isCurrent && (
                      <span className="text-[10px] font-semibold text-zinc-900 px-1.5 py-0.5 rounded bg-zinc-200/80">
                        表示中
                      </span>
                    )}
                  </div>

                  {/* Page Preview Surface */}
                  <button
                    type="button"
                    onClick={() => {
                      onSelectPage(pageId);
                      onClose();
                    }}
                    className="w-full p-2.5 bg-zinc-100/80 flex items-center justify-center hover:bg-zinc-200/50 transition-colors"
                  >
                    <div
                      style={{aspectRatio}}
                      className="w-full max-h-[148px] bg-white border border-zinc-200/90 shadow-xs overflow-hidden flex items-center justify-center"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={`ページ ${index + 1}`}
                          className="w-full h-full object-contain"
                          draggable={false}
                        />
                      ) : (
                        <span className="text-[11px] font-mono text-zinc-300">
                          白紙
                        </span>
                      )}
                    </div>
                  </button>

                  {/* Action Row */}
                  {confirmDeleteId === pageId ? (
                    <div className="flex items-center justify-between gap-1 px-2 py-1.5 bg-red-50 border-t border-red-200">
                      <span className="text-[11px] font-medium text-red-700">
                        削除しますか？
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1 text-[11px] font-medium text-zinc-700 rounded hover:bg-white"
                        >
                          戻る
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onDeletePage(pageId);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 rounded hover:bg-red-700"
                        >
                          削除
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 border-t border-zinc-100 divide-x divide-zinc-100">
                      <button
                        type="button"
                        onClick={() => onInsertPageAfter(pageId)}
                        title="このページの次に白紙を挿入"
                        aria-label={`P.${index + 1}の次に白紙を挿入`}
                        className="min-h-[36px] flex items-center justify-center text-zinc-500 hover:text-zinc-900 hover:bg-zinc-50 transition-colors"
                      >
                        <FilePlus2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDuplicatePage(pageId)}
                        title="このページを複製"
                        aria-label={`P.${index + 1}を複製`}
                        className="min-h-[36px] flex items-center justify-center text-zinc-500 hover:text-zinc-900 hover:bg-zinc-50 transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={!canDelete}
                        onClick={() => setConfirmDeleteId(pageId)}
                        title={
                          canDelete
                            ? 'このページを削除'
                            : '最後の1ページは削除できません'
                        }
                        aria-label={`P.${index + 1}を削除`}
                        className={`min-h-[36px] flex items-center justify-center transition-colors ${
                          canDelete
                            ? 'text-zinc-500 hover:text-red-600 hover:bg-red-50/50'
                            : 'text-zinc-300 cursor-not-allowed'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
