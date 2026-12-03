import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BoardGridSettings,
  BoardRecord,
  BrushSettings,
  CameraState,
  CreativeToolType,
  CropRectScreen,
  DEFAULT_TOOL_OPACITIES,
  DEFAULT_TOOL_SIZES,
  DockPopover,
  DockPosition,
  ExportScope,
  FIXED_LAYER_IDS,
  LayerConfig,
  LayerId,
  SelectionLayerScope,
  ToolType,
  createDefaultCamera,
  createNewBoard,
  resolveBoardGridSettings,
  resolveSelectionTargetLayerIds,
} from './types/board';
import {
  deleteBoard,
  duplicateBoard,
  importBoardsAndTiles,
  listBoards,
  loadAllTiles,
  loadBoardTiles,
  saveBoard,
} from './storage/boardDb';
import {
  BackupAppSettings,
  BackupImportMode,
  BackupPreview,
  buildBackupFilename,
  formatByteSize,
  packBackupArchive,
  prepareImportRecords,
} from './storage/backupArchive';
import {InfiniteCanvasEngine} from './engine/InfiniteCanvasEngine';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  Point2D,
  clamp,
  degToRad,
  getScreenRectWorldCorners,
  normalizeAngleRad,
  screenToWorld,
} from './engine/cameraMath';
import {
  SelectionRegion,
  SelectionTransform,
  TransformHandleId,
  buildEllipseWorldPolygon,
  buildRectWorldPolygon,
  createIdentityTransform,
  createSelectionRegion,
  getConstrainedScreenRect,
  pointInPolygon,
  worldDeltaToLocalAxes,
} from './engine/selectionMath';
import {BoardLibraryDrawer} from './components/BoardLibraryDrawer';
import {CropSelectionOverlay} from './components/CropSelectionOverlay';
import {DataTransferModal} from './components/DataTransferModal';
import {ExportModal} from './components/ExportModal';
import {OfflineIndicator} from './components/PWAInstallButton';
import {
  ActiveTransformSession,
  SelectionOverlay,
} from './components/SelectionOverlay';
import {ShortcutSettingsModal} from './components/ShortcutSettingsModal';
import {UnifiedEdgeDock} from './components/UnifiedEdgeDock';
import {
  KeyBinding,
  ShortcutActionId,
  ShortcutMap,
  createDefaultShortcuts,
  detectIsMac,
  findConflictingAction,
  formatKeyBinding,
  loadShortcuts,
  matchesKeyBinding,
  saveShortcuts,
} from './shortcuts/shortcutRegistry';

const DOCK_POS_STORAGE_KEY = 'shiroboard-dock-pos-v1';
const STYLUS_ONLY_STORAGE_KEY = 'shiroboard-stylus-only-v1';

function isSizedBrushTool(tool: ToolType): boolean {
  return (
    tool === 'pen' ||
    tool === 'watercolor' ||
    tool === 'oil' ||
    tool === 'spray' ||
    tool === 'eraser'
  );
}

function getBrushCursorDiameterScale(tool: ToolType): number {
  if (tool === 'spray') return 1.45;
  if (tool === 'watercolor') return 1.18;
  return 1.0;
}

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(any-pointer: coarse)').matches ||
      window.matchMedia('(pointer: coarse)').matches);
  const hasTouchPoints =
    typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
  return coarsePointer || hasTouchPoints;
}

function hasSavedStylusPreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(STYLUS_ONLY_STORAGE_KEY);
    return saved === 'true' || saved === 'false';
  } catch {
    return false;
  }
}

function loadInitialStylusOnlyMode(touchCapable: boolean): boolean {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(STYLUS_ONLY_STORAGE_KEY);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch {
      // ignore storage errors
    }
  }
  return touchCapable;
}

function loadInitialDockPosition(): DockPosition {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(DOCK_POS_STORAGE_KEY);
      if (
        saved === 'top' ||
        saved === 'bottom' ||
        saved === 'left' ||
        saved === 'right'
      ) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return window.innerWidth >= 768 ? 'left' : 'top';
  }
  return 'left';
}

interface TrackedPointer {
  id: number;
  x: number;
  y: number;
  pressure: number;
  pointerType: string;
}

interface FillOverlayState {
  mode: 'rect' | 'lasso';
  points: Point2D[]; // Screen coordinates while dragging
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InfiniteCanvasEngine | null>(null);

  // Viewport size
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  // Multi-board state
  const [boards, setBoards] = useState<BoardRecord[]>([]);
  const [activeBoard, setActiveBoard] = useState<BoardRecord | null>(null);
  const [activeLayerId, setActiveLayerId] = useState<LayerId>('layer-1');
  const [camera, setCamera] = useState<CameraState>(createDefaultCamera);

  // Tool & Brush state (remember per-tool size/opacity naturally)
  const [activeTool, setActiveTool] = useState<ToolType>('pen');
  const [lastCreativeTool, setLastCreativeTool] =
    useState<CreativeToolType>('pen');
  const lastColorToolRef = useRef<CreativeToolType>('pen');
  const toolMemoryRef = useRef<
    Record<ToolType, {size: number; opacity: number}>
  >({
    pen: {size: DEFAULT_TOOL_SIZES.pen, opacity: DEFAULT_TOOL_OPACITIES.pen},
    watercolor: {
      size: DEFAULT_TOOL_SIZES.watercolor,
      opacity: DEFAULT_TOOL_OPACITIES.watercolor,
    },
    oil: {size: DEFAULT_TOOL_SIZES.oil, opacity: DEFAULT_TOOL_OPACITIES.oil},
    spray: {
      size: DEFAULT_TOOL_SIZES.spray,
      opacity: DEFAULT_TOOL_OPACITIES.spray,
    },
    fill: {size: DEFAULT_TOOL_SIZES.fill, opacity: DEFAULT_TOOL_OPACITIES.fill},
    select: {
      size: DEFAULT_TOOL_SIZES.select,
      opacity: DEFAULT_TOOL_OPACITIES.select,
    },
    eyedropper: {
      size: DEFAULT_TOOL_SIZES.eyedropper,
      opacity: DEFAULT_TOOL_OPACITIES.eyedropper,
    },
    eraser: {
      size: DEFAULT_TOOL_SIZES.eraser,
      opacity: DEFAULT_TOOL_OPACITIES.eraser,
    },
    hand: {size: DEFAULT_TOOL_SIZES.hand, opacity: DEFAULT_TOOL_OPACITIES.hand},
  });

  const [brushSettings, setBrushSettings] = useState<BrushSettings>({
    color: '#111827',
    size: DEFAULT_TOOL_SIZES.pen,
    opacity: DEFAULT_TOOL_OPACITIES.pen,
    penVariant: 'pencil',
    oilMix: 0.58,
    oilLoad: 0.72,
    fillMode: 'bucket',
    fillTolerance: 28,
    selectionShape: 'lasso',
    eyedropperSource: 'all',
    pressureEnabled: true,
  });

