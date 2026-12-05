import React, {useEffect, useState} from 'react';
import {Crop, Loader2, Scaling, X} from 'lucide-react';
import {
  ResizeAnchor,
  SketchbookRecord,
  SketchbookResizeMode,
  resolveBookDpi,
} from '../types/sketchbook';
import {
  CanvasSizeDraft,
  CanvasSizeResolutionForm,
  createInitialCanvasSizeDraft,
} from './CanvasSizeResolutionForm';

interface SketchbookResizeModalProps {
  isOpen: boolean;
  book: SketchbookRecord | null;
  viewportWidth?: number;
  viewportHeight?: number;
  isProcessing: boolean;
  progressLabel: string | null;
  errorMessage: string | null;
  onClose: () => void;
  onConfirmResize: (params: {
    bookId: string;
    newWidth: number;
    newHeight: number;
    newDpi: number;
    newResolutionScale: number;
    newSizePreset: CanvasSizeDraft['sizePreset'];
    mode: SketchbookResizeMode;
    anchor: ResizeAnchor;
  }) => void;
}

const ANCHOR_GRID: Array<{id: ResizeAnchor; label: string}> = [
  {id: 'tl', label: '左上'},
  {id: 'tc', label: '上中央'},
  {id: 'tr', label: '右上'},
  {id: 'ml', label: '左中央'},
  {id: 'mc', label: '中央'},
  {id: 'mr', label: '右中央'},
  {id: 'bl', label: '左下'},
  {id: 'bc', label: '下中央'},
  {id: 'br', label: '右下'},
];

