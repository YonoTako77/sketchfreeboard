import React, {useState} from 'react';
import {
  BookOpen,
  Brush,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FolderOpen,
  HardDrive,
  X,
} from 'lucide-react';
import {
  SketchbookRecord,
  SketchbookStorageStatus,
} from '../types/sketchbook';

interface ShiroBookMigrationModalProps {
  isOpen: boolean;
  externalUrl: string | null;
  books: readonly SketchbookRecord[];
  activeBookId: string;
  storageStatus: SketchbookStorageStatus;
  storageBusyMessage: string | null;
  customBrushesCount: number;
  isExportingBrushes: boolean;
  onClose: () => void;
  onExportBookArchive: (bookId?: string) => void;
  onExportAllCustomBrushes: () => void;
  onOpenBackupModal: () => void;
}

export const ShiroBookMigrationModal: React.FC<ShiroBookMigrationModalProps> = ({
  isOpen,
  externalUrl,
  books,
  activeBookId,
  storageStatus,
  storageBusyMessage,
  customBrushesCount,
  isExportingBrushes,
  onClose,
  onExportBookArchive,
  onExportAllCustomBrushes,
  onOpenBackupModal,
}) => {
  const [copiedUrl, setCopiedUrl] = useState(false);

  if (!isOpen) return null;

  const isOsFolder = storageStatus.kind === 'fs-access';
  const totalPages = books.reduce((sum, b) => sum + b.pageIds.length, 0);

  const handleCopyUrl = async () => {
    if (!externalUrl || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(externalUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 backdrop-blur-[2px] p-3 sm:p-5"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shirobook-migration-title"
        className="w-full max-w-lg max-h-[88dvh] flex flex-col rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="shirobook-migration-title"
              className="text-sm font-semibold text-zinc-900 tracking-tight"
            >
              独立版 ShiroBook への移行ガイド
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5 leading-snug">
              別リポジトリ・別URLで独立PWAとして使うためのデータ書き出し手順です
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="移行ガイドを閉じる"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Steps */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Current Status Summary (Clean Unboxed Metadata) */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-600 pb-3 border-b border-zinc-100">
            <span className="font-medium text-zinc-900">
              {isOsFolder ? 'OSフォルダ保存' : 'ブラウザ内保存'}
            </span>
            <span aria-hidden="true" className="text-zinc-300">
              ·
            </span>
            <span className="font-mono tabular-nums">
              {books.length}冊 / 計{totalPages}ページ
            </span>
            <span aria-hidden="true" className="text-zinc-300">
              ·
            </span>
            <span className="font-mono tabular-nums">
              カスタムブラシ {customBrushesCount}本
            </span>
          </div>

          {storageBusyMessage && (
            <div className="px-3.5 py-2.5 rounded-xl border border-zinc-200 bg-zinc-50 text-xs text-zinc-700 font-medium">
              {storageBusyMessage}
            </div>
          )}

          {/* Step 1: Sketchbooks & Pages */}
          <section className="space-y-2.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-xs font-semibold text-zinc-900 tabular-nums">
                01.
              </span>
              <h3 className="text-xs font-semibold text-zinc-900">
                冊子・ページデータの移行準備
              </h3>
            </div>

            {isOsFolder ? (
              <div className="p-3.5 rounded-xl border border-zinc-200 bg-zinc-50/70 space-y-2">
                <div className="flex items-start gap-2.5">
                  <FolderOpen className="w-4 h-4 text-zinc-700 shrink-0 mt-0.5" />
                  <div className="min-w-0 text-xs text-zinc-700 leading-relaxed">
                    <p className="font-medium text-zinc-900">
                      OSフォルダ連携中（書き出し不要）
                    </p>
                    <p className="mt-1 text-zinc-600">
                      現在「{storageStatus.directoryName ?? 'ローカルフォルダ'}
                      」へ直接保存されています。独立版 ShiroBook
                      を開いた後、同じフォルダを「OSフォルダを選択」で指定するだけで全冊子をそのまま引き継げます。
                    </p>
                  </div>
                </div>
                <div className="pt-1">
                  <button
                    type="button"
                    disabled={Boolean(storageBusyMessage) || !activeBookId}
                    onClick={() => onExportBookArchive()}
                    className="min-h-[40px] px-3.5 inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>念のため開いている冊子を .shirobook で保存</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-start gap-2 text-xs text-zinc-600 leading-relaxed">
                  <HardDrive className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
                  <p>
                    現在はブラウザ内に保存されています。独立版 ShiroBook
                    は別ストレージで動作するため、移行したい冊子を{' '}
                    <span className="font-mono text-zinc-900">.shirobook</span>{' '}
                    ファイルで書き出してください。
                  </p>
                </div>

                {books.length > 0 && (
                  <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white overflow-hidden">
                    {books.map((book) => {
                      const isCurrent = book.id === activeBookId;
                      return (
                        <div
                          key={book.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-900 truncate">
                              {book.title}
                            </div>
                            <div className="text-[11px] text-zinc-500 flex items-center gap-1.5 mt-0.5 font-mono tabular-nums">
                              <span>{book.pageIds.length}P</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {book.pageWidth}×{book.pageHeight}
                              </span>
                              {isCurrent && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-sans text-zinc-700">
                                    表示中
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={Boolean(storageBusyMessage)}
                            onClick={() => onExportBookArchive(book.id)}
                            className="min-h-[38px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 hover:bg-zinc-900 hover:text-white hover:border-zinc-900 text-xs font-medium text-zinc-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                          >
                            <Download className="w-3.5 h-3.5 shrink-0" />
                            <span>書き出し</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Step 2: Custom Brushes & Studio Settings */}
          <section className="space-y-2.5 pt-3 border-t border-zinc-100">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-xs font-semibold text-zinc-900 tabular-nums">
                02.
              </span>
              <h3 className="text-xs font-semibold text-zinc-900">
                カスタムブラシ・環境設定の書き出し
              </h3>
            </div>
            <p className="text-xs text-zinc-600 leading-relaxed">
              独立版 ShiroBook では設定とブラシも ShiroBoard
              から完全に分離されます。お使いのカスタムブラシやショートカット・筆圧カーブを引き継ぐ場合は以下から書き出してください。
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={customBrushesCount === 0 || isExportingBrushes}
                onClick={onExportAllCustomBrushes}
                className="min-h-[44px] px-3.5 flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-800 disabled:opacity-40 transition-colors"
              >
                <Brush className="w-4 h-4 text-zinc-600 shrink-0" />
                <span className="truncate">
                  {isExportingBrushes
                    ? 'ブラシ書き出し中...'
                    : `全ブラシ出力 (.shirobrush)`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBackupModal();
                }}
                className="min-h-[44px] px-3.5 flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-800 transition-colors"
              >
                <FileArchive className="w-4 h-4 text-zinc-600 shrink-0" />
                <span className="truncate">設定・ブラシ一括バックアップ</span>
              </button>
            </div>
          </section>

          {/* Step 3: Open Standalone ShiroBook */}
          <section className="space-y-2.5 pt-3 border-t border-zinc-100">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-xs font-semibold text-zinc-900 tabular-nums">
                03.
              </span>
              <h3 className="text-xs font-semibold text-zinc-900">
                独立版 ShiroBook を開いて取り込み＆PWA導入
              </h3>
            </div>

            {externalUrl ? (
              <div className="p-3.5 rounded-xl border border-zinc-200 bg-zinc-50/70 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-zinc-600 truncate">
                    {externalUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    aria-label="独立版ShiroBookのURLをコピー"
                    className="min-h-[34px] px-2.5 inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 transition-colors shrink-0"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-zinc-900" />
                        <span>コピー済</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>コピー</span>
                      </>
                    )}
                  </button>
                </div>
                <a
                  href={externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[44px] px-4 flex items-center justify-center gap-2 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors"
                >
                  <BookOpen className="w-4 h-4 shrink-0" />
                  <span>独立版 ShiroBook を新しいタブで開く</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                </a>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl border border-zinc-200 bg-zinc-50/70 text-xs text-zinc-600 leading-relaxed space-y-1.5">
                <p className="font-medium text-zinc-900">
                  移行先URLはまだ設定されていません
                </p>
                <p>
                  新しい GitHub リポジトリで独立版 ShiroBook を公開した後、ShiroBoard
                  側の GitHub Actions 変数（
                  <span className="font-mono text-zinc-900">
                    VITE_SHIROBOOK_URL
                  </span>
                  ）へ新URLを設定して再デプロイすると、ここから直接開けるようになります。
                </p>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-200 bg-zinc-50/70 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors"
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};
