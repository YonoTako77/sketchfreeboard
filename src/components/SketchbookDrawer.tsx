import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Check,
  Download,
  FolderOpen,
  FolderSync,
  HardDrive,
  Infinity as InfinityIcon,
  Pencil,
  Plus,
  Printer,
  Trash2,
  Unplug,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_PAGE_DIM,
  MIN_PAGE_DIM,
  SketchbookRecord,
  SketchbookSizePresetId,
  SketchbookStorageStatus,
  clampPageDimension,
  getSketchbookSizePresets,
} from '../types/sketchbook';

interface SketchbookDrawerProps {
  isOpen: boolean;
  books: readonly SketchbookRecord[];
  activeBookId: string;
  viewportWidth?: number;
  viewportHeight?: number;
  storageStatus: SketchbookStorageStatus;
  storageBusyMessage: string | null;
  onClose: () => void;
  onSelectBook: (bookId: string) => void;
  onCreateBook: (params: {
    title: string;
    pageWidth: number;
    pageHeight: number;
    sizePreset: SketchbookSizePresetId;
  }) => void;
  onRenameBook: (bookId: string, title: string) => void;
  onDeleteBook: (bookId: string) => void;
  onConnectOsFolder: () => void;
  onReconnectOsFolder: () => void;
  onDisconnectOsFolder: () => void;
  onExportBookArchive: () => void;
  onImportBookArchive: (file: File) => void;
  onPrintBookPdf: () => void;
  onSwitchToInfiniteBoard: () => void;
}

