import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FileUp,
  Folder,
  FolderPlus,
  Pencil,
  RotateCcw,
  Search,
  Sliders,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  CUSTOM_BRUSH_CATEGORY_LABELS,
  CUSTOM_BRUSH_ENGINE_META,
  CUSTOM_BRUSH_SOURCE_LABELS,
  CustomBrushCategory,
  CustomBrushEngineKind,
  CustomBrushFolder,
  CustomBrushRecord,
  CustomBrushSourceFormat,
  MAX_CUSTOM_BRUSH_FOLDERS,
  createNewCustomBrushFolder,
} from '../types/customBrush';

interface BrushBulkUndoSnapshot {
  label: string;
  previousStates: Array<{
    id: string;
    folderId: string | null;
    category: CustomBrushCategory;
    updatedAt: number;
  }>;
  createdFolderId: string | null;
}

interface InlineFeedbackNotice {
  tone: 'neutral' | 'error';
  message: string;
}

export interface BrushBulkOrganizerPaneProps {
  brushes: readonly CustomBrushRecord[];
  folders: readonly CustomBrushFolder[];
  activeBrushId: string | null;
  initialFolderFilter: string;
  onUpdateBrushesBatch: (
    updates: ReadonlyArray<{
      id: string;
      folderId?: string | null;
      category?: CustomBrushCategory;
      updatedAt?: number;
    }>,
    toastMessage?: string
  ) => Promise<void>;
  onDeleteBrushesBatch: (brushIds: readonly string[]) => Promise<void>;
  onSaveFolder: (folder: CustomBrushFolder) => Promise<void>;
  onDeleteFolder: (
    folderId: string,
    mode: 'keep-brushes' | 'delete-brushes',
    silent?: boolean
  ) => Promise<void>;
  onExportBrushes: (
    targets: readonly CustomBrushRecord[],
    options?: {
      folderName?: string;
      folders?: readonly CustomBrushFolder[];
    }
  ) => Promise<void>;
  onEditBrush: (brushId: string) => void;
  onSwitchToImport: () => void;
  onSwitchToEditor: () => void;
  onRequestClose: () => void;
}

const CATEGORIES: readonly CustomBrushCategory[] = [
  'pen',
  'texture',
  'stamp',
  'paint',
  'eraser',
];

const SOURCE_FORMATS: readonly CustomBrushSourceFormat[] = [
  'native',
  'abr',
  'procreate',
  'image',
];

function isTextInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export const BrushBulkOrganizerPane: React.FC<BrushBulkOrganizerPaneProps> = ({
  brushes,
  folders,
  activeBrushId,
  initialFolderFilter,
  onUpdateBrushesBatch,
  onDeleteBrushesBatch,
  onSaveFolder,
  onDeleteFolder,
  onExportBrushes,
  onEditBrush,
  onSwitchToImport,
  onSwitchToEditor,
  onRequestClose,
}) => {
  const folderMap = useMemo(
    () => new Map(folders.map((f) => [f.id, f])),
    [folders]
  );

  const engineLabelMap = useMemo(
    () => new Map(CUSTOM_BRUSH_ENGINE_META.map((m) => [m.id, m.label])),
    []
  );

  const normalizeFolderId = useCallback(
    (folderId: string | null | undefined): string | null => {
      if (!folderId || !folderMap.has(folderId)) return null;
      return folderId;
    },
    [folderMap]
  );

  // Filters
  const [folderFilter, setFolderFilter] = useState<string>(() => {
    if (
      initialFolderFilter === 'all' ||
      initialFolderFilter === 'uncategorized' ||
      folders.some((f) => f.id === initialFolderFilter)
    ) {
      return initialFolderFilter;
    }
    return 'all';
  });
  const [engineFilter, setEngineFilter] = useState<
    'all' | CustomBrushEngineKind
  >('all');
  const [sourceFilter, setSourceFilter] = useState<
    'all' | CustomBrushSourceFormat
  >('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);

  // Inline action sub-states
  const [isCreatingFolderMove, setIsCreatingFolderMove] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderError, setNewFolderError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  // Undo snapshot & quiet feedback notice
  const [undoSnapshot, setUndoSnapshot] =
    useState<BrushBulkUndoSnapshot | null>(null);
  const [notice, setNotice] = useState<InlineFeedbackNotice | null>(null);
  const newFolderInputRef = useRef<HTMLInputElement | null>(null);

  // Keep folderFilter valid if a folder is deleted
  useEffect(() => {
    if (
      folderFilter !== 'all' &&
      folderFilter !== 'uncategorized' &&
      !folderMap.has(folderFilter)
    ) {
      setFolderFilter('all');
    }
  }, [folderFilter, folderMap]);

  // Prune stale selected IDs when brushes change
  useEffect(() => {
    const validIds = new Set(brushes.map((b) => b.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [brushes]);

  const folderBrushCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const b of brushes) {
      const fid = normalizeFolderId(b.folderId);
      if (fid) {
        counts.set(fid, (counts.get(fid) ?? 0) + 1);
      } else {
        uncategorized++;
      }
    }
    return {counts, uncategorized};
  }, [brushes, normalizeFolderId]);

  const filteredBrushes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return brushes.filter((b) => {
      const fid = normalizeFolderId(b.folderId);
      if (folderFilter === 'uncategorized' && fid !== null) return false;
      if (
        folderFilter !== 'all' &&
        folderFilter !== 'uncategorized' &&
        fid !== folderFilter
      ) {
        return false;
      }
      if (engineFilter !== 'all' && b.engineKind !== engineFilter) return false;
      if (sourceFilter !== 'all' && b.sourceFormat !== sourceFilter) {
        return false;
      }
      if (q.length > 0) {
        const folderName = fid ? (folderMap.get(fid)?.name ?? '') : '未分類';
        const engineLabel = engineLabelMap.get(b.engineKind) ?? b.engineKind;
        const catLabel = CUSTOM_BRUSH_CATEGORY_LABELS[b.category] ?? b.category;
        const haystack =
          `${b.name} ${folderName} ${engineLabel} ${catLabel}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    brushes,
    folderFilter,
    engineFilter,
    sourceFilter,
    searchQuery,
    normalizeFolderId,
    folderMap,
    engineLabelMap,
  ]);

  // Reset anchorId if it is no longer in the visible filtered list
  useEffect(() => {
    if (anchorId && !filteredBrushes.some((b) => b.id === anchorId)) {
      setAnchorId(null);
    }
  }, [anchorId, filteredBrushes]);

  // Close delete confirmation if selection empties
  useEffect(() => {
    if (selectedIds.size === 0) {
      if (confirmingDelete) setConfirmingDelete(false);
      if (isCreatingFolderMove) {
        setIsCreatingFolderMove(false);
        setNewFolderError(null);
      }
    }
  }, [selectedIds.size, confirmingDelete, isCreatingFolderMove]);

  const selectedBrushes = useMemo(
    () => brushes.filter((b) => selectedIds.has(b.id)),
    [brushes, selectedIds]
  );

  const visibleSelectedCount = useMemo(
    () => filteredBrushes.reduce((n, b) => n + (selectedIds.has(b.id) ? 1 : 0), 0),
    [filteredBrushes, selectedIds]
  );

  const hasActiveFilter =
    folderFilter !== 'all' ||
    engineFilter !== 'all' ||
    sourceFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const resetFilters = () => {
    setFolderFilter('all');
    setEngineFilter('all');
    setSourceFilter('all');
    setSearchQuery('');
  };

  // Selection interactions
  const handleCardClick = (
    brushId: string,
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    setConfirmingDelete(false);
    setNotice(null);

    if (e.shiftKey && anchorId) {
      const anchorIdx = filteredBrushes.findIndex((b) => b.id === anchorId);
      const targetIdx = filteredBrushes.findIndex((b) => b.id === brushId);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i++) {
            next.add(filteredBrushes[i].id);
          }
          return next;
        });
        return;
      }
    }

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(brushId)) {
        next.delete(brushId);
      } else {
        next.add(brushId);
      }
      return next;
    });
    setAnchorId(brushId);
  };

  const handleSelectAllFiltered = useCallback(() => {
    if (filteredBrushes.length === 0) return;
    setConfirmingDelete(false);
    setSelectedIds(new Set(filteredBrushes.map((b) => b.id)));
    setAnchorId(filteredBrushes[filteredBrushes.length - 1]?.id ?? null);
  }, [filteredBrushes]);

  const handleInvertFilteredSelection = useCallback(() => {
    if (filteredBrushes.length === 0) return;
    setConfirmingDelete(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const b of filteredBrushes) {
        if (next.has(b.id)) {
          next.delete(b.id);
        } else {
          next.add(b.id);
        }
      }
      return next;
    });
    setAnchorId(null);
  }, [filteredBrushes]);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setAnchorId(null);
    setConfirmingDelete(false);
    setIsCreatingFolderMove(false);
    setNewFolderError(null);
  }, []);

  // Batch Move to Existing Folder (or Uncategorized)
  const handleMoveSelectedToFolder = async (targetFolderId: string | null) => {
    if (isBusy || selectedBrushes.length === 0) return;
    const destName =
      targetFolderId === null
        ? '未分類'
        : (folderMap.get(targetFolderId)?.name ?? 'フォルダ');

    const changing = selectedBrushes.filter(
      (b) => normalizeFolderId(b.folderId) !== targetFolderId
    );

    if (changing.length === 0) {
      setNotice({
        tone: 'neutral',
        message: `選択中の ${selectedBrushes.length} 本はすでに「${destName}」に所属しています`,
      });
      return;
    }

    const previousStates = changing.map((b) => ({
      id: b.id,
      folderId: normalizeFolderId(b.folderId),
      category: b.category,
      updatedAt: b.updatedAt,
    }));

    setIsBusy(true);
    setConfirmingDelete(false);
    setIsCreatingFolderMove(false);
    setNotice(null);
    try {
      await onUpdateBrushesBatch(
        changing.map((b) => ({id: b.id, folderId: targetFolderId}))
      );
      setSelectedIds(new Set());
      setAnchorId(null);
      setUndoSnapshot({
        label: `「${destName}」へ ${changing.length} 本移動しました`,
        previousStates,
        createdFolderId: null,
      });
    } catch {
      setNotice({
        tone: 'error',
        message: 'ブラシの移動保存に失敗しました。もう一度お試しください。',
      });
    } finally {
      setIsBusy(false);
    }
  };

  // Inline Create New Folder & Move Selected Immediately
  const handleCreateFolderAndMove = async () => {
    if (isBusy || selectedBrushes.length === 0) return;
    const trimmed = newFolderName.trim().slice(0, 32);
    if (!trimmed) {
      setNewFolderError('フォルダ名を入力してください');
      return;
    }
    if (folders.length >= MAX_CUSTOM_BRUSH_FOLDERS) {
      setNewFolderError(
        `フォルダは最大 ${MAX_CUSTOM_BRUSH_FOLDERS} 件まで作成できます`
      );
      return;
    }
    const lower = trimmed.toLowerCase();
    if (folders.some((f) => f.name.trim().toLowerCase() === lower)) {
      setNewFolderError('同じ名前のフォルダがすでに存在します');
      return;
    }

    const nextOrder =
      folders.reduce((max, f) => Math.max(max, f.sortOrder), 0) + 1;
    const newFolder = createNewCustomBrushFolder(trimmed, nextOrder);
    const previousStates = selectedBrushes.map((b) => ({
      id: b.id,
      folderId: normalizeFolderId(b.folderId),
      category: b.category,
      updatedAt: b.updatedAt,
    }));

    setIsBusy(true);
    setNewFolderError(null);
    setNotice(null);
    try {
      await onSaveFolder(newFolder);
      await onUpdateBrushesBatch(
        selectedBrushes.map((b) => ({id: b.id, folderId: newFolder.id}))
      );
      setIsCreatingFolderMove(false);
      setNewFolderName('');
      setSelectedIds(new Set());
      setAnchorId(null);
      setUndoSnapshot({
        label: `「${newFolder.name}」を作成して ${selectedBrushes.length} 本移動しました`,
        previousStates,
        createdFolderId: newFolder.id,
      });
    } catch {
      setNewFolderError('フォルダの作成または移動に失敗しました');
    } finally {
      setIsBusy(false);
    }
  };

  // Batch Category Change
  const handleBatchCategoryChange = async (category: CustomBrushCategory) => {
    if (isBusy || selectedBrushes.length === 0) return;
    const catLabel = CUSTOM_BRUSH_CATEGORY_LABELS[category];
    const changing = selectedBrushes.filter((b) => b.category !== category);

    if (changing.length === 0) {
      setNotice({
        tone: 'neutral',
        message: `選択中の ${selectedBrushes.length} 本はすでに「${catLabel}」です`,
      });
      return;
    }

    const previousStates = changing.map((b) => ({
      id: b.id,
      folderId: normalizeFolderId(b.folderId),
      category: b.category,
      updatedAt: b.updatedAt,
    }));

    setIsBusy(true);
    setConfirmingDelete(false);
    setNotice(null);
    try {
      await onUpdateBrushesBatch(
        changing.map((b) => ({id: b.id, category}))
      );
      setSelectedIds(new Set());
      setAnchorId(null);
      setUndoSnapshot({
        label: `${changing.length} 本のカテゴリを「${catLabel}」に変更しました`,
        previousStates,
        createdFolderId: null,
      });
    } catch {
      setNotice({
        tone: 'error',
        message: 'カテゴリの一括変更に失敗しました。',
      });
    } finally {
      setIsBusy(false);
    }
  };

  // Batch Export Selected Brushes (.shirobrush)
  const handleBatchExportSelected = async () => {
    if (isBusy || selectedBrushes.length === 0) return;
    setIsBusy(true);
    setNotice(null);
    try {
      const uniqueFolderIds = new Set(
        selectedBrushes.map((b) => normalizeFolderId(b.folderId))
      );
      let folderName: string | undefined;
      if (uniqueFolderIds.size === 1) {
        const onlyId = Array.from(uniqueFolderIds)[0];
        if (onlyId) {
          folderName = folderMap.get(onlyId)?.name;
        }
      }
      await onExportBrushes(selectedBrushes, {
        folderName: folderName ?? `選択_${selectedBrushes.length}本`,
      });
      setNotice({
        tone: 'neutral',
        message: `${selectedBrushes.length} 本のブラシを .shirobrush で書き出しました`,
      });
    } catch {
      setNotice({
        tone: 'error',
        message: '選択ブラシの書き出しに失敗しました。',
      });
    } finally {
      setIsBusy(false);
    }
  };

  // Batch Delete Confirmed
  const handleConfirmBatchDelete = async () => {
    if (isBusy || selectedBrushes.length === 0) return;
    const ids = selectedBrushes.map((b) => b.id);
    setIsBusy(true);
    setNotice(null);
    try {
      await onDeleteBrushesBatch(ids);
      setSelectedIds(new Set());
      setAnchorId(null);
      setConfirmingDelete(false);
      setUndoSnapshot(null);
      setNotice({
        tone: 'neutral',
        message: `${ids.length} 本のブラシを削除しました`,
      });
    } catch {
      setNotice({
        tone: 'error',
        message: 'ブラシの一括削除に失敗しました。',
      });
    } finally {
      setIsBusy(false);
    }
  };

  // Undo Last Batch Move / Category Change
  const handleUndoLastBatch = useCallback(async () => {
    if (isBusy || !undoSnapshot) return;
    const existingIds = new Set(brushes.map((b) => b.id));
    const restoreUpdates = undoSnapshot.previousStates
      .filter((s) => existingIds.has(s.id))
      .map((s) => ({
        id: s.id,
        folderId: s.folderId && folderMap.has(s.folderId) ? s.folderId : null,
        category: s.category,
        updatedAt: s.updatedAt,
      }));

    setIsBusy(true);
    setNotice(null);
    try {
      if (restoreUpdates.length > 0) {
        await onUpdateBrushesBatch(restoreUpdates);
      }

      if (
        undoSnapshot.createdFolderId &&
        folderMap.has(undoSnapshot.createdFolderId)
      ) {
        const restoredSet = new Set(restoreUpdates.map((u) => u.id));
        const hasRemainingInCreatedFolder = brushes.some(
          (b) =>
            !restoredSet.has(b.id) &&
            b.folderId === undoSnapshot.createdFolderId
        );
        if (!hasRemainingInCreatedFolder) {
          await onDeleteFolder(
            undoSnapshot.createdFolderId,
            'keep-brushes',
            true
          );
        }
      }

      setUndoSnapshot(null);
      setNotice({
        tone: 'neutral',
        message: '直前の操作を元に戻しました',
      });
    } catch {
      setNotice({
        tone: 'error',
        message: '元に戻す処理に失敗しました。',
      });
    } finally {
      setIsBusy(false);
    }
  }, [
    isBusy,
    undoSnapshot,
    brushes,
    folderMap,
    onUpdateBrushesBatch,
    onDeleteFolder,
  ]);

  // Keyboard shortcuts inside Bulk Organizer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inInput = isTextInputElement(e.target);

      if (e.key === 'Escape') {
        if (isCreatingFolderMove) {
          e.preventDefault();
          setIsCreatingFolderMove(false);
          setNewFolderError(null);
          return;
        }
        if (confirmingDelete) {
          e.preventDefault();
          setConfirmingDelete(false);
          return;
        }
        if (inInput) return;
        if (selectedIds.size > 0) {
          e.preventDefault();
          handleClearSelection();
          return;
        }
        e.preventDefault();
        onRequestClose();
        return;
      }

      if (inInput) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        handleSelectAllFiltered();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (undoSnapshot) {
          e.preventDefault();
          void handleUndoLastBatch();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isCreatingFolderMove,
    confirmingDelete,
    selectedIds.size,
    undoSnapshot,
    handleClearSelection,
    handleSelectAllFiltered,
    handleUndoLastBatch,
    onRequestClose,
  ]);

  const activeSelectionCount = selectedBrushes.length;
  const hiddenSelectedCount = Math.max(
    0,
    activeSelectionCount - visibleSelectedCount
  );

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-zinc-50/60 overflow-hidden">
      {/* 1. Top Filter & Selection Toolbar */}
      <div className="px-4 sm:px-5 py-3 bg-white border-b border-zinc-200 space-y-2.5 shrink-0">
        {/* Filter Row */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Folder Filter */}
          <label className="flex items-center gap-1.5 text-xs text-zinc-600 shrink-0">
            <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <select
              aria-label="フォルダで絞り込み"
              value={folderFilter}
              onChange={(e) => setFolderFilter(e.target.value)}
              className="min-h-[38px] max-w-[200px] px-2.5 rounded-lg border border-zinc-200 bg-white text-xs font-medium text-zinc-900 focus:outline-none focus:border-zinc-900"
            >
              <option value="all">すべて ({brushes.length})</option>
              <option value="uncategorized">
                未分類 ({folderBrushCounts.uncategorized})
              </option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({folderBrushCounts.counts.get(f.id) ?? 0})
                </option>
              ))}
            </select>
          </label>

          {/* Engine Filter */}
          <select
            aria-label="エンジン種別で絞り込み"
            value={engineFilter}
            onChange={(e) =>
              setEngineFilter(e.target.value as 'all' | CustomBrushEngineKind)
            }
            className="min-h-[38px] px-2.5 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-800 focus:outline-none focus:border-zinc-900 shrink-0"
          >
            <option value="all">全エンジン</option>
            {CUSTOM_BRUSH_ENGINE_META.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>

          {/* Source Filter */}
          <select
            aria-label="読込元で絞り込み"
            value={sourceFilter}
            onChange={(e) =>
              setSourceFilter(e.target.value as 'all' | CustomBrushSourceFormat)
            }
            className="min-h-[38px] px-2.5 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-800 focus:outline-none focus:border-zinc-900 shrink-0"
          >
            <option value="all">全読込元</option>
            {SOURCE_FORMATS.map((fmt) => (
              <option key={fmt} value={fmt}>
                {CUSTOM_BRUSH_SOURCE_LABELS[fmt]}
              </option>
            ))}
          </select>

          {/* Search Input */}
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ブラシ名・フォルダ名で検索…"
              className="w-full min-h-[38px] pl-8 pr-8 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-900"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="検索をクリア"
                onClick={() => setSearchQuery('')}
                className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 absolute right-1 top-1/2 -translate-y-1/2"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-[38px] px-2.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>絞り込み解除</span>
            </button>
          )}
        </div>

        {/* Selection Control & Count Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={filteredBrushes.length === 0}
              onClick={handleSelectAllFiltered}
              className="min-h-[36px] px-2.5 rounded-lg border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors whitespace-nowrap shrink-0 disabled:opacity-40"
            >
              表示中を全選択
            </button>
            <button
              type="button"
              disabled={filteredBrushes.length === 0}
              onClick={handleInvertFilteredSelection}
              className="min-h-[36px] px-2.5 rounded-lg border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors whitespace-nowrap shrink-0 disabled:opacity-40"
            >
              選択反転
            </button>
            <button
              type="button"
              disabled={activeSelectionCount === 0}
              onClick={handleClearSelection}
              className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors whitespace-nowrap shrink-0 disabled:opacity-40"
            >
              選択解除
            </button>
            <span className="hidden md:inline text-[11px] text-zinc-400 pl-1">
              Shift+クリックで範囲選択
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-zinc-600 shrink-0">
            <span
              className={
                activeSelectionCount > 0
                  ? 'font-semibold text-blue-600'
                  : 'text-zinc-500'
              }
            >
              選択中 {activeSelectionCount}
            </span>
            <span className="text-zinc-300">/</span>
            <span>表示中 {filteredBrushes.length} 本</span>
            {hiddenSelectedCount > 0 && (
              <span className="text-[11px] text-zinc-400 font-sans">
                (他フィルタに {hiddenSelectedCount} 本)
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Scrollable Multi-Column Brush Grid */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
        {brushes.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center gap-3 px-4">
            <p className="text-sm font-medium text-zinc-800">
              まだカスタムブラシがありません
            </p>
            <p className="text-xs text-zinc-500 max-w-sm leading-relaxed">
              ブラシを作成するか、外部ファイル（.abr / .brushset /
              画像先端）を取り込むと、ここでまとめてフォルダ分けできます。
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onSwitchToImport}
                className="min-h-[40px] px-4 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>ファイル読込へ</span>
              </button>
              <button
                type="button"
                onClick={onSwitchToEditor}
                className="min-h-[40px] px-4 rounded-xl border border-zinc-200 bg-white text-zinc-700 text-xs font-medium hover:bg-zinc-100 transition-colors flex items-center gap-1.5 whitespace-nowrap"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>作成・編集へ</span>
              </button>
            </div>
          </div>
        ) : filteredBrushes.length === 0 ? (
          <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center gap-2.5 px-4">
            <p className="text-sm font-medium text-zinc-800">
              {folderFilter === 'uncategorized' &&
              engineFilter === 'all' &&
              sourceFilter === 'all' &&
              searchQuery.trim() === ''
                ? '未分類のブラシはすべて整理されました'
                : '条件に一致するブラシがありません'}
            </p>
            <p className="text-xs text-zinc-500">
              別のフォルダに切り替えるか、絞り込み条件をリセットしてください。
            </p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-1 min-h-[40px] px-4 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-800 hover:bg-zinc-100 transition-colors whitespace-nowrap"
              >
                絞り込みをリセット
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {filteredBrushes.map((brush) => {
              const isSelected = selectedIds.has(brush.id);
              const fid = normalizeFolderId(brush.folderId);
              const folderLabel = fid
                ? (folderMap.get(fid)?.name ?? '未分類')
                : '未分類';
              const engineLabel =
                engineLabelMap.get(brush.engineKind) ?? brush.engineKind;
              const categoryLabel =
                CUSTOM_BRUSH_CATEGORY_LABELS[brush.category] ?? brush.category;
              const isActiveOnCanvas = brush.id === activeBrushId;

              return (
                <div
                  key={brush.id}
                  role="checkbox"
                  aria-checked={isSelected}
                  tabIndex={0}
                  onClick={(e) => handleCardClick(brush.id, e)}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(brush.id)) next.delete(brush.id);
                        else next.add(brush.id);
                        return next;
                      });
                      setAnchorId(brush.id);
                    }
                  }}
                  className={`group relative flex flex-col gap-2 p-3 rounded-xl border text-left cursor-pointer select-none transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    isSelected
                      ? 'border-blue-600 ring-2 ring-blue-600 bg-blue-50/40'
                      : 'border-zinc-200 bg-white hover:border-zinc-300'
                  }`}
                >
                  {/* Card Header: Name + Checkbox */}
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0 flex items-center gap-1.5">
                      {isActiveOnCanvas && (
                        <span
                          title="現在キャンバスで使用中"
                          className="w-1.5 h-1.5 rounded-full bg-blue-600 shrink-0"
                        />
                      )}
                      <span className="text-xs font-semibold text-zinc-900 truncate">
                        {brush.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        title="このブラシを編集"
                        aria-label={`${brush.name} を編集`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditBrush(brush.id);
                        }}
                        className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-zinc-100 hover:text-zinc-800 transition-opacity"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <span
                        aria-hidden="true"
                        className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
                          isSelected
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white border-zinc-300 text-transparent group-hover:border-zinc-400'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                      </span>
                    </div>
                  </div>

                  {/* Stroke Preview Thumbnail */}
                  <div className="h-11 w-full rounded-lg bg-zinc-50 border border-zinc-200/70 flex items-center justify-center overflow-hidden px-1.5">
                    {brush.previewDataUrl ? (
                      <img
                        src={brush.previewDataUrl}
                        alt=""
                        draggable={false}
                        className="w-full h-full object-contain pointer-events-none"
                      />
                    ) : (
                      <span className="text-[10px] text-zinc-400">
                        プレビューなし
                      </span>
                    )}
                  </div>

                  {/* Quiet Unboxed Metadata (Zero-Pill) */}
                  <div className="text-[11px] text-zinc-500 truncate leading-tight">
                    <span className="text-zinc-700 font-medium">
                      {folderLabel}
                    </span>
                    <span className="mx-1 text-zinc-300">·</span>
                    <span>{engineLabel}</span>
                    <span className="mx-1 text-zinc-300">·</span>
                    <span>{categoryLabel}</span>
                    <span className="mx-1 text-zinc-300">·</span>
                    <span className="font-mono tabular-nums">
                      {Math.round(brush.size)}px
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Inline Undo / Feedback / Confirmation Strips */}
      {(undoSnapshot || notice || confirmingDelete || isCreatingFolderMove) && (
        <div className="px-4 sm:px-5 py-2 bg-white border-t border-zinc-200 space-y-2 shrink-0">
          {/* Undo Banner */}
          {undoSnapshot && !confirmingDelete && (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-zinc-900 text-white px-3.5 py-2 text-xs">
              <span className="truncate">{undoSnapshot.label}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleUndoLastBatch()}
                  className="min-h-[32px] px-2.5 rounded-lg bg-white text-zinc-900 text-xs font-semibold hover:bg-zinc-100 transition-colors flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>元に戻す</span>
                </button>
                <button
                  type="button"
                  aria-label="通知を閉じる"
                  onClick={() => setUndoSnapshot(null)}
                  className="w-7 h-7 flex items-center justify-center rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Notice / Error Strip */}
          {notice && !confirmingDelete && (
            <div
              role={notice.tone === 'error' ? 'alert' : 'status'}
              className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs ${
                notice.tone === 'error'
                  ? 'bg-red-50 border border-red-200 text-red-700'
                  : 'bg-zinc-100 text-zinc-700'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {notice.tone === 'error' && (
                  <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                )}
                <span className="truncate">{notice.message}</span>
              </div>
              <button
                type="button"
                aria-label="メッセージを閉じる"
                onClick={() => setNotice(null)}
                className="w-6 h-6 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Inline Create New Folder & Move Form */}
          {isCreatingFolderMove && activeSelectionCount > 0 && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={newFolderInputRef}
                  type="text"
                  value={newFolderName}
                  maxLength={32}
                  autoFocus
                  placeholder="新しいフォルダ名（例: 水彩・背景）"
                  onChange={(e) => {
                    setNewFolderName(e.target.value);
                    if (newFolderError) setNewFolderError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateFolderAndMove();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setIsCreatingFolderMove(false);
                      setNewFolderError(null);
                    }
                  }}
                  className="flex-1 min-w-[180px] min-h-[38px] px-3 rounded-lg border border-zinc-300 bg-white text-xs text-zinc-900 focus:outline-none focus:border-zinc-900"
                />
                <button
                  type="button"
                  disabled={isBusy || !newFolderName.trim()}
                  onClick={() => void handleCreateFolderAndMove()}
                  className="min-h-[38px] px-3.5 rounded-lg bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 font-mono tabular-nums"
                >
                  作成して {activeSelectionCount} 本移動
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsCreatingFolderMove(false);
                    setNewFolderError(null);
                  }}
                  className="min-h-[38px] px-3 rounded-lg text-xs font-medium text-zinc-600 hover:bg-zinc-200/70 transition-colors whitespace-nowrap shrink-0"
                >
                  キャンセル
                </button>
              </div>
              {newFolderError && (
                <p className="text-[11px] text-red-600 px-0.5">
                  {newFolderError}
                </p>
              )}
            </div>
          )}

          {/* Inline 2-Step Batch Delete Confirmation */}
          {confirmingDelete && activeSelectionCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-xs text-red-800">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                <span>
                  選択中の{' '}
                  <strong className="font-mono tabular-nums">
                    {activeSelectionCount}
                  </strong>{' '}
                  本を完全に削除しますか？（この操作は元に戻せません）
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmingDelete(false)}
                  className="min-h-[36px] px-3 rounded-lg border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleConfirmBatchDelete()}
                  className="min-h-[36px] px-3.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 transition-colors whitespace-nowrap font-mono tabular-nums disabled:opacity-50"
                >
                  {activeSelectionCount} 本を削除
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. Sticky Bulk Action Dock */}
      <div className="px-4 sm:px-5 py-3 bg-white border-t border-zinc-200 space-y-2.5 shrink-0">
        {/* Row 1: 1-Tap Destination Folder Strip */}
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-zinc-500 whitespace-nowrap shrink-0">
            1タップ移動:
          </span>
          <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              disabled={activeSelectionCount === 0 || isBusy}
              onClick={() => void handleMoveSelectedToFolder(null)}
              className="min-h-[40px] px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-800 hover:bg-zinc-900 hover:text-white hover:border-zinc-900 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 disabled:hover:bg-zinc-50 disabled:hover:text-zinc-800 disabled:hover:border-zinc-200"
            >
              <span>未分類</span>
              <span className="font-mono tabular-nums text-[11px] opacity-70">
                {folderBrushCounts.uncategorized}
              </span>
            </button>

            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                disabled={activeSelectionCount === 0 || isBusy}
                onClick={() => void handleMoveSelectedToFolder(folder.id)}
                className="min-h-[40px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-800 hover:bg-zinc-900 hover:text-white hover:border-zinc-900 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-zinc-800 disabled:hover:border-zinc-200"
              >
                <Folder className="w-3.5 h-3.5 opacity-75 shrink-0" />
                <span className="max-w-[140px] truncate">{folder.name}</span>
                <span className="font-mono tabular-nums text-[11px] opacity-70">
                  {folderBrushCounts.counts.get(folder.id) ?? 0}
                </span>
              </button>
            ))}

            <button
              type="button"
              disabled={
                activeSelectionCount === 0 ||
                isBusy ||
                folders.length >= MAX_CUSTOM_BRUSH_FOLDERS
              }
              title={
                folders.length >= MAX_CUSTOM_BRUSH_FOLDERS
                  ? `フォルダ上限（${MAX_CUSTOM_BRUSH_FOLDERS}件）に達しています`
                  : '新規フォルダを作成して選択中のブラシを移動'
              }
              onClick={() => {
                setConfirmingDelete(false);
                setIsCreatingFolderMove((prev) => !prev);
                setNewFolderError(null);
                window.setTimeout(() => newFolderInputRef.current?.focus(), 0);
              }}
              className={`min-h-[40px] px-3 rounded-xl border border-dashed text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 ${
                isCreatingFolderMove
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-300 bg-white text-zinc-700 hover:border-zinc-900 hover:text-zinc-900'
              }`}
            >
              <FolderPlus className="w-3.5 h-3.5 shrink-0" />
              <span>新規フォルダへ移動</span>
            </button>
          </div>
        </div>

        {/* Row 2: Secondary Batch Operations (Category, Export, Delete) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100">
          {/* Batch Category Selector */}
          <div className="flex items-center gap-1.5 overflow-x-auto max-w-full">
            <span className="text-[11px] font-medium text-zinc-500 flex items-center gap-1 whitespace-nowrap shrink-0">
              <Tag className="w-3 h-3" />
              <span>カテゴリ変更:</span>
            </span>
            <div className="flex items-center gap-1">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  disabled={activeSelectionCount === 0 || isBusy}
                  onClick={() => void handleBatchCategoryChange(cat)}
                  className="min-h-[34px] px-2.5 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-900 hover:text-white hover:border-zinc-900 transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-zinc-700 disabled:hover:border-zinc-200"
                >
                  {CUSTOM_BRUSH_CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
          </div>

          {/* Export & Delete */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={activeSelectionCount === 0 || isBusy}
              onClick={() => void handleBatchExportSelected()}
              className="min-h-[38px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>選択を書出</span>
            </button>
            <button
              type="button"
              disabled={activeSelectionCount === 0 || isBusy}
              onClick={() => {
                setIsCreatingFolderMove(false);
                setConfirmingDelete((prev) => !prev);
              }}
              className={`min-h-[38px] px-3 rounded-xl border text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 ${
                confirmingDelete
                  ? 'border-red-600 bg-red-600 text-white'
                  : 'border-red-200 bg-red-50/70 text-red-700 hover:bg-red-100'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>選択を削除</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
