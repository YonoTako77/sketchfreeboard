import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FolderSync,
  LayoutGrid,
  Plus,
} from 'lucide-react';
import {DockPosition} from '../types/board';
import {
  SketchbookRecord,
  SketchbookStorageStatus,
} from '../types/sketchbook';

interface PageFlipHudProps {
  book: SketchbookRecord;
  currentPageIndex: number;
  dockPosition: DockPosition;
  dockCollapsed: boolean;
  isActivelyDrawing: boolean;
  isPageTransitioning: boolean;
  storageStatus: SketchbookStorageStatus;
  onPrevPage: () => void;
  onNextPage: () => void;
  onOpenOverview: () => void;
  onReconnectOsFolder: () => void;
}

export const PageFlipHud: React.FC<PageFlipHudProps> = ({
  book,
  currentPageIndex,
  dockPosition,
  dockCollapsed,
  isActivelyDrawing,
  isPageTransitioning,
  storageStatus,
  onPrevPage,
  onNextPage,
  onOpenOverview,
  onReconnectOsFolder,
}) => {
  const totalPages = Math.max(1, book.pageIds.length);
  const pageNumber = Math.min(totalPages, Math.max(1, currentPageIndex + 1));
  const isFirstPage = pageNumber <= 1;
  const isLastPage = pageNumber >= totalPages;

  const fadeClass = isActivelyDrawing
    ? 'opacity-15 pointer-events-none'
    : 'opacity-100';

  const counterAnchorClass =
    dockPosition === 'top'
      ? 'bottom-[calc(env(safe-area-inset-bottom,0px)+12px)] left-1/2 -translate-x-1/2'
      : 'top-[calc(env(safe-area-inset-top,0px)+12px)] left-1/2 -translate-x-1/2';

  const leftButtonOffset =
    dockPosition === 'left' && !dockCollapsed
      ? 'left-[calc(env(safe-area-inset-left,0px)+74px)]'
      : 'left-[calc(env(safe-area-inset-left,0px)+10px)]';

  const rightButtonOffset =
    dockPosition === 'right' && !dockCollapsed
      ? 'right-[calc(env(safe-area-inset-right,0px)+74px)]'
      : 'right-[calc(env(safe-area-inset-right,0px)+10px)]';

  return (
    <>
      {/* Top/Bottom Center Page Indicator & Overview Trigger */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`fixed z-[28] flex items-center gap-1.5 transition-opacity duration-150 ${counterAnchorClass} ${fadeClass}`}
      >
        <button
          type="button"
          onClick={onOpenOverview}
          title="ページ一覧を開く (並べ替え・追加・複製)"
          aria-label={`ページ一覧を開く（現在 ${pageNumber} / ${totalPages} ページ）`}
          className="min-h-[40px] px-3 flex items-center gap-2 rounded-xl bg-white/92 backdrop-blur-md border border-zinc-200/90 shadow-sm shadow-zinc-900/5 text-zinc-800 hover:bg-white hover:border-zinc-300 active:scale-[0.98] transition-all whitespace-nowrap"
        >
          <LayoutGrid className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="font-mono text-xs font-semibold tabular-nums text-zinc-900">
            P.{pageNumber}
            <span className="text-zinc-400 font-normal"> / {totalPages}</span>
          </span>
          <span className="hidden sm:inline-block w-px h-3.5 bg-zinc-200 shrink-0" />
          <span className="hidden sm:inline-block text-xs font-medium text-zinc-600 max-w-[140px] truncate">
            {book.title}
          </span>
          <span className="hidden md:inline-block font-mono text-[10px] tabular-nums text-zinc-400">
            {book.pageWidth}×{book.pageHeight}
          </span>
        </button>

        {storageStatus.needsPermissionReconnect && (
          <button
            type="button"
            onClick={onReconnectOsFolder}
            title={`OSフォルダ「${storageStatus.savedDirectoryName ?? ''}」への書き込み権限を再接続`}
            className="min-h-[40px] px-3 flex items-center gap-1.5 rounded-xl bg-zinc-900 text-white shadow-sm text-xs font-medium hover:bg-zinc-800 active:scale-[0.98] transition-all whitespace-nowrap"
          >
            <FolderSync className="w-3.5 h-3.5 shrink-0" />
            <span>
              再接続
              {storageStatus.savedDirectoryName
                ? ` (${storageStatus.savedDirectoryName})`
                : ''}
            </span>
          </button>
        )}
      </div>

      {/* Left Edge: Previous Page Button */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`fixed top-1/2 -translate-y-1/2 z-[26] transition-opacity duration-150 ${leftButtonOffset} ${fadeClass}`}
      >
        <button
          type="button"
          disabled={isFirstPage || isPageTransitioning}
          onClick={onPrevPage}
          title={isFirstPage ? '最初のページです' : '前のページへ (PageUp)'}
          aria-label="前のページへ"
          className={`w-[44px] h-[56px] flex items-center justify-center rounded-xl border backdrop-blur-md transition-all ${
            isFirstPage || isPageTransitioning
              ? 'bg-white/45 border-zinc-200/60 text-zinc-300 cursor-not-allowed'
              : 'bg-white/88 border-zinc-200/90 text-zinc-700 shadow-sm hover:bg-white hover:text-zinc-900 hover:border-zinc-300 active:scale-95'
          }`}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
      </div>

      {/* Right Edge: Next Page / Instant New Page Button */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`fixed top-1/2 -translate-y-1/2 z-[26] transition-opacity duration-150 ${rightButtonOffset} ${fadeClass}`}
      >
        <button
          type="button"
          disabled={isPageTransitioning}
          onClick={onNextPage}
          title={
            isLastPage
              ? '新しい白紙ページを追加してめくる (PageDown)'
              : '次のページへ (PageDown)'
          }
          aria-label={
            isLastPage ? '新しい白紙ページを追加' : '次のページへ'
          }
          className={`w-[44px] h-[56px] flex flex-col items-center justify-center rounded-xl border backdrop-blur-md transition-all ${
            isPageTransitioning
              ? 'bg-white/45 border-zinc-200/60 text-zinc-300 cursor-not-allowed'
              : isLastPage
                ? 'bg-zinc-900/92 border-zinc-900 text-white shadow-sm hover:bg-zinc-800 active:scale-95'
                : 'bg-white/88 border-zinc-200/90 text-zinc-700 shadow-sm hover:bg-white hover:text-zinc-900 hover:border-zinc-300 active:scale-95'
          }`}
        >
          {isLastPage ? (
            <>
              <Plus className="w-4 h-4" />
              <span className="text-[9px] font-medium leading-none mt-0.5">
                新規
              </span>
            </>
          ) : (
            <ChevronRight className="w-5 h-5" />
          )}
        </button>
      </div>
    </>
  );
};
