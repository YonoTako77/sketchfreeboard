import React, {useEffect, useState} from 'react';
import {AlertTriangle, Loader2, Scaling, X} from 'lucide-react';
import {
  BOARD_DPI_PRESETS,
  BOARD_MAX_DPI,
  BOARD_MIN_DPI,
  BOARD_RESOLUTION_SCALE_OPTIONS,
  BoardRecord,
  BoardResolutionScale,
  clampBoardDpi,
  getDefaultDpiForBoardScale,
  resolveBoardDpi,
  resolveBoardResolutionScale,
} from '../types/board';

interface BoardResolutionModalProps {
  isOpen: boolean;
  board: BoardRecord | null;
  isProcessing: boolean;
  progressLabel: string | null;
  errorMessage: string | null;
  onClose: () => void;
  onConfirm: (params: {
    boardId: string;
    newScale: BoardResolutionScale;
    newDpi: number;
  }) => void;
}

const SCALE_META: Record<
  BoardResolutionScale,
  {label: string; memoryFactor: string; desc: string}
> = {
  1: {
    label: '標準',
    memoryFactor: '標準メモリ',
    desc: '軽快な描画・広大なラフやメモ向け',
  },
  1.5: {
    label: '高精細',
    memoryFactor: 'メモリ約 2.2 倍',
    desc: '軽さと線のシャープさを両立',
  },
  2: {
    label: '超高精細',
    memoryFactor: 'メモリ約 4 倍',
    desc: 'Retina・拡大清書・細密ペン入れ向け',
  },
};