export const SketchbookDrawer: React.FC<SketchbookDrawerProps> = ({
  isOpen,
  books,
  activeBookId,
  viewportWidth,
  viewportHeight,
  storageStatus,
  storageBusyMessage,
  onClose,
  onSelectBook,
  onCreateBook,
  onRenameBook,
  onDeleteBook,
  onConnectOsFolder,
  onReconnectOsFolder,
  onDisconnectOsFolder,
  onExportBookArchive,
  onImportBookArchive,
  onPrintBookPdf,
  onSwitchToInfiniteBoard,
}) => {
  const presets = useMemo(
    () => getSketchbookSizePresets(viewportWidth, viewportHeight),
    // Refresh device dimensions whenever drawer opens or viewport changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isOpen, viewportWidth, viewportHeight]
  );
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [selectedPreset, setSelectedPreset] =
    useState<SketchbookSizePresetId>('device');
  const [customWidth, setCustomWidth] = useState(presets[0]?.width ?? 1920);
  const [customHeight, setCustomHeight] = useState(presets[0]?.height ?? 1080);

  useEffect(() => {
    if (selectedPreset === 'device' && presets[0]) {
      setCustomWidth(presets[0].width);
      setCustomHeight(presets[0].height);
    }
  }, [presets, selectedPreset]);

  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteBookId, setConfirmDeleteBookId] = useState<string | null>(
    null
  );

  const archiveInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleSelectPreset = (presetId: SketchbookSizePresetId) => {
    setSelectedPreset(presetId);
    const found = presets.find((p) => p.id === presetId);
    if (found) {
      setCustomWidth(found.width);
      setCustomHeight(found.height);
    }
  };

  const handleSwapOrientation = () => {
    setSelectedPreset('custom');
    setCustomWidth(customHeight);
    setCustomHeight(customWidth);
  };

  const handleSubmitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const w = clampPageDimension(customWidth);
    const h = clampPageDimension(customHeight);
    const fallbackTitle = `スケッチブック ${books.length + 1}`;
    onCreateBook({
      title: newTitle.trim() || fallbackTitle,
      pageWidth: w,
      pageHeight: h,
      sizePreset: selectedPreset,
    });
    setNewTitle('');
    setShowCreateForm(false);
    onClose();
  };

  const commitRename = () => {
    if (!editingBookId) return;
    const trimmed = draftTitle.trim();
    if (trimmed) {
      onRenameBook(editingBookId, trimmed.slice(0, 40));
    }
    setEditingBookId(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-start bg-zinc-950/30 backdrop-blur-[2px]"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="スケッチブック一覧"
        onPointerDown={(e) => e.stopPropagation()}
        className="w-[min(368px,92vw)] h-full bg-white border-r border-zinc-200 shadow-2xl shadow-zinc-950/15 flex flex-col text-zinc-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b border-zinc-200/80 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-zinc-700 shrink-0" />
            <h2 className="text-sm font-semibold tracking-tight text-zinc-900 truncate">
              ShiroBook 冊子一覧
            </h2>
            <span className="font-mono text-xs tabular-nums text-zinc-400">
              ({books.length})
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="冊子一覧を閉じる"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* OS Local Storage & File Export Section */}
          <section className="rounded-xl border border-zinc-200/90 bg-zinc-50/75 p-3 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-500">
                  <HardDrive className="w-3.5 h-3.5 shrink-0" />
                  <span>保存先ストレージ</span>
                </div>
                <p className="text-xs font-semibold text-zinc-900 mt-0.5 truncate">
                  {storageStatus.label}
                </p>
              </div>
              {storageStatus.kind === 'fs-access' && (
                <button
                  type="button"
                  onClick={onDisconnectOsFolder}
                  title="OSフォルダ直結を解除してOPFS保存に戻す"
                  className="min-h-[32px] px-2 flex items-center gap-1 rounded-lg text-[11px] font-medium text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors shrink-0"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  <span>解除</span>
                </button>
              )}
            </div>

            {storageBusyMessage && (
              <p className="text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-1.5">
                {storageBusyMessage}
              </p>
            )}

            {/* PC Direct OS Folder Controls */}
            {storageStatus.supportsOsFolderPicker && (
              <div className="flex flex-col gap-1.5">
                {storageStatus.needsPermissionReconnect && (
                  <button
                    type="button"
                    onClick={onReconnectOsFolder}
                    className="w-full min-h-[40px] px-3 flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors"
                  >
                    <FolderSync className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      OSフォルダ「{storageStatus.savedDirectoryName}」を再接続
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onConnectOsFolder}
                  className="w-full min-h-[40px] px-3 flex items-center justify-center gap-1.5 rounded-xl border border-zinc-300 bg-white text-zinc-800 text-xs font-medium hover:bg-zinc-100 transition-colors"
                >
                  <FolderOpen className="w-4 h-4 shrink-0" />
                  <span>
                    {storageStatus.kind === 'fs-access'
                      ? '別のOSフォルダへ変更'
                      : 'OSローカルフォルダを直結保存先に指定'}
                  </span>
                </button>
              </div>
            )}

            {!storageStatus.supportsOsFolderPicker && (
              <p className="text-[11px] text-zinc-500 leading-relaxed">
                端末の高速ファイル領域（OPFS）へ自動保存されます。大容量の長期保管やPC移行には下のファイル出力をご利用ください。
              </p>
            )}

            {/* Portable .shirobook Archive & PDF Print */}
            <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-zinc-200/70">
              <button
                type="button"
                onClick={onExportBookArchive}
                title="現在開いている冊子を .shirobook ファイルとしてOSへ保存"
                className="min-h-[38px] px-2 flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>冊子出力</span>
              </button>
              <button
                type="button"
                onClick={() => archiveInputRef.current?.click()}
                title=".shirobook ファイルを読み込んで冊子を追加"
                className="min-h-[38px] px-2 flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>冊子読込</span>
              </button>
              <button
                type="button"
                onClick={onPrintBookPdf}
                title="現在の冊子の全ページを印刷またはPDF保存"
                className="min-h-[38px] px-2 flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5 shrink-0" />
                <span>印刷/PDF</span>
              </button>
              <input
                ref={archiveInputRef}
                type="file"
                accept=".shirobook,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) onImportBookArchive(file);
                }}
              />
            </div>
          </section>

          {/* New Sketchbook Creation */}
          <section>
            {!showCreateForm ? (
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="w-full min-h-[44px] px-3.5 flex items-center justify-center gap-2 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 active:scale-[0.99] transition-all"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>新しいスケッチブックを作成</span>
              </button>
            ) : (
              <form
                onSubmit={handleSubmitCreate}
                className="rounded-xl border border-zinc-200 bg-white p-3.5 space-y-3 shadow-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-900">
                    新規スケッチブック
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(false)}
                    className="text-xs text-zinc-400 hover:text-zinc-700"
                  >
                    閉じる
                  </button>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                    タイトル
                  </label>
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder={`スケッチブック ${books.length + 1}`}
                    maxLength={40}
                    className="w-full min-h-[38px] rounded-lg border border-zinc-200 px-2.5 text-xs text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900"
                  />
                </div>

                <div>
                  <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
                    用紙サイズ（全ページ共通）
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {presets.map((preset) => {
                      const active = selectedPreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleSelectPreset(preset.id)}
                          className={`min-h-[46px] px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                            active
                              ? 'border-zinc-900 bg-zinc-900 text-white'
                              : 'border-zinc-200 bg-zinc-50/70 text-zinc-800 hover:bg-zinc-100'
                          }`}
                        >
                          <div className="text-xs font-semibold leading-tight">
                            {preset.label}
                          </div>
                          <div
                            className={`font-mono text-[10px] tabular-nums mt-0.5 ${
                              active ? 'text-zinc-300' : 'text-zinc-500'
                            }`}
                          >
                            {preset.width}×{preset.height}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Pixel Dimensions + Swap */}
                <div className="flex items-end gap-1.5">
                  <div className="flex-1">
                    <label className="block text-[10px] font-medium text-zinc-500 mb-1">
                      幅 (px)
                    </label>
                    <input
                      type="number"
                      min={MIN_PAGE_DIM}
                      max={MAX_PAGE_DIM}
                      value={customWidth}
                      onChange={(e) => {
                        setSelectedPreset('custom');
                        setCustomWidth(Number(e.target.value) || MIN_PAGE_DIM);
                      }}
                      className="w-full min-h-[36px] rounded-lg border border-zinc-200 px-2 font-mono text-xs tabular-nums focus:outline-none focus:ring-2 focus:ring-zinc-900"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSwapOrientation}
                    title="縦横を入れ替え"
                    aria-label="縦横を入れ替え"
                    className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                  </button>
                  <div className="flex-1">
                    <label className="block text-[10px] font-medium text-zinc-500 mb-1">
                      高さ (px)
                    </label>
                    <input
                      type="number"
                      min={MIN_PAGE_DIM}
                      max={MAX_PAGE_DIM}
                      value={customHeight}
                      onChange={(e) => {
                        setSelectedPreset('custom');
                        setCustomHeight(Number(e.target.value) || MIN_PAGE_DIM);
                      }}
                      className="w-full min-h-[36px] rounded-lg border border-zinc-200 px-2 font-mono text-xs tabular-nums focus:outline-none focus:ring-2 focus:ring-zinc-900"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="w-full min-h-[40px] rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors"
                >
                  このサイズで作成
                </button>
              </form>
            )}
          </section>

          {/* Books List */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold text-zinc-500 px-0.5">
              保存済みの冊子
            </h3>
            <div className="space-y-2">
              {books.map((book) => {
                const isActive = book.id === activeBookId;
                const isEditing = editingBookId === book.id;
                const isConfirmDelete = confirmDeleteBookId === book.id;

                return (
                  <div
                    key={book.id}
                    className={`rounded-xl border transition-colors overflow-hidden ${
                      isActive
                        ? 'border-zinc-900 bg-zinc-900 text-white'
                        : 'border-zinc-200 bg-white hover:border-zinc-300 text-zinc-900'
                    }`}
                  >
                    <div
                      onClick={() => {
                        if (isEditing || isConfirmDelete) return;
                        onSelectBook(book.id);
                        onClose();
                      }}
                      className="flex items-center gap-3 p-2.5 cursor-pointer"
                    >
                      {/* Cover Thumbnail */}
                      <div className="w-11 h-14 rounded-lg bg-zinc-100 border border-zinc-200/80 overflow-hidden flex items-center justify-center shrink-0">
                        {book.coverThumbnailUrl ? (
                          <img
                            src={book.coverThumbnailUrl}
                            alt=""
                            className="w-full h-full object-contain bg-white"
                          />
                        ) : (
                          <BookOpen className="w-4 h-4 text-zinc-300" />
                        )}
                      </div>

                      {/* Metadata */}
                      <div className="flex-1 min-w-0">
                        {isEditing ? (
                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              value={draftTitle}
                              onChange={(e) => setDraftTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRename();
                                if (e.key === 'Escape') setEditingBookId(null);
                              }}
                              onBlur={commitRename}
                              autoFocus
                              maxLength={40}
                              className="w-full rounded-md bg-white px-2 py-1 text-xs text-zinc-900 border border-zinc-300 focus:outline-none"
                            />
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={commitRename}
                              aria-label="冊子名を確定"
                              className="p-1.5 rounded-md bg-blue-600 text-white"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="text-xs font-semibold truncate">
                              {book.title}
                            </div>
                            <div
                              className={`flex items-center gap-2 mt-1 font-mono text-[11px] tabular-nums ${
                                isActive ? 'text-zinc-300' : 'text-zinc-500'
                              }`}
                            >
                              <span>{book.pageIds.length} ページ</span>
                              <span>·</span>
                              <span>
                                {book.pageWidth}×{book.pageHeight}
                              </span>
                            </div>
                          </>
                        )}
                      </div>

                      {/* Edit / Delete Icons */}
                      {!isEditing && (
                        <div
                          className="flex items-center gap-0.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBookId(book.id);
                              setDraftTitle(book.title);
                            }}
                            aria-label={`${book.title}の名前を変更`}
                            className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                              isActive
                                ? 'text-zinc-300 hover:text-white hover:bg-white/10'
                                : 'text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100'
                            }`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBookId(book.id)}
                            aria-label={`${book.title}を削除`}
                            className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                              isActive
                                ? 'text-zinc-300 hover:text-red-300 hover:bg-white/10'
                                : 'text-zinc-400 hover:text-red-600 hover:bg-red-50'
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {isConfirmDelete && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-red-50 border-t border-red-200 text-red-700">
                        <span className="text-[11px] font-medium">
                          全 {book.pageIds.length} ページを削除しますか？
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBookId(null)}
                            className="px-2 py-1 text-[11px] font-medium text-zinc-700 rounded hover:bg-white"
                          >
                            戻る
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteBook(book.id);
                              setConfirmDeleteBookId(null);
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold text-white bg-red-600 rounded hover:bg-red-700"
                          >
                            削除
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* Footer Mode Switch */}
        <div className="p-3 border-t border-zinc-200/80 bg-zinc-50/70 shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onSwitchToInfiniteBoard();
            }}
            className="w-full min-h-[40px] px-3 flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors"
          >
            <InfinityIcon className="w-4 h-4 shrink-0" />
            <span>無限キャンバス版（ShiroBoard）へ切替</span>
          </button>
        </div>
      </aside>
    </div>
  );
};
