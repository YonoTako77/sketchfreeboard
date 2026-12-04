import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  Copy,
  Download,
  FileUp,
  Folder,
  FolderInput,
  FolderPlus,
  ImagePlus,
  LayoutGrid,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Sliders,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {BrushBulkOrganizerPane} from './BrushBulkOrganizerPane';
import {GlobalPressureSettings, PencilHardness} from '../types/board';
import {
  CUSTOM_BRUSH_CATEGORY_LABELS,
  CUSTOM_BRUSH_ENGINE_META,
  CUSTOM_BRUSH_SOURCE_LABELS,
  CustomBrushAngleMode,
  CustomBrushCategory,
  CustomBrushEngineKind,
  CustomBrushFolder,
  CustomBrushGrainKind,
  CustomBrushRecord,
  CustomBrushRuntimeAssets,
  CustomBrushStampSettings,
  MAX_CUSTOM_BRUSHES,
  MAX_CUSTOM_BRUSH_FOLDERS,
  ParsedBrushImportCandidate,
  createNewCustomBrush,
  createNewCustomBrushFolder,
  generateCustomBrushId,
  usesCustomStampEngine,
} from '../types/customBrush';
import {clamp, hexToRgb} from '../engine/cameraMath';
import {
  CustomBrushAssetCache,
  CustomStampRenderer,
  StampDabSample,
  canvasToPngBlob,
  computeStampDabsForStep,
  decodeBlobToCanvas,
  invertMaskCanvas,
  normalizeImageToBrushMaskCanvas,
  renderCustomBrushStrokePreviewDataUrl,
  renderTipMaskPreviewDataUrl,
} from '../engine/customBrushEngine';
import {
  buildShirobrushFilename,
  exportCustomBrushesToShirobrushBlob,
  finalizeImportCandidate,
  parseExternalBrushFile,
} from '../engine/brushImporters';
import {
  PENCIL_HARDNESS_ORDER,
  PENCIL_HARDNESS_SPECS,
  PencilDabSample,
  PencilGraphiteRenderer,
  computePencilDabSample,
} from '../engine/pencilEngine';
import {
  AirbrushDabSample,
  AirbrushRenderer,
  computeAirbrushDabAlpha,
  computeAirbrushPaintStepDist,
} from '../engine/airbrushEngine';
import {
  OneEuroPointFilter,
  computeStrokeDynamicsFactors,
  evaluatePressureFromSettings,
  extractStylusTilt,
} from '../engine/strokeDynamics';

interface BrushStudioModalProps {
  isOpen: boolean;
  brushes: readonly CustomBrushRecord[];
  folders: readonly CustomBrushFolder[];
  activeBrushId: string | null;
  initialFolderId?: string | null;
  assetCache: CustomBrushAssetCache;
  globalPressure: GlobalPressureSettings;
  defaultColor: string;
  initialMode?: 'editor' | 'organize' | 'import';
  onClose: () => void;
  onSelectBrush: (brushId: string) => void;
  onSaveBrush: (
    brush: CustomBrushRecord,
    assets?: CustomBrushRuntimeAssets
  ) => Promise<void>;
  onAddBrushesBatch: (
    items: Array<{
      record: CustomBrushRecord;
      assets: CustomBrushRuntimeAssets;
    }>
  ) => Promise<void>;
  onDeleteBrush: (brushId: string) => Promise<void>;
  onDeleteBrushesBatch: (brushIds: readonly string[]) => Promise<void>;
  onUpdateBrushesBatch: (
    updates: ReadonlyArray<{
      id: string;
      folderId?: string | null;
      category?: CustomBrushCategory;
      updatedAt?: number;
    }>,
    toastMessage?: string
  ) => Promise<void>;
  onReorderBrushes: (orderedIds: string[]) => Promise<void>;
  onSaveFolder: (folder: CustomBrushFolder) => Promise<void>;
  onSaveFoldersBatch: (folders: readonly CustomBrushFolder[]) => Promise<void>;
  onDeleteFolder: (
    folderId: string,
    mode: 'keep-brushes' | 'delete-brushes',
    silent?: boolean
  ) => Promise<void>;
  onMoveBrushesToFolder: (
    brushIds: readonly string[],
    targetFolderId: string | null
  ) => Promise<void>;
}

const TEST_COLORS = ['#18181B', '#2563EB', '#DC2626', '#16A34A'] as const;

const ANGLE_MODES: ReadonlyArray<{id: CustomBrushAngleMode; label: string}> = [
  {id: 'fixed', label: '固定'},
  {id: 'follow', label: '進行方向'},
  {id: 'tilt', label: 'ペン傾き'},
];

const GRAIN_KINDS: ReadonlyArray<{id: CustomBrushGrainKind; label: string}> = [
  {id: 'none', label: 'なし'},
  {id: 'paper', label: '標準紙目'},
  {id: 'image', label: '画像テクスチャ'},
];