  // History flags
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Unified single-edge dock & modal states
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(detectTouchDevice);
  const [stylusOnlyMode, setStylusOnlyMode] = useState<boolean>(() =>
    loadInitialStylusOnlyMode(detectTouchDevice())
  );
  const [dockPosition, setDockPosition] = useState<DockPosition>(
    loadInitialDockPosition
  );
  const [isDockCollapsed, setIsDockCollapsed] = useState(false);
  const [activePopover, setActivePopover] = useState<DockPopover>(null);
  const [isActivelyDrawing, setIsActivelyDrawing] = useState(false);
  const [showBoardDrawer, setShowBoardDrawer] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showShortcutModal, setShowShortcutModal] = useState(false);
  const [showDataTransferModal, setShowDataTransferModal] = useState(false);
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null);
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const [exportingBoardId, setExportingBoardId] = useState<string | null>(null);
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() =>
    loadShortcuts()
  );
  const isMac = useMemo(() => detectIsMac(), []);
  const [exportScope, setExportScope] = useState<ExportScope>('viewport');
  const [isSelectingCrop, setIsSelectingCrop] = useState(false);
  const [cropRect, setCropRect] = useState<CropRectScreen | null>(null);
  const [fillOverlay, setFillOverlay] = useState<FillOverlayState | null>(null);
  const [toastState, setToastState] = useState<{
    message: string;
    swatch?: string;
  } | null>(null);
  const [brushSizeHud, setBrushSizeHud] = useState<{
    size: number;
    color: string;
    isEraser: boolean;
  } | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [isCanvasHoverPointer, setIsCanvasHoverPointer] = useState(false);

  // Selection & Non-Destructive Floating Transform state
  const [activeSelection, setActiveSelection] =
    useState<SelectionRegion | null>(null);
  const [selectionDraftScreenPoints, setSelectionDraftScreenPoints] = useState<
    Point2D[] | null
  >(null);
  const [transformSession, setTransformSession] =
    useState<ActiveTransformSession | null>(null);
  const [activeTransformHandle, setActiveTransformHandle] =
    useState<TransformHandleId | null>(null);
  const [selectionLayerScope, setSelectionLayerScope] =
    useState<SelectionLayerScope>('active');
  const [selectionCustomLayerIds, setSelectionCustomLayerIds] = useState<
    LayerId[]
  >(() => [...FIXED_LAYER_IDS]);

  const resolvedSelectionTargetLayerIds = useMemo(() => {
    if (!activeBoard) return [];
    return resolveSelectionTargetLayerIds(
      activeBoard.layers,
      activeLayerId,
      selectionLayerScope,
      selectionCustomLayerIds
    );
  }, [
    activeBoard,
    activeLayerId,
    selectionLayerScope,
    selectionCustomLayerIds,
  ]);

  const isOverlayBlocking =
    isSelectingCrop ||
    showExportModal ||
    showBoardDrawer ||
    showShortcutModal ||
    showDataTransferModal;

  // Live refs for 60fps pointer/RAF loops without stale closures
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const activeBoardRef = useRef(activeBoard);
  activeBoardRef.current = activeBoard;
  const activeLayerIdRef = useRef(activeLayerId);
  activeLayerIdRef.current = activeLayerId;
  const activeToolRef = useRef(activeTool);
  activeToolRef.current = activeTool;
  const brushSettingsRef = useRef(brushSettings);
  brushSettingsRef.current = brushSettings;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const spacePressedRef = useRef(spacePressed);
  spacePressedRef.current = spacePressed;
  const isOverlayBlockingRef = useRef(isOverlayBlocking);
  isOverlayBlockingRef.current = isOverlayBlocking;
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;
  const dockPositionRef = useRef(dockPosition);
  dockPositionRef.current = dockPosition;
  const showShortcutModalRef = useRef(showShortcutModal);
  showShortcutModalRef.current = showShortcutModal;
  const showDataTransferModalRef = useRef(showDataTransferModal);
  showDataTransferModalRef.current = showDataTransferModal;
  const activeSelectionRef = useRef(activeSelection);
  activeSelectionRef.current = activeSelection;
  const transformSessionRef = useRef(transformSession);
  transformSessionRef.current = transformSession;
  const selectionLayerScopeRef = useRef(selectionLayerScope);
  selectionLayerScopeRef.current = selectionLayerScope;
  const selectionCustomLayerIdsRef = useRef(selectionCustomLayerIds);
  selectionCustomLayerIdsRef.current = selectionCustomLayerIds;
  const isTouchDeviceRef = useRef(isTouchDevice);
  isTouchDeviceRef.current = isTouchDevice;
  const stylusOnlyModeRef = useRef(stylusOnlyMode);
  stylusOnlyModeRef.current = stylusOnlyMode;
  const lastStylusHintAtRef = useRef<number>(0);
  const brushCursorRef = useRef<HTMLDivElement | null>(null);
  const isCanvasHoverPointerRef = useRef(false);
  const lastCursorRef = useRef<{
    x: number;
    y: number;
    insideCanvas: boolean;
    pointerType: string;
  }>({x: 0, y: 0, insideCanvas: false, pointerType: ''});

  const setCanvasHoverPointer = useCallback((active: boolean) => {
    if (isCanvasHoverPointerRef.current !== active) {
      isCanvasHoverPointerRef.current = active;
      setIsCanvasHoverPointer(active);
    }
  }, []);

  const syncBrushCursorElement = useCallback(() => {
    const el = brushCursorRef.current;
    if (!el) return;

    const cursor = lastCursorRef.current;
    const tool = activeToolRef.current;
    const shouldShow =
      cursor.insideCanvas &&
      cursor.pointerType !== '' &&
      cursor.pointerType !== 'touch' &&
      isSizedBrushTool(tool) &&
      !spacePressedRef.current &&
      !isOverlayBlockingRef.current &&
      !transformSessionRef.current;

    if (!shouldShow) {
      el.style.opacity = '0';
      return;
    }

    const maxDiameter = Math.max(
      120,
      Math.max(viewportRef.current.vw, viewportRef.current.vh) * 1.25
    );
    const rawDiameter =
      brushSettingsRef.current.size *
      cameraRef.current.zoom *
      getBrushCursorDiameterScale(tool);
    const diameter = clamp(rawDiameter, 6, maxDiameter);
    const half = diameter * 0.5;

    el.style.width = `${diameter}px`;
    el.style.height = `${diameter}px`;
    el.style.transform = `translate3d(${cursor.x - half}px, ${cursor.y - half}px, 0)`;
    el.style.opacity = '1';
  }, []);

  // Synchronize pointer ring immediately even when pointer is stationary
  // (e.g. keyboard brush size shortcuts, zoom, tool switch, Space hold, modals)
  useLayoutEffect(() => {
    syncBrushCursorElement();
  }, [
    syncBrushCursorElement,
    brushSettings.size,
    camera.zoom,
    activeTool,
    spacePressed,
    isOverlayBlocking,
    transformSession,
    viewport.vw,
    viewport.vh,
  ]);

  // Render scheduling via RAF
  const needsRenderRef = useRef(true);
  const requestRender = useCallback(() => {
    needsRenderRef.current = true;
  }, []);

  // Toast helper
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((message: string, swatch?: string) => {
    setToastState({message, swatch});
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastState(null);
    }, 2400);
  }, []);

  // Brief non-blocking brush size HUD indicator for keyboard shortcuts
  const brushSizeHudTimerRef = useRef<number | null>(null);
  const showBrushSizeHud = useCallback(
    (size: number, color: string, isEraser: boolean) => {
      setBrushSizeHud({size, color, isEraser});
      if (brushSizeHudTimerRef.current !== null) {
        window.clearTimeout(brushSizeHudTimerRef.current);
      }
      brushSizeHudTimerRef.current = window.setTimeout(() => {
        setBrushSizeHud(null);
      }, 950);
    },
    []
  );

  // React to dynamic touch/coarse-pointer environment changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(any-pointer: coarse)');
    const onChange = () => {
      if (mq.matches || navigator.maxTouchPoints > 0) {
        setIsTouchDevice(true);
        if (!hasSavedStylusPreference()) {
          setStylusOnlyMode(true);
        }
      }
    };
    mq.addEventListener?.('change', onChange);
    return () => {
      mq.removeEventListener?.('change', onChange);
    };
  }, []);

  const handleToggleStylusOnly = useCallback(() => {
    setStylusOnlyMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STYLUS_ONLY_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      showToast(
        next
          ? 'ペン専用 ON（1本指を無視・2本指操作は有効）'
          : 'ペン専用 OFF（指・ペン両方で描画可能）'
      );
      return next;
    });
  }, [showToast]);

  // Persist board metadata & thumbnail (debounced)
  const boardSaveTimerRef = useRef<number | null>(null);
  const persistBoardMetadata = useCallback(
    (board: BoardRecord, updateThumb = false) => {
      const engine = engineRef.current;
      let nextBoard = {...board, updatedAt: Date.now()};
      if (updateThumb && engine) {
        nextBoard = {
          ...nextBoard,
          thumbnailDataUrl: engine.generateThumbnail(
            viewportRef.current.vw,
            viewportRef.current.vh,
            nextBoard.camera,
            nextBoard.layers,
            nextBoard.backgroundColor,
            resolveBoardGridSettings(nextBoard.grid)
          ),
        };
      }
      setBoards((prev) => {
        const exists = prev.some((b) => b.id === nextBoard.id);
        const list = exists
          ? prev.map((b) => (b.id === nextBoard.id ? nextBoard : b))
          : [nextBoard, ...prev];
        return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
      });
      void saveBoard(nextBoard);
    },
    []
  );

  const scheduleBoardSave = useCallback(
    (board: BoardRecord, updateThumb = false) => {
      if (boardSaveTimerRef.current !== null) {
        window.clearTimeout(boardSaveTimerRef.current);
      }
      boardSaveTimerRef.current = window.setTimeout(() => {
        boardSaveTimerRef.current = null;
        const latest = activeBoardRef.current;
        if (latest && latest.id === board.id) {
          persistBoardMetadata(
            {...latest, camera: cameraRef.current},
            updateThumb
          );
        }
      }, 650);
    },
    [persistBoardMetadata]
  );

  // Initialize Engine once
  if (!engineRef.current) {
    engineRef.current = new InfiniteCanvasEngine({
      onHistoryChange: () => {
        const eng = engineRef.current;
        if (!eng) return;
        setCanUndo(eng.canUndo());
        setCanRedo(eng.canRedo());
      },
      onDirtyChange: () => {
        const current = activeBoardRef.current;
        if (current) {
          persistBoardMetadata(
            {...current, camera: cameraRef.current},
            true
          );
        }
      },
    });
  }

  // Initial load from IndexedDB
  useEffect(() => {
    let mounted = true;
    void (async () => {
      let savedBoards = await listBoards();
      if (savedBoards.length === 0) {
        const first = createNewBoard('ボード 1');
        await saveBoard(first);
        savedBoards = [first];
      }
      if (!mounted) return;
      const target = savedBoards[0];
      setBoards(savedBoards);
      setActiveBoard(target);
      setCamera(target.camera);
      setActiveLayerId('layer-1');
      await engineRef.current?.loadBoard(target.id);
      if (mounted) {
        requestRender();
      }
    })();

    return () => {
      mounted = false;
    };
  }, [requestRender]);

  // Viewport resize listener (keeps canvas backing store 1:1 with CSS box across mobile/tablet/desktop)
  useEffect(() => {
    const syncViewportSize = () => {
      const canvasEl = canvasRef.current;
      const nextVw = Math.max(
        1,
        Math.round(canvasEl?.clientWidth || window.innerWidth)
      );
      const nextVh = Math.max(
        1,
        Math.round(canvasEl?.clientHeight || window.innerHeight)
      );
      setViewport((prev) =>
        prev.vw === nextVw && prev.vh === nextVh
          ? prev
          : {vw: nextVw, vh: nextVh}
      );
      requestRender();
    };

    syncViewportSize();
    window.addEventListener('resize', syncViewportSize);
    window.visualViewport?.addEventListener('resize', syncViewportSize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && canvasRef.current) {
      observer = new ResizeObserver(syncViewportSize);
      observer.observe(canvasRef.current);
    }

    return () => {
      window.removeEventListener('resize', syncViewportSize);
      window.visualViewport?.removeEventListener('resize', syncViewportSize);
      observer?.disconnect();
    };
  }, [requestRender]);

  // Flush dirty tiles when tab hides or page closes
  useEffect(() => {
    const flushAll = () => {
      void engineRef.current?.flushDirtyTiles();
      const b = activeBoardRef.current;
      if (b) {
        persistBoardMetadata({...b, camera: cameraRef.current}, true);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushAll();
    };
    window.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushAll);
    return () => {
      window.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushAll);
    };
  }, [persistBoardMetadata]);

  // Main 60fps RAF render loop (only paints when dirty)
  useEffect(() => {
    let rafId = 0;
    const loop = () => {
      if (needsRenderRef.current) {
        const canvas = canvasRef.current;
        const engine = engineRef.current;
        const board = activeBoardRef.current;
        if (canvas && engine && board) {
          engine.renderToViewport(
            canvas,
            viewportRef.current.vw,
            viewportRef.current.vh,
            cameraRef.current,
            board.layers,
            board.backgroundColor,
            resolveBoardGridSettings(board.grid)
          );
          needsRenderRef.current = false;
        }
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // Trigger render whenever camera, layers, board background color, or grid changes
  useEffect(() => {
    requestRender();
  }, [
    camera,
    activeBoard?.layers,
    activeBoard?.backgroundColor,
    activeBoard?.grid,
    viewport,
    requestRender,
  ]);

  // Selection & Non-Destructive Transform Helpers
  const applySelectionState = useCallback((region: SelectionRegion | null) => {
    activeSelectionRef.current = region;
    setActiveSelection(region);
    engineRef.current?.setSelectionMask(region);
  }, []);

  const commitActiveTransform = useCallback(
    (silent = false): SelectionRegion | null => {
      const currentSession = transformSessionRef.current;
      if (!currentSession) return activeSelectionRef.current;
      const targetCount = currentSession.targetLayerIds.length;
      const committed = engineRef.current?.commitSelectionTransform() ?? null;
      transformSessionRef.current = null;
      setTransformSession(null);
      setActiveTransformHandle(null);
      applySelectionState(committed);
      requestRender();
      if (!silent && targetCount > 1) {
        showToast(`${targetCount}枚のレイヤーに変形を反映しました`);
      }
      return committed;
    },
    [applySelectionState, requestRender, showToast]
  );

  const cancelActiveTransform = useCallback(() => {
    if (!transformSessionRef.current) return;
    const restored = engineRef.current?.cancelSelectionTransform() ?? null;
    transformSessionRef.current = null;
    setTransformSession(null);
    setActiveTransformHandle(null);
    applySelectionState(restored);
    requestRender();
  }, [applySelectionState, requestRender]);

  const clearActiveSelection = useCallback(() => {
    if (transformSessionRef.current) {
      commitActiveTransform(true);
    }
    setSelectionDraftScreenPoints(null);
    applySelectionState(null);
  }, [applySelectionState, commitActiveTransform]);

  const handleSelectLayer = useCallback(
    (id: LayerId) => {
      if (id !== activeLayerIdRef.current && transformSessionRef.current) {
        commitActiveTransform(true);
      }
      setActiveLayerId(id);
    },
    [commitActiveTransform]
  );

  const handleChangeSelectionLayerScope = useCallback(
    (scope: SelectionLayerScope) => {
      if (transformSessionRef.current) {
        commitActiveTransform(true);
      }
      setSelectionLayerScope(scope);
      if (scope === 'custom') {
        const board = activeBoardRef.current;
        if (board) {
          const editable = resolveSelectionTargetLayerIds(
            board.layers,
            activeLayerIdRef.current,
            'custom',
            selectionCustomLayerIdsRef.current
          );
          if (editable.length === 0) {
            const visibleUnlocked = resolveSelectionTargetLayerIds(
              board.layers,
              activeLayerIdRef.current,
              'visible',
              selectionCustomLayerIdsRef.current
            );
            if (visibleUnlocked.length > 0) {
              setSelectionCustomLayerIds(visibleUnlocked);
            }
          }
        }
      }
    },
    [commitActiveTransform]
  );

  const handleToggleSelectionCustomLayer = useCallback(
    (id: LayerId) => {
      if (transformSessionRef.current) {
        commitActiveTransform(true);
      }
      setSelectionCustomLayerIds((prev) =>
        prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
      );
    },
    [commitActiveTransform]
  );

  // Board Switching & Management
  const handleSelectBoard = useCallback(
    async (boardId: string) => {
      if (activeBoardRef.current?.id === boardId) return;
      clearActiveSelection();
      setSelectionLayerScope('active');
      const engine = engineRef.current;
      if (engine && activeBoardRef.current) {
        await engine.flushDirtyTiles();
        persistBoardMetadata(
          {...activeBoardRef.current, camera: cameraRef.current},
          true
        );
      }

      const target = boards.find((b) => b.id === boardId);
      if (!target) return;
      setActiveBoard(target);
      setCamera(target.camera);
      setActiveLayerId('layer-1');
      await engine?.loadBoard(target.id);
      requestRender();
    },
    [boards, clearActiveSelection, persistBoardMetadata, requestRender]
  );

  const handleCreateBoard = useCallback(async () => {
    clearActiveSelection();
    setSelectionLayerScope('active');
    const engine = engineRef.current;
    if (engine && activeBoardRef.current) {
      await engine.flushDirtyTiles();
      persistBoardMetadata(
        {...activeBoardRef.current, camera: cameraRef.current},
        true
      );
    }

    const nextNum = boards.length + 1;
    const fresh = createNewBoard(`ボード ${nextNum}`);
    await saveBoard(fresh);
    setBoards((prev) => [fresh, ...prev]);
    setActiveBoard(fresh);
    setCamera(fresh.camera);
    setActiveLayerId('layer-1');
    await engine?.loadBoard(fresh.id);
    requestRender();
    showToast(`${fresh.title} を作成しました`);
  }, [
    boards.length,
    clearActiveSelection,
    persistBoardMetadata,
    requestRender,
    showToast,
  ]);

  const handleRenameBoard = useCallback(
    (boardId: string, title: string) => {
      const target = boards.find((b) => b.id === boardId);
      if (!target) return;
      const updated = {...target, title, updatedAt: Date.now()};
      if (activeBoardRef.current?.id === boardId) {
        setActiveBoard(updated);
      }
      persistBoardMetadata(updated, false);
    },
    [boards, persistBoardMetadata]
  );

  const handleDuplicateBoard = useCallback(
    async (boardId: string) => {
      const source = boards.find((b) => b.id === boardId);
      if (!source) return;
      if (activeBoardRef.current?.id === boardId) {
        await engineRef.current?.flushDirtyTiles();
      }
      const cloned = await duplicateBoard(source, `${source.title} のコピー`);
      setBoards((prev) => [cloned, ...prev]);
      showToast('ボードを複製しました');
    },
    [boards, showToast]
  );

  const handleDeleteBoard = useCallback(
    async (boardId: string) => {
      if (activeBoardRef.current?.id === boardId) {
        clearActiveSelection();
        setSelectionLayerScope('active');
      }
      await deleteBoard(boardId);
      const remaining = boards.filter((b) => b.id !== boardId);
      if (remaining.length === 0) {
        const fresh = createNewBoard('ボード 1');
        await saveBoard(fresh);
        setBoards([fresh]);
        setActiveBoard(fresh);
        setCamera(fresh.camera);
        setActiveLayerId('layer-1');
        await engineRef.current?.loadBoard(fresh.id);
        requestRender();
      } else {
        setBoards(remaining);
        if (activeBoardRef.current?.id === boardId) {
          const next = remaining[0];
          setActiveBoard(next);
          setCamera(next.camera);
          setActiveLayerId('layer-1');
          await engineRef.current?.loadBoard(next.id);
          requestRender();
        }
      }
      showToast('ボードを削除しました');
    },
    [boards, clearActiveSelection, requestRender, showToast]
  );

  // Offline Device-to-Device Backup Export & Import (.shiroboard)
  const triggerBlobDownload = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, []);

  const flushActiveBoardSnapshot = useCallback(async () => {
    if (transformSessionRef.current) {
      commitActiveTransform(true);
    }
    const engine = engineRef.current;
    const current = activeBoardRef.current;
    if (!engine || !current) return;

    await engine.flushDirtyTiles();
    const freshThumb = engine.generateThumbnail(
      viewportRef.current.vw,
      viewportRef.current.vh,
      cameraRef.current,
      current.layers,
      current.backgroundColor,
      resolveBoardGridSettings(current.grid)
    );
    const updated: BoardRecord = {
      ...current,
      camera: {...cameraRef.current},
      thumbnailDataUrl: freshThumb,
      updatedAt: Date.now(),
    };
    await saveBoard(updated);
    setActiveBoard(updated);
    setBoards((prev) =>
      prev
        .map((b) => (b.id === updated.id ? updated : b))
        .sort((a, b) => b.updatedAt - a.updatedAt)
    );
  }, [commitActiveTransform]);

  const handleExportAllBackup = useCallback(async () => {
    setIsExportingBackup(true);
    try {
      await flushActiveBoardSnapshot();
      const [allBoards, allTiles] = await Promise.all([
        listBoards(),
        loadAllTiles(),
      ]);
      const settings: BackupAppSettings = {
        shortcuts: shortcutsRef.current,
        dockPosition: dockPositionRef.current,
        stylusOnlyMode: stylusOnlyModeRef.current,
      };
      const blob = packBackupArchive({
        scope: 'full',
        boards: allBoards,
        tiles: allTiles,
        settings,
      });
      triggerBlobDownload(blob, buildBackupFilename('full'));
      showToast(
        `全 ${allBoards.length} 件のボードと設定を書き出しました（${formatByteSize(blob.size)}）`
      );
    } catch {
      showToast('バックアップの書き出しに失敗しました');
    } finally {
      setIsExportingBackup(false);
    }
  }, [flushActiveBoardSnapshot, showToast, triggerBlobDownload]);

  const handleExportBoardBackup = useCallback(
    async (boardId: string) => {
      setExportingBoardId(boardId);
      try {
        if (activeBoardRef.current?.id === boardId) {
          await flushActiveBoardSnapshot();
        }
        const allBoards = await listBoards();
        const target = allBoards.find((b) => b.id === boardId);
        if (!target) {
          showToast('対象のボードが見つかりませんでした');
          return;
        }
        const tiles = await loadBoardTiles(boardId);
        const blob = packBackupArchive({
          scope: 'board',
          boards: [target],
          tiles,
        });
        triggerBlobDownload(blob, buildBackupFilename('board', target.title));
        showToast(
          `「${target.title}」を書き出しました（${formatByteSize(blob.size)}）`
        );
      } catch {
        showToast('ボードの書き出しに失敗しました');
      } finally {
        setExportingBoardId(null);
      }
    },
    [flushActiveBoardSnapshot, showToast, triggerBlobDownload]
  );

  const handleConfirmImportBackup = useCallback(
    async (
      file: File,
      preview: BackupPreview,
      mode: BackupImportMode,
      applySettings: boolean
    ) => {
      if (boardSaveTimerRef.current !== null) {
        window.clearTimeout(boardSaveTimerRef.current);
        boardSaveTimerRef.current = null;
      }
      if (mode === 'merge') {
        await flushActiveBoardSnapshot();
      }

      const {boards: importedBoards, tiles: importedTiles} =
        prepareImportRecords(file, preview, mode);

      await importBoardsAndTiles(importedBoards, importedTiles, mode);

      if (applySettings && preview.settings) {
        setShortcuts(preview.settings.shortcuts);
        saveShortcuts(preview.settings.shortcuts);

        setDockPosition(preview.settings.dockPosition);
        try {
          window.localStorage.setItem(
            DOCK_POS_STORAGE_KEY,
            preview.settings.dockPosition
          );
        } catch {
          // ignore storage errors
        }

        setStylusOnlyMode(preview.settings.stylusOnlyMode);
        try {
          window.localStorage.setItem(
            STYLUS_ONLY_STORAGE_KEY,
            String(preview.settings.stylusOnlyMode)
          );
        } catch {
          // ignore storage errors
        }
      }

      const refreshedBoards = await listBoards();
      const firstImportedId = importedBoards[0]?.id;
      const targetBoard =
        refreshedBoards.find((b) => b.id === firstImportedId) ??
        refreshedBoards[0];

      setBoards(refreshedBoards);
      if (targetBoard) {
        clearActiveSelection();
        setSelectionLayerScope('active');
        setActiveBoard(targetBoard);
        setCamera(targetBoard.camera);
        setActiveLayerId('layer-1');
        await engineRef.current?.loadBoard(targetBoard.id);
        requestRender();
      }

      const settingsSuffix =
        applySettings && preview.settings ? '（設定も反映）' : '';
      showToast(
        mode === 'replace'
          ? `${importedBoards.length} 件のボードでデータを復元しました${settingsSuffix}`
          : `${importedBoards.length} 件のボードを追加取り込みしました${settingsSuffix}`
      );
    },
    [clearActiveSelection, flushActiveBoardSnapshot, requestRender, showToast]
  );

  // Fixed 4-Layer mutations (no add or delete!)
  const updateActiveBoardLayers = useCallback(
    (updater: (layer: LayerConfig) => LayerConfig) => {
      setActiveBoard((prev) => {
        if (!prev) return prev;
        const nextLayers = prev.layers.map(updater) as BoardRecord['layers'];
        const updated = {...prev, layers: nextLayers, updatedAt: Date.now()};
        scheduleBoardSave(updated, true);
        return updated;
      });
      requestRender();
    },
    [requestRender, scheduleBoardSave]
  );

  const handleToggleLayerVisibility = useCallback(
    (id: LayerId) => {
      if (transformSessionRef.current) {
        commitActiveTransform(true);
      }
      updateActiveBoardLayers((l) =>
        l.id === id ? {...l, visible: !l.visible} : l
      );
    },
    [commitActiveTransform, updateActiveBoardLayers]
  );

  const handleToggleLayerLock = useCallback(
    (id: LayerId) => {
      if (transformSessionRef.current) {
        commitActiveTransform(true);
      }
      updateActiveBoardLayers((l) =>
        l.id === id ? {...l, locked: !l.locked} : l
      );
    },
    [commitActiveTransform, updateActiveBoardLayers]
  );

  const handleChangeLayerOpacity = useCallback(
    (id: LayerId, opacity: number) => {
      updateActiveBoardLayers((l) => (l.id === id ? {...l, opacity} : l));
    },
    [updateActiveBoardLayers]
  );

  const handleRenameLayer = useCallback(
    (id: LayerId, newName: string) => {
      updateActiveBoardLayers((l) => (l.id === id ? {...l, name: newName} : l));
    },
    [updateActiveBoardLayers]
  );

  const handleClearLayer = useCallback(
    (id: LayerId) => {
      const targetLayer = activeBoardRef.current?.layers.find(
        (l) => l.id === id
      );
      if (targetLayer?.locked) {
        showToast(`${targetLayer.name} はロック中です（解除後にクリアできます）`);
        return;
      }
      if (transformSessionRef.current) {
        cancelActiveTransform();
      }
      engineRef.current?.clearLayer(id);
      requestRender();
      showToast('レイヤーの描画をクリアしました');
    },
    [cancelActiveTransform, requestRender, showToast]
  );

  // Selection Action Bar Operations
  const ensureActiveLayerEditable = useCallback((): boolean => {
    const board = activeBoardRef.current;
    if (!board) return false;
    const layer = board.layers.find((l) => l.id === activeLayerIdRef.current);
    if (!layer) return false;
    if (!layer.visible) {
      showToast(`${layer.name} は非表示です（表示ONで編集できます）`);
      return false;
    }
    if (layer.locked) {
      showToast(`${layer.name} はロック中です（ロック解除で編集できます）`);
      return false;
    }
    return true;
  }, [showToast]);

  const resolveEditableSelectionTargets = useCallback((): LayerId[] => {
    const board = activeBoardRef.current;
    if (!board) return [];
    const scope = selectionLayerScopeRef.current;
    if (scope === 'active') {
      return ensureActiveLayerEditable() ? [activeLayerIdRef.current] : [];
    }
    const targets = resolveSelectionTargetLayerIds(
      board.layers,
      activeLayerIdRef.current,
      scope,
      selectionCustomLayerIdsRef.current
    );
    if (targets.length === 0) {
      showToast(
        scope === 'visible'
          ? '編集可能な表示レイヤーがありません（非表示・ロック中は保護）'
          : '反映先に編集可能なレイヤーがありません（非表示・ロック中は保護）'
      );
    }
    return targets;
  }, [ensureActiveLayerEditable, showToast]);

  const handleEnterTransform = useCallback(
    (mode: 'move' | 'duplicate' = 'move'): ActiveTransformSession | null => {
      const targets = resolveEditableSelectionTargets();
      if (targets.length === 0) return null;
      const engine = engineRef.current;
      const region = activeSelectionRef.current;
      if (!engine || !region) return null;

      const initialOffset =
        mode === 'duplicate'
          ? {
              x: 16 / Math.max(0.25, cameraRef.current.zoom),
              y: 16 / Math.max(0.25, cameraRef.current.zoom),
            }
          : undefined;

      const started = engine.beginSelectionTransform(
        targets,
        region,
        mode,
        initialOffset
      );
      if (!started) return null;

      const session: ActiveTransformSession = {
        targetLayerIds: started.layerIds,
        sourceBounds: started.sourceBounds,
        originCenter: started.originCenter,
        transform: started.transform,
        mode,
      };
      transformSessionRef.current = session;
      setTransformSession(session);
      requestRender();

      if (mode === 'duplicate') {
        showToast(
          started.layerIds.length > 1
            ? `${started.layerIds.length}枚のレイヤーを複製しました（ドラッグで配置・確定）`
            : '選択範囲を複製しました（ドラッグで配置・確定）'
        );
      }
      return session;
    },
    [requestRender, resolveEditableSelectionTargets, showToast]
  );

  const handleFillSelection = useCallback(() => {
    if (!ensureActiveLayerEditable()) return;
    const engine = engineRef.current;
    const region = activeSelectionRef.current;
    if (!engine || !region) return;
    engine.fillSelection(
      activeLayerIdRef.current,
      region,
      brushSettingsRef.current.color,
      brushSettingsRef.current.opacity
    );
    requestRender();
    const activeLayer = activeBoardRef.current?.layers.find(
      (l) => l.id === activeLayerIdRef.current
    );
    showToast(
      selectionLayerScopeRef.current !== 'active'
        ? `${activeLayer?.name ?? '現在のレイヤー'}を塗りつぶしました（塗りは現在のみ）`
        : '選択範囲を塗りつぶしました'
    );
  }, [ensureActiveLayerEditable, requestRender, showToast]);

  const handleClearSelectionPixels = useCallback(() => {
    const targets = resolveEditableSelectionTargets();
    if (targets.length === 0) return;
    const engine = engineRef.current;
    const region = activeSelectionRef.current;
    if (!engine || !region) return;
    if (transformSessionRef.current) {
      cancelActiveTransform();
    }
    engine.clearSelection(targets, region);
    requestRender();
    showToast(
      targets.length > 1
        ? `${targets.length}枚のレイヤーの選択範囲内を消去しました`
        : '選択範囲内を消去しました'
    );
  }, [
    cancelActiveTransform,
    requestRender,
    resolveEditableSelectionTargets,
    showToast,
  ]);

  const handleFlipHorizontalInstant = useCallback(() => {
    const targets = resolveEditableSelectionTargets();
    if (targets.length === 0) return;
    const engine = engineRef.current;
    const region = activeSelectionRef.current;
    if (!engine || !region) return;
    const nextRegion = engine.flipSelectionInstant(targets, region, 'horizontal');
    if (nextRegion) {
      applySelectionState(nextRegion);
      requestRender();
      showToast(
        targets.length > 1
          ? `${targets.length}枚のレイヤーを左右反転しました`
          : '選択範囲を左右反転しました'
      );
    }
  }, [
    applySelectionState,
    requestRender,
    resolveEditableSelectionTargets,
    showToast,
  ]);

  const handleFlipTransformAxis = useCallback(
    (axis: 'x' | 'y') => {
      const session = transformSessionRef.current;
      const engine = engineRef.current;
      if (!session || !engine) return;
      const nextTransform: SelectionTransform = {
        ...session.transform,
        flipX: axis === 'x' ? !session.transform.flipX : session.transform.flipX,
        flipY: axis === 'y' ? !session.transform.flipY : session.transform.flipY,
      };
      const nextSession: ActiveTransformSession = {
        ...session,
        transform: nextTransform,
      };
      transformSessionRef.current = nextSession;
      setTransformSession(nextSession);
      engine.updateSelectionTransform(nextTransform);
      requestRender();
    },
    [requestRender]
  );

  const handleResetTransform = useCallback(() => {
    const session = transformSessionRef.current;
    const engine = engineRef.current;
    if (!session || !engine) return;
    const identity = createIdentityTransform(session.sourceBounds);
    const nextSession: ActiveTransformSession = {
      ...session,
      transform: identity,
    };
    transformSessionRef.current = nextSession;
    setTransformSession(nextSession);
    engine.updateSelectionTransform(identity);
    requestRender();
  }, [requestRender]);

  // Interactive Transform Gizmo Drag (window-level tracking for smooth corner/edge/rotate/move)
  const handleStartTransformHandle = useCallback(
    (
      handle: TransformHandleId,
      e: React.PointerEvent,
      explicitSession?: ActiveTransformSession
    ) => {
      e.stopPropagation();
      e.preventDefault();
      const session = explicitSession ?? transformSessionRef.current;
      if (!session) return;

      const pointerId = e.pointerId;
      const startWorld = screenToWorld(
        e.clientX,
        e.clientY,
        viewportRef.current.vw,
        viewportRef.current.vh,
        cameraRef.current
      );
      const initialTransform: SelectionTransform = {...session.transform};
      const originHalfW = Math.max(
        1,
        (session.sourceBounds.maxX - session.sourceBounds.minX) * 0.5
      );
      const originHalfH = Math.max(
        1,
        (session.sourceBounds.maxY - session.sourceBounds.minY) * 0.5
      );
      const startAngle = Math.atan2(
        startWorld.y - initialTransform.centerY,
        startWorld.x - initialTransform.centerX
      );

      setActiveTransformHandle(handle);
      setIsActivelyDrawing(true);

      const onWindowMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const curSession = transformSessionRef.current;
        const engine = engineRef.current;
        if (!curSession || !engine) return;

        const curWorld = screenToWorld(
          ev.clientX,
          ev.clientY,
          viewportRef.current.vw,
          viewportRef.current.vh,
          cameraRef.current
        );

        let nextTransform: SelectionTransform = {...initialTransform};

        if (handle === 'move') {
          nextTransform.centerX =
            initialTransform.centerX + (curWorld.x - startWorld.x);
          nextTransform.centerY =
            initialTransform.centerY + (curWorld.y - startWorld.y);
        } else if (handle === 'rotate') {
          const curAngle = Math.atan2(
            curWorld.y - initialTransform.centerY,
            curWorld.x - initialTransform.centerX
          );
          let nextRot = normalizeAngleRad(
            initialTransform.rotation + (curAngle - startAngle)
          );
          if (ev.shiftKey) {
            const snap = degToRad(15);
            nextRot = normalizeAngleRad(Math.round(nextRot / snap) * snap);
          }
          nextTransform.rotation = nextRot;
        } else {
          // Opposite-corner / opposite-edge anchored scaling in rotated local space
          const signX =
            handle === 'w' || handle === 'nw' || handle === 'sw'
              ? -1
              : handle === 'e' || handle === 'ne' || handle === 'se'
                ? 1
                : 0;
          const signY =
            handle === 'n' || handle === 'nw' || handle === 'ne'
              ? -1
              : handle === 's' || handle === 'sw' || handle === 'se'
                ? 1
                : 0;

          const halfW0 = originHalfW * initialTransform.scaleX;
          const halfH0 = originHalfH * initialTransform.scaleY;
          const anchorLocalX = -signX * halfW0;
          const anchorLocalY = -signY * halfH0;

          const pLocal = worldDeltaToLocalAxes(
            {
              x: curWorld.x - initialTransform.centerX,
              y: curWorld.y - initialTransform.centerY,
            },
            initialTransform.rotation
          );

          let nextScaleX = initialTransform.scaleX;
          let nextScaleY = initialTransform.scaleY;

          if (signX !== 0) {
            const newW = Math.max(4, (pLocal.x - anchorLocalX) * signX);
            nextScaleX = clamp(newW / (originHalfW * 2), 0.05, 16);
          }
          if (signY !== 0) {
            const newH = Math.max(4, (pLocal.y - anchorLocalY) * signY);
            nextScaleY = clamp(newH / (originHalfH * 2), 0.05, 16);
          }

          // Corner handles preserve aspect ratio by default; hold Shift for free stretch
          if (signX !== 0 && signY !== 0 && !ev.shiftKey) {
            const ratioX = nextScaleX / Math.max(0.01, initialTransform.scaleX);
            const ratioY = nextScaleY / Math.max(0.01, initialTransform.scaleY);
            const uniformRatio =
              Math.abs(ratioX - 1) >= Math.abs(ratioY - 1) ? ratioX : ratioY;
            nextScaleX = clamp(
              initialTransform.scaleX * uniformRatio,
              0.05,
              16
            );
            nextScaleY = clamp(
              initialTransform.scaleY * uniformRatio,
              0.05,
              16
            );
          }

          const newHalfW = originHalfW * nextScaleX;
          const newHalfH = originHalfH * nextScaleY;
          const shiftLocalX = signX !== 0 ? anchorLocalX + signX * newHalfW : 0;
          const shiftLocalY = signY !== 0 ? anchorLocalY + signY * newHalfH : 0;

          const cos = Math.cos(initialTransform.rotation);
          const sin = Math.sin(initialTransform.rotation);
          nextTransform.scaleX = nextScaleX;
          nextTransform.scaleY = nextScaleY;
          nextTransform.centerX =
            initialTransform.centerX + (shiftLocalX * cos - shiftLocalY * sin);
          nextTransform.centerY =
            initialTransform.centerY + (shiftLocalX * sin + shiftLocalY * cos);
        }

        const updatedSession: ActiveTransformSession = {
          ...curSession,
          transform: nextTransform,
        };
        transformSessionRef.current = updatedSession;
        setTransformSession(updatedSession);
        engine.updateSelectionTransform(nextTransform);
        requestRender();
      };

      const onWindowUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowUp);
        setActiveTransformHandle(null);
        setIsActivelyDrawing(false);
      };

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowUp);
    },
    [requestRender]
  );

  const handleChangeBackgroundColor = useCallback(
    (color: string) => {
      setActiveBoard((prev) => {
        if (!prev) return prev;
        const updated = {
          ...prev,
          backgroundColor: color,
          updatedAt: Date.now(),
        };
        activeBoardRef.current = updated;
        scheduleBoardSave(updated, true);
        return updated;
      });
      requestRender();
    },
    [requestRender, scheduleBoardSave]
  );

  const handleUpdateBoardGrid = useCallback(
    (partial: Partial<BoardGridSettings>) => {
      setActiveBoard((prev) => {
        if (!prev) return prev;
        const currentGrid = resolveBoardGridSettings(prev.grid);
        const nextGrid = resolveBoardGridSettings({...currentGrid, ...partial});
        const updated: BoardRecord = {
          ...prev,
          grid: nextGrid,
          updatedAt: Date.now(),
        };
        activeBoardRef.current = updated;
        scheduleBoardSave(updated, true);
        return updated;
      });
      requestRender();
    },
    [requestRender, scheduleBoardSave]
  );

  const handleChangeDockPosition = useCallback((pos: DockPosition) => {
    setDockPosition(pos);
    try {
      window.localStorage.setItem(DOCK_POS_STORAGE_KEY, pos);
    } catch {
      // ignore storage errors
    }
  }, []);

  // Tool switching with per-tool size & opacity recall
  const handleSelectTool = useCallback(
    (tool: ToolType, keepPopoverOpen = false) => {
      if (tool !== 'select' && transformSessionRef.current) {
        commitActiveTransform();
      }
      setActiveTool(tool);
      if (
        tool === 'pen' ||
        tool === 'watercolor' ||
        tool === 'oil' ||
        tool === 'spray' ||
        tool === 'fill' ||
        tool === 'select'
      ) {
        if (tool !== 'select') {
          lastColorToolRef.current = tool;
        }
        setLastCreativeTool(tool);
      }
      if (tool !== 'hand' && tool !== 'eyedropper' && tool !== 'select') {
        const mem = toolMemoryRef.current[tool];
        setBrushSettings((prev) => ({
          ...prev,
          size: mem.size,
          opacity: mem.opacity,
        }));
      }
      if (!keepPopoverOpen) {
        if (tool === 'fill' || tool === 'select') {
          setActivePopover('tool');
        } else if (tool === 'hand' || tool === 'eyedropper') {
          setActivePopover(null);
        }
      }
    },
    [commitActiveTransform]
  );

  const performEyedropperPick = useCallback(
    (clientX: number, clientY: number, preserveActiveTool = false) => {
      const board = activeBoardRef.current;
      const engine = engineRef.current;
      if (!board || !engine) return;

      const worldPos = screenToWorld(
        clientX,
        clientY,
        viewportRef.current.vw,
        viewportRef.current.vh,
        cameraRef.current
      );
      const picked = engine.pickColorAt(
        worldPos,
        brushSettingsRef.current.eyedropperSource,
        activeLayerIdRef.current,
        board.layers,
        board.backgroundColor
      );

      if (!picked) {
        showToast('選択レイヤーに色がありません');
        return;
      }

      if (preserveActiveTool) {
        setBrushSettings((prev) => ({
          ...prev,
          color: picked,
        }));
      } else {
        const returnTool = lastColorToolRef.current;
        const mem = toolMemoryRef.current[returnTool];
        setBrushSettings((prev) => ({
          ...prev,
          color: picked,
          size: mem.size,
          opacity: mem.opacity,
        }));
        setActiveTool(returnTool);
      }
      showToast(`${picked.toUpperCase()} を取得しました`, picked);
    },
    [showToast]
  );

  const performInstantEyedropperAtCursor = useCallback(() => {
    const cursor = lastCursorRef.current;
    if (cursor.insideCanvas) {
      performEyedropperPick(cursor.x, cursor.y, true);
    } else {
      handleSelectTool('eyedropper');
      showToast('キャンバス上で押すとクリック不要で色を即取得できます');
    }
  }, [handleSelectTool, performEyedropperPick, showToast]);

  const handleUpdateShortcut = useCallback(
    (actionId: ShortcutActionId, binding: KeyBinding) => {
      setShortcuts((prev) => {
        const next: ShortcutMap = {...prev};
        const conflictId = findConflictingAction(prev, binding, actionId);
        if (conflictId) {
          // Swap bindings cleanly so no action becomes unreachable
          next[conflictId] = {...prev[actionId]};
        }
        next[actionId] = binding;
        saveShortcuts(next);
        return next;
      });
    },
    []
  );

  const handleResetShortcuts = useCallback(() => {
    const defaults = createDefaultShortcuts();
    setShortcuts(defaults);
    saveShortcuts(defaults);
  }, []);

  const handleUpdateBrushSettings = useCallback(
    (partial: Partial<BrushSettings>) => {
      setBrushSettings((prev) => {
        const next = {...prev, ...partial};
        const currentTool = activeToolRef.current;
        if (partial.size !== undefined || partial.opacity !== undefined) {
          toolMemoryRef.current[currentTool] = {
            size: next.size,
            opacity: next.opacity,
          };
        }
        return next;
      });
    },
    []
  );

  const handleStepBrushSize = useCallback(
    (direction: -1 | 1) => {
      const currentTool = activeToolRef.current;
      const targetTool: ToolType =
        currentTool === 'hand' ||
        currentTool === 'fill' ||
        currentTool === 'select' ||
        currentTool === 'eyedropper'
          ? lastColorToolRef.current
          : currentTool;

      setBrushSettings((prev) => {
        const step =
          direction > 0
            ? prev.size < 10
              ? 1
              : prev.size < 24
                ? 2
                : prev.size < 60
                  ? 4
                  : 6
            : prev.size <= 10
              ? 1
              : prev.size <= 24
                ? 2
                : prev.size <= 60
                  ? 4
                  : 6;
        const nextSize = clamp(prev.size + direction * step, 1, 120);
        const next = {...prev, size: nextSize};
        brushSettingsRef.current = next;
        toolMemoryRef.current[targetTool] = {
          size: nextSize,
          opacity: toolMemoryRef.current[targetTool]?.opacity ?? next.opacity,
        };
        showBrushSizeHud(nextSize, next.color, targetTool === 'eraser');
        return next;
      });
    },
    [showBrushSizeHud]
  );

  // Fill entire current visible viewport on active layer
  const handleFillWholeViewport = useCallback(() => {
    const board = activeBoardRef.current;
    const engine = engineRef.current;
    if (!board || !engine) return;
    const activeLayer = board.layers.find((l) => l.id === activeLayerIdRef.current);
    if (activeLayer && !activeLayer.visible) {
      showToast('選択中のレイヤーは非表示です');
      return;
    }
    if (activeLayer?.locked) {
      showToast(`${activeLayer.name} はロック中です`);
      return;
    }

    const corners = getScreenRectWorldCorners(
      0,
      0,
      viewportRef.current.vw,
      viewportRef.current.vh,
      viewportRef.current.vw,
      viewportRef.current.vh,
      cameraRef.current
    );
    engine.fillPolygon(
      activeLayerIdRef.current,
      corners,
      brushSettingsRef.current.color,
      brushSettingsRef.current.opacity
    );
    requestRender();
    showToast('表示範囲を塗りつぶしました');
  }, [requestRender, showToast]);

  // Camera HUD helpers
  const updateCamera = useCallback(
    (next: CameraState) => {
      cameraRef.current = next;
      setCamera(next);
      requestRender();
      if (activeBoardRef.current) {
        scheduleBoardSave({...activeBoardRef.current, camera: next}, false);
      }
    },
    [requestRender, scheduleBoardSave]
  );

  const handleZoomStep = useCallback(
    (factor: number) => {
      const cur = cameraRef.current;
      updateCamera({
        ...cur,
        zoom: clamp(cur.zoom * factor, MIN_ZOOM, MAX_ZOOM),
      });
    },
    [updateCamera]
  );

  const handleRotateStep = useCallback(
    (deltaDeg: number) => {
      const cur = cameraRef.current;
      updateCamera({
        ...cur,
        rotation: normalizeAngleRad(cur.rotation + degToRad(deltaDeg)),
      });
    },
    [updateCamera]
  );

  const handleResetRotation = useCallback(() => {
    updateCamera({...cameraRef.current, rotation: 0});
  }, [updateCamera]);

  const handleResetView = useCallback(() => {
    updateCamera(createDefaultCamera());
  }, [updateCamera]);

  // Undo / Redo actions
  const handleUndo = useCallback(() => {
    if (transformSessionRef.current) {
      cancelActiveTransform();
      return;
    }
    if (engineRef.current?.undo()) {
      requestRender();
    }
  }, [cancelActiveTransform, requestRender]);

  const handleRedo = useCallback(() => {
    if (transformSessionRef.current) return;
    if (engineRef.current?.redo()) {
      requestRender();
    }
  }, [requestRender]);

  // Customizable Keyboard Shortcuts & Clickless Instant Eyedropper
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Never intercept while editing shortcuts, transferring backups, or typing inside form inputs
      if (showShortcutModalRef.current || showDataTransferModalRef.current) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }

      if (e.code === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (!e.repeat) {
          setActivePopover(null);
          setIsDockCollapsed((v) => !v);
        }
        return;
      }

      const map = shortcutsRef.current;

      // 1) Clickless instant eyedropper at current cursor position (default: Alt / Option)
      if (matchesKeyBinding(e, map.eyedropperInstant)) {
        e.preventDefault();
        if (!e.repeat) {
          performInstantEyedropperAtCursor();
        }
        return;
      }

      // 2) History (allow key repeat for fast undo/redo)
      if (matchesKeyBinding(e, map.redo)) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (matchesKeyBinding(e, map.undo)) {
        e.preventDefault();
        handleUndo();
        return;
      }
      // Classic Ctrl+Y redo fallback when not reassigned
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyY' && !e.shiftKey) {
        e.preventDefault();
        handleRedo();
        return;
      }

      // 3) Brush sizing (allow smooth repeat while holding key)
      if (matchesKeyBinding(e, map.brushSmaller)) {
        e.preventDefault();
        handleStepBrushSize(-1);
        return;
      }
      if (matchesKeyBinding(e, map.brushLarger)) {
        e.preventDefault();
        handleStepBrushSize(1);
        return;
      }

      // 4) Canvas zoom & rotation
      if (matchesKeyBinding(e, map.zoomIn)) {
        e.preventDefault();
        handleZoomStep(1.25);
        return;
      }
      if (matchesKeyBinding(e, map.zoomOut)) {
        e.preventDefault();
        handleZoomStep(1 / 1.25);
        return;
      }
      if (matchesKeyBinding(e, map.rotateLeft)) {
        e.preventDefault();
        handleRotateStep(-15);
        return;
      }
      if (matchesKeyBinding(e, map.rotateRight)) {
        e.preventDefault();
        handleRotateStep(15);
        return;
      }

      if (e.repeat) return;

      // 5) Modals & panels
      if (matchesKeyBinding(e, map.toggleShortcuts)) {
        e.preventDefault();
        setShowShortcutModal((v) => !v);
        return;
      }
      if (matchesKeyBinding(e, map.exportImage)) {
        e.preventDefault();
        setActivePopover(null);
        setExportScope('viewport');
        setShowExportModal(true);
        return;
      }
      if (matchesKeyBinding(e, map.toggleLayers)) {
        e.preventDefault();
        setIsDockCollapsed(false);
        setActivePopover((prev) => (prev === 'layers' ? null : 'layers'));
        return;
      }

      // Selection & Transform quick keys (Enter / Escape / Delete / Backspace)
      if (e.key === 'Enter' && transformSessionRef.current) {
        e.preventDefault();
        commitActiveTransform();
        return;
      }
      if (e.key === 'Escape') {
        if (transformSessionRef.current) {
          e.preventDefault();
          cancelActiveTransform();
          return;
        }
        if (activeSelectionRef.current) {
          e.preventDefault();
          clearActiveSelection();
          return;
        }
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        activeSelectionRef.current
      ) {
        e.preventDefault();
        handleClearSelectionPixels();
        return;
      }

      if (matchesKeyBinding(e, map.deselect)) {
        e.preventDefault();
        clearActiveSelection();
        return;
      }

      // 6) View resets
      if (matchesKeyBinding(e, map.resetRotation)) {
        e.preventDefault();
        handleResetRotation();
        return;
      }
      if (matchesKeyBinding(e, map.resetView)) {
        e.preventDefault();
        handleResetView();
        return;
      }

      // 7) Fixed 4-layer direct selection
      if (matchesKeyBinding(e, map.layer1)) {
        e.preventDefault();
        handleSelectLayer('layer-1');
        return;
      }
      if (matchesKeyBinding(e, map.layer2)) {
        e.preventDefault();
        handleSelectLayer('layer-2');
        return;
      }
      if (matchesKeyBinding(e, map.layer3)) {
        e.preventDefault();
        handleSelectLayer('layer-3');
        return;
      }
      if (matchesKeyBinding(e, map.layer4)) {
        e.preventDefault();
        handleSelectLayer('layer-4');
        return;
      }

      // 8) Drawing & Selection tools
      if (matchesKeyBinding(e, map.toolPen)) {
        e.preventDefault();
        handleSelectTool('pen');
      } else if (matchesKeyBinding(e, map.toolWatercolor)) {
        e.preventDefault();
        handleSelectTool('watercolor');
      } else if (matchesKeyBinding(e, map.toolOil)) {
        e.preventDefault();
        handleSelectTool('oil');
      } else if (matchesKeyBinding(e, map.toolSpray)) {
        e.preventDefault();
        handleSelectTool('spray');
      } else if (matchesKeyBinding(e, map.toolFill)) {
        e.preventDefault();
        handleSelectTool('fill');
      } else if (matchesKeyBinding(e, map.toolSelect)) {
        e.preventDefault();
        handleSelectTool('select');
      } else if (matchesKeyBinding(e, map.toolEraser)) {
        e.preventDefault();
        handleSelectTool('eraser');
      } else if (matchesKeyBinding(e, map.toolHand)) {
        e.preventDefault();
        handleSelectTool('hand');
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };

    const onBlur = () => {
      setSpacePressed(false);
      lastCursorRef.current.insideCanvas = false;
      setCanvasHoverPointer(false);
      syncBrushCursorElement();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    cancelActiveTransform,
    clearActiveSelection,
    commitActiveTransform,
    handleClearSelectionPixels,
    handleRedo,
    handleResetRotation,
    handleResetView,
    handleRotateStep,
    handleSelectLayer,
    handleSelectTool,
    handleStepBrushSize,
    handleUndo,
    handleZoomStep,
    performInstantEyedropperAtCursor,
    setCanvasHoverPointer,
    syncBrushCursorElement,
  ]);

  // =========================================================================
  // Pointer State Machine (Stylus Palm Rejection + 2-Finger Pan/Zoom/Rotate)
  // =========================================================================
  const activePointersRef = useRef<Map<number, TrackedPointer>>(new Map());
  const interactionRef = useRef<{
    mode:
      | 'idle'
      | 'draw'
      | 'pan'
      | 'gesture'
      | 'fill-rect'
      | 'fill-lasso'
      | 'select-draft'
      | 'eyedropper-tap'
      | 'touch-ignored';
    primaryPointerId: number | null;
    primaryPointerType: string | null;
    strokeStartedAt: number;
    lastPanScreen: Point2D | null;
    eyedropperStartScreen: Point2D | null;
    ignoredTouchStartScreen: Point2D | null;
    ignoredTouchMaxDist: number;
    gesturePrevMid: Point2D | null;
    gesturePrevDist: number;
    gesturePrevAngle: number;
    fillScreenPoints: Point2D[];
    selectStartScreen: Point2D | null;
    selectScreenPoints: Point2D[];
    selectShape: 'lasso' | 'rect' | 'ellipse';
  }>({
    mode: 'idle',
    primaryPointerId: null,
    primaryPointerType: null,
    strokeStartedAt: 0,
    lastPanScreen: null,
    eyedropperStartScreen: null,
    ignoredTouchStartScreen: null,
    ignoredTouchMaxDist: 0,
    gesturePrevMid: null,
    gesturePrevDist: 0,
    gesturePrevAngle: 0,
    fillScreenPoints: [],
    selectStartScreen: null,
    selectScreenPoints: [],
    selectShape: 'lasso',
  });

  const getActiveTouchPointers = () =>
    Array.from(activePointersRef.current.values()).filter(
      (p) => p.pointerType === 'touch'
    );

  const getTwoTouchMetrics = () => {
    const pts = getActiveTouchPointers();
    if (pts.length < 2) return null;
    const [a, b] = pts;
    const mid = {x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5};
    const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    return {mid, dist, angle};
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const statePre = interactionRef.current;
    const isPalmDuringPen =
      e.pointerType === 'touch' &&
      statePre.primaryPointerId !== null &&
      statePre.primaryPointerType === 'pen';
    if (!isPalmDuringPen) {
      const isHoverablePointer = e.pointerType !== 'touch';
      lastCursorRef.current = {
        x: e.clientX,
        y: e.clientY,
        insideCanvas: isHoverablePointer,
        pointerType: e.pointerType,
      };
      setCanvasHoverPointer(isHoverablePointer);
      syncBrushCursorElement();
    }
    if (isOverlayBlocking) {
      return;
    }
    if (e.button === 2) return; // ignore right click

    // Promote to touch-capable dynamically if touch or stylus input is observed
    if (
      (e.pointerType === 'touch' || e.pointerType === 'pen') &&
      !isTouchDeviceRef.current
    ) {
      isTouchDeviceRef.current = true;
      setIsTouchDevice(true);
      if (e.pointerType === 'pen' && !hasSavedStylusPreference()) {
        stylusOnlyModeRef.current = true;
        setStylusOnlyMode(true);
      }
    }

    const state = interactionRef.current;

    // True Palm Rejection: never let a resting palm/finger interrupt an active stylus stroke
    const isPenActionActive =
      state.primaryPointerId !== null &&
      state.primaryPointerType === 'pen' &&
      state.mode !== 'idle' &&
      state.mode !== 'gesture' &&
      state.mode !== 'touch-ignored';
    if (e.pointerType === 'touch' && isPenActionActive) {
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);

    // Auto-close any open popover as soon as user interacts with canvas
    if (activePopover !== null) {
      setActivePopover(null);
    }

    activePointersRef.current.set(e.pointerId, {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      pressure: e.pressure || 0.5,
      pointerType: e.pointerType,
    });

    // 2nd finger touched down -> seamlessly switch to 2-finger Pan + Pinch + Rotate!
    const activeTouches = getActiveTouchPointers();
    if (e.pointerType === 'touch' && activeTouches.length >= 2) {
      if (state.mode === 'draw') {
        // Cancel any accidental first-finger dot if within gesture entry window
        if (performance.now() - state.strokeStartedAt < 260) {
          engineRef.current?.abortStroke();
        } else {
          engineRef.current?.endStroke();
        }
        setIsActivelyDrawing(false);
        requestRender();
      }
      if (state.mode === 'fill-rect' || state.mode === 'fill-lasso') {
        state.fillScreenPoints = [];
        setFillOverlay(null);
        setIsActivelyDrawing(false);
      }
      if (state.mode === 'select-draft') {
        state.selectScreenPoints = [];
        state.selectStartScreen = null;
        setSelectionDraftScreenPoints(null);
        setIsActivelyDrawing(false);
      }

      const metrics = getTwoTouchMetrics();
      if (metrics) {
        state.mode = 'gesture';
        state.primaryPointerId = null;
        state.primaryPointerType = null;
        state.ignoredTouchStartScreen = null;
        state.ignoredTouchMaxDist = 0;
        state.gesturePrevMid = metrics.mid;
        state.gesturePrevDist = metrics.dist;
        state.gesturePrevAngle = metrics.angle;
      }
      return;
    }

    // Stylus-Only Mode: ignore 1-finger touch on canvas (keep tracking so a 2nd finger enters 2-finger gesture)
    if (e.pointerType === 'touch' && stylusOnlyModeRef.current) {
      if (state.mode === 'gesture') return;
      state.mode = 'touch-ignored';
      state.primaryPointerId = e.pointerId;
      state.primaryPointerType = 'touch';
      state.ignoredTouchStartScreen = {x: e.clientX, y: e.clientY};
      state.ignoredTouchMaxDist = 0;
      return;
    }

    // If a stylus/mouse starts while a single palm was resting in touch-ignored, override cleanly
    if (state.mode === 'touch-ignored' && e.pointerType !== 'touch') {
      state.ignoredTouchStartScreen = null;
      state.ignoredTouchMaxDist = 0;
    }

    // Single pointer interaction
    const tool = activeToolRef.current;
    const isMiddleClick = e.button === 1;
    if (tool === 'hand' || spacePressedRef.current || isMiddleClick) {
      state.mode = 'pan';
      state.primaryPointerId = e.pointerId;
      state.primaryPointerType = e.pointerType;
      state.lastPanScreen = {x: e.clientX, y: e.clientY};
      return;
    }

    // Clicking outside the floating transform box commits the transform cleanly
    if (transformSessionRef.current) {
      commitActiveTransform();
      if (tool !== 'select') {
        return;
      }
    }

    if (tool === 'eyedropper') {
      if (e.pointerType === 'touch') {
        // Defer pick until single-finger release so 2-finger pinch/rotate never accidentally picks
        state.mode = 'eyedropper-tap';
        state.primaryPointerId = e.pointerId;
        state.primaryPointerType = e.pointerType;
        state.eyedropperStartScreen = {x: e.clientX, y: e.clientY};
      } else {
        performEyedropperPick(e.clientX, e.clientY);
      }
      return;
    }

    const board = activeBoardRef.current;
    const engine = engineRef.current;
    if (!board || !engine) return;

    const worldPos = screenToWorld(
      e.clientX,
      e.clientY,
      viewportRef.current.vw,
      viewportRef.current.vh,
      cameraRef.current
    );

    if (tool === 'select') {
      // Dragging inside an existing selection seamlessly lifts & moves its pixels
      if (
        activeSelectionRef.current &&
        pointInPolygon(worldPos, activeSelectionRef.current.worldPoints)
      ) {
        activePointersRef.current.delete(e.pointerId);
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore if not captured
        }
        const session = handleEnterTransform('move');
        if (session) {
          handleStartTransformHandle('move', e, session);
        }
        return;
      }

      const shape = brushSettingsRef.current.selectionShape;
      state.mode = 'select-draft';
      state.primaryPointerId = e.pointerId;
      state.primaryPointerType = e.pointerType;
      state.selectShape = shape;
      state.selectStartScreen = {x: e.clientX, y: e.clientY};
      state.selectScreenPoints = [{x: e.clientX, y: e.clientY}];
      setIsActivelyDrawing(true);
      setSelectionDraftScreenPoints([{x: e.clientX, y: e.clientY}]);
      return;
    }

    const currentLayer = board.layers.find(
      (l) => l.id === activeLayerIdRef.current
    );
    if (currentLayer && !currentLayer.visible) {
      showToast(`${currentLayer.name} は非表示です（表示ONで描画できます）`);
      return;
    }
    if (currentLayer?.locked) {
      showToast(`${currentLayer.name} はロック中です（ロック解除で描画できます）`);
      return;
    }

    if (tool === 'fill') {
      const mode = brushSettingsRef.current.fillMode;
      if (mode === 'all') {
        handleFillWholeViewport();
        return;
      }
      if (mode === 'bucket') {
        const filled = engine.floodFill(
          activeLayerIdRef.current,
          worldPos,
          viewportRef.current.vw,
          viewportRef.current.vh,
          cameraRef.current,
          brushSettingsRef.current.color,
          brushSettingsRef.current.opacity,
          brushSettingsRef.current.fillTolerance
        );
        if (filled) {
          requestRender();
        }
        return;
      }
      if (mode === 'rect' || mode === 'lasso') {
        state.mode = mode === 'rect' ? 'fill-rect' : 'fill-lasso';
        state.primaryPointerId = e.pointerId;
        state.primaryPointerType = e.pointerType;
        state.fillScreenPoints = [{x: e.clientX, y: e.clientY}];
        setIsActivelyDrawing(true);
        setFillOverlay({mode, points: [{x: e.clientX, y: e.clientY}]});
        return;
      }
    }

    // Standard drawing stroke (pen / watercolor / oil / spray / eraser)
    state.mode = 'draw';
    state.primaryPointerId = e.pointerId;
    state.primaryPointerType = e.pointerType;
    state.strokeStartedAt = performance.now();
    setIsActivelyDrawing(true);

    const pressure =
      e.pointerType === 'pen'
        ? e.pressure
        : e.pointerType === 'touch' && e.pressure > 0 && e.pressure !== 0.5
          ? e.pressure
          : 0.65;

    engine.beginStroke(
      activeLayerIdRef.current,
      tool,
      brushSettingsRef.current,
      worldPos,
      pressure
    );
    requestRender();
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const statePre = interactionRef.current;
    const isPalmDuringPen =
      e.pointerType === 'touch' &&
      statePre.primaryPointerId !== null &&
      statePre.primaryPointerType === 'pen';
    if (!isPalmDuringPen) {
      const isHoverablePointer = e.pointerType !== 'touch';
      lastCursorRef.current = {
        x: e.clientX,
        y: e.clientY,
        insideCanvas: isHoverablePointer,
        pointerType: e.pointerType,
      };
      setCanvasHoverPointer(isHoverablePointer);
      syncBrushCursorElement();
    }
    const tracked = activePointersRef.current.get(e.pointerId);
    if (!tracked) return;

    tracked.x = e.clientX;
    tracked.y = e.clientY;
    tracked.pressure = e.pressure || 0.5;

    const state = interactionRef.current;

    if (state.mode === 'touch-ignored' && state.primaryPointerId === e.pointerId) {
      if (state.ignoredTouchStartScreen) {
        const dist = Math.hypot(
          e.clientX - state.ignoredTouchStartScreen.x,
          e.clientY - state.ignoredTouchStartScreen.y
        );
        if (dist > state.ignoredTouchMaxDist) {
          state.ignoredTouchMaxDist = dist;
        }
      }
      return;
    }

    if (state.mode === 'gesture') {
      const metrics = getTwoTouchMetrics();
      if (!metrics || !state.gesturePrevMid) return;

      const cur = cameraRef.current;
      const vw = viewportRef.current.vw;
      const vh = viewportRef.current.vh;

      // World anchor point under the previous midpoint
      const anchorWorld = screenToWorld(
        state.gesturePrevMid.x,
        state.gesturePrevMid.y,
        vw,
        vh,
        cur
      );

      const scaleDelta = metrics.dist / Math.max(1, state.gesturePrevDist);
      const newZoom = clamp(cur.zoom * scaleDelta, MIN_ZOOM, MAX_ZOOM);

      let angleDelta = metrics.angle - state.gesturePrevAngle;
      if (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
      if (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
      const newRotation = normalizeAngleRad(cur.rotation + angleDelta);

      // Keep anchorWorld pinned directly under the new midpoint
      const dx = (metrics.mid.x - vw / 2) / newZoom;
      const dy = (metrics.mid.y - vh / 2) / newZoom;
      const cos = Math.cos(-newRotation);
      const sin = Math.sin(-newRotation);
      const newX = anchorWorld.x - (dx * cos - dy * sin);
      const newY = anchorWorld.y - (dx * sin + dy * cos);

      state.gesturePrevMid = metrics.mid;
      state.gesturePrevDist = metrics.dist;
      state.gesturePrevAngle = metrics.angle;

      updateCamera({x: newX, y: newY, zoom: newZoom, rotation: newRotation});
      return;
    }

    if (state.mode === 'pan' && state.primaryPointerId === e.pointerId) {
      if (!state.lastPanScreen) return;
      const cur = cameraRef.current;
      const dxScreen = e.clientX - state.lastPanScreen.x;
      const dyScreen = e.clientY - state.lastPanScreen.y;
      const cos = Math.cos(-cur.rotation);
      const sin = Math.sin(-cur.rotation);
      const dxWorld = (dxScreen * cos - dyScreen * sin) / cur.zoom;
      const dyWorld = (dxScreen * sin + dyScreen * cos) / cur.zoom;

      state.lastPanScreen = {x: e.clientX, y: e.clientY};
      updateCamera({
        ...cur,
        x: cur.x - dxWorld,
        y: cur.y - dyWorld,
      });
      return;
    }

    if (
      (state.mode === 'fill-rect' || state.mode === 'fill-lasso') &&
      state.primaryPointerId === e.pointerId
    ) {
      if (state.mode === 'fill-rect') {
        const start = state.fillScreenPoints[0];
        const nextPts = [start, {x: e.clientX, y: e.clientY}];
        state.fillScreenPoints = nextPts;
        setFillOverlay({mode: 'rect', points: nextPts});
      } else {
        const last =
          state.fillScreenPoints[state.fillScreenPoints.length - 1];
        if (!last || Math.hypot(e.clientX - last.x, e.clientY - last.y) >= 4) {
          state.fillScreenPoints.push({x: e.clientX, y: e.clientY});
          setFillOverlay({
            mode: 'lasso',
            points: [...state.fillScreenPoints],
          });
        }
      }
      return;
    }

    if (
      state.mode === 'select-draft' &&
      state.primaryPointerId === e.pointerId &&
      state.selectStartScreen
    ) {
      const start = state.selectStartScreen;
      const cur = {x: e.clientX, y: e.clientY};
      if (state.selectShape === 'lasso') {
        const last =
          state.selectScreenPoints[state.selectScreenPoints.length - 1];
        if (!last || Math.hypot(cur.x - last.x, cur.y - last.y) >= 3) {
          state.selectScreenPoints.push(cur);
          setSelectionDraftScreenPoints([...state.selectScreenPoints]);
        }
      } else if (state.selectShape === 'rect') {
        const r = getConstrainedScreenRect(start, cur, e.shiftKey);
        const corners = [
          {x: r.x, y: r.y},
          {x: r.x + r.w, y: r.y},
          {x: r.x + r.w, y: r.y + r.h},
          {x: r.x, y: r.y + r.h},
        ];
        state.selectScreenPoints = [start, cur];
        setSelectionDraftScreenPoints(corners);
      } else {
        const r = getConstrainedScreenRect(start, cur, e.shiftKey);
        const cx = r.x + r.w * 0.5;
        const cy = r.y + r.h * 0.5;
        const rx = r.w * 0.5;
        const ry = r.h * 0.5;
        const segs = 64;
        const ellipsePts: Point2D[] = new Array(segs);
        for (let i = 0; i < segs; i++) {
          const theta = (i / segs) * Math.PI * 2;
          ellipsePts[i] = {
            x: cx + Math.cos(theta) * rx,
            y: cy + Math.sin(theta) * ry,
          };
        }
        state.selectScreenPoints = [start, cur];
        setSelectionDraftScreenPoints(ellipsePts);
      }
      return;
    }

    if (state.mode === 'draw' && state.primaryPointerId === e.pointerId) {
      const engine = engineRef.current;
      if (!engine) return;
      const nativeEvent = e.nativeEvent as PointerEvent;
      const events =
        typeof nativeEvent.getCoalescedEvents === 'function'
          ? nativeEvent.getCoalescedEvents()
          : [nativeEvent];
      const list = events.length > 0 ? events : [nativeEvent];

      for (const ev of list) {
        const worldPos = screenToWorld(
          ev.clientX,
          ev.clientY,
          viewportRef.current.vw,
          viewportRef.current.vh,
          cameraRef.current
        );
        const pressure =
          ev.pointerType === 'pen'
            ? ev.pressure
            : ev.pointerType === 'touch' && ev.pressure > 0 && ev.pressure !== 0.5
              ? ev.pressure
              : 0.65;
        engine.continueStroke(worldPos, pressure);
      }
      requestRender();
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    const state = interactionRef.current;
    const isPalmDuringPen =
      e.pointerType === 'touch' &&
      state.primaryPointerId !== null &&
      state.primaryPointerType === 'pen';
    if (!isPalmDuringPen) {
      if (e.pointerType === 'touch') {
        lastCursorRef.current.insideCanvas = false;
        lastCursorRef.current.pointerType = 'touch';
        setCanvasHoverPointer(false);
        syncBrushCursorElement();
      } else {
        const insideViewport =
          e.clientX >= 0 &&
          e.clientY >= 0 &&
          e.clientX <= viewportRef.current.vw &&
          e.clientY <= viewportRef.current.vh;
        lastCursorRef.current = {
          x: e.clientX,
          y: e.clientY,
          insideCanvas: insideViewport,
          pointerType: e.pointerType,
        };
        setCanvasHoverPointer(insideViewport);
        syncBrushCursorElement();
      }
    }

    if (state.mode === 'gesture') {
      if (getActiveTouchPointers().length < 2) {
        state.mode = 'idle';
        state.gesturePrevMid = null;
      } else {
        const metrics = getTwoTouchMetrics();
        if (metrics) {
          state.gesturePrevMid = metrics.mid;
          state.gesturePrevDist = metrics.dist;
          state.gesturePrevAngle = metrics.angle;
        }
      }
      return;
    }

    if (state.primaryPointerId !== e.pointerId) return;

    if (state.mode === 'touch-ignored') {
      // Quietly hint once per 12s only when a deliberate 1-finger drag finishes without becoming a 2-finger gesture
      if (
        e.type === 'pointerup' &&
        state.ignoredTouchMaxDist >= 14 &&
        performance.now() - lastStylusHintAtRef.current > 12000
      ) {
        lastStylusHintAtRef.current = performance.now();
        showToast('ペン専用中（指描きはドックのペンボタンをOFF）');
      }
      state.mode = 'idle';
      state.primaryPointerId = null;
      state.primaryPointerType = null;
      state.ignoredTouchStartScreen = null;
      state.ignoredTouchMaxDist = 0;
      return;
    }

    if (state.mode === 'draw') {
      engineRef.current?.endStroke();
      requestRender();
    } else if (state.mode === 'eyedropper-tap') {
      const start = state.eyedropperStartScreen;
      const moved = start
        ? Math.hypot(e.clientX - start.x, e.clientY - start.y)
        : 0;
      if (moved < 18) {
        performEyedropperPick(e.clientX, e.clientY);
      }
    } else if (state.mode === 'fill-rect' && state.fillScreenPoints.length >= 2) {
      const [a, b] = state.fillScreenPoints;
      const rx = Math.min(a.x, b.x);
      const ry = Math.min(a.y, b.y);
      const rw = Math.abs(b.x - a.x);
      const rh = Math.abs(b.y - a.y);
      if (rw > 3 && rh > 3) {
        const corners = getScreenRectWorldCorners(
          rx,
          ry,
          rw,
          rh,
          viewportRef.current.vw,
          viewportRef.current.vh,
          cameraRef.current
        );
        engineRef.current?.fillPolygon(
          activeLayerIdRef.current,
          corners,
          brushSettingsRef.current.color,
          brushSettingsRef.current.opacity
        );
        requestRender();
      }
      setFillOverlay(null);
    } else if (
      state.mode === 'fill-lasso' &&
      state.fillScreenPoints.length >= 3
    ) {
      const worldPts = state.fillScreenPoints.map((pt) =>
        screenToWorld(
          pt.x,
          pt.y,
          viewportRef.current.vw,
          viewportRef.current.vh,
          cameraRef.current
        )
      );
      engineRef.current?.fillPolygon(
        activeLayerIdRef.current,
        worldPts,
        brushSettingsRef.current.color,
        brushSettingsRef.current.opacity
      );
      requestRender();
      setFillOverlay(null);
    } else if (state.mode === 'select-draft' && state.selectStartScreen) {
      const start = state.selectStartScreen;
      const end = {x: e.clientX, y: e.clientY};
      const vwCur = viewportRef.current.vw;
      const vhCur = viewportRef.current.vh;
      const camCur = cameraRef.current;

      let worldPts: Point2D[] = [];
      let isLargeEnough = false;

      if (state.selectShape === 'lasso') {
        if (state.selectScreenPoints.length >= 3) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const p of state.selectScreenPoints) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
          }
          if (maxX - minX >= 6 && maxY - minY >= 6) {
            isLargeEnough = true;
            worldPts = state.selectScreenPoints.map((pt) =>
              screenToWorld(pt.x, pt.y, vwCur, vhCur, camCur)
            );
          }
        }
      } else if (state.selectShape === 'rect') {
        const r = getConstrainedScreenRect(start, end, e.shiftKey);
        if (r.w >= 6 && r.h >= 6) {
          isLargeEnough = true;
          worldPts = buildRectWorldPolygon(
            start,
            end,
            vwCur,
            vhCur,
            camCur,
            e.shiftKey
          );
        }
      } else {
        const r = getConstrainedScreenRect(start, end, e.shiftKey);
        if (r.w >= 6 && r.h >= 6) {
          isLargeEnough = true;
          worldPts = buildEllipseWorldPolygon(
            start,
            end,
            vwCur,
            vhCur,
            camCur,
            e.shiftKey,
            96
          );
        }
      }

      setSelectionDraftScreenPoints(null);
      if (isLargeEnough) {
        const region = createSelectionRegion(state.selectShape, worldPts);
        applySelectionState(region);
      } else {
        // Tiny click outside clears existing selection cleanly
        applySelectionState(null);
      }
    }

    state.mode = 'idle';
    state.primaryPointerId = null;
    state.primaryPointerType = null;
    state.lastPanScreen = null;
    state.eyedropperStartScreen = null;
    state.ignoredTouchStartScreen = null;
    state.ignoredTouchMaxDist = 0;
    state.fillScreenPoints = [];
    state.selectStartScreen = null;
    state.selectScreenPoints = [];
    setIsActivelyDrawing(false);
  };

  // PC Mouse Wheel Zoom (cursor-anchored) & Shift+Wheel Rotation
  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (isOverlayBlocking) {
      return;
    }
    e.preventDefault();
    const cur = cameraRef.current;

    if (e.shiftKey) {
      const deltaRad = (e.deltaY > 0 ? 1 : -1) * degToRad(6);
      updateCamera({
        ...cur,
        rotation: normalizeAngleRad(cur.rotation + deltaRad),
      });
      return;
    }

    const vw = viewportRef.current.vw;
    const vh = viewportRef.current.vh;
    const factor = Math.exp(-e.deltaY * 0.0014);
    const newZoom = clamp(cur.zoom * factor, MIN_ZOOM, MAX_ZOOM);

    // Zoom smoothly toward mouse cursor position
    const anchor = screenToWorld(e.clientX, e.clientY, vw, vh, cur);
    const dx = (e.clientX - vw / 2) / newZoom;
    const dy = (e.clientY - vh / 2) / newZoom;
    const cos = Math.cos(-cur.rotation);
    const sin = Math.sin(-cur.rotation);

    updateCamera({
      x: anchor.x - (dx * cos - dy * sin),
      y: anchor.y - (dx * sin + dy * cos),
      zoom: newZoom,
      rotation: cur.rotation,
    });
    lastCursorRef.current = {
      x: e.clientX,
      y: e.clientY,
      insideCanvas: true,
      pointerType: lastCursorRef.current.pointerType || 'mouse',
    };
    setCanvasHoverPointer(true);
    syncBrushCursorElement();
  };

  // Start crop selection flow
  const handleStartCropSelection = () => {
    setShowExportModal(false);
    setActivePopover(null);
    if (!cropRect) {
      const marginX = Math.round(viewport.vw * 0.16);
      const marginY = Math.round(viewport.vh * 0.18);
      setCropRect({
        x: marginX,
        y: marginY,
        width: Math.max(120, viewport.vw - marginX * 2),
        height: Math.max(120, viewport.vh - marginY * 2),
      });
    }
    setExportScope('selection');
    setIsSelectingCrop(true);
  };

  const dockShortcutHints = useMemo(
    () => ({
      tools: {
        pen: formatKeyBinding(shortcuts.toolPen, isMac),
        watercolor: formatKeyBinding(shortcuts.toolWatercolor, isMac),
        oil: formatKeyBinding(shortcuts.toolOil, isMac),
        spray: formatKeyBinding(shortcuts.toolSpray, isMac),
        fill: formatKeyBinding(shortcuts.toolFill, isMac),
        select: formatKeyBinding(shortcuts.toolSelect, isMac),
        eyedropper: formatKeyBinding(shortcuts.eyedropperInstant, isMac),
        eraser: formatKeyBinding(shortcuts.toolEraser, isMac),
        hand: formatKeyBinding(shortcuts.toolHand, isMac),
      },
      undo: formatKeyBinding(shortcuts.undo, isMac),
      redo: formatKeyBinding(shortcuts.redo, isMac),
      exportImage: formatKeyBinding(shortcuts.exportImage, isMac),
      toggleShortcuts: formatKeyBinding(shortcuts.toggleShortcuts, isMac),
      toggleLayers: formatKeyBinding(shortcuts.toggleLayers, isMac),
    }),
    [shortcuts, isMac]
  );

  const showBrushCursorRing =
    isCanvasHoverPointer &&
    isSizedBrushTool(activeTool) &&
    !spacePressed &&
    !isOverlayBlocking &&
    !transformSession;

  const canvasCursorClass =
    activeTool === 'hand' || spacePressed
      ? 'cursor-grab active:cursor-grabbing'
      : showBrushCursorRing
        ? 'cursor-none'
        : 'cursor-crosshair';

  return (
    <div
      className="relative w-screen h-[100dvh] overflow-hidden select-none"
      style={{backgroundColor: activeBoard?.backgroundColor ?? '#FFFFFF'}}
    >
      {/* Infinite Canvas Viewport */}
      <canvas
        ref={canvasRef}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerEnter={(e) => {
          const isHoverablePointer = e.pointerType !== 'touch';
          lastCursorRef.current = {
            x: e.clientX,
            y: e.clientY,
            insideCanvas: isHoverablePointer,
            pointerType: e.pointerType,
          };
          setCanvasHoverPointer(isHoverablePointer);
          syncBrushCursorElement();
        }}
        onPointerLeave={() => {
          lastCursorRef.current.insideCanvas = false;
          setCanvasHoverPointer(false);
          syncBrushCursorElement();
        }}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
        className={`block w-full h-full touch-canvas ${canvasCursorClass}`}
      />

      {/* Real-scale Brush Size Cursor Ring (outer ring only, zero center dot) */}
      <div
        ref={brushCursorRef}
        aria-hidden="true"
        className="fixed top-0 left-0 z-[15] rounded-full pointer-events-none border border-zinc-900/85 shadow-[0_0_0_1px_rgba(255,255,255,0.92),inset_0_0_0_0.5px_rgba(255,255,255,0.55)] will-change-[transform,width,height]"
        style={{
          opacity: 0,
          width: 0,
          height: 0,
          transform: 'translate3d(-9999px, -9999px, 0)',
        }}
      />

      {/* Live Overlay for Rect / Lasso Fill Selection */}
      {fillOverlay && (
        <svg className="fixed inset-0 z-10 pointer-events-none w-full h-full">
          {fillOverlay.mode === 'rect' && fillOverlay.points.length >= 2 && (
            <rect
              x={Math.min(fillOverlay.points[0].x, fillOverlay.points[1].x)}
              y={Math.min(fillOverlay.points[0].y, fillOverlay.points[1].y)}
              width={Math.abs(
                fillOverlay.points[1].x - fillOverlay.points[0].x
              )}
              height={Math.abs(
                fillOverlay.points[1].y - fillOverlay.points[0].y
              )}
              fill={brushSettings.color}
              fillOpacity={Math.min(0.22, brushSettings.opacity * 0.35)}
              stroke="#2563EB"
              strokeWidth={1.75}
              strokeDasharray="6 4"
            />
          )}
          {fillOverlay.mode === 'lasso' && fillOverlay.points.length >= 2 && (
            <polygon
              points={fillOverlay.points.map((p) => `${p.x},${p.y}`).join(' ')}
              fill={brushSettings.color}
              fillOpacity={Math.min(0.22, brushSettings.opacity * 0.35)}
              stroke="#2563EB"
              strokeWidth={1.75}
              strokeDasharray="6 4"
            />
          )}
        </svg>
      )}

      {/* Selection Outline, Transform Handles & Floating Edit Menu Bar */}
      {!isSelectingCrop && activeBoard && (
        <SelectionOverlay
          vw={viewport.vw}
          vh={viewport.vh}
          camera={camera}
          dockPosition={dockPosition}
          isDockCollapsed={isDockCollapsed}
          layers={activeBoard.layers}
          activeLayerId={activeLayerId}
          selectionLayerScope={selectionLayerScope}
          selectionCustomLayerIds={selectionCustomLayerIds}
          resolvedTargetLayerIds={resolvedSelectionTargetLayerIds}
          draftScreenPoints={selectionDraftScreenPoints}
          draftShape={brushSettings.selectionShape}
          activeSelection={activeSelection}
          transformSession={transformSession}
          activeTransformHandle={activeTransformHandle}
          isInteracting={isActivelyDrawing}
          onChangeSelectionLayerScope={handleChangeSelectionLayerScope}
          onToggleSelectionCustomLayer={handleToggleSelectionCustomLayer}
          onStartTransformHandle={(handle, ev) =>
            handleStartTransformHandle(handle, ev)
          }
          onEnterTransform={() => {
            handleEnterTransform('move');
          }}
          onFillSelection={handleFillSelection}
          onDuplicateSelection={() => {
            handleEnterTransform('duplicate');
          }}
          onFlipHorizontalInstant={handleFlipHorizontalInstant}
          onClearSelectionPixels={handleClearSelectionPixels}
          onDeselect={clearActiveSelection}
          onFlipHorizontal={() => handleFlipTransformAxis('x')}
          onFlipVertical={() => handleFlipTransformAxis('y')}
          onResetTransform={handleResetTransform}
          onCancelTransform={cancelActiveTransform}
          onCommitTransform={() => {
            commitActiveTransform();
          }}
        />
      )}

      {/* Unified Single-Edge Studio Dock (Other 3 Edges Completely Open) */}
      {!isSelectingCrop && activeBoard && (
        <UnifiedEdgeDock
          dockPosition={dockPosition}
          isCollapsed={isDockCollapsed}
          isActivelyDrawing={isActivelyDrawing}
          isTouchDevice={isTouchDevice}
          stylusOnlyMode={stylusOnlyMode}
          activePopover={activePopover}
          board={activeBoard}
          activeLayerId={activeLayerId}
          activeTool={activeTool}
          lastCreativeTool={lastCreativeTool}
          brushSettings={brushSettings}
          selectionLayerScope={selectionLayerScope}
          selectionCustomLayerIds={selectionCustomLayerIds}
          resolvedSelectionTargetLayerIds={resolvedSelectionTargetLayerIds}
          camera={camera}
          canUndo={canUndo}
          canRedo={canRedo}
          shortcutHints={dockShortcutHints}
          onChangeDockPosition={handleChangeDockPosition}
          onToggleCollapse={() => {
            setActivePopover(null);
            setIsDockCollapsed((v) => !v);
          }}
          onToggleStylusOnly={handleToggleStylusOnly}
          onSetActivePopover={setActivePopover}
          onSelectTool={handleSelectTool}
          onUpdateBrushSettings={handleUpdateBrushSettings}
          onChangeSelectionLayerScope={handleChangeSelectionLayerScope}
          onToggleSelectionCustomLayer={handleToggleSelectionCustomLayer}
          onFillWholeViewport={handleFillWholeViewport}
          onSelectLayer={handleSelectLayer}
          onToggleLayerVisibility={handleToggleLayerVisibility}
          onToggleLayerLock={handleToggleLayerLock}
          onChangeLayerOpacity={handleChangeLayerOpacity}
          onRenameLayer={handleRenameLayer}
          onClearLayer={handleClearLayer}
          onChangeBackgroundColor={handleChangeBackgroundColor}
          onUpdateBoardGrid={handleUpdateBoardGrid}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onZoomStep={handleZoomStep}
          onRotateStep={handleRotateStep}
          onResetRotation={handleResetRotation}
          onResetView={handleResetView}
          onOpenBoardDrawer={() => setShowBoardDrawer(true)}
          onOpenDataTransfer={() => {
            setPendingImportFile(null);
            setShowDataTransferModal(true);
          }}
          onOpenExportModal={() => {
            setExportScope('viewport');
            setShowExportModal(true);
          }}
          onOpenShortcutModal={() => setShowShortcutModal(true)}
        />
      )}

      {/* Multi-Board Offline Library Drawer */}
      <BoardLibraryDrawer
        isOpen={showBoardDrawer}
        boards={boards}
        activeBoardId={activeBoard?.id ?? ''}
        isExportingBackup={isExportingBackup}
        exportingBoardId={exportingBoardId}
        onClose={() => setShowBoardDrawer(false)}
        onSelectBoard={(id) => void handleSelectBoard(id)}
        onCreateBoard={() => void handleCreateBoard()}
        onRenameBoard={handleRenameBoard}
        onDuplicateBoard={(id) => void handleDuplicateBoard(id)}
        onDeleteBoard={(id) => void handleDeleteBoard(id)}
        onExportAllBackup={() => void handleExportAllBackup()}
        onExportBoardBackup={(id) => void handleExportBoardBackup(id)}
        onOpenDataTransfer={() => {
          setPendingImportFile(null);
          setShowDataTransferModal(true);
        }}
      />

      {/* Device-to-Device Backup Export / Import Modal */}
      <DataTransferModal
        isOpen={showDataTransferModal}
        initialFile={pendingImportFile}
        existingBoardCount={boards.length}
        isExporting={isExportingBackup}
        onClose={() => {
          setShowDataTransferModal(false);
          setPendingImportFile(null);
        }}
        onExportAll={handleExportAllBackup}
        onConfirmImport={handleConfirmImportBackup}
      />

      {/* Interactive Crop Selection Overlay */}
      {isSelectingCrop && cropRect && (
        <CropSelectionOverlay
          vw={viewport.vw}
          vh={viewport.vh}
          initialRect={cropRect}
          onConfirm={(confirmed) => {
            setCropRect(confirmed);
            setIsSelectingCrop(false);
            setExportScope('selection');
            setShowExportModal(true);
          }}
          onCancel={() => {
            setIsSelectingCrop(false);
            setShowExportModal(true);
          }}
        />
      )}

      {/* Viewport / Selection Export Modal */}
      {activeBoard && engineRef.current && (
        <ExportModal
          isOpen={showExportModal}
          boardTitle={activeBoard.title}
          backgroundColor={activeBoard.backgroundColor}
          grid={resolveBoardGridSettings(activeBoard.grid)}
          scope={exportScope}
          cropRect={cropRect}
          vw={viewport.vw}
          vh={viewport.vh}
          camera={camera}
          layers={activeBoard.layers}
          engine={engineRef.current}
          onChangeScope={setExportScope}
          onStartCropSelection={handleStartCropSelection}
          onClose={() => setShowExportModal(false)}
          onExportComplete={showToast}
        />
      )}

      {/* Transient Brush Size HUD (Keyboard Shortcut Feedback) */}
      {brushSizeHud && !toastState && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed ${
            dockPosition === 'top' && !isDockCollapsed ? 'top-[74px]' : 'top-4'
          } left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 rounded-xl bg-zinc-900/92 text-white px-3.5 py-2 text-xs font-medium shadow-lg pointer-events-none`}
        >
          <span
            className="inline-block rounded-full border border-white/70 shrink-0"
            style={{
              width: `${Math.min(24, Math.max(4, brushSizeHud.size * 0.42))}px`,
              height: `${Math.min(24, Math.max(4, brushSizeHud.size * 0.42))}px`,
              backgroundColor: brushSizeHud.isEraser
                ? '#f4f4f5'
                : brushSizeHud.color,
            }}
          />
          <span className="font-mono tabular-nums tracking-tight">
            {brushSizeHud.size}px
          </span>
        </div>
      )}

      {/* Transient Feedback Toast */}
      {toastState && (
        <div
          role="status"
          className={`fixed ${
            dockPosition === 'top' && !isDockCollapsed ? 'top-[74px]' : 'top-4'
          } left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-24px)] flex items-center gap-2 rounded-xl bg-zinc-900/95 text-white px-3.5 py-2 text-xs font-medium shadow-lg pointer-events-none`}
        >
          {toastState.swatch && (
            <span
              className="w-3.5 h-3.5 rounded-full border border-white/60 shrink-0"
              style={{backgroundColor: toastState.swatch}}
            />
          )}
          <span className={toastState.swatch ? 'font-mono' : 'leading-snug'}>
            {toastState.message}
          </span>
        </div>
      )}

      {/* Keyboard Shortcut Guide & Customizer Modal */}
      <ShortcutSettingsModal
        isOpen={showShortcutModal}
        shortcuts={shortcuts}
        isMac={isMac}
        onUpdateShortcut={handleUpdateShortcut}
        onResetDefaults={handleResetShortcuts}
        onClose={() => setShowShortcutModal(false)}
      />

      {/* Offline Status Indicator */}
      <OfflineIndicator />
    </div>
  );
}