export const BoardResolutionModal: React.FC<BoardResolutionModalProps> = ({
  isOpen,
  board,
  isProcessing,
  progressLabel,
  errorMessage,
  onClose,
  onConfirm,
}) => {
  const [selectedScale, setSelectedScale] = useState<BoardResolutionScale>(1);
  const [selectedDpi, setSelectedDpi] = useState<number>(144);
  const [dpiCustomized, setDpiCustomized] = useState(false);

  useEffect(() => {
    if (!isOpen || !board) return;
    const curScale = resolveBoardResolutionScale(board);
    const curDpi = resolveBoardDpi(board);
    setSelectedScale(curScale);
    setSelectedDpi(curDpi);
    setDpiCustomized(curDpi !== getDefaultDpiForBoardScale(curScale));
  }, [isOpen, board]);

  if (!isOpen || !board) return null;

  const currentScale = resolveBoardResolutionScale(board);
  const currentDpi = resolveBoardDpi(board);
  const scaleChanged = selectedScale !== currentScale;
  const dpiChanged = selectedDpi !== currentDpi;
  const hasChange = scaleChanged || dpiChanged;

  const handleSelectScale = (next: BoardResolutionScale) => {
    setSelectedScale(next);
    if (!dpiCustomized) {
      setSelectedDpi(getDefaultDpiForBoardScale(next));
    }
  };

  const handleSelectDpi = (raw: number) => {
    const clamped = clampBoardDpi(raw);
    setSelectedDpi(clamped);
    setDpiCustomized(clamped !== getDefaultDpiForBoardScale(selectedScale));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isProcessing || !hasChange) return;
    onConfirm({
      boardId: board.id,
      newScale: selectedScale,
      newDpi: selectedDpi,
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
        aria-label="描画解像度・DPI を変更"
        onPointerDown={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[calc(100dvh-24px)] flex flex-col rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden text-zinc-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-100 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Scaling className="w-4 h-4 text-zinc-700 shrink-0" />
              <h2 className="text-base font-semibold tracking-tight text-zinc-900 truncate">
                描画解像度・DPI を変更
              </h2>
            </div>
            <p className="text-xs text-zinc-500 mt-0.5 truncate">
              {board.title} · 現在{' '}
              <span className="font-mono tabular-nums">
                {currentScale}x · {currentDpi}dpi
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

        <form
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto px-5 py-4 space-y-4"
        >
          {/* Density Scale Selector */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-medium text-zinc-500">
                内部描画密度（解像度倍率）
              </span>
              <span className="font-mono text-[10px] text-zinc-400">
                {SCALE_META[selectedScale].memoryFactor}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-zinc-100">
              {BOARD_RESOLUTION_SCALE_OPTIONS.map((opt) => {
                const active = selectedScale === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={isProcessing}
                    aria-pressed={active}
                    onClick={() => handleSelectScale(opt)}
                    className={`min-h-[48px] px-2 py-1.5 flex flex-col items-center justify-center rounded-lg transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-zinc-900 text-white shadow-xs'
                        : 'text-zinc-700 hover:text-zinc-900 hover:bg-white/80'
                    }`}
                  >
                    <span className="font-mono text-sm font-semibold tabular-nums leading-none">
                      {opt}x
                    </span>
                    <span
                      className={`text-[10px] mt-1 leading-none ${
                        active ? 'text-zinc-300' : 'text-zinc-500'
                      }`}
                    >
                      {SCALE_META[opt].label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-zinc-500 mt-2 leading-relaxed">
              {SCALE_META[selectedScale].desc}。見た目の拡大率（100%）やブラシの太さ感は維持したまま、内部の線だけを高精細化します。
            </p>
          </div>

          {/* DPI Selector */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-medium text-zinc-500">
                基準解像度 (DPI)
              </span>
              <span className="text-[10px] text-zinc-400">
                PNG 書き出しの解像度情報に反映
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="flex-1 grid grid-cols-5 gap-1 p-1 rounded-xl bg-zinc-100">
                {BOARD_DPI_PRESETS.map((d) => {
                  const active = selectedDpi === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      disabled={isProcessing}
                      aria-pressed={active}
                      onClick={() => handleSelectDpi(d)}
                      className={`min-h-[38px] flex items-center justify-center rounded-lg font-mono text-[11px] font-semibold tabular-nums transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-zinc-900 text-white shadow-xs'
                          : 'text-zinc-600 hover:text-zinc-900 hover:bg-white/80'
                      }`}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
              <input
                type="number"
                disabled={isProcessing}
                min={BOARD_MIN_DPI}
                max={BOARD_MAX_DPI}
                value={selectedDpi}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= BOARD_MIN_DPI) {
                    handleSelectDpi(v);
                  }
                }}
                aria-label="カスタムDPI"
                className="w-[62px] min-h-[42px] rounded-xl border border-zinc-200 bg-white px-2 text-center font-mono text-xs tabular-nums text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900 shrink-0"
              />
            </div>
          </div>

          {selectedScale >= 2 && (
            <p className="flex items-start gap-1.5 text-[11px] text-amber-700 leading-snug">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                2x（超高精細）は 1x に比べて描画メモリを約 4 倍使用します。タブレットで広範囲に描く場合は不要なレイヤーを整理すると安定します。
              </span>
            </p>
          )}

          {/* Summary */}
          <div className="rounded-xl bg-zinc-50 border border-zinc-200/80 px-3.5 py-2.5 space-y-1">
            <div className="text-[11px] font-medium text-zinc-500">
              変更内容の確認
            </div>
            <div className="font-mono text-xs tabular-nums text-zinc-900">
              {currentScale}x ({currentDpi}dpi) →{' '}
              <span className="font-semibold text-blue-700">
                {selectedScale}x ({selectedDpi}dpi)
              </span>
            </div>
            {scaleChanged && (
              <p className="text-[11px] text-zinc-500 leading-snug">
                既存の描画タイルを高画質リサンプリングし、表示位置を保ったまま切り替えます（Undo 履歴はリセットされます）。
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
                {progressLabel || '描画タイルを変換しています...'}
              </span>
            </div>
          )}

          {/* Footer Actions */}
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
              disabled={isProcessing || !hasChange}
              className="min-h-[44px] px-5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-40 transition-colors"
            >
              {isProcessing
                ? '変換中...'
                : scaleChanged
                  ? '解像度を変換して適用'
                  : 'DPI 設定を保存'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