const CATEGORIES: readonly CustomBrushCategory[] = [
  'pen',
  'texture',
  'stamp',
  'paint',
  'eraser',
];

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const BrushStudioModal: React.FC<BrushStudioModalProps> = ({
  isOpen,
  brushes,
  folders,
  activeBrushId,
  initialFolderId = 'all',
  assetCache,
  globalPressure,
  defaultColor,
  initialMode = 'editor',
  onClose,
  onSelectBrush,
  onSaveBrush,
  onAddBrushesBatch,
  onDeleteBrush,
  onDeleteBrushesBatch,
  onUpdateBrushesBatch,
  onReorderBrushes,
  onSaveFolder,
  onSaveFoldersBatch,
  onDeleteFolder,
  onMoveBrushesToFolder,
}) => {
  const [paneMode, setPaneMode] = useState<'editor' | 'organize' | 'import'>(
    initialMode
  );
  const [editingId, setEditingId] = useState<string | null>(activeBrushId);
  const [activeFolderFilter, setActiveFolderFilter] = useState<string>('all');
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingFolderName, setRenamingFolderName] = useState('');
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);

  // Batch multi-select state
  const [batchSelectMode, setBatchSelectMode] = useState(false);
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);
  const [batchTargetFolder, setBatchTargetFolder] = useState<string>('__uncategorized__');

  const [testColor, setTestColor] = useState<string>(
    defaultColor === '#FFFFFF' ? '#18181B' : defaultColor
  );
  const [hasManualTestStroke, setHasManualTestStroke] = useState(false);
  const [tipThumbUrl, setTipThumbUrl] = useState<string | null>(null);
  const [grainThumbUrl, setGrainThumbUrl] = useState<string | null>(null);

  // Import state
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const tipImageInputRef = useRef<HTMLInputElement | null>(null);
  const grainImageInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isParsingImport, setIsParsingImport] = useState(false);
  const [isFinalizingImport, setIsFinalizingImport] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importCandidates, setImportCandidates] = useState<
    ParsedBrushImportCandidate[]
  >([]);
  const [importPackFolders, setImportPackFolders] = useState<CustomBrushFolder[]>([]);
  const [importDestMode, setImportDestMode] = useState<
    'new' | 'existing' | 'none' | 'restore-pack'
  >('none');
  const [importNewFolderName, setImportNewFolderName] = useState('');
  const [importExistingFolderId, setImportExistingFolderId] = useState('');

  // Live test pad canvas refs
  const testCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stampRendererRef = useRef<CustomStampRenderer | null>(null);
  const pencilRendererRef = useRef<PencilGraphiteRenderer | null>(null);
  const airbrushRendererRef = useRef<AirbrushRenderer | null>(null);
  const testStrokeRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    lastMidX: number;
    lastMidY: number;
    lastPressure: number;
    lastTilt: number;
    lastAzimuth: number;
    totalDist: number;
    residualDist: number;
    airbrushDabCount: number;
    stabilizer: OneEuroPointFilter;
    hasRealPressure: boolean;
  } | null>(null);

  const folderIdSet = useMemo(
    () => new Set(folders.map((f) => f.id)),
    [folders]
  );

  const folderBrushCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const b of brushes) {
      if (b.folderId && folderIdSet.has(b.folderId)) {
        counts.set(b.folderId, (counts.get(b.folderId) ?? 0) + 1);
      } else {
        uncategorized++;
      }
    }
    return {counts, uncategorized};
  }, [brushes, folderIdSet]);

  const activeRealFolder = useMemo(
    () => folders.find((f) => f.id === activeFolderFilter) ?? null,
    [folders, activeFolderFilter]
  );

  const visibleBrushes = useMemo(() => {
    if (activeFolderFilter === 'all') return brushes;
    if (activeFolderFilter === 'uncategorized') {
      return brushes.filter((b) => !b.folderId || !folderIdSet.has(b.folderId));
    }
    return brushes.filter((b) => b.folderId === activeFolderFilter);
  }, [brushes, activeFolderFilter, folderIdSet]);

  const selectedBrush = useMemo(() => {
    if (editingId) {
      const exact = brushes.find((b) => b.id === editingId);
      if (exact) return exact;
    }
    return visibleBrushes[0] ?? brushes[0] ?? null;
  }, [brushes, visibleBrushes, editingId]);

  useEffect(() => {
    if (!isOpen) return;
    setPaneMode(
      initialMode === 'import'
        ? 'import'
        : initialMode === 'organize'
          ? 'organize'
          : brushes.length === 0
            ? 'import'
            : 'editor'
    );
    setEditingId(activeBrushId ?? brushes[0]?.id ?? null);
    if (
      initialFolderId &&
      (initialFolderId === 'all' ||
        initialFolderId === 'uncategorized' ||
        folders.some((f) => f.id === initialFolderId))
    ) {
      setActiveFolderFilter(initialFolderId);
    } else {
      setActiveFolderFilter('all');
    }
    setIsCreatingFolder(false);
    setNewFolderName('');
    setRenamingFolderId(null);
    setConfirmDeleteFolderId(null);
    setBatchSelectMode(false);
    setBatchSelectedIds([]);
    setImportError(null);
    setImportCandidates([]);
    setImportPackFolders([]);
    setImportFileName(null);
    setHasManualTestStroke(false);
    setTestColor(defaultColor === '#FFFFFF' ? '#18181B' : defaultColor);
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (
      activeFolderFilter !== 'all' &&
      activeFolderFilter !== 'uncategorized' &&
      !folderIdSet.has(activeFolderFilter)
    ) {
      setActiveFolderFilter('all');
    }
  }, [activeFolderFilter, folderIdSet]);

  useEffect(() => {
    if (!isOpen) return;
    if (selectedBrush && selectedBrush.id !== editingId) {
      setEditingId(selectedBrush.id);
    }
  }, [isOpen, selectedBrush, editingId]);

  useEffect(() => {
    if (!isOpen || paneMode === 'organize') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isFinalizingImport) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, paneMode, isFinalizingImport, onClose]);

  // Ensure selected brush assets are decoded and build mini tip/grain previews
  useEffect(() => {
    if (!isOpen || !selectedBrush) {
      setTipThumbUrl(null);
      setGrainThumbUrl(null);
      return;
    }
    let cancelled = false;
    void assetCache.ensureLoaded(selectedBrush).then((assets) => {
      if (cancelled) return;
      setTipThumbUrl(
        assets.tipCanvas ? renderTipMaskPreviewDataUrl(assets.tipCanvas, 64) : null
      );
      setGrainThumbUrl(
        assets.grainCanvas
          ? renderTipMaskPreviewDataUrl(assets.grainCanvas, 64)
          : null
      );
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedBrush, assetCache]);

  const drawSampleOnTestPad = useCallback(
    (brush: CustomBrushRecord | null) => {
      const canvas = testCanvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = canvas.clientWidth || 520;
      const cssH = canvas.clientHeight || 152;
      if (
        canvas.width !== Math.round(cssW * dpr) ||
        canvas.height !== Math.round(cssH * dpr)
      ) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      if (!brush) return;

      if (brush.engineKind === 'eraser') {
        // Subtle hatched sample backdrop so eraser effect is immediately visible
        ctx.fillStyle = '#E4E4E7';
        ctx.fillRect(22, 22, cssW - 44, cssH - 44);
      }

      const assets = assetCache.getSync(brush.id);
      const isStamp = usesCustomStampEngine(brush);
      const startX = 44;
      const endX = cssW - 44;
      const midY = cssH * 0.52;
      const amp = Math.min(28, cssH * 0.22);
      const span = Math.max(80, endX - startX);
      const radiusBase = clamp(brush.size * 0.5, 1.5, 42);
      const stepDist = isStamp
        ? clamp(radiusBase * 2 * brush.stamp.spacing, 0.9, 48)
        : Math.max(1.2, radiusBase * 0.32);
      const steps = clamp(Math.round(span / stepDist), 12, 320);

      let seed = 9101;
      const rng = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      if (isStamp) {
        if (!stampRendererRef.current) {
          stampRendererRef.current = new CustomStampRenderer();
        }
        stampRendererRef.current.invalidateBrushCache(brush.id);
        const dabs = [];
        let prevX = startX;
        let prevY = midY;
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const x = startX + span * u;
          const y = midY - Math.sin(u * Math.PI * 2) * amp;
          const rawP = clamp(0.12 + 0.88 * Math.sin(u * Math.PI), 0.05, 1);
          const curvedP = evaluatePressureFromSettings(rawP, globalPressure);
          const taper = clamp(Math.sin(u * Math.PI) * 2.4, 0.14, 1);
          const {sizeFactor} = computeStrokeDynamicsFactors({
            curvedPressure: curvedP,
            hasRealPressure: true,
            pressureEnabled: brush.pressureEnabled,
            pressureSizeEnabled: brush.pressureSizeEnabled,
            pressureMinSize: brush.pressureMinSize,
            pressureOpacityEnabled: brush.pressureOpacityEnabled,
            pressureMinOpacity: brush.pressureMinOpacity,
            taperFactor: taper,
            taperEnabled: brush.taperEnabled,
          });
          const angle = i === 0 ? -0.45 : Math.atan2(y - prevY, x - prevX);
          prevX = x;
          prevY = y;
          const stepDabs = computeStampDabsForStep({
            x,
            y,
            baseRadius: Math.max(0.7, radiusBase * sizeFactor),
            stepDist,
            curvedPressure: curvedP,
            hasRealPressure: true,
            pressureEnabled: brush.pressureEnabled,
            pressureOpacityEnabled: brush.pressureOpacityEnabled,
            pressureMinOpacity: brush.pressureMinOpacity,
            toolOpacity: brush.opacity,
            taperFactor: taper,
            taperEnabled: brush.taperEnabled,
            strokeAngle: angle,
            tiltAmount: 0,
            tiltAzimuth: 0,
            stamp: brush.stamp,
            rng,
          });
          for (const d of stepDabs) dabs.push(d);
        }
        stampRendererRef.current.renderDabBatch(
          ctx,
          {
            brushId: brush.id,
            color: testColor,
            isEraser: brush.engineKind === 'eraser',
            stamp: brush.stamp,
            assets,
          },
          dabs
        );
        return;
      }

      if (brush.engineKind === 'pencil') {
        if (!pencilRendererRef.current) {
          pencilRendererRef.current = new PencilGraphiteRenderer();
        }
        const dabs = [];
        let prevX = startX;
        let prevY = midY;
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const x = startX + span * u;
          const y = midY - Math.sin(u * Math.PI * 2) * amp;
          const rawP = clamp(0.12 + 0.88 * Math.sin(u * Math.PI), 0.05, 1);
          const curvedP = evaluatePressureFromSettings(rawP, globalPressure);
          const taper = clamp(Math.sin(u * Math.PI) * 2.4, 0.14, 1);
          const {sizeFactor} = computeStrokeDynamicsFactors({
            curvedPressure: curvedP,
            hasRealPressure: true,
            pressureEnabled: brush.pressureEnabled,
            pressureSizeEnabled: brush.pressureSizeEnabled,
            pressureMinSize: brush.pressureMinSize,
            pressureOpacityEnabled: brush.pressureOpacityEnabled,
            pressureMinOpacity: brush.pressureMinOpacity,
            taperFactor: taper,
            taperEnabled: brush.taperEnabled,
          });
          const angle = i === 0 ? -0.45 : Math.atan2(y - prevY, x - prevX);
          prevX = x;
          prevY = y;
          dabs.push(
            computePencilDabSample({
              x,
              y,
              baseRadius: Math.max(0.6, radiusBase * sizeFactor),
              stepDist,
              curvedPressure: curvedP,
              hasRealPressure: true,
              pressureEnabled: brush.pressureEnabled,
              pressureOpacityEnabled: brush.pressureOpacityEnabled,
              pressureMinOpacity: brush.pressureMinOpacity,
              toolOpacity: brush.opacity,
              taperFactor: taper,
              taperEnabled: brush.taperEnabled,
              hardness: brush.pencilHardness,
              grainStrength: brush.pencilGrain,
              tiltEnabled: brush.pencilTiltEnabled,
              tiltAmount: 0.15,
              azimuthRad: angle,
              strokeAngle: angle,
            })
          );
        }
        pencilRendererRef.current.renderDabBatch(
          ctx,
          testColor,
          brush.pencilGrain,
          dabs
        );
        return;
      }

      // Ink / Watercolor / Oil / Spray / Standard Eraser sample
      const isEraser = brush.engineKind === 'eraser';
      if (isEraser) ctx.globalCompositeOperation = 'destination-out';
      const rgb = hexToRgb(testColor);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const x = startX + span * u;
        const y = midY - Math.sin(u * Math.PI * 2) * amp;
        const rawP = clamp(0.12 + 0.88 * Math.sin(u * Math.PI), 0.05, 1);
        const curvedP = evaluatePressureFromSettings(rawP, globalPressure);
        const taper = clamp(Math.sin(u * Math.PI) * 2.4, 0.14, 1);
        const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
          curvedPressure: curvedP,
          hasRealPressure: true,
          pressureEnabled: brush.pressureEnabled,
          pressureSizeEnabled: brush.pressureSizeEnabled,
          pressureMinSize: brush.pressureMinSize,
          pressureOpacityEnabled: brush.pressureOpacityEnabled,
          pressureMinOpacity: brush.pressureMinOpacity,
          taperFactor: taper,
          taperEnabled: brush.taperEnabled,
        });
        const r = Math.max(0.8, radiusBase * sizeFactor);

        if (brush.engineKind === 'spray') {
          if (!airbrushRendererRef.current) {
            airbrushRendererRef.current = new AirbrushRenderer();
          }
          const airSteps = Math.max(steps * 2, 110);
          const airStepSpan = span / airSteps;
          const airDabs: AirbrushDabSample[] = [];
          for (let j = 0; j <= airSteps; j++) {
            const uu = j / airSteps;
            const ax = startX + span * uu;
            const ay = midY - Math.sin(uu * Math.PI * 2) * amp;
            const cp = clamp(0.16 + 0.84 * Math.sin(uu * Math.PI), 0.1, 1);
            const tp =
              brush.taperEnabled && brush.taperStrength > 0.01
                ? clamp(Math.sin(uu * Math.PI) * 2.2, 0.2, 1)
                : 1;
            const dyn = computeStrokeDynamicsFactors({
              curvedPressure: cp,
              hasRealPressure: true,
              pressureEnabled: brush.pressureEnabled,
              pressureSizeEnabled: brush.pressureSizeEnabled,
              pressureMinSize: brush.pressureMinSize,
              pressureOpacityEnabled: brush.pressureOpacityEnabled,
              pressureMinOpacity: brush.pressureMinOpacity,
              taperFactor: tp,
              taperEnabled: brush.taperEnabled,
            });
            const ar = Math.max(1.2, radiusBase * dyn.sizeFactor);
            airDabs.push({
              x: ax,
              y: ay,
              radius: ar,
              alpha: computeAirbrushDabAlpha(
                brush.opacity,
                dyn.opacityFactor,
                ar,
                Math.max(1, airStepSpan),
                brush.airbrushHardness ?? 0.15
              ),
              variantIndex: j,
              rotationRad: (j * 2.399963229728653) % (Math.PI * 2),
            });
          }
          airbrushRendererRef.current.renderDabBatch(
            ctx,
            testColor,
            brush.airbrushHardness ?? 0.15,
            brush.airbrushGrain ?? 0,
            airDabs
          );
          break;
        } else if (brush.engineKind === 'watercolor') {
          const grad = ctx.createRadialGradient(x, y, r * 0.12, x, y, r * 1.2);
          const a = clamp(brush.opacity * opacityFactor * 0.22, 0.02, 0.35);
          grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},${(a * 0.72).toFixed(3)})`);
          grad.addColorStop(0.75, `rgba(${rgb.r},${rgb.g},${rgb.b},${a.toFixed(3)})`);
          grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, r * 1.2, 0, Math.PI * 2);
          ctx.fill();
        } else if (brush.engineKind === 'oil') {
          ctx.globalAlpha = clamp(brush.opacity * opacityFactor * 0.65, 0.18, 0.95);
          ctx.fillStyle = testColor;
          ctx.beginPath();
          ctx.ellipse(x, y, r * 1.08, r * 0.78, -0.25, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.globalAlpha = isEraser
            ? 1
            : clamp(brush.opacity * opacityFactor, 0.08, 1);
          ctx.fillStyle = isEraser ? '#000000' : testColor;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    },
    [assetCache, globalPressure, testColor]
  );

  // Auto-refresh sample stroke whenever brush params change (unless user drew manually)
  useEffect(() => {
    if (!isOpen || paneMode !== 'editor' || hasManualTestStroke) return;
    drawSampleOnTestPad(selectedBrush);
  }, [
    isOpen,
    paneMode,
    selectedBrush,
    tipThumbUrl,
    grainThumbUrl,
    hasManualTestStroke,
    drawSampleOnTestPad,
  ]);

  if (!isOpen) return null;

  // Helpers for mutating the currently edited brush
  const updateSelectedBrush = (
    updater: (prev: CustomBrushRecord) => CustomBrushRecord,
    overrideAssets?: CustomBrushRuntimeAssets
  ) => {
    if (!selectedBrush) return;
    const next = updater(selectedBrush);
    const assets = overrideAssets ?? assetCache.getSync(next.id);
    const previewDataUrl = renderCustomBrushStrokePreviewDataUrl(next, assets);
    const updated: CustomBrushRecord = {
      ...next,
      updatedAt: Date.now(),
      previewDataUrl,
    };
    setHasManualTestStroke(false);
    void onSaveBrush(updated, overrideAssets);
  };

  const updateSelectedStamp = (partial: Partial<CustomBrushStampSettings>) => {
    updateSelectedBrush((prev) => ({
      ...prev,
      stamp: {...prev.stamp, ...partial},
    }));
  };

  const handleCreateNewBrush = async () => {
    const nextOrder =
      brushes.reduce((max, b) => Math.max(max, b.sortOrder), 0) + 1;
    const base = createNewCustomBrush({
      name: `カスタムブラシ ${brushes.length + 1}`,
      engineKind: 'stamp',
      folderId: activeRealFolder ? activeRealFolder.id : null,
      sortOrder: nextOrder,
    });
    const previewDataUrl = renderCustomBrushStrokePreviewDataUrl(base, {
      tipCanvas: null,
      grainCanvas: null,
    });
    const created: CustomBrushRecord = {...base, previewDataUrl};
    await onSaveBrush(created, {tipCanvas: null, grainCanvas: null});
    setEditingId(created.id);
    setPaneMode('editor');
    setHasManualTestStroke(false);
  };

  const handleDuplicateBrush = async (source: CustomBrushRecord) => {
    if (brushes.length >= MAX_CUSTOM_BRUSHES) return;
    const assets = await assetCache.ensureLoaded(source);
    const nextOrder =
      brushes.reduce((max, b) => Math.max(max, b.sortOrder), 0) + 1;
    const now = Date.now();
    const copy: CustomBrushRecord = {
      ...source,
      id: generateCustomBrushId(),
      name: `${source.name} コピー`.slice(0, 48),
      createdAt: now,
      updatedAt: now,
      sortOrder: nextOrder,
      stamp: {...source.stamp},
    };
    copy.previewDataUrl = renderCustomBrushStrokePreviewDataUrl(copy, assets);
    await onSaveBrush(copy, assets);
    setEditingId(copy.id);
    setPaneMode('editor');
    setHasManualTestStroke(false);
  };

  const handleMoveBrush = async (brushId: string, dir: -1 | 1) => {
    const visIdx = visibleBrushes.findIndex((b) => b.id === brushId);
    const visTarget = visIdx + dir;
    if (visIdx < 0 || visTarget < 0 || visTarget >= visibleBrushes.length) return;
    const neighborId = visibleBrushes[visTarget].id;
    const ids = brushes.map((b) => b.id);
    const idxA = ids.indexOf(brushId);
    const idxB = ids.indexOf(neighborId);
    if (idxA < 0 || idxB < 0) return;
    [ids[idxA], ids[idxB]] = [ids[idxB], ids[idxA]];
    await onReorderBrushes(ids);
  };

  const handleExportBrushes = async (
    targets: readonly CustomBrushRecord[],
    options?: {
      folderName?: string;
      folders?: readonly CustomBrushFolder[];
    }
  ) => {
    if (targets.length === 0) return;
    const blob = await exportCustomBrushesToShirobrushBlob(targets, options);
    triggerBlobDownload(
      blob,
      buildShirobrushFilename(targets, options?.folderName)
    );
  };

  // Folder CRUD handlers
  const handleCreateFolderSubmit = async () => {
    if (folders.length >= MAX_CUSTOM_BRUSH_FOLDERS) return;
    const trimmed = newFolderName.trim().slice(0, 32);
    if (!trimmed) return;
    const nextOrder =
      folders.reduce((max, f) => Math.max(max, f.sortOrder), -1) + 1;
    const created = createNewCustomBrushFolder(trimmed, nextOrder);
    await onSaveFolder(created);
    setActiveFolderFilter(created.id);
    setIsCreatingFolder(false);
    setNewFolderName('');
  };

  const handleCommitRenameFolder = async () => {
    if (!renamingFolderId) return;
    const target = folders.find((f) => f.id === renamingFolderId);
    const trimmed = renamingFolderName.trim().slice(0, 32);
    if (target && trimmed && trimmed !== target.name) {
      await onSaveFolder({
        ...target,
        name: trimmed,
        updatedAt: Date.now(),
      });
    }
    setRenamingFolderId(null);
    setRenamingFolderName('');
  };

  const handleMoveFolderOrder = async (folderId: string, dir: -1 | 1) => {
    const idx = folders.findIndex((f) => f.id === folderId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= folders.length) return;
    const reordered = [...folders];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(target, 0, moved);
    const now = Date.now();
    await onSaveFoldersBatch(
      reordered.map((f, i) => ({...f, sortOrder: i, updatedAt: now}))
    );
  };

  const handleConfirmDeleteFolder = async (
    folderId: string,
    mode: 'keep-brushes' | 'delete-brushes'
  ) => {
    await onDeleteFolder(folderId, mode);
    setConfirmDeleteFolderId(null);
    setActiveFolderFilter('all');
  };

  const handleToggleBatchSelectId = (brushId: string) => {
    setBatchSelectedIds((prev) =>
      prev.includes(brushId)
        ? prev.filter((id) => id !== brushId)
        : [...prev, brushId]
    );
  };

  const handleBatchMoveApply = async () => {
    if (batchSelectedIds.length === 0) return;
    const targetId =
      batchTargetFolder === '__uncategorized__' ? null : batchTargetFolder;
    await onMoveBrushesToFolder(batchSelectedIds, targetId);
    setBatchSelectedIds([]);
    setBatchSelectMode(false);
  };

  const handleUploadTipOrGrain = async (
    file: File,
    slot: 'tip' | 'grain'
  ) => {
    if (!selectedBrush) return;
    const raw = await decodeBlobToCanvas(file);
    const mask = normalizeImageToBrushMaskCanvas(raw, {
      forceOpaqueLuminance: slot === 'grain',
    });
    const blob = await canvasToPngBlob(mask);
    const prevAssets = assetCache.getSync(selectedBrush.id);
    const nextAssets: CustomBrushRuntimeAssets =
      slot === 'tip'
        ? {tipCanvas: mask, grainCanvas: prevAssets.grainCanvas}
        : {tipCanvas: prevAssets.tipCanvas, grainCanvas: mask};

    updateSelectedBrush(
      (prev) => ({
        ...prev,
        ...(slot === 'tip'
          ? {tipBlob: blob, stamp: {...prev.stamp, tipKind: 'image'}}
          : {
              grainBlob: blob,
              stamp: {
                ...prev.stamp,
                grainKind: 'image',
                grainStrength: Math.max(0.4, prev.stamp.grainStrength),
              },
            }),
      }),
      nextAssets
    );
  };

  const handleInvertAsset = async (slot: 'tip' | 'grain') => {
    if (!selectedBrush) return;
    const prevAssets = await assetCache.ensureLoaded(selectedBrush);
    const src = slot === 'tip' ? prevAssets.tipCanvas : prevAssets.grainCanvas;
    if (!src) return;
    const inverted = invertMaskCanvas(src);
    const blob = await canvasToPngBlob(inverted);
    const nextAssets: CustomBrushRuntimeAssets =
      slot === 'tip'
        ? {tipCanvas: inverted, grainCanvas: prevAssets.grainCanvas}
        : {tipCanvas: prevAssets.tipCanvas, grainCanvas: inverted};

    updateSelectedBrush(
      (prev) => ({
        ...prev,
        ...(slot === 'tip' ? {tipBlob: blob} : {grainBlob: blob}),
      }),
      nextAssets
    );
  };

  // External file import handlers
  const handleInspectExternalFile = async (file: File) => {
    setImportError(null);
    setIsParsingImport(true);
    setImportFileName(file.name);
    setImportCandidates([]);
    setImportPackFolders([]);
    try {
      const parsed = await parseExternalBrushFile(file);
      setImportCandidates(parsed.candidates);
      const packFolders = parsed.importedFolders ?? [];
      setImportPackFolders(packFolders);
      const suggested = (parsed.suggestedFolderName ?? '').trim().slice(0, 32);
      setImportNewFolderName(suggested || 'インポートブラシ');
      setImportExistingFolderId(activeRealFolder?.id ?? folders[0]?.id ?? '');

      if (packFolders.length > 0) {
        setImportDestMode('restore-pack');
      } else if (
        parsed.candidates.length >= 2 &&
        folders.length < MAX_CUSTOM_BRUSH_FOLDERS
      ) {
        // Multi-brush import auto-selects creating a new folder named after the file/set
        setImportDestMode('new');
      } else if (activeRealFolder) {
        setImportDestMode('existing');
      } else {
        setImportDestMode('none');
      }
    } catch (err) {
      setImportFileName(null);
      setImportError(
        err instanceof Error
          ? err.message
          : 'ブラシファイルの解析に失敗しました'
      );
    } finally {
      setIsParsingImport(false);
    }
  };

  const handleConfirmExternalImport = async () => {
    const checked = importCandidates.filter((c) => c.selected);
    if (checked.length === 0 || isFinalizingImport) return;

    const remainingSlots = Math.max(0, MAX_CUSTOM_BRUSHES - brushes.length);
    if (remainingSlots === 0) {
      setImportError(
        `カスタムブラシの上限（${MAX_CUSTOM_BRUSHES}本）に達しています。不要なブラシを削除してから追加してください。`
      );
      return;
    }

    setIsFinalizingImport(true);
    setImportError(null);
    try {
      let resolvedSingleFolderId: string | null = null;
      const restoredFolderMap = new Map<string, string>();
      let focusFolderAfterImport: string | null = null;

      if (importDestMode === 'new') {
        if (folders.length >= MAX_CUSTOM_BRUSH_FOLDERS) {
          throw new Error(
            `フォルダの上限（${MAX_CUSTOM_BRUSH_FOLDERS}件）に達しています。既存フォルダまたは未分類を選択してください。`
          );
        }
        const folderName =
          importNewFolderName.trim().slice(0, 32) || 'インポートブラシ';
        const nextOrder =
          folders.reduce((max, f) => Math.max(max, f.sortOrder), -1) + 1;
        const createdFolder = createNewCustomBrushFolder(folderName, nextOrder);
        await onSaveFolder(createdFolder);
        resolvedSingleFolderId = createdFolder.id;
        focusFolderAfterImport = createdFolder.id;
      } else if (importDestMode === 'existing') {
        resolvedSingleFolderId = folderIdSet.has(importExistingFolderId)
          ? importExistingFolderId
          : null;
        focusFolderAfterImport = resolvedSingleFolderId;
      } else if (
        importDestMode === 'restore-pack' &&
        importPackFolders.length > 0
      ) {
        const usedOrigIds = new Set(
          checked
            .map((c) => c.brush.folderId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
        );
        const foldersToCreate = importPackFolders.filter((f) =>
          usedOrigIds.has(f.id)
        );
        const availableFolderSlots = Math.max(
          0,
          MAX_CUSTOM_BRUSH_FOLDERS - folders.length
        );
        let nextOrder =
          folders.reduce((max, f) => Math.max(max, f.sortOrder), -1) + 1;
        const createdFolders: CustomBrushFolder[] = [];
        for (const orig of foldersToCreate.slice(0, availableFolderSlots)) {
          const fresh = createNewCustomBrushFolder(orig.name, nextOrder++);
          createdFolders.push(fresh);
          restoredFolderMap.set(orig.id, fresh.id);
        }
        if (createdFolders.length > 0) {
          await onSaveFoldersBatch(createdFolders);
          if (createdFolders.length === 1) {
            focusFolderAfterImport = createdFolders[0].id;
          }
        }
      }

      const toImport = checked.slice(0, remainingSlots);
      let baseOrder =
        brushes.reduce((max, b) => Math.max(max, b.sortOrder), 0) + 1;
      const batch: Array<{
        record: CustomBrushRecord;
        assets: CustomBrushRuntimeAssets;
      }> = [];

      for (const cand of toImport) {
        const targetFolderId =
          importDestMode === 'restore-pack'
            ? cand.brush.folderId && restoredFolderMap.has(cand.brush.folderId)
              ? restoredFolderMap.get(cand.brush.folderId)!
              : null
            : resolvedSingleFolderId;

        const finalized = await finalizeImportCandidate(
          cand,
          baseOrder++,
          targetFolderId
        );
        const assets: CustomBrushRuntimeAssets = {
          tipCanvas: finalized.tipCanvas,
          grainCanvas: finalized.grainCanvas,
        };
        const previewDataUrl = renderCustomBrushStrokePreviewDataUrl(
          finalized.record,
          assets
        );
        batch.push({
          record: {...finalized.record, previewDataUrl},
          assets,
        });
      }

      await onAddBrushesBatch(batch);
      if (focusFolderAfterImport) {
        setActiveFolderFilter(focusFolderAfterImport);
      } else if (importDestMode === 'none') {
        setActiveFolderFilter('uncategorized');
      } else {
        setActiveFolderFilter('all');
      }
      if (batch.length > 0) {
        setEditingId(batch[0].record.id);
        setPaneMode('editor');
        setHasManualTestStroke(false);
      }
      setImportCandidates([]);
      setImportPackFolders([]);
      setImportFileName(null);
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : 'ブラシの保存中にエラーが発生しました'
      );
    } finally {
      setIsFinalizingImport(false);
    }
  };

  const handleInvertCandidateTip = (tempId: string) => {
    setImportCandidates((prev) =>
      prev.map((c) => {
        if (c.tempId !== tempId || !c.tipCanvas) return c;
        const inv = invertMaskCanvas(c.tipCanvas);
        return {
          ...c,
          tipCanvas: inv,
          tipPreviewUrl: renderTipMaskPreviewDataUrl(inv),
        };
      })
    );
  };

  // Interactive test pad pointer handlers
  const getTestCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = testCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const renderManualTestSegment = (
    brush: CustomBrushRecord,
    x0: number,
    y0: number,
    cx: number,
    cy: number,
    x1: number,
    y1: number,
    p0: number,
    p1: number,
    tilt0: number,
    tilt1: number,
    az0: number,
    az1: number,
    hasRealPressure: boolean
  ) => {
    const canvas = testCanvasRef.current;
    const stroke = testStrokeRef.current;
    if (!canvas || !stroke) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const curveLen =
      Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
    if (curveLen < 0.25) return;

    const baseR = Math.max(0.8, brush.size * 0.5);
    const isStamp = usesCustomStampEngine(brush);
    const stepDist = isStamp
      ? clamp(baseR * 2 * brush.stamp.spacing, 0.7, 64)
      : brush.engineKind === 'spray'
        ? computeAirbrushPaintStepDist(baseR)
        : Math.max(0.9, baseR * 0.28);

    let distCursor = stepDist - stroke.residualDist;
    if (distCursor < 0) distCursor = 0;

    const assets = assetCache.getSync(brush.id);
    const stampDabs: StampDabSample[] | null = isStamp ? [] : null;
    const pencilDabs: PencilDabSample[] | null =
      !isStamp && brush.engineKind === 'pencil' ? [] : null;
    const airbrushDabs: AirbrushDabSample[] | null =
      !isStamp && brush.engineKind === 'spray' ? [] : null;

    let sampled = false;
    while (distCursor <= curveLen) {
      const t = clamp(distCursor / curveLen, 0, 1);
      const omt = 1 - t;
      const x = omt * omt * x0 + 2 * omt * t * cx + t * t * x1;
      const y = omt * omt * y0 + 2 * omt * t * cy + t * t * y1;
      const p = p0 + (p1 - p0) * t;
      const tilt = tilt0 + (tilt1 - tilt0) * t;
      const az = az0 + (az1 - az0) * t;
      const dx = x - stroke.lastX;
      const dy = y - stroke.lastY;
      const hop = Math.hypot(dx, dy);
      if (hop > 0.01) stroke.totalDist += hop;
      const angle = hop > 0.01 ? Math.atan2(dy, dx) : 0;

      const taperLen = Math.max(8, brush.size * (1.5 + brush.taperStrength * 3));
      const startTaper =
        brush.taperEnabled && brush.taperStrength > 0.01
          ? clamp(stroke.totalDist / taperLen, 0.2, 1)
          : 1;

      const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
        curvedPressure: p,
        hasRealPressure,
        pressureEnabled: brush.pressureEnabled,
        pressureSizeEnabled: brush.pressureSizeEnabled,
        pressureMinSize: brush.pressureMinSize,
        pressureOpacityEnabled: brush.pressureOpacityEnabled,
        pressureMinOpacity: brush.pressureMinOpacity,
        taperFactor: startTaper,
        taperEnabled: brush.taperEnabled,
      });
      const r = Math.max(0.5, baseR * sizeFactor);

      if (stampDabs) {
        const dabs = computeStampDabsForStep({
          x,
          y,
          baseRadius: r,
          stepDist,
          curvedPressure: p,
          hasRealPressure,
          pressureEnabled: brush.pressureEnabled,
          pressureOpacityEnabled: brush.pressureOpacityEnabled,
          pressureMinOpacity: brush.pressureMinOpacity,
          toolOpacity: brush.opacity,
          taperFactor: startTaper,
          taperEnabled: brush.taperEnabled,
          strokeAngle: angle,
          tiltAmount: tilt,
          tiltAzimuth: az,
          stamp: brush.stamp,
        });
        for (const d of dabs) stampDabs.push(d);
      } else if (pencilDabs) {
        pencilDabs.push(
          computePencilDabSample({
            x,
            y,
            baseRadius: r,
            stepDist,
            curvedPressure: p,
            hasRealPressure,
            pressureEnabled: brush.pressureEnabled,
            pressureOpacityEnabled: brush.pressureOpacityEnabled,
            pressureMinOpacity: brush.pressureMinOpacity,
            toolOpacity: brush.opacity,
            taperFactor: startTaper,
            taperEnabled: brush.taperEnabled,
            hardness: brush.pencilHardness,
            grainStrength: brush.pencilGrain,
            tiltEnabled: brush.pencilTiltEnabled,
            tiltAmount: tilt,
            azimuthRad: az,
            strokeAngle: angle,
          })
        );
      } else if (airbrushDabs) {
        stroke.airbrushDabCount += 1;
        airbrushDabs.push({
          x,
          y,
          radius: Math.max(0.8, r),
          alpha: computeAirbrushDabAlpha(
            brush.opacity,
            opacityFactor,
            Math.max(0.8, r),
            stepDist,
            brush.airbrushHardness ?? 0.15
          ),
          variantIndex: stroke.airbrushDabCount,
          rotationRad:
            (stroke.airbrushDabCount * 2.399963229728653) % (Math.PI * 2),
        });
      } else {
        const isEraser = brush.engineKind === 'eraser';
        ctx.save();
        if (isEraser) ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = isEraser ? '#000000' : testColor;
        ctx.globalAlpha = isEraser
          ? 1
          : clamp(
              brush.opacity *
                opacityFactor *
                (brush.engineKind === 'watercolor' ? 0.25 : 0.85),
              0.04,
              1
            );
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      stroke.lastX = x;
      stroke.lastY = y;
      sampled = true;
      distCursor += stepDist;
    }

    if (stampDabs && stampDabs.length > 0) {
      if (!stampRendererRef.current) {
        stampRendererRef.current = new CustomStampRenderer();
      }
      stampRendererRef.current.renderDabBatch(
        ctx,
        {
          brushId: brush.id,
          color: testColor,
          isEraser: brush.engineKind === 'eraser',
          stamp: brush.stamp,
          assets,
        },
        stampDabs
      );
    }
    if (pencilDabs && pencilDabs.length > 0) {
      if (!pencilRendererRef.current) {
        pencilRendererRef.current = new PencilGraphiteRenderer();
      }
      pencilRendererRef.current.renderDabBatch(
        ctx,
        testColor,
        brush.pencilGrain,
        pencilDabs
      );
    }
    if (airbrushDabs && airbrushDabs.length > 0) {
      if (!airbrushRendererRef.current) {
        airbrushRendererRef.current = new AirbrushRenderer();
      }
      airbrushRendererRef.current.renderDabBatch(
        ctx,
        testColor,
        brush.airbrushHardness ?? 0.15,
        brush.airbrushGrain ?? 0,
        airbrushDabs
      );
    }

    stroke.residualDist = sampled
      ? clamp(curveLen - (distCursor - stepDist), 0, stepDist)
      : clamp(stroke.residualDist + curveLen, 0, stepDist);
  };

  const handleTestPadPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!selectedBrush || e.button === 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const canvas = testCanvasRef.current;
    if (!canvas) return;
    const pt = getTestCanvasPoint(e);

    if (!hasManualTestStroke) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
        if (selectedBrush.engineKind === 'eraser') {
          ctx.fillStyle = '#E4E4E7';
          ctx.fillRect(
            22,
            22,
            canvas.clientWidth - 44,
            canvas.clientHeight - 44
          );
        }
      }
      setHasManualTestStroke(true);
    }

    const hasRealPressure = e.pointerType === 'pen';
    const rawP = hasRealPressure
      ? clamp(e.pressure > 0 ? e.pressure : 0.25, 0.015, 1)
      : 0.72;
    const curvedP = hasRealPressure
      ? evaluatePressureFromSettings(rawP, globalPressure)
      : 0.72;
    const tilt = extractStylusTilt(e.nativeEvent);

    testStrokeRef.current = {
      pointerId: e.pointerId,
      lastX: pt.x,
      lastY: pt.y,
      lastMidX: pt.x,
      lastMidY: pt.y,
      lastPressure: curvedP,
      lastTilt: tilt.hasTilt ? tilt.tiltAmount : 0,
      lastAzimuth: tilt.hasTilt ? tilt.azimuthRad : 0,
      totalDist: 0,
      residualDist: 0,
      airbrushDabCount: 0,
      stabilizer: new OneEuroPointFilter(
        pt,
        e.timeStamp,
        selectedBrush.smoothing,
        globalPressure.responsePriority
      ),
      hasRealPressure,
    };

    renderManualTestSegment(
      selectedBrush,
      pt.x,
      pt.y,
      pt.x,
      pt.y,
      pt.x + 0.5,
      pt.y,
      curvedP,
      curvedP,
      tilt.hasTilt ? tilt.tiltAmount : 0,
      tilt.hasTilt ? tilt.tiltAmount : 0,
      tilt.hasTilt ? tilt.azimuthRad : 0,
      tilt.hasTilt ? tilt.azimuthRad : 0,
      hasRealPressure
    );
  };

  const handleTestPadPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = testStrokeRef.current;
    if (!stroke || stroke.pointerId !== e.pointerId || !selectedBrush) return;
    const events =
      typeof e.nativeEvent.getCoalescedEvents === 'function'
        ? e.nativeEvent.getCoalescedEvents()
        : [e.nativeEvent];
    const list = events.length > 0 ? events : [e.nativeEvent];
    const rect = e.currentTarget.getBoundingClientRect();

    for (const ev of list) {
      const rawPt = {x: ev.clientX - rect.left, y: ev.clientY - rect.top};
      const {point} = stroke.stabilizer.filter(rawPt, ev.timeStamp, 1);
      const rawP = stroke.hasRealPressure
        ? clamp(ev.pressure > 0 ? ev.pressure : 0.02, 0.015, 1)
        : 0.72;
      const curvedP = stroke.hasRealPressure
        ? evaluatePressureFromSettings(rawP, globalPressure)
        : 0.72;
      const tilt = extractStylusTilt(ev);
      const nextTilt = tilt.hasTilt ? tilt.tiltAmount : 0;
      const nextAz = tilt.hasTilt ? tilt.azimuthRad : 0;

      const midX = (stroke.lastX + point.x) * 0.5;
      const midY = (stroke.lastY + point.y) * 0.5;

      renderManualTestSegment(
        selectedBrush,
        stroke.lastMidX,
        stroke.lastMidY,
        stroke.lastX,
        stroke.lastY,
        midX,
        midY,
        stroke.lastPressure,
        curvedP,
        stroke.lastTilt,
        nextTilt,
        stroke.lastAzimuth,
        nextAz,
        stroke.hasRealPressure
      );

      stroke.lastMidX = midX;
      stroke.lastMidY = midY;
      stroke.lastX = point.x;
      stroke.lastY = point.y;
      stroke.lastPressure = curvedP;
      stroke.lastTilt = nextTilt;
      stroke.lastAzimuth = nextAz;
    }
  };

  const handleTestPadPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (testStrokeRef.current?.pointerId === e.pointerId) {
      testStrokeRef.current = null;
    }
  };

  const selectedCandidateCount = importCandidates.filter((c) => c.selected).length;
  const showStampSection =
    selectedBrush !== null &&
    (selectedBrush.engineKind === 'stamp' || selectedBrush.engineKind === 'eraser');
  const activeEngineMeta = selectedBrush
    ? CUSTOM_BRUSH_ENGINE_META.find((m) => m.id === selectedBrush.engineKind) ??
      CUSTOM_BRUSH_ENGINE_META[0]
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 backdrop-blur-[2px] p-2.5 sm:p-4"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="fixed inset-0"
        onClick={() => {
          if (!isFinalizingImport) onClose();
        }}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="brush-studio-title"
        className="relative z-10 w-full max-w-5xl h-[min(90dvh,760px)] flex flex-col rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden text-zinc-900"
      >
        {/* Hidden file inputs (unrestricted accept for external brush files on iPadOS/iOS) */}
        <input
          ref={importInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleInspectExternalFile(file);
          }}
        />
        <input
          ref={tipImageInputRef}
          type="file"
          accept="image/png,image/webp,image/jpeg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleUploadTipOrGrain(file, 'tip');
          }}
        />
        <input
          ref={grainImageInputRef}
          type="file"
          accept="image/png,image/webp,image/jpeg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleUploadTipOrGrain(file, 'grain');
          }}
        />

        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-zinc-200 shrink-0">
          <div className="min-w-0">
            <h2
              id="brush-studio-title"
              className="text-base font-semibold tracking-tight text-zinc-900 truncate"
            >
              ブラシスタジオ・カスタムブラシ管理
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5 truncate">
              自作ブラシの作成・編集や Photoshop (.abr) / Procreate / 画像先端の取り込み
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100">
              <button
                type="button"
                onClick={() => setPaneMode('editor')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  paneMode === 'editor'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>作成・編集</span>
              </button>
              <button
                type="button"
                onClick={() => setPaneMode('organize')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  paneMode === 'organize'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>一括整理</span>
              </button>
              <button
                type="button"
                onClick={() => setPaneMode('import')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  paneMode === 'import'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>ファイル読込</span>
              </button>
            </div>
            <button
              type="button"
              disabled={isFinalizingImport}
              onClick={onClose}
              aria-label="ブラシスタジオを閉じる"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body: Full-width Bulk Organizer OR 2-column studio split */}
        {paneMode === 'organize' ? (
          <BrushBulkOrganizerPane
            brushes={brushes}
            folders={folders}
            activeBrushId={activeBrushId}
            initialFolderFilter={activeFolderFilter}
            onUpdateBrushesBatch={onUpdateBrushesBatch}
            onDeleteBrushesBatch={onDeleteBrushesBatch}
            onSaveFolder={onSaveFolder}
            onDeleteFolder={onDeleteFolder}
            onExportBrushes={handleExportBrushes}
            onEditBrush={(brushId) => {
              setEditingId(brushId);
              setPaneMode('editor');
              setHasManualTestStroke(false);
            }}
            onSwitchToImport={() => setPaneMode('import')}
            onSwitchToEditor={() => setPaneMode('editor')}
            onRequestClose={() => {
              if (!isFinalizingImport) onClose();
            }}
          />
        ) : (
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Left Sidebar: Folders & Saved Custom Brushes */}
          <aside className="w-full md:w-80 border-b md:border-b-0 md:border-r border-zinc-200 bg-zinc-50/70 flex flex-col shrink-0 max-h-[38dvh] md:max-h-none">
            {/* Primary Create / Import Actions */}
            <div className="p-3 border-b border-zinc-200/80 flex items-center gap-1.5">
              <button
                type="button"
                disabled={brushes.length >= MAX_CUSTOM_BRUSHES}
                onClick={() => {
                  void handleCreateNewBrush();
                }}
                className="flex-1 min-h-[40px] px-3 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新規作成</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPaneMode('import');
                }}
                className="min-h-[40px] px-3 rounded-xl border border-zinc-200 bg-white text-zinc-700 text-xs font-medium hover:bg-zinc-100 transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>読込</span>
              </button>
            </div>

            {/* Folder Set Rail */}
            <div className="px-3 py-2 border-b border-zinc-200/80 bg-white/75 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-500 flex items-center gap-1">
                  <Folder className="w-3.5 h-3.5" />
                  <span>フォルダ</span>
                  <span className="font-mono tabular-nums text-zinc-400">
                    {folders.length}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={folders.length >= MAX_CUSTOM_BRUSH_FOLDERS}
                  onClick={() => {
                    setIsCreatingFolder((prev) => !prev);
                    setNewFolderName('');
                    setRenamingFolderId(null);
                    setConfirmDeleteFolderId(null);
                  }}
                  className="min-h-[30px] px-2 rounded-lg text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 transition-colors flex items-center gap-1 whitespace-nowrap disabled:opacity-40"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>新規フォルダ</span>
                </button>
              </div>

              {isCreatingFolder && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newFolderName}
                    maxLength={32}
                    placeholder="フォルダ名（例: 水彩セット）"
                    autoFocus
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleCreateFolderSubmit();
                      } else if (e.key === 'Escape') {
                        setIsCreatingFolder(false);
                      }
                    }}
                    className="flex-1 min-w-0 min-h-[34px] px-2.5 rounded-lg border border-zinc-300 bg-white text-xs text-zinc-900 focus:outline-none focus:border-zinc-900"
                  />
                  <button
                    type="button"
                    disabled={!newFolderName.trim()}
                    onClick={() => void handleCreateFolderSubmit()}
                    className="min-h-[34px] px-2.5 rounded-lg bg-zinc-900 text-white text-[11px] font-semibold hover:bg-zinc-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    作成
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCreatingFolder(false)}
                    aria-label="フォルダ作成をキャンセル"
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Horizontal Scrollable Folder Tabs */}
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  aria-pressed={activeFolderFilter === 'all'}
                  onClick={() => {
                    setActiveFolderFilter('all');
                    setRenamingFolderId(null);
                    setConfirmDeleteFolderId(null);
                  }}
                  className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    activeFolderFilter === 'all'
                      ? 'bg-zinc-900 text-white'
                      : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900'
                  }`}
                >
                  <span>すべて</span>
                  <span className="font-mono tabular-nums opacity-75">
                    {brushes.length}
                  </span>
                </button>

                {folders.map((folder) => {
                  const isActive = activeFolderFilter === folder.id;
                  const count = folderBrushCounts.counts.get(folder.id) ?? 0;
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        setActiveFolderFilter(folder.id);
                        setRenamingFolderId(null);
                        setConfirmDeleteFolderId(null);
                      }}
                      className={`min-h-[32px] max-w-[144px] px-2.5 rounded-lg text-[11px] font-medium transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-zinc-900 text-white'
                          : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900'
                      }`}
                    >
                      <span className="truncate">{folder.name}</span>
                      <span className="font-mono tabular-nums opacity-75 shrink-0">
                        {count}
                      </span>
                    </button>
                  );
                })}

                {folders.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={activeFolderFilter === 'uncategorized'}
                    onClick={() => {
                      setActiveFolderFilter('uncategorized');
                      setRenamingFolderId(null);
                      setConfirmDeleteFolderId(null);
                    }}
                    className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 ${
                      activeFolderFilter === 'uncategorized'
                        ? 'bg-zinc-900 text-white'
                        : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900'
                    }`}
                  >
                    <span>未分類</span>
                    <span className="font-mono tabular-nums opacity-75">
                      {folderBrushCounts.uncategorized}
                    </span>
                  </button>
                )}
              </div>

              {/* Active Folder Actions Strip */}
              {activeRealFolder && (
                <div className="pt-1.5 border-t border-zinc-100 space-y-1.5">
                  {renamingFolderId === activeRealFolder.id ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={renamingFolderName}
                        maxLength={32}
                        autoFocus
                        onChange={(e) => setRenamingFolderName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleCommitRenameFolder();
                          } else if (e.key === 'Escape') {
                            setRenamingFolderId(null);
                          }
                        }}
                        className="flex-1 min-w-0 min-h-[32px] px-2 rounded-lg border border-zinc-300 text-xs text-zinc-900 focus:outline-none focus:border-zinc-900"
                      />
                      <button
                        type="button"
                        disabled={!renamingFolderName.trim()}
                        onClick={() => void handleCommitRenameFolder()}
                        className="min-h-[32px] px-2.5 rounded-lg bg-zinc-900 text-white text-[11px] font-medium disabled:opacity-40 whitespace-nowrap"
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenamingFolderId(null)}
                        className="min-w-[30px] min-h-[32px] flex items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-semibold text-zinc-800 truncate">
                        {activeRealFolder.name}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingFolderId(activeRealFolder.id);
                            setRenamingFolderName(activeRealFolder.name);
                            setConfirmDeleteFolderId(null);
                          }}
                          title="フォルダ名を変更"
                          aria-label="フォルダ名を変更"
                          className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={
                            folders.findIndex(
                              (f) => f.id === activeRealFolder.id
                            ) === 0
                          }
                          onClick={() =>
                            void handleMoveFolderOrder(activeRealFolder.id, -1)
                          }
                          title="フォルダを前へ移動"
                          aria-label="フォルダを前へ移動"
                          className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-25"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={
                            folders.findIndex(
                              (f) => f.id === activeRealFolder.id
                            ) ===
                            folders.length - 1
                          }
                          onClick={() =>
                            void handleMoveFolderOrder(activeRealFolder.id, 1)
                          }
                          title="フォルダを後ろへ移動"
                          aria-label="フォルダを後ろへ移動"
                          className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-25"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={visibleBrushes.length === 0}
                          onClick={() =>
                            void handleExportBrushes(visibleBrushes, {
                              folderName: activeRealFolder.name,
                            })
                          }
                          title="このフォルダを .shirobrush で書き出し"
                          aria-label="このフォルダを書き出し"
                          className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-25"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDeleteFolderId(
                              confirmDeleteFolderId === activeRealFolder.id
                                ? null
                                : activeRealFolder.id
                            )
                          }
                          title="フォルダを削除"
                          aria-label="フォルダを削除"
                          className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-500 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {confirmDeleteFolderId === activeRealFolder.id && (
                    <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 space-y-2">
                      <p className="text-[11px] text-zinc-700 leading-relaxed">
                        「{activeRealFolder.name}」を削除しますか？
                        {visibleBrushes.length > 0 && (
                          <span className="font-mono tabular-nums">
                            （{visibleBrushes.length} 本のブラシを含む）
                          </span>
                        )}
                      </p>
                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void handleConfirmDeleteFolder(
                              activeRealFolder.id,
                              'keep-brushes'
                            )
                          }
                          className="w-full min-h-[34px] px-2.5 rounded-lg bg-zinc-900 text-white text-[11px] font-medium hover:bg-zinc-800 whitespace-nowrap"
                        >
                          {visibleBrushes.length > 0
                            ? 'フォルダのみ削除（ブラシは未分類へ）'
                            : 'フォルダを削除'}
                        </button>
                        {visibleBrushes.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleConfirmDeleteFolder(
                                activeRealFolder.id,
                                'delete-brushes'
                              )
                            }
                            className="w-full min-h-[34px] px-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[11px] font-medium hover:bg-red-100 whitespace-nowrap"
                          >
                            中のブラシ {visibleBrushes.length} 本もまとめて削除
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteFolderId(null)}
                          className="w-full min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium text-zinc-500 hover:bg-zinc-200/60 whitespace-nowrap"
                        >
                          キャンセル
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Batch Multi-Select Action Bar */}
            {batchSelectMode && (
              <div className="px-3 py-2 border-b border-zinc-200/80 bg-zinc-100/80 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-zinc-800 font-mono tabular-nums">
                    {batchSelectedIds.length} 本選択中
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setBatchSelectedIds(visibleBrushes.map((b) => b.id))
                      }
                      className="text-zinc-600 hover:text-zinc-900 underline"
                    >
                      表示中を全選択
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBatchSelectMode(false);
                        setBatchSelectedIds([]);
                      }}
                      className="text-zinc-500 hover:text-zinc-900"
                    >
                      完了
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    value={batchTargetFolder}
                    onChange={(e) => setBatchTargetFolder(e.target.value)}
                    aria-label="移動先フォルダ"
                    className="flex-1 min-w-0 min-h-[34px] px-2 rounded-lg border border-zinc-300 bg-white text-[11px] text-zinc-800 focus:outline-none focus:border-zinc-900"
                  >
                    <option value="__uncategorized__">未分類へ移動</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name} へ移動
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={batchSelectedIds.length === 0}
                    onClick={() => void handleBatchMoveApply()}
                    className="min-h-[34px] px-3 rounded-lg bg-zinc-900 text-white text-[11px] font-semibold hover:bg-zinc-800 disabled:opacity-40 flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <FolderInput className="w-3.5 h-3.5" />
                    <span>移動</span>
                  </button>
                </div>
              </div>
            )}

            {/* Brush List */}
            <div className="flex-1 overflow-y-auto divide-y divide-zinc-200/60">
              {brushes.length === 0 ? (
                <div className="p-5 text-center space-y-2">
                  <p className="text-xs font-medium text-zinc-700">
                    カスタムブラシはまだありません
                  </p>
                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    「新規作成」で自作するか、「ファイル読込」から .abr / Procreate / 画像先端を追加できます。
                  </p>
                </div>
              ) : visibleBrushes.length === 0 ? (
                <div className="p-5 text-center space-y-2">
                  <p className="text-xs font-medium text-zinc-700">
                    このフォルダにブラシはありません
                  </p>
                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    「新規作成」でこのフォルダに追加するか、「複数選択」や編集画面から既存ブラシを移動できます。
                  </p>
                </div>
              ) : (
                visibleBrushes.map((brush, idx) => {
                  const isEditing =
                    paneMode === 'editor' && selectedBrush?.id === brush.id;
                  const isActiveOnCanvas = activeBrushId === brush.id;
                  const isBatchChecked = batchSelectedIds.includes(brush.id);
                  const engMeta = CUSTOM_BRUSH_ENGINE_META.find(
                    (m) => m.id === brush.engineKind
                  );
                  const brushFolderName =
                    activeFolderFilter === 'all' && brush.folderId
                      ? folders.find((f) => f.id === brush.folderId)?.name
                      : undefined;
                  return (
                    <div
                      key={brush.id}
                      className={`group px-3 py-2.5 transition-colors ${
                        isBatchChecked
                          ? 'bg-zinc-100'
                          : isEditing
                            ? 'bg-white'
                            : 'hover:bg-white/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (batchSelectMode) {
                            handleToggleBatchSelectId(brush.id);
                            return;
                          }
                          setEditingId(brush.id);
                          setPaneMode('editor');
                          setHasManualTestStroke(false);
                        }}
                        className="w-full text-left flex items-start gap-2"
                      >
                        {batchSelectMode && (
                          <span className="mt-0.5 shrink-0 text-zinc-700">
                            {isBatchChecked ? (
                              <CheckSquare className="w-4 h-4 text-zinc-900" />
                            ) : (
                              <Square className="w-4 h-4 text-zinc-400" />
                            )}
                          </span>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-xs font-semibold truncate ${
                                isEditing ? 'text-zinc-900' : 'text-zinc-800'
                              }`}
                            >
                              {brush.name}
                            </span>
                            {isActiveOnCanvas && (
                              <span className="text-[10px] font-semibold text-blue-600 whitespace-nowrap shrink-0">
                                使用中
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[10px] text-zinc-500 flex items-center gap-1 truncate">
                            {brushFolderName && (
                              <>
                                <span className="text-zinc-700 truncate max-w-[84px]">
                                  {brushFolderName}
                                </span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span>{engMeta?.label ?? brush.engineKind}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {CUSTOM_BRUSH_SOURCE_LABELS[brush.sourceFormat]}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {brush.size}px
                            </span>
                          </div>
                          {brush.previewDataUrl && (
                            <div className="mt-1.5 h-7 w-full rounded-lg bg-zinc-50 border border-zinc-200/70 flex items-center justify-center overflow-hidden px-1">
                              <img
                                src={brush.previewDataUrl}
                                alt={`${brush.name} のストローク見本`}
                                className="h-6 w-full object-contain"
                              />
                            </div>
                          )}
                        </div>
                      </button>

                      {/* Row actions */}
                      {!batchSelectMode && (
                        <div className="mt-1.5 flex items-center justify-end gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveBrush(brush.id, -1)}
                            title="上へ移動"
                            aria-label={`${brush.name} を上へ移動`}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 disabled:opacity-25"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === visibleBrushes.length - 1}
                            onClick={() => void handleMoveBrush(brush.id, 1)}
                            title="下へ移動"
                            aria-label={`${brush.name} を下へ移動`}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 disabled:opacity-25"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicateBrush(brush)}
                            title="複製"
                            aria-label={`${brush.name} を複製`}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleExportBrushes([brush])}
                            title=".shirobrush 書き出し"
                            aria-label={`${brush.name} を書き出し`}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void onDeleteBrush(brush.id);
                            }}
                            title="削除"
                            aria-label={`${brush.name} を削除`}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {brushes.length > 0 && (
              <div className="p-2.5 border-t border-zinc-200/80 flex items-center justify-between gap-1.5 bg-white/80">
                <span className="text-[11px] text-zinc-500 font-mono tabular-nums whitespace-nowrap">
                  {brushes.length} / {MAX_CUSTOM_BRUSHES} 本
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setBatchSelectMode((prev) => {
                        const next = !prev;
                        if (!next) setBatchSelectedIds([]);
                        return next;
                      });
                    }}
                    className={`min-h-[34px] px-2 rounded-lg text-[11px] font-medium transition-colors flex items-center gap-1 whitespace-nowrap ${
                      batchSelectMode
                        ? 'bg-zinc-900 text-white'
                        : 'text-zinc-700 hover:bg-zinc-100'
                    }`}
                  >
                    <FolderInput className="w-3.5 h-3.5" />
                    <span>複数選択</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleExportBrushes(
                        activeRealFolder ? visibleBrushes : brushes,
                        activeRealFolder
                          ? {folderName: activeRealFolder.name}
                          : {folders}
                      )
                    }
                    className="min-h-[34px] px-2 rounded-lg text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 transition-colors flex items-center gap-1 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{activeRealFolder ? 'フォルダ書出' : '全書出'}</span>
                  </button>
                </div>
              </div>
            )}
          </aside>

          {/* Right Main Pane: Editor or External File Importer */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-white">
            {paneMode === 'import' ? (
              <>
                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  {importError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-xl bg-red-50 border border-red-200 px-3.5 py-3 text-xs text-red-700 leading-relaxed"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{importError}</span>
                    </div>
                  )}

                  {isParsingImport ? (
                    <div className="py-16 flex flex-col items-center justify-center gap-3 text-zinc-600">
                      <Loader2 className="w-6 h-6 animate-spin text-zinc-900" />
                      <p className="text-sm font-medium text-zinc-800">
                        ブラシファイルを解析中...
                      </p>
                      {importFileName && (
                        <p className="text-xs text-zinc-500 truncate max-w-sm">
                          {importFileName}
                        </p>
                      )}
                    </div>
                  ) : importCandidates.length === 0 ? (
                    <div className="space-y-4">
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          setIsDragOver(true);
                        }}
                        onDragLeave={() => setIsDragOver(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setIsDragOver(false);
                          const file = e.dataTransfer.files?.[0];
                          if (file) void handleInspectExternalFile(file);
                        }}
                        className={`rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
                          isDragOver
                            ? 'border-blue-600 bg-blue-50/40'
                            : 'border-zinc-300 bg-zinc-50/70'
                        }`}
                      >
                        <FileUp className="w-8 h-8 mx-auto text-zinc-500 mb-3" />
                        <p className="text-sm font-semibold text-zinc-900">
                          ブラシファイルをここにドロップ
                        </p>
                        <p className="text-xs text-zinc-500 mt-1.5">
                          Photoshop (.abr) · Procreate (.brush / .brushset) · 画像先端 (PNG/WebP/JPEG) · ShiroBoard (.shirobrush)
                        </p>
                        <button
                          type="button"
                          onClick={() => importInputRef.current?.click()}
                          className="mt-5 min-h-[44px] px-5 inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors"
                        >
                          <Upload className="w-4 h-4" />
                          <span>ファイルを選択</span>
                        </button>
                      </div>

                      <div className="pt-2 border-t border-zinc-100 space-y-2 text-xs text-zinc-600">
                        <div className="font-semibold text-zinc-800">
                          対応形式とヒント
                        </div>
                        <p className="leading-relaxed">
                          Photoshop（.abr v1/v2/v6〜v10）と Procreate（.brush / .brushset）はブラウザ内だけで先端画像・紙目・間隔や散布パラメータを解析します。複数ブラシが含まれるセットは、次の画面で必要なブラシだけ選んで追加できます。
                        </p>
                        <p className="text-[11px] text-zinc-500 leading-relaxed">
                          ※ Clip Studio Paint（.sut）形式は独自圧縮仕様のため直接読み込み非対応です。先端画像を PNG で書き出して選択するとカスタムブラシとして登録できます。
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-100">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-900 truncate">
                            {importFileName}
                          </div>
                          <div className="text-[11px] text-zinc-500 font-mono tabular-nums mt-0.5">
                            {importCandidates.length} 本検出 ·{' '}
                            {selectedCandidateCount} 本選択中
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setImportCandidates((prev) =>
                                prev.map((c) => ({...c, selected: true}))
                              )
                            }
                            className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap"
                          >
                            全選択
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setImportCandidates((prev) =>
                                prev.map((c) => ({...c, selected: false}))
                              )
                            }
                            className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap"
                          >
                            解除
                          </button>
                          <button
                            type="button"
                            onClick={() => importInputRef.current?.click()}
                            className="min-h-[34px] px-2.5 rounded-lg border border-zinc-200 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                          >
                            別ファイル
                          </button>
                        </div>
                      </div>

                      <div className="divide-y divide-zinc-100">
                        {importCandidates.map((cand) => (
                          <div
                            key={cand.tempId}
                            className="py-2.5 flex items-center gap-3"
                          >
                            <button
                              type="button"
                              aria-pressed={cand.selected}
                              onClick={() =>
                                setImportCandidates((prev) =>
                                  prev.map((c) =>
                                    c.tempId === cand.tempId
                                      ? {...c, selected: !c.selected}
                                      : c
                                  )
                                )
                              }
                              className={`w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                                cand.selected
                                  ? 'bg-zinc-900 border-zinc-900 text-white'
                                  : 'bg-white border-zinc-300 text-transparent hover:border-zinc-500'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>

                            <div className="w-11 h-11 rounded-xl border border-zinc-200 bg-zinc-50 flex items-center justify-center overflow-hidden shrink-0">
                              {cand.tipPreviewUrl ? (
                                <img
                                  src={cand.tipPreviewUrl}
                                  alt={cand.brush.name}
                                  className="w-9 h-9 object-contain"
                                />
                              ) : (
                                <span className="w-5 h-5 rounded-full bg-zinc-800/80" />
                              )}
                            </div>

                            <div className="flex-1 min-w-0">
                              <input
                                type="text"
                                value={cand.brush.name}
                                maxLength={48}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setImportCandidates((prev) =>
                                    prev.map((c) =>
                                      c.tempId === cand.tempId
                                        ? {
                                            ...c,
                                            brush: {...c.brush, name: val},
                                          }
                                        : c
                                    )
                                  );
                                }}
                                className="w-full text-xs font-semibold text-zinc-900 bg-transparent border-b border-transparent focus:border-zinc-400 focus:outline-none py-0.5"
                              />
                              <div className="mt-0.5 text-[11px] text-zinc-500 flex flex-wrap items-center gap-x-1.5">
                                <span>{cand.sourceLabel}</span>
                                {cand.resolutionLabel && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono tabular-nums">
                                      {cand.resolutionLabel}
                                    </span>
                                  </>
                                )}
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  間隔 {Math.round(cand.brush.stamp.spacing * 100)}%
                                </span>
                                {cand.notes.map((n, ni) => (
                                  <React.Fragment key={ni}>
                                    <span aria-hidden="true">·</span>
                                    <span>{n}</span>
                                  </React.Fragment>
                                ))}
                              </div>
                            </div>

                            {cand.tipCanvas && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleInvertCandidateTip(cand.tempId)
                                }
                                className="min-h-[34px] px-2.5 rounded-lg border border-zinc-200 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0"
                              >
                                白黒反転
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {importCandidates.length > 0 && (
                  <div className="px-5 py-3.5 border-t border-zinc-200 bg-zinc-50/70 space-y-3 shrink-0">
                    {/* Destination Folder Picker */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-zinc-700 flex items-center gap-1.5">
                          <Folder className="w-3.5 h-3.5 text-zinc-500" />
                          <span>保存先フォルダ</span>
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {importPackFolders.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setImportDestMode('restore-pack')}
                              className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                                importDestMode === 'restore-pack'
                                  ? 'bg-zinc-900 text-white'
                                  : 'bg-white border border-zinc-200 text-zinc-600 hover:text-zinc-900'
                              }`}
                            >
                              元のフォルダ構成を復元（{importPackFolders.length}）
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={folders.length >= MAX_CUSTOM_BRUSH_FOLDERS}
                            onClick={() => setImportDestMode('new')}
                            className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap disabled:opacity-40 ${
                              importDestMode === 'new'
                                ? 'bg-zinc-900 text-white'
                                : 'bg-white border border-zinc-200 text-zinc-600 hover:text-zinc-900'
                            }`}
                          >
                            新規フォルダを作成
                          </button>
                          {folders.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setImportDestMode('existing');
                                if (!importExistingFolderId && folders[0]) {
                                  setImportExistingFolderId(folders[0].id);
                                }
                              }}
                              className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                                importDestMode === 'existing'
                                  ? 'bg-zinc-900 text-white'
                                  : 'bg-white border border-zinc-200 text-zinc-600 hover:text-zinc-900'
                              }`}
                            >
                              既存フォルダ
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setImportDestMode('none')}
                            className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                              importDestMode === 'none'
                                ? 'bg-zinc-900 text-white'
                                : 'bg-white border border-zinc-200 text-zinc-600 hover:text-zinc-900'
                            }`}
                          >
                            未分類
                          </button>
                        </div>
                      </div>

                      {importDestMode === 'new' && (
                        <input
                          type="text"
                          value={importNewFolderName}
                          maxLength={32}
                          placeholder="新規フォルダ名を入力"
                          onChange={(e) => setImportNewFolderName(e.target.value)}
                          className="w-full min-h-[38px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium text-zinc-900 focus:outline-none focus:border-zinc-900"
                        />
                      )}

                      {importDestMode === 'existing' && folders.length > 0 && (
                        <select
                          value={importExistingFolderId}
                          onChange={(e) =>
                            setImportExistingFolderId(e.target.value)
                          }
                          aria-label="保存先の既存フォルダ"
                          className="w-full min-h-[38px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium text-zinc-900 focus:outline-none focus:border-zinc-900"
                        >
                          {folders.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        disabled={isFinalizingImport}
                        onClick={() => {
                          setImportCandidates([]);
                          setImportPackFolders([]);
                          setImportFileName(null);
                        }}
                        className="min-h-[44px] px-4 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap"
                      >
                        クリア
                      </button>
                      <button
                        type="button"
                        disabled={
                          selectedCandidateCount === 0 || isFinalizingImport
                        }
                        onClick={() => void handleConfirmExternalImport()}
                        className="min-h-[44px] px-5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-40 flex items-center gap-2 whitespace-nowrap"
                      >
                        {isFinalizingImport ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>取り込み中...</span>
                          </>
                        ) : (
                          <span>選択した {selectedCandidateCount} 本を追加</span>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : !selectedBrush ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
                <p className="text-sm font-semibold text-zinc-800">
                  編集するブラシがありません
                </p>
                <p className="text-xs text-zinc-500 max-w-sm leading-relaxed">
                  新規カスタムブラシを作成するか、外部ブラシファイル（.abr / .brush / 画像先端）を読み込んでください。
                </p>
                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => void handleCreateNewBrush()}
                    className="min-h-[44px] px-4 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    <span>新規作成</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaneMode('import')}
                    className="min-h-[44px] px-4 rounded-xl border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-50 flex items-center gap-1.5"
                  >
                    <Upload className="w-4 h-4" />
                    <span>ファイル読込</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Live Interactive Test Stroke Pad */}
                <div className="px-5 pt-4 pb-3 border-b border-zinc-200 bg-zinc-50/50 shrink-0">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
                      <span className="font-semibold text-zinc-800">
                        リアルタイム試し描きパッド
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>ペン筆圧・傾き対応</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {TEST_COLORS.map((col) => (
                        <button
                          key={col}
                          type="button"
                          onClick={() => setTestColor(col)}
                          aria-label={`試し描き色 ${col}`}
                          className={`w-5 h-5 rounded-full border transition-transform ${
                            testColor === col
                              ? 'border-zinc-900 scale-110 ring-1 ring-zinc-900'
                              : 'border-zinc-300'
                          }`}
                          style={{backgroundColor: col}}
                        />
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setHasManualTestStroke(false);
                          drawSampleOnTestPad(selectedBrush);
                        }}
                        className="ml-1 min-h-[30px] px-2.5 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 flex items-center gap-1 whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>見本に戻す</span>
                      </button>
                    </div>
                  </div>
                  <div className="relative h-32 sm:h-36 w-full rounded-xl bg-white border border-zinc-200 overflow-hidden touch-none">
                    <canvas
                      ref={testCanvasRef}
                      onPointerDown={handleTestPadPointerDown}
                      onPointerMove={handleTestPadPointerMove}
                      onPointerUp={handleTestPadPointerUp}
                      onPointerCancel={handleTestPadPointerUp}
                      className="w-full h-full block cursor-crosshair touch-none"
                    />
                  </div>
                </div>

                {/* Parameter Controls */}
                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                  {/* 1. Basic Name, Folder, Category & Engine Base */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                          ブラシ名
                        </label>
                        <input
                          type="text"
                          value={selectedBrush.name}
                          maxLength={48}
                          onChange={(e) =>
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              name: e.target.value,
                            }))
                          }
                          className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-200 text-xs font-semibold text-zinc-900 focus:outline-none focus:border-zinc-900"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                          フォルダ
                        </label>
                        <select
                          value={
                            selectedBrush.folderId &&
                            folderIdSet.has(selectedBrush.folderId)
                              ? selectedBrush.folderId
                              : '__uncategorized__'
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              folderId:
                                val === '__uncategorized__' ? null : val,
                            }));
                          }}
                          className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-900 focus:outline-none focus:border-zinc-900"
                        >
                          <option value="__uncategorized__">未分類</option>
                          {folders.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <span className="block text-[11px] font-medium text-zinc-500 mb-1">
                          カテゴリ
                        </span>
                        <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-zinc-100">
                          {CATEGORIES.map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() =>
                                updateSelectedBrush((prev) => ({
                                  ...prev,
                                  category: cat,
                                }))
                              }
                              className={`min-h-[32px] rounded-lg text-[10px] font-medium transition-colors whitespace-nowrap ${
                                selectedBrush.category === cat
                                  ? 'bg-white text-zinc-900 shadow-xs'
                                  : 'text-zinc-600 hover:text-zinc-900'
                              }`}
                            >
                              {CUSTOM_BRUSH_CATEGORY_LABELS[cat]}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[11px] font-medium text-zinc-500">
                          ベース描画エンジン
                        </span>
                        <span className="text-[11px] text-zinc-500">
                          {activeEngineMeta?.desc}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-7 gap-1 p-1 rounded-xl bg-zinc-100">
                        {CUSTOM_BRUSH_ENGINE_META.map((eng) => {
                          const active = selectedBrush.engineKind === eng.id;
                          return (
                            <button
                              key={eng.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                updateSelectedBrush((prev) => ({
                                  ...prev,
                                  engineKind: eng.id as CustomBrushEngineKind,
                                  category:
                                    eng.id === 'eraser'
                                      ? 'eraser'
                                      : prev.category === 'eraser'
                                        ? eng.defaultCategory
                                        : prev.category,
                                }))
                              }
                              className={`min-h-[36px] px-1.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                                active
                                  ? 'bg-zinc-900 text-white shadow-xs'
                                  : 'text-zinc-600 hover:text-zinc-900 hover:bg-white/75'
                              }`}
                            >
                              {eng.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* 2. Stamp Tip, Spacing, Rotation, Scatter & Grain */}
                  {showStampSection && (
                    <div className="pt-4 border-t border-zinc-100 space-y-4">
                      <div className="text-xs font-semibold text-zinc-900">
                        先端形状・スタンプ挙動
                      </div>

                      {/* Tip image & roundness */}
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="w-14 h-14 rounded-xl border border-zinc-200 bg-zinc-50 flex items-center justify-center overflow-hidden shrink-0">
                          {selectedBrush.stamp.tipKind === 'image' &&
                          tipThumbUrl ? (
                            <img
                              src={tipThumbUrl}
                              alt="先端プレビュー"
                              className="w-12 h-12 object-contain"
                            />
                          ) : (
                            <span
                              className="rounded-full bg-zinc-900"
                              style={{
                                width: 28,
                                height: Math.max(
                                  6,
                                  Math.round(28 * selectedBrush.stamp.roundness)
                                ),
                                filter: `blur(${((1 - selectedBrush.stamp.hardness) * 3.5).toFixed(1)}px)`,
                              }}
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => tipImageInputRef.current?.click()}
                            className="min-h-[38px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-800 hover:bg-zinc-50 flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <ImagePlus className="w-3.5 h-3.5" />
                            <span>先端画像を読込</span>
                          </button>
                          {selectedBrush.stamp.tipKind === 'image' &&
                            tipThumbUrl && (
                              <button
                                type="button"
                                onClick={() => void handleInvertAsset('tip')}
                                className="min-h-[38px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                              >
                                白黒反転
                              </button>
                            )}
                          {selectedBrush.stamp.tipKind === 'image' && (
                            <button
                              type="button"
                              onClick={() =>
                                updateSelectedStamp({tipKind: 'round'})
                              }
                              className="min-h-[38px] px-3 rounded-xl text-xs font-medium text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 whitespace-nowrap"
                            >
                              丸型に戻す
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                        {/* Spacing */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">間隔</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.stamp.spacing * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={3}
                            max={250}
                            step={1}
                            value={Math.round(selectedBrush.stamp.spacing * 100)}
                            onChange={(e) =>
                              updateSelectedStamp({
                                spacing: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Hardness (for procedural round tip) */}
                        {selectedBrush.stamp.tipKind === 'round' && (
                          <div>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-zinc-600">硬さ（ぼかし）</span>
                              <span className="font-mono tabular-nums font-medium">
                                {Math.round(selectedBrush.stamp.hardness * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={1}
                              value={Math.round(
                                selectedBrush.stamp.hardness * 100
                              )}
                              onChange={(e) =>
                                updateSelectedStamp({
                                  hardness: Number(e.target.value) / 100,
                                })
                              }
                              className="w-full accent-zinc-900"
                            />
                          </div>
                        )}

                        {/* Roundness */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">扁平・真円率</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.stamp.roundness * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={10}
                            max={100}
                            step={1}
                            value={Math.round(
                              selectedBrush.stamp.roundness * 100
                            )}
                            onChange={(e) =>
                              updateSelectedStamp({
                                roundness: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Base Angle */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">基本角度</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.stamp.baseAngleDeg)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={360}
                            step={1}
                            value={Math.round(selectedBrush.stamp.baseAngleDeg)}
                            onChange={(e) =>
                              updateSelectedStamp({
                                baseAngleDeg: Number(e.target.value),
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Angle Mode */}
                        <div>
                          <span className="block text-xs text-zinc-600 mb-1">
                            回転の向き
                          </span>
                          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-zinc-100">
                            {ANGLE_MODES.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() =>
                                  updateSelectedStamp({angleMode: m.id})
                                }
                                className={`min-h-[32px] rounded-lg text-[11px] font-medium whitespace-nowrap ${
                                  selectedBrush.stamp.angleMode === m.id
                                    ? 'bg-white text-zinc-900 shadow-xs'
                                    : 'text-zinc-600 hover:text-zinc-900'
                                }`}
                              >
                                {m.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Angle Jitter */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">角度ランダム</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.stamp.angleJitter * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(
                              selectedBrush.stamp.angleJitter * 100
                            )}
                            onChange={(e) =>
                              updateSelectedStamp({
                                angleJitter: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Scatter */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">散布</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.stamp.scatter * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={300}
                            step={2}
                            value={Math.round(selectedBrush.stamp.scatter * 100)}
                            onChange={(e) =>
                              updateSelectedStamp({
                                scatter: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Scatter Count */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">散布数</span>
                            <span className="font-mono tabular-nums font-medium">
                              {selectedBrush.stamp.scatterCount}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={1}
                            max={8}
                            step={1}
                            value={selectedBrush.stamp.scatterCount}
                            onChange={(e) =>
                              updateSelectedStamp({
                                scatterCount: Number(e.target.value),
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Size Jitter */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">サイズランダム</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.stamp.sizeJitter * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(
                              selectedBrush.stamp.sizeJitter * 100
                            )}
                            onChange={(e) =>
                              updateSelectedStamp({
                                sizeJitter: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>

                        {/* Opacity Jitter */}
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">濃さランダム</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(
                                selectedBrush.stamp.opacityJitter * 100
                              )}
                              %
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(
                              selectedBrush.stamp.opacityJitter * 100
                            )}
                            onChange={(e) =>
                              updateSelectedStamp({
                                opacityJitter: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-700">
                        <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
                          <input
                            type="checkbox"
                            checked={selectedBrush.stamp.flipXRandom}
                            onChange={(e) =>
                              updateSelectedStamp({
                                flipXRandom: e.target.checked,
                              })
                            }
                            className="w-4 h-4 accent-zinc-900"
                          />
                          <span>左右ランダム反転</span>
                        </label>
                        <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
                          <input
                            type="checkbox"
                            checked={selectedBrush.stamp.flipYRandom}
                            onChange={(e) =>
                              updateSelectedStamp({
                                flipYRandom: e.target.checked,
                              })
                            }
                            className="w-4 h-4 accent-zinc-900"
                          />
                          <span>上下ランダム反転</span>
                        </label>
                      </div>

                      {/* Grain Texture */}
                      <div className="pt-3 border-t border-zinc-100 space-y-3">
                        <div className="text-xs font-semibold text-zinc-900">
                          紙目・テクスチャ
                        </div>
                        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-zinc-100 max-w-sm">
                          {GRAIN_KINDS.map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() =>
                                updateSelectedStamp({grainKind: g.id})
                              }
                              className={`min-h-[34px] rounded-lg text-[11px] font-medium whitespace-nowrap ${
                                selectedBrush.stamp.grainKind === g.id
                                  ? 'bg-white text-zinc-900 shadow-xs'
                                  : 'text-zinc-600 hover:text-zinc-900'
                              }`}
                            >
                              {g.label}
                            </button>
                          ))}
                        </div>

                        {selectedBrush.stamp.grainKind === 'image' && (
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="w-12 h-12 rounded-xl border border-zinc-200 bg-zinc-50 flex items-center justify-center overflow-hidden shrink-0">
                              {grainThumbUrl ? (
                                <img
                                  src={grainThumbUrl}
                                  alt="紙目プレビュー"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span className="text-[10px] text-zinc-400">
                                  未設定
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => grainImageInputRef.current?.click()}
                              className="min-h-[38px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-800 hover:bg-zinc-50 flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <ImagePlus className="w-3.5 h-3.5" />
                              <span>テクスチャ画像を読込</span>
                            </button>
                            {grainThumbUrl && (
                              <button
                                type="button"
                                onClick={() => void handleInvertAsset('grain')}
                                className="min-h-[38px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                              >
                                白黒反転
                              </button>
                            )}
                          </div>
                        )}

                        {selectedBrush.stamp.grainKind !== 'none' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                            <div>
                              <div className="flex justify-between text-xs mb-1">
                                <span className="text-zinc-600">紙目の強さ</span>
                                <span className="font-mono tabular-nums font-medium">
                                  {Math.round(
                                    selectedBrush.stamp.grainStrength * 100
                                  )}
                                  %
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(
                                  selectedBrush.stamp.grainStrength * 100
                                )}
                                onChange={(e) =>
                                  updateSelectedStamp({
                                    grainStrength: Number(e.target.value) / 100,
                                  })
                                }
                                className="w-full accent-zinc-900"
                              />
                            </div>
                            {selectedBrush.stamp.grainKind === 'image' && (
                              <div>
                                <div className="flex justify-between text-xs mb-1">
                                  <span className="text-zinc-600">スケール</span>
                                  <span className="font-mono tabular-nums font-medium">
                                    {Math.round(
                                      selectedBrush.stamp.grainScale * 100
                                    )}
                                    %
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={25}
                                  max={400}
                                  step={5}
                                  value={Math.round(
                                    selectedBrush.stamp.grainScale * 100
                                  )}
                                  onChange={(e) =>
                                    updateSelectedStamp({
                                      grainScale: Number(e.target.value) / 100,
                                    })
                                  }
                                  className="w-full accent-zinc-900"
                                />
                              </div>
                            )}
                            <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer min-h-[34px]">
                              <input
                                type="checkbox"
                                checked={selectedBrush.stamp.grainWorldLocked}
                                onChange={(e) =>
                                  updateSelectedStamp({
                                    grainWorldLocked: e.target.checked,
                                  })
                                }
                                className="w-4 h-4 accent-zinc-900"
                              />
                              <span>紙目をキャンバス座標に固定</span>
                            </label>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 3. Engine-Specific Controls for Pencil / Oil Base */}
                  {selectedBrush.engineKind === 'pencil' && (
                    <div className="pt-4 border-t border-zinc-100 space-y-3">
                      <div className="text-xs font-semibold text-zinc-900">
                        鉛筆ベース設定
                      </div>
                      <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-zinc-100 max-w-xs">
                        {PENCIL_HARDNESS_ORDER.map((h) => (
                          <button
                            key={h}
                            type="button"
                            onClick={() =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                pencilHardness: h as PencilHardness,
                              }))
                            }
                            className={`min-h-[34px] rounded-lg font-mono text-xs font-semibold ${
                              selectedBrush.pencilHardness === h
                                ? 'bg-zinc-900 text-white'
                                : 'text-zinc-600 hover:text-zinc-900'
                            }`}
                          >
                            {h}
                          </button>
                        ))}
                      </div>
                      <p className="text-[11px] text-zinc-500">
                        {
                          PENCIL_HARDNESS_SPECS[selectedBrush.pencilHardness]
                            .desc
                        }
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">紙目の強さ</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.pencilGrain * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round(selectedBrush.pencilGrain * 100)}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                pencilGrain: Number(e.target.value) / 100,
                              }))
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                        <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer min-h-[36px]">
                          <input
                            type="checkbox"
                            checked={selectedBrush.pencilTiltEnabled}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                pencilTiltEnabled: e.target.checked,
                              }))
                            }
                            className="w-4 h-4 accent-zinc-900"
                          />
                          <span>ペン傾きで寝かせ描き</span>
                        </label>
                      </div>
                    </div>
                  )}

                  {selectedBrush.engineKind === 'oil' && (
                    <div className="pt-4 border-t border-zinc-100 space-y-3">
                      <div className="text-xs font-semibold text-zinc-900">
                        油彩ベース設定
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">混色の強さ</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.oilMix * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round(selectedBrush.oilMix * 100)}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                oilMix: Number(e.target.value) / 100,
                              }))
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">絵具の伸び</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.oilLoad * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={10}
                            max={100}
                            value={Math.round(selectedBrush.oilLoad * 100)}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                oilLoad: Number(e.target.value) / 100,
                              }))
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {selectedBrush.engineKind === 'spray' && (
                    <div className="pt-4 border-t border-zinc-100 space-y-3">
                      <div className="text-xs font-semibold text-zinc-900">
                        エアブラシベース設定
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                        <div>
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="text-zinc-600">硬さ</span>
                            <div className="flex items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-block w-5 h-5 rounded-full border border-zinc-200 bg-zinc-50 shrink-0"
                                style={{
                                  backgroundImage: `radial-gradient(circle, ${testColor} ${Math.round(
                                    (selectedBrush.airbrushHardness ?? 0.15) *
                                      84
                                  )}%, transparent 100%)`,
                                }}
                              />
                              <span className="font-mono tabular-nums font-medium">
                                {Math.round(
                                  (selectedBrush.airbrushHardness ?? 0.15) * 100
                                )}
                                %
                              </span>
                            </div>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round(
                              (selectedBrush.airbrushHardness ?? 0.15) * 100
                            )}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                airbrushHardness: Number(e.target.value) / 100,
                              }))
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">
                              粒子感（ノイズ）
                            </span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(
                                (selectedBrush.airbrushGrain ?? 0) * 100
                              ) === 0
                                ? 'OFF'
                                : `${Math.round(
                                    (selectedBrush.airbrushGrain ?? 0) * 100
                                  )}%`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round(
                              (selectedBrush.airbrushGrain ?? 0) * 100
                            )}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                airbrushGrain: Number(e.target.value) / 100,
                              }))
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 4. Common Size, Opacity, Smoothing, Pressure & Taper */}
                  <div className="pt-4 border-t border-zinc-100 space-y-3">
                    <div className="text-xs font-semibold text-zinc-900">
                      サイズ・筆圧・入り抜き
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-3">
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-zinc-600">サイズ</span>
                          <span className="font-mono tabular-nums font-medium">
                            {selectedBrush.size}px
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={160}
                          value={selectedBrush.size}
                          onChange={(e) =>
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              size: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-zinc-900"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-zinc-600">不透明度</span>
                          <span className="font-mono tabular-nums font-medium">
                            {Math.round(selectedBrush.opacity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={100}
                          value={Math.round(selectedBrush.opacity * 100)}
                          onChange={(e) =>
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              opacity: Number(e.target.value) / 100,
                            }))
                          }
                          className="w-full accent-zinc-900"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-zinc-600">手ブレ補正</span>
                          <span className="font-mono tabular-nums font-medium">
                            {selectedBrush.smoothing}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={selectedBrush.smoothing}
                          onChange={(e) =>
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              smoothing: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-zinc-900"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-700 pt-1">
                      <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
                        <input
                          type="checkbox"
                          checked={selectedBrush.pressureEnabled}
                          onChange={(e) =>
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              pressureEnabled: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 accent-zinc-900"
                        />
                        <span>筆圧感知を有効</span>
                      </label>
                      {selectedBrush.pressureEnabled && (
                        <>
                          <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
                            <input
                              type="checkbox"
                              checked={selectedBrush.pressureSizeEnabled}
                              onChange={(e) =>
                                updateSelectedBrush((prev) => ({
                                  ...prev,
                                  pressureSizeEnabled: e.target.checked,
                                }))
                              }
                              className="w-4 h-4 accent-zinc-900"
                            />
                            <span>サイズ連動</span>
                          </label>
                          <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
                            <input
                              type="checkbox"
                              checked={selectedBrush.pressureOpacityEnabled}
                              onChange={(e) =>
                                updateSelectedBrush((prev) => ({
                                  ...prev,
                                  pressureOpacityEnabled: e.target.checked,
                                }))
                              }
                              className="w-4 h-4 accent-zinc-900"
                            />
                            <span>濃さ連動</span>
                          </label>
                        </>
                      )}
                      <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
                        <input
                          type="checkbox"
                          checked={selectedBrush.taperEnabled}
                          onChange={(e) =>
                            updateSelectedBrush((prev) => ({
                              ...prev,
                              taperEnabled: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 accent-zinc-900"
                        />
                        <span>入り抜き</span>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-3">
                      {selectedBrush.pressureEnabled &&
                        selectedBrush.pressureSizeEnabled && (
                          <div>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-zinc-600">最小太さ</span>
                              <span className="font-mono tabular-nums font-medium">
                                {Math.round(selectedBrush.pressureMinSize * 100)}
                                %
                              </span>
                            </div>
                            <input
                              type="range"
                              min={5}
                              max={100}
                              value={Math.round(
                                selectedBrush.pressureMinSize * 100
                              )}
                              onChange={(e) =>
                                updateSelectedBrush((prev) => ({
                                  ...prev,
                                  pressureMinSize: Number(e.target.value) / 100,
                                }))
                              }
                              className="w-full accent-zinc-900"
                            />
                          </div>
                        )}
                      {selectedBrush.pressureEnabled &&
                        selectedBrush.pressureOpacityEnabled && (
                          <div>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-zinc-600">最小濃さ</span>
                              <span className="font-mono tabular-nums font-medium">
                                {Math.round(
                                  selectedBrush.pressureMinOpacity * 100
                                )}
                                %
                              </span>
                            </div>
                            <input
                              type="range"
                              min={2}
                              max={100}
                              value={Math.round(
                                selectedBrush.pressureMinOpacity * 100
                              )}
                              onChange={(e) =>
                                updateSelectedBrush((prev) => ({
                                  ...prev,
                                  pressureMinOpacity:
                                    Number(e.target.value) / 100,
                                }))
                              }
                              className="w-full accent-zinc-900"
                            />
                          </div>
                        )}
                      {selectedBrush.taperEnabled && (
                        <div>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-zinc-600">入り抜き強さ</span>
                            <span className="font-mono tabular-nums font-medium">
                              {Math.round(selectedBrush.taperStrength * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round(selectedBrush.taperStrength * 100)}
                            onChange={(e) =>
                              updateSelectedBrush((prev) => ({
                                ...prev,
                                taperStrength: Number(e.target.value) / 100,
                              }))
                            }
                            className="w-full accent-zinc-900"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Sticky Editor Footer */}
                <div className="px-5 py-3.5 border-t border-zinc-200 bg-white flex items-center justify-between gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleExportBrushes([selectedBrush])}
                    className="min-h-[44px] px-3.5 rounded-xl border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-100 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>個別書出 (.shirobrush)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectBrush(selectedBrush.id);
                      onClose();
                    }}
                    className="min-h-[44px] px-5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 whitespace-nowrap"
                  >
                    このブラシを使う
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
};