export const SketchbookResizeModal: React.FC<SketchbookResizeModalProps> = ({
  isOpen,
  book,
  viewportWidth,
  viewportHeight,
  isProcessing,
  progressLabel,
  errorMessage,
  onClose,
  onConfirmResize,
}) => {
  const [mode, setMode] = useState<SketchbookResizeMode>('resample');
  const [anchor, setAnchor] = useState<ResizeAnchor>('mc');
  const [draft, setDraft] = useState<CanvasSizeDraft>(() =>
    createInitialCanvasSizeDraft({viewportWidth, viewportHeight})
  );

  useEffect(() => {
    if (!isOpen || !book) return;
    setMode('resample');
    setAnchor('mc');
    setDraft(
      createInitialCanvasSizeDraft({
        viewportWidth,
        viewportHeight,
        presetId: book.sizePreset,
        width: book.pageWidth,
        height: book.pageHeight,
        dpi: resolveBookDpi(book),
        resolutionScale: 1,
      })
    );
  }, [isOpen, book, viewportWidth, viewportHeight]);

  if (!isOpen || !book) return null;

  const currentDpi = resolveBookDpi(book);
  const dimensionsChanged =
    draft.width !== book.pageWidth || draft.height !== book.pageHeight;
  const metadataChanged =
    draft.dpi !== currentDpi || draft.sizePreset !== book.sizePreset;
  const hasAnyChange = dimensionsChanged || metadataChanged;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isProcessing || !hasAnyChange) return;
    const prevScale = book.resolutionScale ?? 1;
    const computedNextScale =
      draft.sizePreset === book.sizePreset
        ? Math.round(prevScale * draft.resolutionScale * 100) / 100
        : draft.resolutionScale;

    onConfirmResize({
      bookId: book.id,
      newWidth: draft.width,
      newHeight: draft.height,
      newDpi: draft.dpi,
      newResolutionScale: computedNextScale,
      newSizePreset: draft.sizePreset,
      mode,
      anchor,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 backdrop-blur-[2px] p-3 sm:p-4"
      onPointerDown={(e) => {
        if (!isProcessing && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="用紙サイズ・解像度を変更"
        onPointerDown={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[calc(100dvh-24px)] flex flex-col rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden text-zinc-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-100 shrink-0">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight text-zinc-900 truncate">
              用紙サイズ・解像度を変更
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5 truncate">
              {book.title} · 全 {book.pageIds.length} ページ · 現在{' '}
              <span className="font-mono tabular-nums">
                {book.pageWidth}×{book.pageHeight}px · {currentDpi}dpi
              </span>
            </p>
          </div>
          <button
            type="button"
            disabled={isProcessing}
            onClick={onClose}
            aria-label="モーダルを閉じる"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto px-5 py-4 space-y-4"
        >
          {/* Resize Mode Selector */}
          <div>
            <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
              変更方式
            </span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-zinc-100">
              <button
                type="button"
                disabled={isProcessing}
                aria-pressed={mode === 'resample'}
                onClick={() => setMode('resample')}
                className={`min-h-[46px] px-2.5 py-1.5 flex flex-col items-center justify-center rounded-lg transition-colors ${
                  mode === 'resample'
                    ? 'bg-zinc-900 text-white shadow-xs'
                    : 'text-zinc-700 hover:text-zinc-900 hover:bg-white/80'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
                  <Scaling className="w-3.5 h-3.5 shrink-0" />
                  <span>解像度を変更</span>
                </span>
                <span
                  className={`text-[10px] mt-0.5 ${
                    mode === 'resample' ? 'text-zinc-300' : 'text-zinc-500'
                  }`}
                >
                  描画も拡大・縮小（高精細化）
                </span>
              </button>

              <button
                type="button"
                disabled={isProcessing}
                aria-pressed={mode === 'crop-pad'}
                onClick={() => setMode('crop-pad')}
                className={`min-h-[46px] px-2.5 py-1.5 flex flex-col items-center justify-center rounded-lg transition-colors ${
                  mode === 'crop-pad'
                    ? 'bg-zinc-900 text-white shadow-xs'
                    : 'text-zinc-700 hover:text-zinc-900 hover:bg-white/80'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
                  <Crop className="w-3.5 h-3.5 shrink-0" />
                  <span>用紙領域のみ変更</span>
                </span>
                <span
                  className={`text-[10px] mt-0.5 ${
                    mode === 'crop-pad' ? 'text-zinc-300' : 'text-zinc-500'
                  }`}
                >
                  等倍維持で余白追加・切り抜き
                </span>
              </button>
            </div>
          </div>

          {/* 9-Point Anchor Grid (only for crop-pad mode) */}
          {mode === 'crop-pad' && (
            <div className="flex items-center justify-between gap-4 py-2 border-y border-zinc-100">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-800">
                  基準位置（アンカー）
                </div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-snug">
                  余白の追加・切り抜き時に既存の絵を固定する基準点を選びます。
                </p>
              </div>
              <div
                role="radiogroup"
                aria-label="リサイズ基準位置"
                className="grid grid-cols-3 gap-1 p-1.5 rounded-xl bg-zinc-100 shrink-0"
              >
                {ANCHOR_GRID.map((item) => {
                  const selected = anchor === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={isProcessing}
                      role="radio"
                      aria-checked={selected}
                      aria-label={item.label}
                      title={item.label}
                      onClick={() => setAnchor(item.id)}
                      className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors ${
                        selected
                          ? 'bg-zinc-900 text-white shadow-xs'
                          : 'bg-white text-zinc-400 hover:text-zinc-800 hover:bg-zinc-50'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          selected ? 'bg-white' : 'bg-zinc-300'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Shared Size & Resolution Controls */}
          <CanvasSizeResolutionForm
            draft={draft}
            viewportWidth={viewportWidth}
            viewportHeight={viewportHeight}
            scaleSectionLabel="現在サイズ／基準サイズからの倍率"
            onChange={setDraft}
          />

          {/* Before -> After Summary */}
          <div className="rounded-xl bg-zinc-50 border border-zinc-200/80 px-3.5 py-2.5 space-y-1">
            <div className="text-[11px] font-medium text-zinc-500">
              変更内容の確認（全 {book.pageIds.length} ページ一括適用）
            </div>
            <div className="font-mono text-xs tabular-nums text-zinc-900">
              {book.pageWidth}×{book.pageHeight} ({currentDpi}dpi) →{' '}
              <span className="font-semibold text-blue-700">
                {draft.width}×{draft.height} ({draft.dpi}dpi)
              </span>
            </div>
            {dimensionsChanged && (
              <p className="text-[11px] text-zinc-500 leading-snug">
                変換中は Undo 履歴がリセットされます。処理完了までこのままお待ちください。
              </p>
            )}
          </div>

          {errorMessage && (
            <p className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {errorMessage}
            </p>
          )}

          {isProcessing && (
            <div className="flex items-center gap-2.5 rounded-xl bg-zinc-900 text-white px-3.5 py-3 text-xs font-medium">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span className="truncate">
                {progressLabel || '全ページを変換しています...'}
              </span>
            </div>
          )}

          {/* Action Footer */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={isProcessing}
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 transition-colors"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={isProcessing || !hasAnyChange}
              className="min-h-[44px] px-5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-40 transition-colors"
            >
              {isProcessing
                ? '変換中...'
                : dimensionsChanged
                  ? '全ページのサイズを変更'
                  : 'DPI・設定を反映'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
