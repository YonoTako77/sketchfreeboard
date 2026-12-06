import {
  BoardGridSettings,
  BrushSettings,
  CameraState,
  CropRectScreen,
  DEFAULT_HISTORY_LIMIT,
  ExportFormat,
  EyedropperSource,
  GlobalPressureSettings,
  LayerConfig,
  LayerId,
  TileRecord,
  ToolType,
  normalizeHistoryLimit,
} from '../types/board';
import {PageBounds} from '../types/sketchbook';
import {
  GradientRegionReference,
  GradientScope,
  GradientShape,
  GradientStop,
  buildCanvasGradient,
  sortGradientStops,
} from '../types/gradient';
import {injectPngDpi} from './pngDpi';
import {
  loadBoardTiles,
  makeTileDbKey,
  saveTilesBatch,
} from '../storage/boardDb';

export interface CanvasTileStorageBridge {
  loadTiles: (scopeId: string) => Promise<TileRecord[]>;
  saveTilesBatch: (
    toSave: TileRecord[],
    toDeleteKeys: string[]
  ) => Promise<void>;
}
import {
  Point2D,
  TILE_SIZE,
  WorldBounds,
  clamp,
  getBoundsOfPoints,
  getScreenRectWorldCorners,
  getTileRangeForBounds,
  getVisibleWorldBounds,
  hexToRgb,
  rgbToHex,
} from './cameraMath';
import {
  SelectionRegion,
  SelectionTransform,
  boundsIntersect,
  createIdentityTransform,
  getBoundsCenter,
  transformSelectionRegion,
} from './selectionMath';
import {
  SymmetryTransform,
  applySymmetryToPoint,
  applySymmetryToTilt,
} from './rulerMath';
import {
  OneEuroPointFilter,
  StylusTiltInput,
  ZERO_STYLUS_TILT,
  computeStrokeDynamicsFactors,
  createDefaultGlobalPressureSettings,
  evaluatePressureFromSettings,
  expSmoothingAlpha,
  fillVariableWidthCapsule,
} from './strokeDynamics';
import {
  PencilDabSample,
  PencilGraphiteRenderer,
  computePencilDabSample,
} from './pencilEngine';
import {
  AirbrushDabSample,
  AirbrushRenderer,
  applyPremultipliedGaussianBlurPatch,
  computeAirbrushBlurStepDist,
  computeAirbrushDabAlpha,
  computeAirbrushPaintStepDist,
} from './airbrushEngine';
import {
  CustomBrushRecord,
  CustomBrushRuntimeAssets,
  CustomBrushStampSettings,
  usesCustomStampEngine,
} from '../types/customBrush';
import {
  CustomStampRenderer,
  StampDabSample,
  computeStampDabsForStep,
} from './customBrushEngine';

interface TileSnapshot {
  layerId: LayerId;
  tx: number;
  ty: number;
  before: ImageData | null;
  after?: ImageData | null;
}

interface HistoryEntry {
  tiles: Map<string, TileSnapshot>; // key: `${layerId}|${tx}|${ty}`
}

interface OilBristle {
  offsetNorm: number; // -1 to 1 across brush width
  widthFactor: number; // organic strand thickness multiplier
  initialLoad: number; // starting paint reservoir
  load: number; // current remaining paint reservoir
  r: number;
  g: number;
  b: number;
  prevX: number;
  prevY: number;
  shadeOffset: number; // subtle persistent tonal variation
  ridgeWeight: number; // 0..1 intensity for subtle impasto sheen
  phase: number; // slow organic sway phase
}

interface OilStrokeState {
  bristles: OilBristle[];
  angle: number;
  angleInitialized: boolean;
  prevCenterX: number;
  prevCenterY: number;
  prevRadius: number;
  distSinceSample: number;
  totalDist: number;
}

interface ActiveStrokeState {
  layerId: LayerId;
  tool: ToolType;
  settings: BrushSettings;
  globalPressure: GlobalPressureSettings;
  hasRealPressure: boolean;
  zoom: number;
  stabilizer: OneEuroPointFilter;
  lastRawWorld: Point2D;
  predictedPoints: Point2D[];
  lastWorld: Point2D;
  lastMid: Point2D;
  lastDrawnPoint: Point2D;
  lastDrawnRadius: number;
  lastDrawnOpacityFactor: number;
  lastDrawnPencilPreviewAlpha: number;
  lastDirection: Point2D;
  lastSpeedScreenPxPerSec: number;
  rawSmoothedPressure: number;
  lastPressure: number;
  lastTiltAmount: number;
  lastTiltAzimuth: number;
  hasTilt: boolean;
  lastTimestamp: number;
  totalDist: number;
  residualDist: number;
  hasMoved: boolean;
  airbrushDabCount: number;
  oilState: OilStrokeState | null;
  watercolorTiles: Map<string, HTMLCanvasElement> | null;
  inkBufferTiles: Map<string, HTMLCanvasElement> | null;
  customStamp: {
    brushId: string;
    isEraser: boolean;
    stamp: CustomBrushStampSettings;
    assets: CustomBrushRuntimeAssets;
  } | null;
  activeHistory: HistoryEntry;
}

interface StrokeCompositeCache {
  key: string;
  belowCanvas: HTMLCanvasElement;
  aboveCanvas: HTMLCanvasElement;
  hasAboveLayers: boolean;
}

export interface ClipboardSelectionData {
  sourceCanvas: HTMLCanvasElement;
  sourceBounds: WorldBounds;
  originCenter: Point2D;
  baseRegion: SelectionRegion;
  sourceBoardId: string;
  sourceTitle?: string;
  sourceMode?: 'board' | 'sketchbook' | 'external';
  sourceWidthPx: number;
  sourceHeightPx: number;
  sourceLayerCount: number;
  wasCut: boolean;
  previewDataUrl: string;
  copiedAt: number;
}

interface FloatingTransformLayerEntry {
  layerId: LayerId;
  sourceCanvas: HTMLCanvasElement;
  hasPixels: boolean;
}

interface FloatingTransformBuffer {
  layerIds: LayerId[];
  entries: Map<LayerId, FloatingTransformLayerEntry>;
  mode: 'move' | 'duplicate' | 'paste' | 'image';
  sourceBounds: WorldBounds;
  originCenter: Point2D;
  baseRegion: SelectionRegion;
  previousSelectionMask: SelectionRegion | null;
  transform: SelectionTransform;
  historyEntry: HistoryEntry;
}

function shortestAngleDelta(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function bristleHash(seed: number): number {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function tileLocalKey(tx: number, ty: number): string {
  return `${tx},${ty}`;
}

function historyTileKey(layerId: LayerId, tx: number, ty: number): string {
  return `${layerId}|${tx}|${ty}`;
}

function parseTileLocalKey(key: string): {tx: number; ty: number} {
  const [txStr, tyStr] = key.split(',');
  return {tx: Number(txStr), ty: Number(tyStr)};
}

function createTileCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = TILE_SIZE;
  c.height = TILE_SIZE;
  return c;
}

function isCanvasEmpty(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return true;
  const data = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] !== 0) return false;
  }
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return false;
  }
  return true;
}

function canvasHasVisiblePixels(canvas: HTMLCanvasElement): boolean {
  if (canvas.width <= 0 || canvas.height <= 0) return false;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return false;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] !== 0) return true;
  }
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return true;
  }
  return false;
}

function createClipboardPreviewDataUrl(
  sourceCanvas: HTMLCanvasElement
): string {
  const thumbSize = 56;
  const pad = 4;
  const inner = thumbSize - pad * 2;
  const c = document.createElement('canvas');
  c.width = thumbSize;
  c.height = thumbSize;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  const sw = Math.max(1, sourceCanvas.width);
  const sh = Math.max(1, sourceCanvas.height);
  const scale = Math.min(inner / sw, inner / sh);
  const dw = Math.max(1, sw * scale);
  const dh = Math.max(1, sh * scale);
  const dx = (thumbSize - dw) * 0.5;
  const dy = (thumbSize - dh) * 0.5;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, sw, sh, dx, dy, dw, dh);
  return c.toDataURL('image/png');
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mime, quality);
  });
}

export class InfiniteCanvasEngine {
  private boardId = '';
  private layerTiles = new Map<LayerId, Map<string, HTMLCanvasElement>>();
  private dirtyTileKeys = new Set<string>(); // `${layerId}|${tx}|${ty}`
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private historyLimit = DEFAULT_HISTORY_LIMIT;
  private activeStroke: ActiveStrokeState | null = null;
  private activeMirrorStrokes: Array<{
    stroke: ActiveStrokeState;
    transform: SymmetryTransform;
  }> = [];
  private selectionMask: SelectionRegion | null = null;
  private floatingTransform: FloatingTransformBuffer | null = null;
  private activeGradientSession: {
    layerId: LayerId;
    startWorld: Point2D;
    endWorld: Point2D;
    shape: GradientShape;
    stops: GradientStop[];
    opacity: number;
    resolvedScope: 'selection' | 'area' | 'region';
    targetBounds: WorldBounds;
    clipPolygon: Point2D[] | null;
    regionMaskCanvas: HTMLCanvasElement | null;
    regionGridBounds: WorldBounds | null;
  } | null = null;
  private gradientMaskScratchCanvas: HTMLCanvasElement | null = null;
  private pencilRenderer: PencilGraphiteRenderer;
  private airbrushRenderer: AirbrushRenderer;
  private stampRenderer: CustomStampRenderer;
  private blurPatchCanvas: HTMLCanvasElement | null = null;
  private stitchCanvas: HTMLCanvasElement | null = null;
  private strokeCompositeCache: StrokeCompositeCache | null = null;
  private viewportCtxCache = new WeakMap<
    HTMLCanvasElement,
    CanvasRenderingContext2D
  >();
  private persistTimer: number | null = null;
  private pageBounds: PageBounds | null = null;
  private worldDensityScale = 1;
  private tileStorageBridge: CanvasTileStorageBridge | null = null;
  private onHistoryChange?: () => void;
  private onDirtyChange?: () => void;

  constructor(callbacks?: {
    onHistoryChange?: () => void;
    onDirtyChange?: () => void;
    historyLimit?: number;
    pageBounds?: PageBounds | null;
    tileStorageBridge?: CanvasTileStorageBridge | null;
  }) {
    this.onHistoryChange = callbacks?.onHistoryChange;
    this.onDirtyChange = callbacks?.onDirtyChange;
    if (callbacks?.historyLimit !== undefined) {
      this.historyLimit = normalizeHistoryLimit(callbacks.historyLimit);
    }
    this.pageBounds = callbacks?.pageBounds ?? null;
    this.tileStorageBridge = callbacks?.tileStorageBridge ?? null;
    this.pencilRenderer = new PencilGraphiteRenderer();
    this.airbrushRenderer = new AirbrushRenderer();
    this.stampRenderer = new CustomStampRenderer();
    this.resetLayerMaps();
  }

  public setPageBounds(bounds: PageBounds | null): void {
    this.pageBounds = bounds
      ? {
          width: Math.max(1, Math.round(bounds.width)),
          height: Math.max(1, Math.round(bounds.height)),
        }
      : null;
    this.strokeCompositeCache = null;
  }

  public getPageBounds(): PageBounds | null {
    return this.pageBounds;
  }

  public setWorldDensityScale(scale: number): void {
    const next =
      Number.isFinite(scale) && scale > 0 ? Math.max(0.5, Math.min(4, scale)) : 1;
    if (this.worldDensityScale !== next) {
      this.worldDensityScale = next;
      this.strokeCompositeCache = null;
    }
  }

  public setTileStorageBridge(bridge: CanvasTileStorageBridge | null): void {
    this.tileStorageBridge = bridge;
  }

  public invalidateCustomBrushCache(brushId: string): void {
    this.stampRenderer.invalidateBrushCache(brushId);
  }

  public invalidateCompositeCache(): void {
    this.strokeCompositeCache = null;
  }

  private resetLayerMaps(): void {
    for (const tileMap of this.layerTiles.values()) {
      for (const canvas of tileMap.values()) {
        canvas.width = 0;
        canvas.height = 0;
      }
      tileMap.clear();
    }
    this.layerTiles.clear();
    this.strokeCompositeCache = null;
  }

  private ensureLayerMap(layerId: LayerId): Map<string, HTMLCanvasElement> {
    let map = this.layerTiles.get(layerId);
    if (!map) {
      map = new Map();
      this.layerTiles.set(layerId, map);
    }
    return map;
  }

  public getBoardId(): string {
    return this.boardId;
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public getUndoCount(): number {
    return this.undoStack.length;
  }

  public getRedoCount(): number {
    return this.redoStack.length;
  }

  public getHistoryLimit(): number {
    return this.historyLimit;
  }

  public setHistoryLimit(limit: number): void {
    const next = normalizeHistoryLimit(limit);
    this.historyLimit = next;
    let trimmed = false;
    if (this.undoStack.length > next) {
      this.undoStack.splice(0, this.undoStack.length - next);
      trimmed = true;
    }
    if (this.redoStack.length > next) {
      this.redoStack.splice(0, this.redoStack.length - next);
      trimmed = true;
    }
    if (trimmed) {
      this.onHistoryChange?.();
    }
  }

  public schedulePersistNow(): void {
    if (this.dirtyTileKeys.size > 0) {
      this.schedulePersist();
    }
  }

  public getTileCount(): number {
    let count = 0;
    for (const map of this.layerTiles.values()) {
      count += map.size;
    }
    return count;
  }

  public async loadBoard(boardId: string): Promise<void> {
    if (this.boardId && this.dirtyTileKeys.size > 0) {
      await this.flushDirtyTiles();
    }

    this.boardId = boardId;
    this.resetLayerMaps();
    this.dirtyTileKeys.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.activeStroke = null;
    this.selectionMask = null;
    this.floatingTransform = null;
    this.activeGradientSession = null;
    this.onHistoryChange?.();

    const records = this.tileStorageBridge
      ? await this.tileStorageBridge.loadTiles(boardId)
      : await loadBoardTiles(boardId);
    await Promise.all(
      records.map(async (rec) => {
        try {
          const bitmap = await createImageBitmap(rec.blob);
          const canvas = createTileCanvas();
          const ctx = canvas.getContext('2d', {willReadFrequently: true});
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0);
          }
          bitmap.close();
          const layerMap = this.ensureLayerMap(rec.layerId);
          layerMap.set(tileLocalKey(rec.tx, rec.ty), canvas);
        } catch {
          // Ignore corrupted tile blob gracefully
        }
      })
    );
  }

  private getOrCreateTile(
    layerId: LayerId,
    tx: number,
    ty: number
  ): HTMLCanvasElement {
    const layerMap = this.ensureLayerMap(layerId);
    const key = tileLocalKey(tx, ty);
    let tile = layerMap.get(key);
    if (!tile) {
      tile = createTileCanvas();
      layerMap.set(key, tile);
    }
    return tile;
  }

  private snapshotTileForHistory(
    entry: HistoryEntry,
    layerId: LayerId,
    tx: number,
    ty: number
  ): void {
    const hKey = historyTileKey(layerId, tx, ty);
    if (entry.tiles.has(hKey)) return;

    const existing = this.layerTiles.get(layerId)?.get(tileLocalKey(tx, ty));
    let before: ImageData | null = null;
    if (existing) {
      const ctx = existing.getContext('2d', {willReadFrequently: true});
      if (ctx) {
        before = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
      }
    }
    entry.tiles.set(hKey, {layerId, tx, ty, before});
  }

  private finalizeHistoryEntry(entry: HistoryEntry): void {
    if (entry.tiles.size === 0) return;

    for (const snap of entry.tiles.values()) {
      const tile = this.layerTiles
        .get(snap.layerId)
        ?.get(tileLocalKey(snap.tx, snap.ty));
      if (tile) {
        const ctx = tile.getContext('2d', {willReadFrequently: true});
        snap.after = ctx
          ? ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE)
          : null;
      } else {
        snap.after = null;
      }
      this.dirtyTileKeys.add(historyTileKey(snap.layerId, snap.tx, snap.ty));
    }

    this.undoStack.push(entry);
    if (this.undoStack.length > this.historyLimit) {
      this.undoStack.splice(0, this.undoStack.length - this.historyLimit);
    }
    this.redoStack = [];
    this.onHistoryChange?.();
    this.schedulePersist();
  }

  private rollbackHistoryEntry(entry: HistoryEntry): void {
    for (const snap of entry.tiles.values()) {
      const layerMap = this.ensureLayerMap(snap.layerId);
      const lKey = tileLocalKey(snap.tx, snap.ty);
      if (snap.before) {
        const tile = this.getOrCreateTile(snap.layerId, snap.tx, snap.ty);
        const ctx = tile.getContext('2d', {willReadFrequently: true});
        ctx?.putImageData(snap.before, 0, 0);
      } else {
        layerMap.delete(lKey);
      }
    }
  }

  public hasActiveStroke(): boolean {
    return this.activeStroke !== null;
  }

  public undo(options?: {deferPersist?: boolean}): boolean {
    if (this.activeStroke) {
      this.endStroke();
    }
    const entry = this.undoStack.pop();
    if (!entry) return false;

    for (const snap of entry.tiles.values()) {
      const layerMap = this.ensureLayerMap(snap.layerId);
      const lKey = tileLocalKey(snap.tx, snap.ty);
      if (snap.before) {
        const tile = this.getOrCreateTile(snap.layerId, snap.tx, snap.ty);
        const ctx = tile.getContext('2d', {willReadFrequently: true});
        ctx?.putImageData(snap.before, 0, 0);
      } else {
        layerMap.delete(lKey);
      }
      this.dirtyTileKeys.add(historyTileKey(snap.layerId, snap.tx, snap.ty));
    }

    this.redoStack.push(entry);
    if (this.redoStack.length > this.historyLimit) {
      this.redoStack.splice(0, this.redoStack.length - this.historyLimit);
    }
    this.onHistoryChange?.();
    if (!options?.deferPersist) {
      this.schedulePersist();
    }
    return true;
  }

  public redo(options?: {deferPersist?: boolean}): boolean {
    if (this.activeStroke) {
      this.endStroke();
    }
    const entry = this.redoStack.pop();
    if (!entry) return false;

    for (const snap of entry.tiles.values()) {
      const layerMap = this.ensureLayerMap(snap.layerId);
      const lKey = tileLocalKey(snap.tx, snap.ty);
      if (snap.after) {
        const tile = this.getOrCreateTile(snap.layerId, snap.tx, snap.ty);
        const ctx = tile.getContext('2d', {willReadFrequently: true});
        ctx?.putImageData(snap.after, 0, 0);
      } else {
        layerMap.delete(lKey);
      }
      this.dirtyTileKeys.add(historyTileKey(snap.layerId, snap.tx, snap.ty));
    }

    this.undoStack.push(entry);
    if (this.undoStack.length > this.historyLimit) {
      this.undoStack.splice(0, this.undoStack.length - this.historyLimit);
    }
    this.onHistoryChange?.();
    if (!options?.deferPersist) {
      this.schedulePersist();
    }
    return true;
  }

  public clearLayer(layerId: LayerId): void {
    if (this.activeStroke) {
      this.endStroke();
    }
    const layerMap = this.layerTiles.get(layerId);
    if (!layerMap || layerMap.size === 0) return;

    const entry: HistoryEntry = {tiles: new Map()};
    for (const key of Array.from(layerMap.keys())) {
      const {tx, ty} = parseTileLocalKey(key);
      this.snapshotTileForHistory(entry, layerId, tx, ty);
      layerMap.delete(key);
    }
    this.finalizeHistoryEntry(entry);
  }

  public hasLayerPixels(layerId: LayerId): boolean {
    const layerMap = this.layerTiles.get(layerId);
    if (!layerMap || layerMap.size === 0) return false;
    for (const tile of layerMap.values()) {
      if (!isCanvasEmpty(tile)) {
        return true;
      }
    }
    return false;
  }

  public hasAnyPixels(): boolean {
    for (const layerMap of this.layerTiles.values()) {
      for (const tile of layerMap.values()) {
        if (!isCanvasEmpty(tile)) return true;
      }
    }
    return false;
  }

  public getTotalActiveTileCount(): number {
    let total = 0;
    for (const layerMap of this.layerTiles.values()) {
      total += layerMap.size;
    }
    return total;
  }

  public deleteLayerTiles(layerId: LayerId): void {
    if (this.activeStroke?.layerId === layerId) {
      this.activeStroke = null;
    }
    if (this.activeGradientSession?.layerId === layerId) {
      this.activeGradientSession = null;
    }
    this.layerTiles.delete(layerId);

    const prefix = `${layerId}|`;
    for (const key of Array.from(this.dirtyTileKeys)) {
      if (key.startsWith(prefix)) {
        this.dirtyTileKeys.delete(key);
      }
    }

    const purgeStack = (stack: HistoryEntry[]): HistoryEntry[] => {
      const next: HistoryEntry[] = [];
      for (const entry of stack) {
        for (const [hKey, snap] of Array.from(entry.tiles.entries())) {
          if (snap.layerId === layerId) {
            entry.tiles.delete(hKey);
          }
        }
        if (entry.tiles.size > 0) {
          next.push(entry);
        }
      }
      return next;
    };

    this.undoStack = purgeStack(this.undoStack);
    this.redoStack = purgeStack(this.redoStack);
    this.onHistoryChange?.();
  }

  private sampleLayerPixel(
    layerId: LayerId,
    wx: number,
    wy: number
  ): {r: number; g: number; b: number; a: number} | null {
    const tx = Math.floor(wx / TILE_SIZE);
    const ty = Math.floor(wy / TILE_SIZE);
    const tile = this.layerTiles.get(layerId)?.get(tileLocalKey(tx, ty));
    if (!tile) return null;

    const lx = clamp(Math.floor(wx - tx * TILE_SIZE), 0, TILE_SIZE - 1);
    const ly = clamp(Math.floor(wy - ty * TILE_SIZE), 0, TILE_SIZE - 1);
    const ctx = tile.getContext('2d', {willReadFrequently: true});
    if (!ctx) return null;
    const data = ctx.getImageData(lx, ly, 1, 1).data;
    return {r: data[0], g: data[1], b: data[2], a: data[3]};
  }

  /**
   * Batched per-tile bounding-box readback so multi-bristle oil sampling
   * executes at most 1 getImageData per touched tile instead of N separate calls.
   */
  private sampleLayerPixelsBatch(
    layerId: LayerId,
    points: Point2D[]
  ): Array<{r: number; g: number; b: number; a: number} | null> {
    const results: Array<{r: number; g: number; b: number; a: number} | null> =
      new Array(points.length).fill(null);
    const layerMap = this.layerTiles.get(layerId);
    if (!layerMap || layerMap.size === 0 || points.length === 0) {
      return results;
    }

    const tileGroups = new Map<
      string,
      Array<{index: number; lx: number; ly: number}>
    >();

    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const tx = Math.floor(p.x / TILE_SIZE);
      const ty = Math.floor(p.y / TILE_SIZE);
      const key = tileLocalKey(tx, ty);
      if (!layerMap.has(key)) continue;

      const lx = clamp(Math.floor(p.x - tx * TILE_SIZE), 0, TILE_SIZE - 1);
      const ly = clamp(Math.floor(p.y - ty * TILE_SIZE), 0, TILE_SIZE - 1);
      let group = tileGroups.get(key);
      if (!group) {
        group = [];
        tileGroups.set(key, group);
      }
      group.push({index: i, lx, ly});
    }

    for (const [key, group] of tileGroups.entries()) {
      const tile = layerMap.get(key);
      if (!tile) continue;
      const ctx = tile.getContext('2d', {willReadFrequently: true});
      if (!ctx) continue;

      let minX = TILE_SIZE;
      let minY = TILE_SIZE;
      let maxX = 0;
      let maxY = 0;
      for (const item of group) {
        if (item.lx < minX) minX = item.lx;
        if (item.ly < minY) minY = item.ly;
        if (item.lx > maxX) maxX = item.lx;
        if (item.ly > maxY) maxY = item.ly;
      }

      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      const data = ctx.getImageData(minX, minY, w, h).data;

      for (const item of group) {
        const off = ((item.ly - minY) * w + (item.lx - minX)) * 4;
        results[item.index] = {
          r: data[off],
          g: data[off + 1],
          b: data[off + 2],
          a: data[off + 3],
        };
      }
    }

    return results;
  }

  private createOilStrokeState(
    layerId: LayerId,
    settings: BrushSettings,
    worldPos: Point2D,
    initialRadius: number
  ): OilStrokeState {
    const count = clamp(Math.round(initialRadius * 0.95), 7, 22);
    const baseRgb = hexToRgb(settings.color);
    const mix = clamp(settings.oilMix ?? 0.58, 0, 1);
    const bristles: OilBristle[] = [];

    // Sample a small organic cluster at stroke origin to seed initial wet colors
    const samplePts: Point2D[] = [];
    const meta: Array<{
      offsetNorm: number;
      widthFactor: number;
      initialLoad: number;
      shadeOffset: number;
      ridgeWeight: number;
      phase: number;
    }> = [];

    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const h1 = bristleHash(i * 3.17 + 1.1);
      const h2 = bristleHash(i * 7.43 + 2.7);
      const h3 = bristleHash(i * 11.29 + 5.3);

      const baseNorm = (t - 0.5) * 1.84;
      const offsetNorm = clamp(baseNorm + (h1 - 0.5) * 0.14, -0.96, 0.96);
      const centerWeight = 1 - Math.abs(offsetNorm) * 0.35;
      const widthFactor = (0.76 + h2 * 0.48) * (0.88 + centerWeight * 0.22);
      const initialLoad = clamp(0.8 + centerWeight * 0.22 + (h3 - 0.5) * 0.12, 0.68, 1.06);
      const shadeOffset = ((i % 3) - 1) * 4.5 + (h2 - 0.5) * 5;
      const ridgeWeight = h3 > 0.42 ? 0.5 + h3 * 0.5 : 0;
      const phase = h1 * Math.PI * 2;

      meta.push({
        offsetNorm,
        widthFactor,
        initialLoad,
        shadeOffset,
        ridgeWeight,
        phase,
      });

      const sampleAngle = t * Math.PI * 2;
      const sampleR = Math.abs(offsetNorm) * initialRadius * 0.65;
      samplePts.push({
        x: worldPos.x + Math.cos(sampleAngle) * sampleR,
        y: worldPos.y + Math.sin(sampleAngle) * sampleR,
      });
    }

    const sampled = this.sampleLayerPixelsBatch(layerId, samplePts);

    for (let i = 0; i < count; i++) {
      const m = meta[i];
      const s = sampled[i];
      let r = baseRgb.r;
      let g = baseRgb.g;
      let b = baseRgb.b;

      if (s && s.a > 12 && mix > 0) {
        const pickup = clamp(mix * 0.48 * (s.a / 255), 0, 0.58);
        r = r * (1 - pickup) + s.r * pickup;
        g = g * (1 - pickup) + s.g * pickup;
        b = b * (1 - pickup) + s.b * pickup;
      }

      bristles.push({
        offsetNorm: m.offsetNorm,
        widthFactor: m.widthFactor,
        initialLoad: m.initialLoad,
        load: m.initialLoad,
        r,
        g,
        b,
        prevX: worldPos.x,
        prevY: worldPos.y,
        shadeOffset: m.shadeOffset,
        ridgeWeight: m.ridgeWeight,
        phase: m.phase,
      });
    }

    return {
      bristles,
      angle: 0,
      angleInitialized: false,
      prevCenterX: worldPos.x,
      prevCenterY: worldPos.y,
      prevRadius: initialRadius,
      distSinceSample: 0,
      totalDist: 0,
    };
  }

  private renderOilInitialTouch(
    stroke: ActiveStrokeState,
    x: number,
    y: number,
    radius: number
  ): void {
    const oil = stroke.oilState;
    if (!oil) return;

    let avgR = 0;
    let avgG = 0;
    let avgB = 0;
    for (const b of oil.bristles) {
      avgR += b.r;
      avgG += b.g;
      avgB += b.b;
    }
    const n = Math.max(1, oil.bristles.length);
    const rCol = Math.round(avgR / n);
    const gCol = Math.round(avgG / n);
    const bCol = Math.round(avgB / n);
    const touchR = Math.max(1.2, radius * 0.96);
    const pad = touchR + 2;

    this.drawAcrossTiles(
      stroke.layerId,
      {minX: x - pad, minY: y - pad, maxX: x + pad, maxY: y + pad},
      stroke.activeHistory,
      null,
      (ctx) => {
        const grad = ctx.createRadialGradient(x, y, touchR * 0.1, x, y, touchR);
        const coreAlpha = clamp(stroke.settings.opacity * 0.72, 0.16, 0.88);
        const midAlpha = clamp(stroke.settings.opacity * 0.56, 0.12, 0.74);
        grad.addColorStop(0, `rgba(${rCol},${gCol},${bCol},${coreAlpha})`);
        grad.addColorStop(0.72, `rgba(${rCol},${gCol},${bCol},${midAlpha})`);
        grad.addColorStop(1, `rgba(${rCol},${gCol},${bCol},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, touchR, 0, Math.PI * 2);
        ctx.fill();
      }
    );
  }

  private advanceOilStroke(
    stroke: ActiveStrokeState,
    x: number,
    y: number,
    curvedPressure: number,
    taperFactor = 1
  ): void {
    const oil = stroke.oilState;
    if (!oil) return;

    const dx = x - oil.prevCenterX;
    const dy = y - oil.prevCenterY;
    const stepLen = Math.hypot(dx, dy);
    if (stepLen < 0.15) return;

    const {settings, layerId, activeHistory} = stroke;
    const {sizeFactor} = computeStrokeDynamicsFactors({
      curvedPressure,
      hasRealPressure: stroke.hasRealPressure,
      pressureEnabled: settings.pressureEnabled,
      pressureSizeEnabled: settings.pressureSizeEnabled,
      pressureMinSize: settings.pressureMinSize,
      pressureOpacityEnabled: false,
      pressureMinOpacity: settings.pressureMinOpacity,
      taperFactor,
      taperEnabled: settings.taperEnabled,
    });
    const radius = Math.max(0.85, settings.size * 0.5 * sizeFactor);

    oil.totalDist += stepLen;
    oil.distSinceSample += stepLen;

    const targetAngle = Math.atan2(dy, dx);
    if (!oil.angleInitialized) {
      oil.angle = targetAngle;
      oil.angleInitialized = true;
      const initPerpX = -Math.sin(oil.angle);
      const initPerpY = Math.cos(oil.angle);
      const initSpread = oil.prevRadius * 0.92;
      for (const b of oil.bristles) {
        b.prevX = oil.prevCenterX + initPerpX * (b.offsetNorm * initSpread);
        b.prevY = oil.prevCenterY + initPerpY * (b.offsetNorm * initSpread);
      }
    } else {
      // Smooth exponential angular inertia so curved strokes flex like real bristles
      const damping = clamp(stepLen / Math.max(4.5, radius * 0.72), 0.14, 0.42);
      oil.angle += shortestAngleDelta(oil.angle, targetAngle) * damping;
    }

    const fwdX = Math.cos(oil.angle);
    const fwdY = Math.sin(oil.angle);
    const perpX = -fwdY;
    const perpY = fwdX;
    const spread = radius * 0.92;

    const bristles = oil.bristles;
    const count = bristles.length;
    const nextPositions: Point2D[] = new Array(count);

    for (let i = 0; i < count; i++) {
      const b = bristles[i];
      const sway =
        Math.sin(oil.totalDist * 0.018 + b.phase) * radius * 0.032;
      const off = b.offsetNorm * spread + sway;
      nextPositions[i] = {
        x: x + perpX * off,
        y: y + perpY * off,
      };
    }

    // 1) Batched per-bristle wet color pickup + gentle lateral blending
    const mixStrength = clamp(settings.oilMix ?? 0.58, 0, 1);
    const oilLoad = clamp(settings.oilLoad ?? 0.72, 0.1, 1);
    const sampleInterval = Math.max(1.5, radius * 0.18);

    if (oil.distSinceSample >= sampleInterval) {
      oil.distSinceSample = 0;
      const lookahead = clamp(radius * 0.22, 1.5, 4.5);
      const samplePts: Point2D[] = new Array(count);
      for (let i = 0; i < count; i++) {
        samplePts[i] = {
          x: nextPositions[i].x + fwdX * lookahead,
          y: nextPositions[i].y + fwdY * lookahead,
        };
      }

      const sampled = this.sampleLayerPixelsBatch(layerId, samplePts);
      const baseRgb = hexToRgb(settings.color);

      for (let i = 0; i < count; i++) {
        const b = bristles[i];
        const s = sampled[i];
        if (s && s.a > 10 && mixStrength > 0) {
          const alphaFrac = s.a / 255;
          const pickup = clamp(mixStrength * 0.44 * alphaFrac, 0, 0.56);
          b.r = b.r * (1 - pickup) + s.r * pickup;
          b.g = b.g * (1 - pickup) + s.g * pickup;
          b.b = b.b * (1 - pickup) + s.b * pickup;
          // Wet underpaint lubricates bristles slightly
          b.load = Math.min(
            b.initialLoad,
            b.load + 0.024 * mixStrength * alphaFrac
          );
        } else {
          // Gentle recharge toward selected color inversely weighted by mix strength
          const recharge =
            (1 - mixStrength * 0.85) * 0.055 * clamp(b.load, 0.12, 1);
          b.r = b.r * (1 - recharge) + baseRgb.r * recharge;
          b.g = b.g * (1 - recharge) + baseRgb.g * recharge;
          b.b = b.b * (1 - recharge) + baseRgb.b * recharge;
        }
      }

      // Subtle lateral diffusion between adjacent bristles for buttery creamy streaks
      if (count >= 3) {
        const tmpR = new Float32Array(count);
        const tmpG = new Float32Array(count);
        const tmpB = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          tmpR[i] = bristles[i].r;
          tmpG[i] = bristles[i].g;
          tmpB[i] = bristles[i].b;
        }
        const lat = 0.065;
        const self = 1 - lat * 2;
        for (let i = 1; i < count - 1; i++) {
          bristles[i].r =
            tmpR[i] * self + tmpR[i - 1] * lat + tmpR[i + 1] * lat;
          bristles[i].g =
            tmpG[i] * self + tmpG[i - 1] * lat + tmpG[i + 1] * lat;
          bristles[i].b =
            tmpB[i] * self + tmpB[i - 1] * lat + tmpB[i + 1] * lat;
        }
      }
    }

    // 2) Paint load / stretch depletion (outer strands naturally dry slightly sooner)
    const stretchLen =
      (140 + Math.pow(oilLoad, 1.85) * 2600) * clamp(radius / 12, 0.65, 2.4);
    const minLoadFloor = 0.06 + mixStrength * 0.22;
    let avgR = 0;
    let avgG = 0;
    let avgB = 0;
    let avgLoad = 0;

    for (let i = 0; i < count; i++) {
      const b = bristles[i];
      const edgeDryFactor = 1 + Math.abs(b.offsetNorm) * 1.15;
      b.load = Math.max(
        minLoadFloor,
        b.load - (stepLen / stretchLen) * edgeDryFactor
      );
      avgR += b.r;
      avgG += b.g;
      avgB += b.b;
      avgLoad += b.load;
    }
    avgR = Math.round(avgR / count);
    avgG = Math.round(avgG / count);
    avgB = Math.round(avgB / count);
    avgLoad = clamp(avgLoad / count, 0, 1);

    // 3) 3-Layer Continuous Creamy Ribbon Rendering
    const pad = Math.max(radius, oil.prevRadius) * 1.38 + 3;
    const minX = Math.min(oil.prevCenterX, x) - pad;
    const maxX = Math.max(oil.prevCenterX, x) + pad;
    const minY = Math.min(oil.prevCenterY, y) - pad;
    const maxY = Math.max(oil.prevCenterY, y) + pad;

    const prevCX = oil.prevCenterX;
    const prevCY = oil.prevCenterY;
    const strandBaseWidth = (radius * 2.18) / count;
    const drawSheen = radius >= 3.5;
    const ridgeShift = clamp(radius * 0.045, 0.5, 1.35);
    // Fixed soft upper-left studio light direction (-0.707, -0.707)
    const hiDx = -0.707 * ridgeShift;
    const hiDy = -0.707 * ridgeShift;

    this.drawAcrossTiles(
      layerId,
      {minX, minY, maxX, maxY},
      activeHistory,
      null,
      (ctx) => {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Layer A: Soft unified creamy paint body (eliminates gaps between bristles)
        ctx.globalAlpha = clamp(settings.opacity * 0.24 * avgLoad, 0.03, 0.36);
        ctx.strokeStyle = `rgb(${avgR},${avgG},${avgB})`;
        ctx.lineWidth = Math.max(1.4, radius * 1.72 * (0.65 + 0.35 * avgLoad));
        ctx.beginPath();
        ctx.moveTo(prevCX, prevCY);
        ctx.lineTo(x, y);
        ctx.stroke();

        // Layer B: Continuous per-bristle wet color ribbons
        for (let i = 0; i < count; i++) {
          const b = bristles[i];
          const np = nextPositions[i];
          const loadVis = clamp(b.load, 0, 1);
          const edgeSoft = 1 - Math.abs(b.offsetNorm) * 0.22;
          const strandW = Math.max(
            1.0,
            strandBaseWidth * b.widthFactor * (0.42 + 0.58 * loadVis)
          );
          const rCol = clamp(Math.round(b.r + b.shadeOffset * 0.45), 0, 255);
          const gCol = clamp(Math.round(b.g + b.shadeOffset * 0.45), 0, 255);
          const bCol = clamp(Math.round(b.b + b.shadeOffset * 0.45), 0, 255);

          ctx.globalAlpha = clamp(
            settings.opacity * (0.26 + 0.56 * loadVis) * edgeSoft,
            0.04,
            0.88
          );
          ctx.strokeStyle = `rgb(${rCol},${gCol},${bCol})`;
          ctx.lineWidth = strandW;
          ctx.beginPath();
          ctx.moveTo(b.prevX, b.prevY);
          ctx.lineTo(np.x, np.y);
          ctx.stroke();
        }

        // Layer C: Whisper-soft directional impasto ridge highlight & trough shadow
        if (drawSheen) {
          for (let i = 0; i < count; i++) {
            const b = bristles[i];
            if (b.ridgeWeight <= 0 || b.load < 0.32) continue;
            const np = nextPositions[i];
            const ridgeW = Math.max(
              0.7,
              strandBaseWidth * b.widthFactor * 0.34
            );

            // Soft shadow trough opposite the light
            ctx.globalAlpha = clamp(
              settings.opacity * 0.042 * b.load * b.ridgeWeight,
              0.008,
              0.048
            );
            ctx.strokeStyle = 'rgb(14,14,20)';
            ctx.lineWidth = ridgeW;
            ctx.beginPath();
            ctx.moveTo(b.prevX - hiDx, b.prevY - hiDy);
            ctx.lineTo(np.x - hiDx, np.y - hiDy);
            ctx.stroke();

            // Soft lit paint ridge toward upper-left light
            ctx.globalAlpha = clamp(
              settings.opacity * 0.065 * b.load * b.ridgeWeight,
              0.01,
              0.072
            );
            ctx.strokeStyle = 'rgb(255,255,255)';
            ctx.lineWidth = ridgeW;
            ctx.beginPath();
            ctx.moveTo(b.prevX + hiDx, b.prevY + hiDy);
            ctx.lineTo(np.x + hiDx, np.y + hiDy);
            ctx.stroke();
          }
        }
      }
    );

    // Advance bristle & center history coordinates
    for (let i = 0; i < count; i++) {
      bristles[i].prevX = nextPositions[i].x;
      bristles[i].prevY = nextPositions[i].y;
    }
    oil.prevCenterX = x;
    oil.prevCenterY = y;
    oil.prevRadius = radius;
  }

  /**
   * Samples exact color at a world coordinate directly from sparse tiles.
   * - 'all': Composites all visible fixed layers over the board's backgroundColor.
   * - 'active': Samples only the active layer; returns null on transparent pixels.
   */
  public pickColorAt(
    worldPos: Point2D,
    source: EyedropperSource,
    activeLayerId: LayerId,
    layers: LayerConfig[],
    backgroundColor = '#FFFFFF'
  ): string | null {
    if (source === 'active') {
      const activeLayer = layers.find((l) => l.id === activeLayerId);
      if (!activeLayer || !activeLayer.visible || activeLayer.opacity <= 0) {
        return null;
      }
      const sampled = this.sampleLayerPixel(
        activeLayerId,
        worldPos.x,
        worldPos.y
      );
      if (!sampled || sampled.a === 0) {
        return null;
      }
      return rgbToHex(sampled.r, sampled.g, sampled.b);
    }

    // All visible layers composited over the board's current paper background color
    const bg = hexToRgb(backgroundColor);
    let outR = bg.r;
    let outG = bg.g;
    let outB = bg.b;

    for (const layer of layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      const sampled = this.sampleLayerPixel(layer.id, worldPos.x, worldPos.y);
      if (!sampled || sampled.a === 0) continue;
      const effA = clamp((sampled.a / 255) * layer.opacity, 0, 1);
      outR = sampled.r * effA + outR * (1 - effA);
      outG = sampled.g * effA + outG * (1 - effA);
      outB = sampled.b * effA + outB * (1 - effA);
    }

    return rgbToHex(outR, outG, outB);
  }

  private applyPolygonClip(
    ctx: CanvasRenderingContext2D,
    points: Point2D[]
  ): void {
    if (points.length < 3) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.closePath();
    ctx.clip();
  }

  public setSelectionMask(region: SelectionRegion | null): void {
    this.selectionMask = region;
  }

  public hasFloatingTransform(): boolean {
    return this.floatingTransform !== null;
  }

  /**
   * Acquires and reuses an offscreen scratch canvas sized to hold at least
   * reqW x reqH pixels without reallocating every frame. Shrinks back down
   * when drastically oversized to keep mobile GPU memory usage low.
   */
  private acquireStitchCanvas(
    reqW: number,
    reqH: number
  ): HTMLCanvasElement | null {
    const safeW = Math.max(1, Math.ceil(reqW));
    const safeH = Math.max(1, Math.ceil(reqH));
    if (!this.stitchCanvas) {
      this.stitchCanvas = document.createElement('canvas');
      this.stitchCanvas.width = safeW;
      this.stitchCanvas.height = safeH;
      return this.stitchCanvas;
    }

    const curW = this.stitchCanvas.width;
    const curH = this.stitchCanvas.height;
    const needsGrow = curW < safeW || curH < safeH;
    const drasticallyOversized =
      (curW > 1536 && curW > safeW * 2.5) ||
      (curH > 1536 && curH > safeH * 2.5);

    if (needsGrow || drasticallyOversized) {
      this.stitchCanvas.width = safeW;
      this.stitchCanvas.height = safeH;
    }
    return this.stitchCanvas;
  }

  /**
   * Composites all visible tiles of a tile map onto `ctx` without 512px
   * tile-boundary seams or semi-transparent double-blending.
   *
   * - 0 visible tiles: no-op
   * - 1 visible tile: fast direct draw
   * - 2+ visible tiles: stitches tiles at exact integer grid coordinates
   *   (zero rotation, zero subpixel offset, power-of-2 integer tile step)
   *   onto a reusable scratch canvas, then blits once under the active
   *   camera/scale/rotation/opacity transform.
   */
  private drawTileMapSeamless(
    ctx: CanvasRenderingContext2D,
    tileMap: Map<string, HTMLCanvasElement> | null | undefined,
    range: {minTx: number; maxTx: number; minTy: number; maxTy: number},
    options?: {
      maxStitchDim?: number;
      desiredScreenScale?: number;
    }
  ): void {
    if (!tileMap || tileMap.size === 0) return;

    const {minTx, maxTx, minTy, maxTy} = range;
    if (minTx > maxTx || minTy > maxTy) return;

    const visibleTiles: Array<{tx: number; ty: number; tile: HTMLCanvasElement}> =
      [];
    let usedMinTx = Infinity;
    let usedMaxTx = -Infinity;
    let usedMinTy = Infinity;
    let usedMaxTy = -Infinity;

    const rangeCells = (maxTx - minTx + 1) * (maxTy - minTy + 1);
    if (tileMap.size <= rangeCells) {
      for (const [key, tile] of tileMap.entries()) {
        const {tx, ty} = parseTileLocalKey(key);
        if (tx < minTx || tx > maxTx || ty < minTy || ty > maxTy) continue;
        visibleTiles.push({tx, ty, tile});
        if (tx < usedMinTx) usedMinTx = tx;
        if (tx > usedMaxTx) usedMaxTx = tx;
        if (ty < usedMinTy) usedMinTy = ty;
        if (ty > usedMaxTy) usedMaxTy = ty;
      }
    } else {
      for (let ty = minTy; ty <= maxTy; ty++) {
        for (let tx = minTx; tx <= maxTx; tx++) {
          const tile = tileMap.get(tileLocalKey(tx, ty));
          if (!tile) continue;
          visibleTiles.push({tx, ty, tile});
          if (tx < usedMinTx) usedMinTx = tx;
          if (tx > usedMaxTx) usedMaxTx = tx;
          if (ty < usedMinTy) usedMinTy = ty;
          if (ty > usedMaxTy) usedMaxTy = ty;
        }
      }
    }

    if (visibleTiles.length === 0) return;

    // Fast path: a single visible tile has no internal seams
    if (visibleTiles.length === 1) {
      const only = visibleTiles[0];
      ctx.drawImage(only.tile, only.tx * TILE_SIZE, only.ty * TILE_SIZE);
      return;
    }

    const cols = usedMaxTx - usedMinTx + 1;
    const rows = usedMaxTy - usedMinTy + 1;
    const maxStitchDim = options?.maxStitchDim ?? 2560;
    const desiredScreenScale = options?.desiredScreenScale;

    // Pick exact power-of-2 integer divisor (1, 2, 4, 8, 16, 32) so tileStep is
    // always an integer (512, 256, 128, 64, 32, 16) with zero subpixel gaps.
    let div = 1;
    while (
      div < 32 &&
      (cols * (TILE_SIZE / div) > maxStitchDim ||
        rows * (TILE_SIZE / div) > maxStitchDim)
    ) {
      div *= 2;
    }

    if (desiredScreenScale && desiredScreenScale > 0) {
      while (
        div < 16 &&
        1 / (div * 2) >= desiredScreenScale * 1.15 &&
        TILE_SIZE / (div * 2) >= 32
      ) {
        div *= 2;
      }
    }

    const tileStep = TILE_SIZE / div;
    const stitchW = cols * tileStep;
    const stitchH = rows * tileStep;
    const stitchCanvas = this.acquireStitchCanvas(stitchW, stitchH);
    const stitchCtx = stitchCanvas?.getContext('2d');

    if (!stitchCanvas || !stitchCtx) {
      // Safe fallback if offscreen context is unavailable
      for (const item of visibleTiles) {
        ctx.drawImage(item.tile, item.tx * TILE_SIZE, item.ty * TILE_SIZE);
      }
      return;
    }

    stitchCtx.setTransform(1, 0, 0, 1, 0, 0);
    stitchCtx.globalAlpha = 1;
    stitchCtx.globalCompositeOperation = 'source-over';
    // Clear full backing buffer so pooled areas outside stitchW x stitchH never bleed
    stitchCtx.clearRect(0, 0, stitchCanvas.width, stitchCanvas.height);

    if (div === 1) {
      stitchCtx.imageSmoothingEnabled = false;
      for (const item of visibleTiles) {
        const dx = (item.tx - usedMinTx) * TILE_SIZE;
        const dy = (item.ty - usedMinTy) * TILE_SIZE;
        stitchCtx.drawImage(item.tile, dx, dy);
      }
    } else {
      stitchCtx.imageSmoothingEnabled = true;
      stitchCtx.imageSmoothingQuality = 'medium';
      for (const item of visibleTiles) {
        const dx = (item.tx - usedMinTx) * tileStep;
        const dy = (item.ty - usedMinTy) * tileStep;
        stitchCtx.drawImage(
          item.tile,
          0,
          0,
          TILE_SIZE,
          TILE_SIZE,
          dx,
          dy,
          tileStep,
          tileStep
        );
      }
    }

    ctx.drawImage(
      stitchCanvas,
      0,
      0,
      stitchW,
      stitchH,
      usedMinTx * TILE_SIZE,
      usedMinTy * TILE_SIZE,
      cols * TILE_SIZE,
      rows * TILE_SIZE
    );
  }

  private drawAcrossTiles(
    layerId: LayerId,
    bounds: {minX: number; minY: number; maxX: number; maxY: number},
    historyEntry: HistoryEntry | null,
    targetMap: Map<string, HTMLCanvasElement> | null,
    drawFn: (ctx: CanvasRenderingContext2D) => void,
    ignoreSelectionMask = false
  ): void {
    const activeMask = ignoreSelectionMask ? null : this.selectionMask;
    if (activeMask && !boundsIntersect(bounds, activeMask.bounds)) {
      return;
    }

    const page = this.pageBounds;
    let clampedMinX = bounds.minX;
    let clampedMinY = bounds.minY;
    let clampedMaxX = bounds.maxX;
    let clampedMaxY = bounds.maxY;
    if (page) {
      clampedMinX = Math.max(0, clampedMinX);
      clampedMinY = Math.max(0, clampedMinY);
      clampedMaxX = Math.min(page.width, clampedMaxX);
      clampedMaxY = Math.min(page.height, clampedMaxY);
      if (clampedMaxX <= clampedMinX || clampedMaxY <= clampedMinY) {
        return;
      }
    }

    const minTx = Math.floor(clampedMinX / TILE_SIZE);
    const maxTx = Math.floor(Math.max(clampedMinX, clampedMaxX - 0.001) / TILE_SIZE);
    const minTy = Math.floor(clampedMinY / TILE_SIZE);
    const maxTy = Math.floor(Math.max(clampedMinY, clampedMaxY - 0.001) / TILE_SIZE);

    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (activeMask) {
          const tileBounds: WorldBounds = {
            minX: tx * TILE_SIZE,
            minY: ty * TILE_SIZE,
            maxX: (tx + 1) * TILE_SIZE,
            maxY: (ty + 1) * TILE_SIZE,
          };
          if (!boundsIntersect(tileBounds, activeMask.bounds)) {
            continue;
          }
        }

        let tile: HTMLCanvasElement;
        if (targetMap) {
          const k = tileLocalKey(tx, ty);
          let existing = targetMap.get(k);
          if (!existing) {
            existing = createTileCanvas();
            targetMap.set(k, existing);
          }
          tile = existing;
        } else {
          if (historyEntry) {
            this.snapshotTileForHistory(historyEntry, layerId, tx, ty);
          }
          tile = this.getOrCreateTile(layerId, tx, ty);
        }

        const ctx = tile.getContext('2d', {willReadFrequently: true});
        if (!ctx) continue;

        ctx.save();
        ctx.translate(-tx * TILE_SIZE, -ty * TILE_SIZE);
        if (page) {
          ctx.beginPath();
          ctx.rect(0, 0, page.width, page.height);
          ctx.clip();
        }
        if (activeMask) {
          this.applyPolygonClip(ctx, activeMask.worldPoints);
        }
        drawFn(ctx);
        ctx.restore();
      }
    }
  }

  private computeStartTaperFactor(
    settings: BrushSettings,
    totalDist: number
  ): number {
    if (!settings.taperEnabled || settings.taperStrength <= 0.01) return 1;
    const taperLen = Math.max(
      7,
      settings.size * (1.5 + settings.taperStrength * 3.4)
    );
    if (totalDist >= taperLen) return 1;
    const p = clamp(totalDist / taperLen, 0, 1);
    const smooth = p * p * (3 - 2 * p);
    const minTip = Math.max(0.16, 1 - 0.82 * settings.taperStrength);
    return minTip + (1 - minTip) * smooth;
  }

  private createAndTouchStrokeBranch(
    layerId: LayerId,
    tool: ToolType,
    settings: BrushSettings,
    worldPos: Point2D,
    rawInputPressure: number,
    curvedPressure: number,
    initialTaper: number,
    initialRadius: number,
    initialDynamics: {sizeFactor: number; opacityFactor: number},
    globalPressure: GlobalPressureSettings,
    hasRealPressure: boolean,
    zoom: number,
    now: number,
    initTilt: StylusTiltInput,
    customStamp: ActiveStrokeState['customStamp'],
    sharedHistory: HistoryEntry,
    sharedWatercolorTiles: Map<string, HTMLCanvasElement> | null,
    sharedInkBufferTiles: Map<string, HTMLCanvasElement> | null
  ): ActiveStrokeState {
    const oilInitialRadius = Math.max(1.1, initialRadius);
    const oilState =
      !customStamp && tool === 'oil'
        ? this.createOilStrokeState(layerId, settings, worldPos, oilInitialRadius)
        : null;

    const branch: ActiveStrokeState = {
      layerId,
      tool,
      settings: {...settings},
      globalPressure,
      hasRealPressure,
      zoom,
      stabilizer: new OneEuroPointFilter(
        worldPos,
        now,
        settings.smoothing,
        globalPressure.responsePriority
      ),
      lastRawWorld: {...worldPos},
      predictedPoints: [],
      lastWorld: {...worldPos},
      lastMid: {...worldPos},
      lastDrawnPoint: {...worldPos},
      lastDrawnRadius: initialRadius,
      lastDrawnOpacityFactor: initialDynamics.opacityFactor,
      lastDrawnPencilPreviewAlpha: clamp(
        settings.opacity * initialDynamics.opacityFactor * 0.45,
        0.04,
        0.55
      ),
      lastDirection: {x: 1, y: 0},
      lastSpeedScreenPxPerSec: 0,
      rawSmoothedPressure: rawInputPressure,
      lastPressure: curvedPressure,
      lastTiltAmount: initTilt.hasTilt ? initTilt.tiltAmount : 0,
      lastTiltAzimuth: initTilt.hasTilt ? initTilt.azimuthRad : 0,
      hasTilt: initTilt.hasTilt,
      lastTimestamp: now,
      totalDist: 0,
      residualDist: 0,
      hasMoved: false,
      airbrushDabCount: 0,
      oilState,
      watercolorTiles: sharedWatercolorTiles,
      inkBufferTiles: sharedInkBufferTiles,
      customStamp,
      activeHistory: sharedHistory,
    };

    // Render initial contact dab
    if (customStamp) {
      const initStep = Math.max(
        0.65,
        initialRadius * 2 * customStamp.stamp.spacing
      );
      const initDabs = computeStampDabsForStep({
        x: worldPos.x,
        y: worldPos.y,
        baseRadius: initialRadius,
        stepDist: initStep,
        curvedPressure,
        hasRealPressure,
        pressureEnabled: settings.pressureEnabled,
        pressureOpacityEnabled: settings.pressureOpacityEnabled,
        pressureMinOpacity: settings.pressureMinOpacity,
        toolOpacity: settings.opacity,
        taperFactor: initialTaper,
        taperEnabled: settings.taperEnabled,
        strokeAngle: 0,
        tiltAmount: branch.lastTiltAmount,
        tiltAzimuth: branch.lastTiltAzimuth,
        stamp: customStamp.stamp,
      });
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const d of initDabs) {
        const r = Math.hypot(d.radiusX, d.radiusY) + 2;
        if (d.x - r < minX) minX = d.x - r;
        if (d.y - r < minY) minY = d.y - r;
        if (d.x + r > maxX) maxX = d.x + r;
        if (d.y + r > maxY) maxY = d.y + r;
      }
      if (minX < maxX) {
        this.drawAcrossTiles(
          layerId,
          {minX, minY, maxX, maxY},
          branch.activeHistory,
          null,
          (ctx) => {
            this.stampRenderer.renderDabBatch(
              ctx,
              {
                brushId: customStamp.brushId,
                color: settings.color,
                isEraser: customStamp.isEraser,
                stamp: customStamp.stamp,
                assets: customStamp.assets,
              },
              initDabs
            );
          }
        );
      }
    } else if (tool === 'oil') {
      this.renderOilInitialTouch(
        branch,
        worldPos.x,
        worldPos.y,
        oilInitialRadius
      );
    } else if (tool === 'pen' && settings.penVariant === 'pencil') {
      const dab = computePencilDabSample({
        x: worldPos.x,
        y: worldPos.y,
        baseRadius: initialRadius,
        stepDist: Math.max(0.6, initialRadius * 0.72),
        curvedPressure,
        hasRealPressure,
        pressureEnabled: settings.pressureEnabled,
        pressureOpacityEnabled: settings.pressureOpacityEnabled,
        pressureMinOpacity: settings.pressureMinOpacity,
        toolOpacity: settings.opacity,
        taperFactor: initialTaper,
        taperEnabled: settings.taperEnabled,
        hardness: settings.pencilHardness,
        grainStrength: settings.pencilGrain,
        tiltEnabled: settings.pencilTiltEnabled,
        tiltAmount: branch.lastTiltAmount,
        azimuthRad: branch.lastTiltAzimuth,
        strokeAngle: 0,
      });
      branch.lastDrawnPencilPreviewAlpha = clamp(
        dab.dabAlpha * 1.6,
        0.04,
        0.52
      );
      const pad = Math.max(dab.majorR, dab.minorR) + 2;
      this.drawAcrossTiles(
        layerId,
        {
          minX: worldPos.x - pad,
          minY: worldPos.y - pad,
          maxX: worldPos.x + pad,
          maxY: worldPos.y + pad,
        },
        branch.activeHistory,
        null,
        (ctx) => {
          this.pencilRenderer.renderDabBatch(
            ctx,
            settings.color,
            settings.pencilGrain,
            [dab]
          );
        }
      );
    } else {
      this.stampDab(
        branch,
        worldPos.x,
        worldPos.y,
        curvedPressure,
        0,
        initialTaper,
        true
      );
    }

    return branch;
  }

  public beginStroke(
    layerId: LayerId,
    tool: ToolType,
    settings: BrushSettings,
    worldPos: Point2D,
    pressure: number,
    options?: {
      globalPressure?: GlobalPressureSettings;
      hasRealPressure?: boolean;
      zoom?: number;
      timestamp?: number;
      tilt?: StylusTiltInput;
      customBrush?: {
        brush: CustomBrushRecord;
        assets: CustomBrushRuntimeAssets;
      } | null;
      symmetryTransforms?: readonly SymmetryTransform[];
    }
  ): void {
    if (this.activeStroke) {
      this.endStroke();
    }
    this.invalidateCompositeCache();

    const globalPressure =
      options?.globalPressure ?? createDefaultGlobalPressureSettings();
    const hasRealPressure = options?.hasRealPressure ?? false;
    const zoom = Math.max(0.1, options?.zoom ?? 1);
    const now = options?.timestamp ?? performance.now();
    const initTilt = options?.tilt ?? ZERO_STYLUS_TILT;

    const rawInputPressure = hasRealPressure
      ? clamp(pressure > 0 ? pressure : 0.22, 0.015, 1)
      : 0.72;
    const curvedPressure = hasRealPressure
      ? evaluatePressureFromSettings(rawInputPressure, globalPressure)
      : 0.72;

    const initialTaper =
      settings.taperEnabled && settings.taperStrength > 0.01
        ? Math.max(0.28, 1 - 0.62 * settings.taperStrength)
        : 1;

    const initialDynamics = computeStrokeDynamicsFactors({
      curvedPressure,
      hasRealPressure,
      pressureEnabled: settings.pressureEnabled,
      pressureSizeEnabled: settings.pressureSizeEnabled,
      pressureMinSize: settings.pressureMinSize,
      pressureOpacityEnabled: settings.pressureOpacityEnabled,
      pressureMinOpacity: settings.pressureMinOpacity,
      taperFactor: initialTaper,
      taperEnabled: settings.taperEnabled,
    });

    const initialRadius = Math.max(
      0.35,
      settings.size * 0.5 * initialDynamics.sizeFactor
    );

    const customBrushOpt = options?.customBrush ?? null;
    const customStamp =
      customBrushOpt && usesCustomStampEngine(customBrushOpt.brush)
        ? {
            brushId: customBrushOpt.brush.id,
            isEraser:
              tool === 'eraser' || customBrushOpt.brush.engineKind === 'eraser',
            stamp: {...customBrushOpt.brush.stamp},
            assets: customBrushOpt.assets,
          }
        : null;

    const useInkBuffer =
      !customStamp &&
      tool === 'pen' &&
      settings.penVariant === 'ink' &&
      settings.opacity < 0.995;

    const sharedHistory: HistoryEntry = {tiles: new Map()};
    const sharedWatercolorTiles =
      !customStamp && tool === 'watercolor'
        ? new Map<string, HTMLCanvasElement>()
        : null;
    const sharedInkBufferTiles = useInkBuffer
      ? new Map<string, HTMLCanvasElement>()
      : null;

    this.activeStroke = this.createAndTouchStrokeBranch(
      layerId,
      tool,
      settings,
      worldPos,
      rawInputPressure,
      curvedPressure,
      initialTaper,
      initialRadius,
      initialDynamics,
      globalPressure,
      hasRealPressure,
      zoom,
      now,
      initTilt,
      customStamp,
      sharedHistory,
      sharedWatercolorTiles,
      sharedInkBufferTiles
    );

    const symList = options?.symmetryTransforms ?? [];
    this.activeMirrorStrokes = symList.map((transform) => {
      const mirroredPos = applySymmetryToPoint(worldPos, transform);
      const mirroredTilt = applySymmetryToTilt(initTilt, transform);
      const branch = this.createAndTouchStrokeBranch(
        layerId,
        tool,
        settings,
        mirroredPos,
        rawInputPressure,
        curvedPressure,
        initialTaper,
        initialRadius,
        initialDynamics,
        globalPressure,
        hasRealPressure,
        zoom,
        now,
        mirroredTilt,
        customStamp,
        sharedHistory,
        sharedWatercolorTiles,
        sharedInkBufferTiles
      );
      return {stroke: branch, transform};
    });
  }

  private renderQuadraticStrokeSegment(
    stroke: ActiveStrokeState,
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    startPressure: number,
    endPressure: number,
    startTiltAmount: number,
    endTiltAmount: number,
    startTiltAzimuth: number,
    endTiltAzimuth: number,
    endTaperMultiplierStart = 1,
    endTaperMultiplierEnd = 1
  ): void {
    // Accurate 4-chord arc length estimate for the quadratic Bezier curve
    let curveLen = 0;
    let prevX = p0.x;
    let prevY = p0.y;
    const probeSamples = 4;
    for (let k = 1; k <= probeSamples; k++) {
      const t = k / probeSamples;
      const omt = 1 - t;
      const qx = omt * omt * p0.x + 2 * omt * t * p1.x + t * t * p2.x;
      const qy = omt * omt * p0.y + 2 * omt * t * p1.y + t * t * p2.y;
      curveLen += Math.hypot(qx - prevX, qy - prevY);
      prevX = qx;
      prevY = qy;
    }

    const minSeg = Math.min(0.22, 0.3 / Math.max(1, stroke.zoom));
    if (curveLen < minSeg) return;

    const baseRadius = Math.max(0.5, stroke.settings.size * 0.5);
    const zoomInv = 1 / Math.max(1, stroke.zoom);
    let stepDist = clamp(baseRadius * 0.24, 0.34 * zoomInv, 2.6);
    const customStamp = stroke.customStamp;
    if (customStamp) {
      stepDist = clamp(
        baseRadius * 2 * customStamp.stamp.spacing,
        Math.max(0.42 * zoomInv, 0.45),
        Math.max(4.5, baseRadius * 6)
      );
    } else if (stroke.tool === 'pen' && stroke.settings.penVariant === 'pencil') {
      // Calibrated pencil spacing (~3.5-5x overlap) so flow-compensated alpha never quantizes out
      const tiltBoost =
        stroke.settings.pencilTiltEnabled &&
        Math.max(startTiltAmount, endTiltAmount) > 0.05
          ? 1 + Math.max(startTiltAmount, endTiltAmount) * 0.35
          : 1;
      stepDist = clamp(baseRadius * 0.34 * tiltBoost, 0.48 * zoomInv, 3.8);
    } else if (stroke.tool === 'pen' && stroke.settings.penVariant === 'ink') {
      // Smooth variable-width capsules stay crisp even at wider sub-steps while preserving fine curves
      stepDist = clamp(baseRadius * 0.28, 0.35 * zoomInv, 2.8);
    } else if (stroke.tool === 'eraser') {
      stepDist = clamp(baseRadius * 0.28, 0.45 * zoomInv, 3.2);
    } else if (stroke.tool === 'watercolor') {
      stepDist = Math.max(1.0, baseRadius * 0.26);
    } else if (stroke.tool === 'oil') {
      stepDist = clamp(baseRadius * 0.25, 1.2, 4.2);
    } else if (stroke.tool === 'spray') {
      stepDist =
        stroke.settings.airbrushMode === 'blur'
          ? computeAirbrushBlurStepDist(baseRadius)
          : computeAirbrushPaintStepDist(baseRadius);
    }

    // Carry over arc-length residual so spacing stays mathematically uniform across pointer intervals
    let distCursor = stepDist - stroke.residualDist;
    if (distCursor < 0) distCursor = 0;

    const isCustomStamp = customStamp !== null;
    const isPencil =
      !isCustomStamp &&
      stroke.tool === 'pen' &&
      stroke.settings.penVariant === 'pencil';
    const isAirbrushPaint =
      !isCustomStamp &&
      stroke.tool === 'spray' &&
      stroke.settings.airbrushMode !== 'blur';
    const isInk =
      !isCustomStamp &&
      stroke.tool === 'pen' &&
      stroke.settings.penVariant === 'ink';
    const isEraser = !isCustomStamp && stroke.tool === 'eraser';

    const stampBatch: StampDabSample[] | null = isCustomStamp ? [] : null;
    const pencilBatch: PencilDabSample[] | null = isPencil ? [] : null;
    const airbrushBatch: AirbrushDabSample[] | null = isAirbrushPaint
      ? []
      : null;
    const capsuleBatch: Array<{
      x0: number;
      y0: number;
      r0: number;
      x1: number;
      y1: number;
      r1: number;
      alpha: number;
    }> | null = isInk || isEraser ? [] : null;

    let batchMinX = Infinity;
    let batchMinY = Infinity;
    let batchMaxX = -Infinity;
    let batchMaxY = -Infinity;

    const azDelta = shortestAngleDelta(startTiltAzimuth, endTiltAzimuth);

    let sampled = false;
    while (distCursor <= curveLen) {
      const t = clamp(distCursor / curveLen, 0, 1);
      const omt = 1 - t;
      const x = omt * omt * p0.x + 2 * omt * t * p1.x + t * t * p2.x;
      const y = omt * omt * p0.y + 2 * omt * t * p1.y + t * t * p2.y;

      const interpPressure =
        startPressure + (endPressure - startPressure) * t;
      const interpTilt =
        startTiltAmount + (endTiltAmount - startTiltAmount) * t;
      const interpAzimuth = startTiltAzimuth + azDelta * t;

      const ddx = x - stroke.lastDrawnPoint.x;
      const ddy = y - stroke.lastDrawnPoint.y;
      const hop = Math.hypot(ddx, ddy);
      if (hop > 0.01) {
        stroke.totalDist += hop;
        stroke.lastDirection = {x: ddx / hop, y: ddy / hop};
      }

      const startTaper = this.computeStartTaperFactor(
        stroke.settings,
        stroke.totalDist
      );
      const endTaper =
        endTaperMultiplierStart +
        (endTaperMultiplierEnd - endTaperMultiplierStart) * t;
      const combinedTaper = startTaper * endTaper;
      const angle = Math.atan2(stroke.lastDirection.y, stroke.lastDirection.x);

      if (stampBatch && customStamp) {
        const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
          curvedPressure: interpPressure,
          hasRealPressure: stroke.hasRealPressure,
          pressureEnabled: stroke.settings.pressureEnabled,
          pressureSizeEnabled: stroke.settings.pressureSizeEnabled,
          pressureMinSize: stroke.settings.pressureMinSize,
          pressureOpacityEnabled: stroke.settings.pressureOpacityEnabled,
          pressureMinOpacity: stroke.settings.pressureMinOpacity,
          taperFactor: combinedTaper,
          taperEnabled: stroke.settings.taperEnabled,
        });
        const radius = Math.max(0.4, stroke.settings.size * 0.5 * sizeFactor);
        const stepDabs = computeStampDabsForStep({
          x,
          y,
          baseRadius: radius,
          stepDist,
          curvedPressure: interpPressure,
          hasRealPressure: stroke.hasRealPressure,
          pressureEnabled: stroke.settings.pressureEnabled,
          pressureOpacityEnabled: stroke.settings.pressureOpacityEnabled,
          pressureMinOpacity: stroke.settings.pressureMinOpacity,
          toolOpacity: stroke.settings.opacity,
          taperFactor: combinedTaper,
          taperEnabled: stroke.settings.taperEnabled,
          strokeAngle: angle,
          tiltAmount: interpTilt,
          tiltAzimuth: interpAzimuth,
          stamp: customStamp.stamp,
        });
        for (let k = 0; k < stepDabs.length; k++) {
          const d = stepDabs[k];
          stampBatch.push(d);
          const pad = Math.hypot(d.radiusX, d.radiusY) + 2;
          if (d.x - pad < batchMinX) batchMinX = d.x - pad;
          if (d.y - pad < batchMinY) batchMinY = d.y - pad;
          if (d.x + pad > batchMaxX) batchMaxX = d.x + pad;
          if (d.y + pad > batchMaxY) batchMaxY = d.y + pad;
        }
        stroke.lastDrawnPoint = {x, y};
        stroke.lastDrawnRadius = radius;
        stroke.lastDrawnOpacityFactor = opacityFactor;
      } else if (pencilBatch) {
        const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
          curvedPressure: interpPressure,
          hasRealPressure: stroke.hasRealPressure,
          pressureEnabled: stroke.settings.pressureEnabled,
          pressureSizeEnabled: stroke.settings.pressureSizeEnabled,
          pressureMinSize: stroke.settings.pressureMinSize,
          pressureOpacityEnabled: stroke.settings.pressureOpacityEnabled,
          pressureMinOpacity: stroke.settings.pressureMinOpacity,
          taperFactor: combinedTaper,
          taperEnabled: stroke.settings.taperEnabled,
        });
        const radius = Math.max(0.35, stroke.settings.size * 0.5 * sizeFactor);
        const dab = computePencilDabSample({
          x,
          y,
          baseRadius: radius,
          stepDist,
          curvedPressure: interpPressure,
          hasRealPressure: stroke.hasRealPressure,
          pressureEnabled: stroke.settings.pressureEnabled,
          pressureOpacityEnabled: stroke.settings.pressureOpacityEnabled,
          pressureMinOpacity: stroke.settings.pressureMinOpacity,
          toolOpacity: stroke.settings.opacity,
          taperFactor: combinedTaper,
          taperEnabled: stroke.settings.taperEnabled,
          hardness: stroke.settings.pencilHardness,
          grainStrength: stroke.settings.pencilGrain,
          tiltEnabled: stroke.settings.pencilTiltEnabled,
          tiltAmount: interpTilt,
          azimuthRad: interpAzimuth,
          strokeAngle: angle,
        });
        pencilBatch.push(dab);
        const pad = Math.max(dab.majorR, dab.minorR) + 2;
        if (x - pad < batchMinX) batchMinX = x - pad;
        if (y - pad < batchMinY) batchMinY = y - pad;
        if (x + pad > batchMaxX) batchMaxX = x + pad;
        if (y + pad > batchMaxY) batchMaxY = y + pad;

        stroke.lastDrawnPoint = {x, y};
        stroke.lastDrawnRadius = dab.minorR;
        stroke.lastDrawnOpacityFactor = opacityFactor;
        stroke.lastDrawnPencilPreviewAlpha = clamp(
          dab.dabAlpha * 1.8,
          0.04,
          0.52
        );
      } else if (airbrushBatch) {
        const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
          curvedPressure: interpPressure,
          hasRealPressure: stroke.hasRealPressure,
          pressureEnabled: stroke.settings.pressureEnabled,
          pressureSizeEnabled: stroke.settings.pressureSizeEnabled,
          pressureMinSize: stroke.settings.pressureMinSize,
          pressureOpacityEnabled: stroke.settings.pressureOpacityEnabled,
          pressureMinOpacity: stroke.settings.pressureMinOpacity,
          taperFactor: combinedTaper,
          taperEnabled: stroke.settings.taperEnabled,
        });
        const radius = Math.max(0.6, stroke.settings.size * 0.5 * sizeFactor);
        const dabAlpha = computeAirbrushDabAlpha(
          stroke.settings.opacity,
          opacityFactor,
          radius,
          stepDist,
          stroke.settings.airbrushHardness
        );
        stroke.airbrushDabCount += 1;
        airbrushBatch.push({
          x,
          y,
          radius,
          alpha: dabAlpha,
          variantIndex: stroke.airbrushDabCount,
          rotationRad:
            (stroke.airbrushDabCount * 2.399963229728653) % (Math.PI * 2),
        });
        const pad = radius + 2;
        if (x - pad < batchMinX) batchMinX = x - pad;
        if (y - pad < batchMinY) batchMinY = y - pad;
        if (x + pad > batchMaxX) batchMaxX = x + pad;
        if (y + pad > batchMaxY) batchMaxY = y + pad;

        stroke.lastDrawnPoint = {x, y};
        stroke.lastDrawnRadius = radius;
        stroke.lastDrawnOpacityFactor = opacityFactor;
      } else if (capsuleBatch) {
        const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
          curvedPressure: interpPressure,
          hasRealPressure: stroke.hasRealPressure,
          pressureEnabled: stroke.settings.pressureEnabled,
          pressureSizeEnabled: stroke.settings.pressureSizeEnabled,
          pressureMinSize: stroke.settings.pressureMinSize,
          pressureOpacityEnabled: stroke.settings.pressureOpacityEnabled,
          pressureMinOpacity: stroke.settings.pressureMinOpacity,
          taperFactor: combinedTaper,
          taperEnabled: stroke.settings.taperEnabled,
        });
        const radius = Math.max(0.35, stroke.settings.size * 0.5 * sizeFactor);
        const prevX = stroke.lastDrawnPoint.x;
        const prevY = stroke.lastDrawnPoint.y;
        const prevR = stroke.lastDrawnRadius;
        const alpha = stroke.inkBufferTiles
          ? clamp(opacityFactor, 0.08, 1)
          : clamp(stroke.settings.opacity * opacityFactor, 0.05, 1);

        capsuleBatch.push({
          x0: prevX,
          y0: prevY,
          r0: prevR,
          x1: x,
          y1: y,
          r1: radius,
          alpha,
        });
        const segMinX = Math.min(prevX - prevR, x - radius) - 1.5;
        const segMinY = Math.min(prevY - prevR, y - radius) - 1.5;
        const segMaxX = Math.max(prevX + prevR, x + radius) + 1.5;
        const segMaxY = Math.max(prevY + prevR, y + radius) + 1.5;
        if (segMinX < batchMinX) batchMinX = segMinX;
        if (segMinY < batchMinY) batchMinY = segMinY;
        if (segMaxX > batchMaxX) batchMaxX = segMaxX;
        if (segMaxY > batchMaxY) batchMaxY = segMaxY;

        stroke.lastDrawnPoint = {x, y};
        stroke.lastDrawnRadius = radius;
        stroke.lastDrawnOpacityFactor = opacityFactor;
      } else if (stroke.tool === 'oil') {
        this.advanceOilStroke(stroke, x, y, interpPressure, combinedTaper);
        stroke.lastDrawnPoint = {x, y};
      } else {
        this.stampDab(
          stroke,
          x,
          y,
          interpPressure,
          angle,
          combinedTaper,
          false
        );
      }
      sampled = true;
      distCursor += stepDist;
    }

    // Flush batched custom stamp dabs (1 ctx lock & clip per tile per segment)
    if (
      stampBatch &&
      customStamp &&
      stampBatch.length > 0 &&
      batchMinX < batchMaxX
    ) {
      this.drawAcrossTiles(
        stroke.layerId,
        {minX: batchMinX, minY: batchMinY, maxX: batchMaxX, maxY: batchMaxY},
        stroke.activeHistory,
        null,
        (ctx) => {
          this.stampRenderer.renderDabBatch(
            ctx,
            {
              brushId: customStamp.brushId,
              color: stroke.settings.color,
              isEraser: customStamp.isEraser,
              stamp: customStamp.stamp,
              assets: customStamp.assets,
            },
            stampBatch
          );
        }
      );
    }

    // Flush batched pencil dabs (1 ctx lock & clip per tile per segment)
    if (pencilBatch && pencilBatch.length > 0 && batchMinX < batchMaxX) {
      this.drawAcrossTiles(
        stroke.layerId,
        {minX: batchMinX, minY: batchMinY, maxX: batchMaxX, maxY: batchMaxY},
        stroke.activeHistory,
        null,
        (ctx) => {
          this.pencilRenderer.renderDabBatch(
            ctx,
            stroke.settings.color,
            stroke.settings.pencilGrain,
            pencilBatch
          );
        }
      );
    }

    // Flush batched smooth airbrush paint dabs (1 ctx lock & clip per tile per segment)
    if (airbrushBatch && airbrushBatch.length > 0 && batchMinX < batchMaxX) {
      this.drawAcrossTiles(
        stroke.layerId,
        {minX: batchMinX, minY: batchMinY, maxX: batchMaxX, maxY: batchMaxY},
        stroke.activeHistory,
        null,
        (ctx) => {
          this.airbrushRenderer.renderDabBatch(
            ctx,
            stroke.settings.color,
            stroke.settings.airbrushHardness,
            stroke.settings.airbrushGrain,
            airbrushBatch
          );
        }
      );
    }

    // Flush batched ink / eraser capsules (1 ctx lock & clip per tile per segment)
    if (capsuleBatch && capsuleBatch.length > 0 && batchMinX < batchMaxX) {
      const targetMap = stroke.inkBufferTiles ?? null;
      const historyTarget = targetMap ? null : stroke.activeHistory;
      this.drawAcrossTiles(
        stroke.layerId,
        {minX: batchMinX, minY: batchMinY, maxX: batchMaxX, maxY: batchMaxY},
        historyTarget,
        targetMap,
        (ctx) => {
          if (isEraser) {
            ctx.globalCompositeOperation = 'destination-out';
            for (let i = 0; i < capsuleBatch.length; i++) {
              const seg = capsuleBatch[i];
              ctx.fillStyle = `rgba(0,0,0,${seg.alpha})`;
              fillVariableWidthCapsule(
                ctx,
                seg.x0,
                seg.y0,
                seg.r0,
                seg.x1,
                seg.y1,
                seg.r1
              );
            }
          } else {
            ctx.fillStyle = stroke.settings.color;
            for (let i = 0; i < capsuleBatch.length; i++) {
              const seg = capsuleBatch[i];
              ctx.globalAlpha = seg.alpha;
              fillVariableWidthCapsule(
                ctx,
                seg.x0,
                seg.y0,
                seg.r0,
                seg.x1,
                seg.y1,
                seg.r1
              );
            }
          }
        }
      );
    }

    if (sampled) {
      stroke.residualDist = clamp(
        curveLen - (distCursor - stepDist),
        0,
        stepDist
      );
    } else {
      stroke.residualDist = clamp(stroke.residualDist + curveLen, 0, stepDist);
    }
  }

  private continueStrokeBranch(
    stroke: ActiveStrokeState,
    worldPos: Point2D,
    pressure: number,
    now: number,
    zoom: number | undefined,
    predictedWorldPoints: Point2D[] | undefined,
    incomingTilt: StylusTiltInput | undefined
  ): void {
    if (zoom) {
      stroke.zoom = Math.max(0.1, zoom);
    }
    stroke.lastRawWorld = {...worldPos};
    stroke.predictedPoints = predictedWorldPoints
      ? predictedWorldPoints.map((pt) => ({...pt}))
      : [];

    // 1) Velocity-adaptive One-Euro pointer stabilization with real monotonic dt
    const {
      point: filteredWorld,
      speedScreenPxPerSec,
      dtSec,
    } = stroke.stabilizer.filter(worldPos, now, stroke.zoom);
    stroke.lastSpeedScreenPxPerSec = speedScreenPxPerSec;

    // 2) Frame-rate-independent exponential pressure smoothing (60Hz–300Hz invariant)
    const isLowLatency = stroke.globalPressure.responsePriority === 'low-latency';
    let curvedPressure = stroke.lastPressure;
    if (stroke.hasRealPressure) {
      const clampedRaw = clamp(pressure > 0 ? pressure : 0.015, 0.015, 1);
      const tau =
        clampedRaw >= stroke.rawSmoothedPressure
          ? isLowLatency
            ? 0.005
            : 0.009
          : isLowLatency
            ? 0.011
            : 0.017;
      const pAlpha = expSmoothingAlpha(dtSec, tau);
      stroke.rawSmoothedPressure =
        stroke.rawSmoothedPressure +
        (clampedRaw - stroke.rawSmoothedPressure) * pAlpha;
      curvedPressure = evaluatePressureFromSettings(
        stroke.rawSmoothedPressure,
        stroke.globalPressure
      );
    } else {
      curvedPressure = 0.72;
    }

    // 3) Frame-rate-independent stylus tilt smoothing
    const prevTiltAmount = stroke.lastTiltAmount;
    const prevTiltAzimuth = stroke.lastTiltAzimuth;
    let nextTiltAmount = prevTiltAmount;
    let nextTiltAzimuth = prevTiltAzimuth;
    if (incomingTilt && incomingTilt.hasTilt) {
      if (!stroke.hasTilt) {
        stroke.hasTilt = true;
        nextTiltAmount = incomingTilt.tiltAmount;
        nextTiltAzimuth = incomingTilt.azimuthRad;
      } else {
        const magAlpha = expSmoothingAlpha(dtSec, 0.014);
        const azAlpha = expSmoothingAlpha(dtSec, 0.018);
        nextTiltAmount =
          prevTiltAmount + (incomingTilt.tiltAmount - prevTiltAmount) * magAlpha;
        nextTiltAzimuth =
          prevTiltAzimuth +
          shortestAngleDelta(prevTiltAzimuth, incomingTilt.azimuthRad) * azAlpha;
      }
    }

    const p0 = stroke.lastMid;
    const p1 = stroke.lastWorld;
    const p2 = {
      x: (p1.x + filteredWorld.x) * 0.5,
      y: (p1.y + filteredWorld.y) * 0.5,
    };

    const moveFromLast = Math.hypot(
      filteredWorld.x - p1.x,
      filteredWorld.y - p1.y
    );
    const minMove = Math.min(0.2, 0.28 / Math.max(1, stroke.zoom));
    if (moveFromLast < minMove) {
      stroke.lastTiltAmount = nextTiltAmount;
      stroke.lastTiltAzimuth = nextTiltAzimuth;
      stroke.lastTimestamp = now;
      return;
    }

    stroke.hasMoved = true;
    this.renderQuadraticStrokeSegment(
      stroke,
      p0,
      p1,
      p2,
      stroke.lastPressure,
      curvedPressure,
      prevTiltAmount,
      nextTiltAmount,
      prevTiltAzimuth,
      nextTiltAzimuth,
      1,
      1
    );

    stroke.lastMid = p2;
    stroke.lastWorld = {...filteredWorld};
    stroke.lastPressure = curvedPressure;
    stroke.lastTiltAmount = nextTiltAmount;
    stroke.lastTiltAzimuth = nextTiltAzimuth;
    stroke.lastTimestamp = now;
  }

  public continueStroke(
    worldPos: Point2D,
    pressure: number,
    options?: {
      zoom?: number;
      timestamp?: number;
      predictedWorldPoints?: Point2D[];
      tilt?: StylusTiltInput;
    }
  ): void {
    const stroke = this.activeStroke;
    if (!stroke) return;

    const now = options?.timestamp ?? performance.now();
    this.continueStrokeBranch(
      stroke,
      worldPos,
      pressure,
      now,
      options?.zoom,
      options?.predictedWorldPoints,
      options?.tilt
    );

    for (let i = 0; i < this.activeMirrorStrokes.length; i++) {
      const mirror = this.activeMirrorStrokes[i];
      const mPos = applySymmetryToPoint(worldPos, mirror.transform);
      const mTilt = options?.tilt
        ? applySymmetryToTilt(options.tilt, mirror.transform)
        : undefined;
      this.continueStrokeBranch(
        mirror.stroke,
        mPos,
        pressure,
        now,
        options?.zoom,
        undefined,
        mTilt
      );
    }
  }

  private stampDab(
    stroke: ActiveStrokeState,
    x: number,
    y: number,
    curvedPressure: number,
    _angle: number,
    taperFactor = 1,
    isInitialTouch = false
  ): void {
    const {tool, settings, layerId, activeHistory} = stroke;
    const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
      curvedPressure,
      hasRealPressure: stroke.hasRealPressure,
      pressureEnabled: settings.pressureEnabled,
      pressureSizeEnabled: settings.pressureSizeEnabled,
      pressureMinSize: settings.pressureMinSize,
      pressureOpacityEnabled: settings.pressureOpacityEnabled,
      pressureMinOpacity: settings.pressureMinOpacity,
      taperFactor,
      taperEnabled: settings.taperEnabled,
    });

    const radius = Math.max(0.35, settings.size * 0.5 * sizeFactor);
    const prevX = stroke.lastDrawnPoint.x;
    const prevY = stroke.lastDrawnPoint.y;
    const prevR = stroke.lastDrawnRadius;

    if (tool === 'eraser') {
      const minX = Math.min(prevX - prevR, x - radius) - 1.5;
      const minY = Math.min(prevY - prevR, y - radius) - 1.5;
      const maxX = Math.max(prevX + prevR, x + radius) + 1.5;
      const maxY = Math.max(prevY + prevR, y + radius) + 1.5;
      const effAlpha = clamp(settings.opacity * opacityFactor, 0.05, 1);

      this.drawAcrossTiles(
        layerId,
        {minX, minY, maxX, maxY},
        activeHistory,
        null,
        (ctx) => {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = `rgba(0,0,0,${effAlpha})`;
          if (isInitialTouch) {
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();
          } else {
            fillVariableWidthCapsule(ctx, prevX, prevY, prevR, x, y, radius);
          }
        }
      );
      stroke.lastDrawnPoint = {x, y};
      stroke.lastDrawnRadius = radius;
      stroke.lastDrawnOpacityFactor = opacityFactor;
      return;
    }

    if (tool === 'pen') {
      if (settings.penVariant === 'ink') {
        const minX = Math.min(prevX - prevR, x - radius) - 1.5;
        const minY = Math.min(prevY - prevR, y - radius) - 1.5;
        const maxX = Math.max(prevX + prevR, x + radius) + 1.5;
        const maxY = Math.max(prevY + prevR, y + radius) + 1.5;

        if (stroke.inkBufferTiles) {
          // Semi-transparent ink accumulates smoothly into a stroke tile buffer to avoid beaded overlaps
          const bufAlpha = clamp(opacityFactor, 0.08, 1);
          this.drawAcrossTiles(
            layerId,
            {minX, minY, maxX, maxY},
            null,
            stroke.inkBufferTiles,
            (ctx) => {
              ctx.globalAlpha = bufAlpha;
              ctx.fillStyle = settings.color;
              if (isInitialTouch) {
                ctx.beginPath();
                ctx.arc(x, y, radius, 0, Math.PI * 2);
                ctx.fill();
              } else {
                fillVariableWidthCapsule(
                  ctx,
                  prevX,
                  prevY,
                  prevR,
                  x,
                  y,
                  radius
                );
              }
            }
          );
        } else {
          const effAlpha = clamp(settings.opacity * opacityFactor, 0.05, 1);
          this.drawAcrossTiles(
            layerId,
            {minX, minY, maxX, maxY},
            activeHistory,
            null,
            (ctx) => {
              ctx.globalAlpha = effAlpha;
              ctx.fillStyle = settings.color;
              if (isInitialTouch) {
                ctx.beginPath();
                ctx.arc(x, y, radius, 0, Math.PI * 2);
                ctx.fill();
              } else {
                fillVariableWidthCapsule(
                  ctx,
                  prevX,
                  prevY,
                  prevR,
                  x,
                  y,
                  radius
                );
              }
            }
          );
        }
        stroke.lastDrawnPoint = {x, y};
        stroke.lastDrawnRadius = radius;
        stroke.lastDrawnOpacityFactor = opacityFactor;
      }
      return;
    }

    if (tool === 'watercolor' && stroke.watercolorTiles) {
      // Accumulate smoothly on temporary stroke buffer to avoid ugly dot overlaps
      const softR = radius * 1.18;
      const rgb = hexToRgb(settings.color);
      const wcScale = clamp(opacityFactor, 0.15, 1);
      this.drawAcrossTiles(
        layerId,
        {
          minX: x - softR - 2,
          minY: y - softR - 2,
          maxX: x + softR + 2,
          maxY: y + softR + 2,
        },
        null,
        stroke.watercolorTiles,
        (ctx) => {
          const grad = ctx.createRadialGradient(
            x,
            y,
            softR * 0.15,
            x,
            y,
            softR
          );
          grad.addColorStop(
            0,
            `rgba(${rgb.r},${rgb.g},${rgb.b},${(0.18 * wcScale).toFixed(3)})`
          );
          grad.addColorStop(
            0.72,
            `rgba(${rgb.r},${rgb.g},${rgb.b},${(0.26 * wcScale).toFixed(3)})`
          );
          grad.addColorStop(
            0.92,
            `rgba(${rgb.r},${rgb.g},${rgb.b},${(0.32 * wcScale).toFixed(3)})`
          );
          grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, softR, 0, Math.PI * 2);
          ctx.fill();
        }
      );
      stroke.lastDrawnPoint = {x, y};
      stroke.lastDrawnRadius = radius;
      stroke.lastDrawnOpacityFactor = opacityFactor;
      return;
    }

    if (tool === 'oil') {
      return;
    }

    if (tool === 'spray') {
      const effRadius = Math.max(0.6, radius);
      if (settings.airbrushMode === 'blur') {
        this.applyAirbrushBlurDab(stroke, x, y, effRadius, opacityFactor);
      } else {
        const initStep = computeAirbrushPaintStepDist(effRadius);
        const baseDabAlpha = computeAirbrushDabAlpha(
          settings.opacity,
          opacityFactor,
          effRadius,
          initStep,
          settings.airbrushHardness
        );
        const dabAlpha = isInitialTouch
          ? clamp(baseDabAlpha * 1.9, 0.02, clamp(settings.opacity * opacityFactor, 0.04, 1))
          : baseDabAlpha;
        stroke.airbrushDabCount += 1;
        const pad = effRadius + 2;
        const dab: AirbrushDabSample = {
          x,
          y,
          radius: effRadius,
          alpha: dabAlpha,
          variantIndex: stroke.airbrushDabCount,
          rotationRad:
            (stroke.airbrushDabCount * 2.399963229728653) % (Math.PI * 2),
        };
        this.drawAcrossTiles(
          layerId,
          {minX: x - pad, minY: y - pad, maxX: x + pad, maxY: y + pad},
          activeHistory,
          null,
          (ctx) => {
            this.airbrushRenderer.renderDabBatch(
              ctx,
              settings.color,
              settings.airbrushHardness,
              settings.airbrushGrain,
              [dab]
            );
          }
        );
      }
      stroke.lastDrawnPoint = {x, y};
      stroke.lastDrawnRadius = effRadius;
      stroke.lastDrawnOpacityFactor = opacityFactor;
    }
  }

  private applyAirbrushBlurDab(
    stroke: ActiveStrokeState,
    x: number,
    y: number,
    radius: number,
    opacityFactor: number
  ): void {
    const {layerId, settings, activeHistory} = stroke;
    const layerMap = this.layerTiles.get(layerId);
    if (!layerMap || layerMap.size === 0) return;

    const writeMinX = Math.floor(x - radius - 1);
    const writeMinY = Math.floor(y - radius - 1);
    const writeMaxX = Math.ceil(x + radius + 1);
    const writeMaxY = Math.ceil(y + radius + 1);

    if (
      this.selectionMask &&
      !boundsIntersect(
        {minX: writeMinX, minY: writeMinY, maxX: writeMaxX, maxY: writeMaxY},
        this.selectionMask.bounds
      )
    ) {
      return;
    }

    const blurStrength = clamp(settings.airbrushBlurStrength ?? 0.55, 0.1, 1);
    const hardness = clamp(settings.airbrushHardness ?? 0.15, 0, 1);
    const sigma = clamp(radius * (0.1 + blurStrength * 0.24), 1.0, 15);
    const kernelRadius = clamp(
      Math.round(Math.sqrt((sigma * sigma * 4) / 3)),
      1,
      16
    );
    const pad = kernelRadius * 3 + 2;

    const bx = Math.floor(x - radius - pad);
    const by = Math.floor(y - radius - pad);
    const bxMax = Math.ceil(x + radius + pad);
    const byMax = Math.ceil(y + radius + pad);
    const bw = Math.max(1, bxMax - bx);
    const bh = Math.max(1, byMax - by);

    const minTx = Math.floor(bx / TILE_SIZE);
    const maxTx = Math.floor((bxMax - 1) / TILE_SIZE);
    const minTy = Math.floor(by / TILE_SIZE);
    const maxTy = Math.floor((byMax - 1) / TILE_SIZE);

    let hasAnyTile = false;
    for (let ty = minTy; ty <= maxTy && !hasAnyTile; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (layerMap.has(tileLocalKey(tx, ty))) {
          hasAnyTile = true;
          break;
        }
      }
    }
    if (!hasAnyTile) return;

    if (!this.blurPatchCanvas) {
      this.blurPatchCanvas = document.createElement('canvas');
    }
    if (this.blurPatchCanvas.width < bw || this.blurPatchCanvas.height < bh) {
      this.blurPatchCanvas.width = Math.max(this.blurPatchCanvas.width, bw);
      this.blurPatchCanvas.height = Math.max(this.blurPatchCanvas.height, bh);
    }
    const patchCanvas = this.blurPatchCanvas;
    const patchCtx = patchCanvas.getContext('2d', {willReadFrequently: true});
    if (!patchCtx) return;

    patchCtx.clearRect(0, 0, bw, bh);
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const tile = layerMap.get(tileLocalKey(tx, ty));
        if (!tile) continue;
        patchCtx.drawImage(tile, tx * TILE_SIZE - bx, ty * TILE_SIZE - by);
      }
    }

    const imgData = patchCtx.getImageData(0, 0, bw, bh);
    const blendAmount = clamp(
      blurStrength * settings.opacity * opacityFactor * 0.78,
      0.04,
      0.92
    );
    const modified = applyPremultipliedGaussianBlurPatch(
      imgData.data,
      bw,
      bh,
      x - bx,
      y - by,
      radius,
      hardness,
      kernelRadius,
      blendAmount
    );
    if (!modified) return;

    patchCtx.putImageData(imgData, 0, 0);

    const srcX = writeMinX - bx;
    const srcY = writeMinY - by;
    const drawW = writeMaxX - writeMinX;
    const drawH = writeMaxY - writeMinY;

    this.drawAcrossTiles(
      layerId,
      {minX: writeMinX, minY: writeMinY, maxX: writeMaxX, maxY: writeMaxY},
      activeHistory,
      null,
      (ctx) => {
        ctx.beginPath();
        ctx.rect(writeMinX, writeMinY, drawW, drawH);
        ctx.clip();
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(
          patchCanvas,
          srcX,
          srcY,
          drawW,
          drawH,
          writeMinX,
          writeMinY,
          drawW,
          drawH
        );
      }
    );
  }

  private flushStrokeBranchTail(stroke: ActiveStrokeState): void {
    stroke.predictedPoints = [];
    if (!stroke.hasMoved) return;

    const p0 = stroke.lastMid;
    const p1 = stroke.lastWorld;
    let targetEnd = stroke.lastRawWorld;

    const tailDist = Math.hypot(targetEnd.x - p0.x, targetEnd.y - p0.y);
    const taperOn =
      stroke.settings.taperEnabled && stroke.settings.taperStrength > 0.01;

    // On fast flicks with taper enabled, add a crisp micro-flick tail along the exit vector
    if (
      taperOn &&
      stroke.lastSpeedScreenPxPerSec > 260 &&
      stroke.totalDist > stroke.settings.size * 0.75
    ) {
      const flickBoost = clamp(
        ((stroke.lastSpeedScreenPxPerSec - 260) / 1400) *
          stroke.settings.size *
          1.25 *
          stroke.settings.taperStrength,
        0,
        Math.max(4, stroke.settings.size * 1.4)
      );
      targetEnd = {
        x: targetEnd.x + stroke.lastDirection.x * flickBoost,
        y: targetEnd.y + stroke.lastDirection.y * flickBoost,
      };
    }

    const finalTailLen = Math.hypot(targetEnd.x - p0.x, targetEnd.y - p0.y);
    if (finalTailLen > Math.min(0.2, 0.28 / Math.max(1, stroke.zoom))) {
      const endTaperTarget = taperOn
        ? Math.max(0.08, 1 - 0.9 * stroke.settings.taperStrength)
        : 1;
      const endPressure = stroke.hasRealPressure
        ? stroke.lastPressure * (taperOn ? 0.45 : 0.85)
        : stroke.lastPressure;
      this.renderQuadraticStrokeSegment(
        stroke,
        p0,
        tailDist > 0.5
          ? p1
          : {x: (p0.x + targetEnd.x) * 0.5, y: (p0.y + targetEnd.y) * 0.5},
        targetEnd,
        stroke.lastPressure,
        endPressure,
        stroke.lastTiltAmount,
        stroke.lastTiltAmount,
        stroke.lastTiltAzimuth,
        stroke.lastTiltAzimuth,
        1,
        endTaperTarget
      );
    }
  }

  public endStroke(): void {
    const stroke = this.activeStroke;
    if (!stroke) return;
    const mirrors = this.activeMirrorStrokes;
    // Clear activeStroke & mirrors up front so re-entrant or duplicate calls are strictly idempotent
    this.activeStroke = null;
    this.activeMirrorStrokes = [];

    this.flushStrokeBranchTail(stroke);
    for (let i = 0; i < mirrors.length; i++) {
      this.flushStrokeBranchTail(mirrors[i].stroke);
    }

    // Commit temporary semi-transparent ink stroke tiles onto actual layer tiles once
    if (stroke.inkBufferTiles) {
      for (const [lKey, iTile] of stroke.inkBufferTiles.entries()) {
        const {tx, ty} = parseTileLocalKey(lKey);
        this.snapshotTileForHistory(
          stroke.activeHistory,
          stroke.layerId,
          tx,
          ty
        );
        const destTile = this.getOrCreateTile(stroke.layerId, tx, ty);
        const ctx = destTile.getContext('2d', {willReadFrequently: true});
        if (ctx) {
          ctx.save();
          ctx.globalAlpha = clamp(stroke.settings.opacity, 0.05, 1);
          ctx.globalCompositeOperation = 'source-over';
          ctx.drawImage(iTile, 0, 0);
          ctx.restore();
        }
      }
    }

    // Commit temporary watercolor stroke tiles onto actual layer tiles once
    if (stroke.tool === 'watercolor' && stroke.watercolorTiles) {
      for (const [lKey, wTile] of stroke.watercolorTiles.entries()) {
        const {tx, ty} = parseTileLocalKey(lKey);
        this.snapshotTileForHistory(
          stroke.activeHistory,
          stroke.layerId,
          tx,
          ty
        );
        const destTile = this.getOrCreateTile(stroke.layerId, tx, ty);
        const ctx = destTile.getContext('2d', {willReadFrequently: true});
        if (ctx) {
          ctx.save();
          ctx.globalAlpha = clamp(stroke.settings.opacity, 0.08, 0.92);
          ctx.globalCompositeOperation = 'source-over';
          ctx.drawImage(wTile, 0, 0);
          ctx.restore();
        }
      }
    }

    this.invalidateCompositeCache();
    this.finalizeHistoryEntry(stroke.activeHistory);
  }

  public abortStroke(): void {
    const stroke = this.activeStroke;
    if (!stroke) return;
    this.rollbackHistoryEntry(stroke.activeHistory);
    this.activeStroke = null;
    this.activeMirrorStrokes = [];
    this.invalidateCompositeCache();
  }

  /**
   * Commits a crisp straight-line stroke from startWorld to endWorld using the full brush engine
   * (preserving texture, dynamics, tilt, custom brushes, and optional symmetry transforms) as ONE Undo step.
   */
  public commitStraightLineStroke(
    layerId: LayerId,
    tool: ToolType,
    settings: BrushSettings,
    startWorld: Point2D,
    endWorld: Point2D,
    options?: {
      startPressure?: number;
      peakPressure?: number;
      endPressure?: number;
      globalPressure?: GlobalPressureSettings;
      hasRealPressure?: boolean;
      zoom?: number;
      tilt?: StylusTiltInput;
      customBrush?: {
        brush: CustomBrushRecord;
        assets: CustomBrushRuntimeAssets;
      } | null;
      symmetryTransforms?: readonly SymmetryTransform[];
    }
  ): void {
    const startP = options?.startPressure ?? 0.72;
    const peakP = options?.peakPressure ?? startP;
    const endP = options?.endPressure ?? peakP;
    const baseTs = performance.now();
    // Use zero stabilizer lag for mathematically exact start -> end placement
    const exactSettings: BrushSettings = {...settings, smoothing: 0};

    this.beginStroke(layerId, tool, exactSettings, startWorld, startP, {
      globalPressure: options?.globalPressure,
      hasRealPressure: options?.hasRealPressure,
      zoom: options?.zoom,
      timestamp: baseTs,
      tilt: options?.tilt,
      customBrush: options?.customBrush,
      symmetryTransforms: options?.symmetryTransforms,
    });

    const dist = Math.hypot(
      endWorld.x - startWorld.x,
      endWorld.y - startWorld.y
    );
    if (dist > 0.25) {
      const stepWorld = Math.max(2, Math.min(12, settings.size * 0.45));
      const steps = Math.max(2, Math.min(180, Math.ceil(dist / stepWorld)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const pt: Point2D = {
          x: startWorld.x + (endWorld.x - startWorld.x) * t,
          y: startWorld.y + (endWorld.y - startWorld.y) * t,
        };
        // Smooth pressure envelope: startP -> peakP -> endP
        const sampleP =
          t < 0.25
            ? startP + (peakP - startP) * (t / 0.25)
            : t > 0.8
              ? peakP + (endP - peakP) * ((t - 0.8) / 0.2)
              : peakP;
        this.continueStroke(pt, sampleP, {
          zoom: options?.zoom,
          timestamp: baseTs + i * 4,
          tilt: options?.tilt,
        });
      }
    }

    this.endStroke();
  }

  /**
   * Polygon fill (used for Rect Fill, Lasso Fill, and Viewport All Fill).
   */
  public fillPolygon(
    layerId: LayerId,
    worldPoints: Point2D[],
    color: string,
    opacity: number
  ): void {
    if (this.activeStroke) {
      this.endStroke();
    }
    if (worldPoints.length < 3) return;
    const bounds = getBoundsOfPoints(worldPoints);
    const pad = 2;
    const entry: HistoryEntry = {tiles: new Map()};

    this.drawAcrossTiles(
      layerId,
      {
        minX: bounds.minX - pad,
        minY: bounds.minY - pad,
        maxX: bounds.maxX + pad,
        maxY: bounds.maxY + pad,
      },
      entry,
      null,
      (ctx) => {
        ctx.globalAlpha = clamp(opacity, 0.05, 1);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(worldPoints[0].x, worldPoints[0].y);
        for (let i = 1; i < worldPoints.length; i++) {
          ctx.lineTo(worldPoints[i].x, worldPoints[i].y);
        }
        ctx.closePath();
        ctx.fill();
      }
    );

    this.finalizeHistoryEntry(entry);
  }

  /**
   * Fill inside an active selection polygon on the active layer (single Undo step).
   */
  public fillSelection(
    layerId: LayerId,
    region: SelectionRegion,
    color: string,
    opacity: number
  ): void {
    if (this.activeStroke) {
      this.endStroke();
    }
    if (region.worldPoints.length < 3) return;
    const pad = 2;
    const entry: HistoryEntry = {tiles: new Map()};

    this.drawAcrossTiles(
      layerId,
      {
        minX: region.bounds.minX - pad,
        minY: region.bounds.minY - pad,
        maxX: region.bounds.maxX + pad,
        maxY: region.bounds.maxY + pad,
      },
      entry,
      null,
      (ctx) => {
        ctx.globalAlpha = clamp(opacity, 0.05, 1);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(region.worldPoints[0].x, region.worldPoints[0].y);
        for (let i = 1; i < region.worldPoints.length; i++) {
          ctx.lineTo(region.worldPoints[i].x, region.worldPoints[i].y);
        }
        ctx.closePath();
        ctx.fill();
      },
      true
    );

    this.finalizeHistoryEntry(entry);
  }

  /**
   * Clear (erase to transparent) pixels inside an active selection polygon
   * across one or more target layers in a single atomic Undo step.
   */
  public clearSelection(
    targetLayers: LayerId | readonly LayerId[],
    region: SelectionRegion
  ): number {
    if (this.activeStroke) {
      this.endStroke();
    }
    if (region.worldPoints.length < 3) return 0;
    const layerIds = Array.from(
      new Set(Array.isArray(targetLayers) ? targetLayers : [targetLayers])
    );
    if (layerIds.length === 0) return 0;

    const pad = 2;
    const clearBounds: WorldBounds = {
      minX: region.bounds.minX - pad,
      minY: region.bounds.minY - pad,
      maxX: region.bounds.maxX + pad,
      maxY: region.bounds.maxY + pad,
    };
    const tileRange = getTileRangeForBounds(clearBounds);
    const entry: HistoryEntry = {tiles: new Map()};
    let touchedLayers = 0;

    for (const layerId of layerIds) {
      const layerMap = this.layerTiles.get(layerId);
      if (!layerMap || layerMap.size === 0) continue;

      let hasIntersectingTile = false;
      for (let ty = tileRange.minTy; ty <= tileRange.maxTy && !hasIntersectingTile; ty++) {
        for (let tx = tileRange.minTx; tx <= tileRange.maxTx; tx++) {
          if (layerMap.has(tileLocalKey(tx, ty))) {
            hasIntersectingTile = true;
            break;
          }
        }
      }
      if (!hasIntersectingTile) continue;

      touchedLayers++;
      this.drawAcrossTiles(
        layerId,
        clearBounds,
        entry,
        null,
        (ctx) => {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = '#000000';
          ctx.beginPath();
          ctx.moveTo(region.worldPoints[0].x, region.worldPoints[0].y);
          for (let i = 1; i < region.worldPoints.length; i++) {
            ctx.lineTo(region.worldPoints[i].x, region.worldPoints[i].y);
          }
          ctx.closePath();
          ctx.fill();
        },
        true
      );
    }

    this.finalizeHistoryEntry(entry);
    return touchedLayers;
  }

  /**
   * Lift pixels inside selection across one or more target layers into
   * independent per-layer offscreen non-destructive transform buffers.
   * In 'move' mode, original pixels inside the selection are cut on each affected layer;
   * in 'duplicate' mode, original pixels remain intact. All layers share 1 atomic Undo step.
   */
  public beginSelectionTransform(
    targetLayers: LayerId | readonly LayerId[],
    region: SelectionRegion,
    mode: 'move' | 'duplicate',
    initialOffset?: Point2D
  ): {
    layerIds: LayerId[];
    sourceBounds: WorldBounds;
    originCenter: Point2D;
    transform: SelectionTransform;
    hasAnyPixels: boolean;
  } | null {
    if (this.activeStroke) {
      this.endStroke();
    }
    if (region.worldPoints.length < 3) return null;
    const layerIds = Array.from(
      new Set(Array.isArray(targetLayers) ? targetLayers : [targetLayers])
    );
    if (layerIds.length === 0) return null;

    if (this.floatingTransform) {
      this.commitSelectionTransform();
    }

    const sourceBounds: WorldBounds = {
      minX: Math.floor(region.bounds.minX),
      minY: Math.floor(region.bounds.minY),
      maxX: Math.ceil(region.bounds.maxX),
      maxY: Math.ceil(region.bounds.maxY),
    };
    const worldW = Math.max(1, sourceBounds.maxX - sourceBounds.minX);
    const worldH = Math.max(1, sourceBounds.maxY - sourceBounds.minY);

    const maxDim = 2400;
    const scale = Math.min(1, maxDim / Math.max(worldW, worldH));
    const bufW = Math.max(1, Math.round(worldW * scale));
    const bufH = Math.max(1, Math.round(worldH * scale));

    const tileRange = getTileRangeForBounds(sourceBounds);
    const entries = new Map<LayerId, FloatingTransformLayerEntry>();
    const historyEntry: HistoryEntry = {tiles: new Map()};
    const pad = 2;
    let hasAnyPixels = false;

    for (const layerId of layerIds) {
      const layerMap = this.layerTiles.get(layerId);
      if (!layerMap || layerMap.size === 0) continue;

      let hasIntersectingTile = false;
      for (let ty = tileRange.minTy; ty <= tileRange.maxTy && !hasIntersectingTile; ty++) {
        for (let tx = tileRange.minTx; tx <= tileRange.maxTx; tx++) {
          if (layerMap.has(tileLocalKey(tx, ty))) {
            hasIntersectingTile = true;
            break;
          }
        }
      }
      if (!hasIntersectingTile) continue;

      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = bufW;
      sourceCanvas.height = bufH;
      const sCtx = sourceCanvas.getContext('2d', {willReadFrequently: true});
      if (!sCtx) continue;

      sCtx.save();
      sCtx.scale(scale, scale);
      sCtx.translate(-sourceBounds.minX, -sourceBounds.minY);
      this.applyPolygonClip(sCtx, region.worldPoints);
      this.drawTileMapSeamless(sCtx, layerMap, tileRange, {
        maxStitchDim: 3072,
        desiredScreenScale: scale,
      });
      sCtx.restore();

      const hasPixels = canvasHasVisiblePixels(sourceCanvas);
      if (!hasPixels) continue;

      hasAnyPixels = true;
      entries.set(layerId, {layerId, sourceCanvas, hasPixels: true});

      if (mode === 'move') {
        this.drawAcrossTiles(
          layerId,
          {
            minX: sourceBounds.minX - pad,
            minY: sourceBounds.minY - pad,
            maxX: sourceBounds.maxX + pad,
            maxY: sourceBounds.maxY + pad,
          },
          historyEntry,
          null,
          (ctx) => {
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = '#000000';
            ctx.beginPath();
            ctx.moveTo(region.worldPoints[0].x, region.worldPoints[0].y);
            for (let i = 1; i < region.worldPoints.length; i++) {
              ctx.lineTo(region.worldPoints[i].x, region.worldPoints[i].y);
            }
            ctx.closePath();
            ctx.fill();
          },
          true
        );
      }
    }

    const originCenter = getBoundsCenter(sourceBounds);
    const transform = createIdentityTransform(sourceBounds);
    if (initialOffset) {
      transform.centerX += initialOffset.x;
      transform.centerY += initialOffset.y;
    }

    this.floatingTransform = {
      layerIds,
      entries,
      mode,
      sourceBounds,
      originCenter,
      baseRegion: region,
      previousSelectionMask: region,
      transform,
      historyEntry,
    };

    return {
      layerIds,
      sourceBounds,
      originCenter,
      transform: {...transform},
      hasAnyPixels,
    };
  }

  /**
   * Captures selection pixels across one or more target layers flattened in
   * ascending z-order (honoring layer opacity) into an in-memory clipboard buffer.
   * In 'cut' mode, erases captured selection pixels across all touched target layers
   * as 1 atomic Undo step. Returns null if no visible pixels exist in the selection.
   */
  public extractSelectionClipboard(
    targetLayers: readonly LayerId[],
    layers: readonly LayerConfig[],
    region: SelectionRegion,
    boardId: string,
    mode: 'copy' | 'cut',
    sourceMeta?: {title?: string; mode?: 'board' | 'sketchbook'}
  ): ClipboardSelectionData | null {
    if (region.worldPoints.length < 3 || targetLayers.length === 0) {
      return null;
    }

    const targetSet = new Set(targetLayers);
    const orderedLayers = layers.filter((layer) => targetSet.has(layer.id));
    if (orderedLayers.length === 0) return null;

    const sourceBounds: WorldBounds = {
      minX: Math.floor(region.bounds.minX),
      minY: Math.floor(region.bounds.minY),
      maxX: Math.ceil(region.bounds.maxX),
      maxY: Math.ceil(region.bounds.maxY),
    };
    const worldW = Math.max(1, sourceBounds.maxX - sourceBounds.minX);
    const worldH = Math.max(1, sourceBounds.maxY - sourceBounds.minY);

    const maxDim = 2400;
    const scale = Math.min(1, maxDim / Math.max(worldW, worldH));
    const bufW = Math.max(1, Math.round(worldW * scale));
    const bufH = Math.max(1, Math.round(worldH * scale));

    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = bufW;
    sourceCanvas.height = bufH;
    const sCtx = sourceCanvas.getContext('2d', {willReadFrequently: true});
    if (!sCtx) return null;

    const tileRange = getTileRangeForBounds(sourceBounds);
    const layersWithTiles: LayerId[] = [];

    sCtx.save();
    sCtx.scale(scale, scale);
    sCtx.translate(-sourceBounds.minX, -sourceBounds.minY);
    this.applyPolygonClip(sCtx, region.worldPoints);

    for (const layer of orderedLayers) {
      if (layer.opacity <= 0) continue;
      const layerMap = this.layerTiles.get(layer.id);
      if (!layerMap || layerMap.size === 0) continue;

      let hasIntersectingTile = false;
      for (
        let ty = tileRange.minTy;
        ty <= tileRange.maxTy && !hasIntersectingTile;
        ty++
      ) {
        for (let tx = tileRange.minTx; tx <= tileRange.maxTx; tx++) {
          if (layerMap.has(tileLocalKey(tx, ty))) {
            hasIntersectingTile = true;
            break;
          }
        }
      }
      if (!hasIntersectingTile) continue;

      layersWithTiles.push(layer.id);
      sCtx.save();
      sCtx.globalAlpha = clamp(layer.opacity, 0, 1);
      this.drawTileMapSeamless(sCtx, layerMap, tileRange, {
        maxStitchDim: 3072,
        desiredScreenScale: scale,
      });
      sCtx.restore();
    }
    sCtx.restore();

    if (layersWithTiles.length === 0 || !canvasHasVisiblePixels(sourceCanvas)) {
      return null;
    }

    if (mode === 'cut') {
      const pad = 2;
      const clearBounds: WorldBounds = {
        minX: sourceBounds.minX - pad,
        minY: sourceBounds.minY - pad,
        maxX: sourceBounds.maxX + pad,
        maxY: sourceBounds.maxY + pad,
      };
      const entry: HistoryEntry = {tiles: new Map()};
      for (const layerId of layersWithTiles) {
        this.drawAcrossTiles(
          layerId,
          clearBounds,
          entry,
          null,
          (ctx) => {
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = '#000000';
            ctx.beginPath();
            ctx.moveTo(region.worldPoints[0].x, region.worldPoints[0].y);
            for (let i = 1; i < region.worldPoints.length; i++) {
              ctx.lineTo(region.worldPoints[i].x, region.worldPoints[i].y);
            }
            ctx.closePath();
            ctx.fill();
          },
          true
        );
      }
      this.finalizeHistoryEntry(entry);
    }

    const originCenter = getBoundsCenter(sourceBounds);
    const clonedRegion: SelectionRegion = {
      shape: region.shape,
      worldPoints: region.worldPoints.map((pt) => ({x: pt.x, y: pt.y})),
      bounds: {...region.bounds},
    };

    return {
      sourceCanvas,
      sourceBounds,
      originCenter,
      baseRegion: clonedRegion,
      sourceBoardId: boardId,
      sourceTitle: sourceMeta?.title,
      sourceMode: sourceMeta?.mode,
      sourceWidthPx: Math.max(1, Math.round(worldW)),
      sourceHeightPx: Math.max(1, Math.round(worldH)),
      sourceLayerCount: orderedLayers.length,
      wasCut: mode === 'cut',
      previewDataUrl: createClipboardPreviewDataUrl(sourceCanvas),
      copiedAt: Date.now(),
    };
  }

  /**
   * Starts a non-destructive floating transform session from clipboard data
   * targeting a single user-selected destination layer.
   * Cancelling leaves all tiles untouched; committing writes to targetLayerId in 1 Undo step.
   */
  public beginPasteTransform(
    targetLayerId: LayerId,
    clipboard: ClipboardSelectionData,
    pasteCenterWorld: Point2D,
    initialScale = 1
  ): {
    layerIds: LayerId[];
    sourceBounds: WorldBounds;
    originCenter: Point2D;
    transform: SelectionTransform;
    hasAnyPixels: boolean;
  } | null {
    if (this.floatingTransform) {
      this.commitSelectionTransform();
    }

    const previousSelectionMask = this.selectionMask;
    const sourceBounds: WorldBounds = {...clipboard.sourceBounds};
    const originCenter: Point2D = {...clipboard.originCenter};
    const transform = createIdentityTransform(sourceBounds);
    const safeScale =
      Number.isFinite(initialScale) && initialScale > 0
        ? clamp(initialScale, 0.05, 1)
        : 1;
    transform.centerX = pasteCenterWorld.x;
    transform.centerY = pasteCenterWorld.y;
    transform.scaleX = safeScale;
    transform.scaleY = safeScale;

    const entries = new Map<LayerId, FloatingTransformLayerEntry>();
    entries.set(targetLayerId, {
      layerId: targetLayerId,
      sourceCanvas: clipboard.sourceCanvas,
      hasPixels: true,
    });

    this.floatingTransform = {
      layerIds: [targetLayerId],
      entries,
      mode: 'paste',
      sourceBounds,
      originCenter,
      baseRegion: clipboard.baseRegion,
      previousSelectionMask,
      transform,
      historyEntry: {tiles: new Map()},
    };

    return {
      layerIds: [targetLayerId],
      sourceBounds,
      originCenter,
      transform: {...transform},
      hasAnyPixels: true,
    };
  }

  /**
   * Starts a non-destructive floating transform session for a locally imported image
   * targeting a single user-selected layer.
   * Cancelling leaves all tiles untouched; committing rasterizes to targetLayerId
   * as 1 atomic Undo step and clears the selection mask so drawing can resume immediately.
   */
  public beginImageInsertTransform(
    targetLayerId: LayerId,
    sourceCanvas: HTMLCanvasElement,
    worldWidth: number,
    worldHeight: number,
    centerWorld: Point2D,
    initialRotation = 0
  ): {
    layerIds: LayerId[];
    sourceBounds: WorldBounds;
    originCenter: Point2D;
    baseRegion: SelectionRegion;
    transform: SelectionTransform;
  } | null {
    if (this.floatingTransform) {
      this.commitSelectionTransform();
    }

    const previousSelectionMask = this.selectionMask;
    const halfW = Math.max(4, worldWidth * 0.5);
    const halfH = Math.max(4, worldHeight * 0.5);

    const sourceBounds: WorldBounds = {
      minX: centerWorld.x - halfW,
      minY: centerWorld.y - halfH,
      maxX: centerWorld.x + halfW,
      maxY: centerWorld.y + halfH,
    };
    const originCenter: Point2D = {
      x: centerWorld.x,
      y: centerWorld.y,
    };
    const baseRegion: SelectionRegion = {
      shape: 'rect',
      worldPoints: [
        {x: sourceBounds.minX, y: sourceBounds.minY},
        {x: sourceBounds.maxX, y: sourceBounds.minY},
        {x: sourceBounds.maxX, y: sourceBounds.maxY},
        {x: sourceBounds.minX, y: sourceBounds.maxY},
      ],
      bounds: {...sourceBounds},
    };

    const transform = createIdentityTransform(sourceBounds);
    transform.centerX = centerWorld.x;
    transform.centerY = centerWorld.y;
    transform.rotation = initialRotation;

    const entries = new Map<LayerId, FloatingTransformLayerEntry>();
    entries.set(targetLayerId, {
      layerId: targetLayerId,
      sourceCanvas,
      hasPixels: true,
    });

    this.floatingTransform = {
      layerIds: [targetLayerId],
      entries,
      mode: 'image',
      sourceBounds,
      originCenter,
      baseRegion,
      previousSelectionMask,
      transform,
      historyEntry: {tiles: new Map()},
    };

    return {
      layerIds: [targetLayerId],
      sourceBounds,
      originCenter,
      baseRegion,
      transform: {...transform},
    };
  }

  /**
   * Non-destructively swaps the active floating image bitmap after trimming,
   * updating sourceBounds and baseRegion (rect or smooth ellipse polygon) while
   * preserving current scale, rotation, flip, and pinning the retained subject in world space.
   */
  public replaceImageInsertSource(
    nextSourceCanvas: HTMLCanvasElement,
    nextWorldWidth: number,
    nextWorldHeight: number,
    prevCenterOffsetLocal: Point2D,
    nextCenterOffsetLocal: Point2D,
    shape: 'rect' | 'ellipse'
  ): {
    layerIds: LayerId[];
    sourceBounds: WorldBounds;
    originCenter: Point2D;
    baseRegion: SelectionRegion;
    transform: SelectionTransform;
  } | null {
    const ft = this.floatingTransform;
    if (!ft || ft.mode !== 'image') return null;
    const layerId = ft.layerIds[0];
    const entry = layerId ? ft.entries.get(layerId) : undefined;
    if (!layerId || !entry) return null;

    const halfW = Math.max(2, nextWorldWidth * 0.5);
    const halfH = Math.max(2, nextWorldHeight * 0.5);

    const localDx =
      (nextCenterOffsetLocal.x - prevCenterOffsetLocal.x) *
      ft.transform.scaleX *
      (ft.transform.flipX ? -1 : 1);
    const localDy =
      (nextCenterOffsetLocal.y - prevCenterOffsetLocal.y) *
      ft.transform.scaleY *
      (ft.transform.flipY ? -1 : 1);
    const cos = Math.cos(ft.transform.rotation);
    const sin = Math.sin(ft.transform.rotation);
    const worldDx = localDx * cos - localDy * sin;
    const worldDy = localDx * sin + localDy * cos;

    ft.transform = {
      ...ft.transform,
      centerX: ft.transform.centerX + worldDx,
      centerY: ft.transform.centerY + worldDy,
    };

    const sourceBounds: WorldBounds = {
      minX: ft.originCenter.x - halfW,
      minY: ft.originCenter.y - halfH,
      maxX: ft.originCenter.x + halfW,
      maxY: ft.originCenter.y + halfH,
    };

    const worldPoints: Point2D[] =
      shape === 'ellipse'
        ? Array.from({length: 48}, (_, i) => {
            const theta = (i / 48) * Math.PI * 2;
            return {
              x: ft.originCenter.x + Math.cos(theta) * halfW,
              y: ft.originCenter.y + Math.sin(theta) * halfH,
            };
          })
        : [
            {x: sourceBounds.minX, y: sourceBounds.minY},
            {x: sourceBounds.maxX, y: sourceBounds.minY},
            {x: sourceBounds.maxX, y: sourceBounds.maxY},
            {x: sourceBounds.minX, y: sourceBounds.maxY},
          ];

    const baseRegion: SelectionRegion = {
      shape: shape === 'ellipse' ? 'ellipse' : 'rect',
      worldPoints,
      bounds: {...sourceBounds},
    };

    entry.sourceCanvas = nextSourceCanvas;
    entry.hasPixels = true;
    ft.sourceBounds = sourceBounds;
    ft.baseRegion = baseRegion;

    return {
      layerIds: [...ft.layerIds],
      sourceBounds,
      originCenter: {...ft.originCenter},
      baseRegion,
      transform: {...ft.transform},
    };
  }

  public updateSelectionTransform(nextTransform: SelectionTransform): void {
    if (!this.floatingTransform) return;
    this.floatingTransform.transform = {...nextTransform};
  }

  public commitSelectionTransform(): SelectionRegion | null {
    const ft = this.floatingTransform;
    if (!ft) return null;
    this.floatingTransform = null;

    const nextRegion = transformSelectionRegion(
      ft.baseRegion,
      ft.originCenter,
      ft.transform
    );
    const pad = 4;
    const commitBounds: WorldBounds = {
      minX: nextRegion.bounds.minX - pad,
      minY: nextRegion.bounds.minY - pad,
      maxX: nextRegion.bounds.maxX + pad,
      maxY: nextRegion.bounds.maxY + pad,
    };
    const w = ft.sourceBounds.maxX - ft.sourceBounds.minX;
    const h = ft.sourceBounds.maxY - ft.sourceBounds.minY;

    for (const entry of ft.entries.values()) {
      if (!entry.hasPixels) continue;
      this.drawAcrossTiles(
        entry.layerId,
        commitBounds,
        ft.historyEntry,
        null,
        (ctx) => {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.translate(ft.transform.centerX, ft.transform.centerY);
          ctx.rotate(ft.transform.rotation);
          ctx.scale(
            ft.transform.scaleX * (ft.transform.flipX ? -1 : 1),
            ft.transform.scaleY * (ft.transform.flipY ? -1 : 1)
          );
          ctx.drawImage(entry.sourceCanvas, -w * 0.5, -h * 0.5, w, h);
        },
        true
      );
    }

    this.finalizeHistoryEntry(ft.historyEntry);
    if (ft.mode === 'image') {
      this.selectionMask = null;
      return null;
    }
    this.selectionMask = nextRegion;
    return nextRegion;
  }

  public cancelSelectionTransform(): SelectionRegion | null {
    const ft = this.floatingTransform;
    if (!ft) return null;
    this.floatingTransform = null;
    this.rollbackHistoryEntry(ft.historyEntry);
    this.selectionMask = ft.previousSelectionMask;
    return ft.previousSelectionMask;
  }

  public flipSelectionInstant(
    targetLayers: LayerId | readonly LayerId[],
    region: SelectionRegion,
    axis: 'horizontal' | 'vertical'
  ): SelectionRegion | null {
    const started = this.beginSelectionTransform(targetLayers, region, 'move');
    if (!started) return null;
    this.updateSelectionTransform({
      ...started.transform,
      flipX: axis === 'horizontal',
      flipY: axis === 'vertical',
    });
    return this.commitSelectionTransform();
  }

  /**
   * Safe bounded scanline flood fill in infinite canvas space.
   * Uses the visible viewport + margin as boundary so unbounded fills never hang.
   */
  public floodFill(
    layerId: LayerId,
    startWorld: Point2D,
    vw: number,
    vh: number,
    camera: CameraState,
    color: string,
    opacity: number,
    tolerance: number
  ): boolean {
    if (this.activeStroke) {
      this.endStroke();
    }
    const page = this.pageBounds;
    if (
      page &&
      (startWorld.x < 0 ||
        startWorld.y < 0 ||
        startWorld.x >= page.width ||
        startWorld.y >= page.height)
    ) {
      return false;
    }
    const worldBounds = page
      ? {minX: 0, minY: 0, maxX: page.width, maxY: page.height}
      : getVisibleWorldBounds(vw, vh, camera, 80);
    const minX = page
      ? 0
      : Math.floor(Math.min(worldBounds.minX, startWorld.x - 16));
    const minY = page
      ? 0
      : Math.floor(Math.min(worldBounds.minY, startWorld.y - 16));
    const maxX = page
      ? page.width
      : Math.ceil(Math.max(worldBounds.maxX, startWorld.x + 16));
    const maxY = page
      ? page.height
      : Math.ceil(Math.max(worldBounds.maxY, startWorld.y + 16));

    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);

    // Cap working pixel grid so flood fill stays instant even when zoomed way out
    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(worldW, worldH));
    const gridW = Math.max(1, Math.round(worldW * scale));
    const gridH = Math.max(1, Math.round(worldH * scale));

    const workCanvas = document.createElement('canvas');
    workCanvas.width = gridW;
    workCanvas.height = gridH;
    const wCtx = workCanvas.getContext('2d', {willReadFrequently: true});
    if (!wCtx) return false;

    // Composite active layer tiles seamlessly into the working grid
    const tileRange = getTileRangeForBounds({minX, minY, maxX, maxY});
    const layerMap = this.layerTiles.get(layerId);
    wCtx.save();
    wCtx.scale(scale, scale);
    wCtx.translate(-minX, -minY);
    this.drawTileMapSeamless(wCtx, layerMap, tileRange, {
      maxStitchDim: 3072,
      desiredScreenScale: scale,
    });
    wCtx.restore();

    const sx = clamp(Math.floor((startWorld.x - minX) * scale), 0, gridW - 1);
    const sy = clamp(Math.floor((startWorld.y - minY) * scale), 0, gridH - 1);

    const srcData = wCtx.getImageData(0, 0, gridW, gridH).data;
    const startIdx = (sy * gridW + sx) * 4;
    const sr = srcData[startIdx];
    const sg = srcData[startIdx + 1];
    const sb = srcData[startIdx + 2];
    const sa = srcData[startIdx + 3];

    const fillRgb = hexToRgb(color);
    const fillA = Math.round(clamp(opacity, 0.05, 1) * 255);

    // Skip if clicking pixel already identical to target fill
    if (
      Math.abs(sr - fillRgb.r) <= 2 &&
      Math.abs(sg - fillRgb.g) <= 2 &&
      Math.abs(sb - fillRgb.b) <= 2 &&
      Math.abs(sa - fillA) <= 2
    ) {
      return false;
    }

    const tol = clamp(tolerance, 0, 120) * 2.55;
    const visited = new Uint8Array(gridW * gridH);
    const filled = new Uint8Array(gridW * gridH);

    const matchesTarget = (pixelOffset: number): boolean => {
      const idx = pixelOffset * 4;
      const a = srcData[idx + 3];
      if (sa < 12) {
        // Clicking transparent canvas: fill transparent & lightly anti-aliased pixels
        return a <= Math.max(24, tol * 0.7);
      }
      if (a < 12) return false;
      const dr = Math.abs(srcData[idx] - sr);
      const dg = Math.abs(srcData[idx + 1] - sg);
      const db = Math.abs(srcData[idx + 2] - sb);
      const da = Math.abs(a - sa);
      return dr <= tol && dg <= tol && db <= tol && da <= tol + 24;
    };

    // Fast iterative scanline flood fill
    const stack: number[] = [sx, sy];
    let filledCount = 0;

    while (stack.length > 0) {
      const cy = stack.pop()!;
      let cx = stack.pop()!;
      let rowOffset = cy * gridW;

      while (cx >= 0 && !visited[rowOffset + cx] && matchesTarget(rowOffset + cx)) {
        cx--;
      }
      cx++;

      let spanAbove = false;
      let spanBelow = false;

      while (
        cx < gridW &&
        !visited[rowOffset + cx] &&
        matchesTarget(rowOffset + cx)
      ) {
        const idx = rowOffset + cx;
        visited[idx] = 1;
        filled[idx] = 1;
        filledCount++;

        if (cy > 0) {
          const upIdx = idx - gridW;
          const upMatch = !visited[upIdx] && matchesTarget(upIdx);
          if (!spanAbove && upMatch) {
            stack.push(cx, cy - 1);
            spanAbove = true;
          } else if (spanAbove && !upMatch) {
            spanAbove = false;
          }
        }
        if (cy < gridH - 1) {
          const downIdx = idx + gridW;
          const downMatch = !visited[downIdx] && matchesTarget(downIdx);
          if (!spanBelow && downMatch) {
            stack.push(cx, cy + 1);
            spanBelow = true;
          } else if (spanBelow && !downMatch) {
            spanBelow = false;
          }
        }
        cx++;
      }
    }

    if (filledCount === 0) return false;

    // 1px fringe dilation to eliminate anti-aliasing seams against line art
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = gridW;
    maskCanvas.height = gridH;
    const mCtx = maskCanvas.getContext('2d')!;
    const outImg = mCtx.createImageData(gridW, gridH);
    const out = outImg.data;

    for (let y = 0; y < gridH; y++) {
      const row = y * gridW;
      for (let x = 0; x < gridW; x++) {
        const i = row + x;
        let on = filled[i] === 1;
        if (!on) {
          if (
            (x > 0 && filled[i - 1]) ||
            (x < gridW - 1 && filled[i + 1]) ||
            (y > 0 && filled[i - gridW]) ||
            (y < gridH - 1 && filled[i + gridW])
          ) {
            on = true;
          }
        }
        if (on) {
          const p = i * 4;
          out[p] = fillRgb.r;
          out[p + 1] = fillRgb.g;
          out[p + 2] = fillRgb.b;
          out[p + 3] = fillA;
        }
      }
    }
    mCtx.putImageData(outImg, 0, 0);

    // Stamp filled mask across affected tiles on active layer
    const entry: HistoryEntry = {tiles: new Map()};
    this.drawAcrossTiles(
      layerId,
      {minX, minY, maxX, maxY},
      entry,
      null,
      (ctx) => {
        ctx.drawImage(maskCanvas, minX, minY, worldW, worldH);
      }
    );
    this.finalizeHistoryEntry(entry);
    return true;
  }

  /**
   * Extracts a 1px fringe-dilated binary alpha mask for a closed region starting at `startWorld`.
   * Supports referencing either the active layer only OR all visible layers (e.g. coloring below line art).
   */
  private computeClosedRegionMask(
    layerId: LayerId,
    startWorld: Point2D,
    viewportWorldBounds: WorldBounds,
    tolerance: number,
    layers: readonly LayerConfig[],
    referenceMode: GradientRegionReference
  ): {
    maskCanvas: HTMLCanvasElement;
    regionBounds: WorldBounds;
    gridBounds: WorldBounds;
  } | null {
    const page = this.pageBounds;
    if (
      page &&
      (startWorld.x < 0 ||
        startWorld.y < 0 ||
        startWorld.x >= page.width ||
        startWorld.y >= page.height)
    ) {
      return null;
    }

    const minX = page
      ? 0
      : Math.floor(Math.min(viewportWorldBounds.minX, startWorld.x - 16));
    const minY = page
      ? 0
      : Math.floor(Math.min(viewportWorldBounds.minY, startWorld.y - 16));
    const maxX = page
      ? page.width
      : Math.ceil(Math.max(viewportWorldBounds.maxX, startWorld.x + 16));
    const maxY = page
      ? page.height
      : Math.ceil(Math.max(viewportWorldBounds.maxY, startWorld.y + 16));

    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);

    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(worldW, worldH));
    const gridW = Math.max(1, Math.round(worldW * scale));
    const gridH = Math.max(1, Math.round(worldH * scale));

    const workCanvas = document.createElement('canvas');
    workCanvas.width = gridW;
    workCanvas.height = gridH;
    const wCtx = workCanvas.getContext('2d', {willReadFrequently: true});
    if (!wCtx) return null;

    const tileRange = getTileRangeForBounds({minX, minY, maxX, maxY});
    wCtx.save();
    wCtx.scale(scale, scale);
    wCtx.translate(-minX, -minY);

    if (referenceMode === 'all') {
      for (const layer of layers) {
        if (!layer.visible || layer.opacity <= 0) continue;
        const tileMap = this.layerTiles.get(layer.id);
        if (!tileMap || tileMap.size === 0) continue;
        wCtx.save();
        wCtx.globalAlpha = layer.opacity;
        this.drawTileMapSeamless(wCtx, tileMap, tileRange, {
          maxStitchDim: 3072,
          desiredScreenScale: scale,
        });
        wCtx.restore();
      }
    } else {
      const layerMap = this.layerTiles.get(layerId);
      this.drawTileMapSeamless(wCtx, layerMap, tileRange, {
        maxStitchDim: 3072,
        desiredScreenScale: scale,
      });
    }
    wCtx.restore();

    const sx = clamp(Math.floor((startWorld.x - minX) * scale), 0, gridW - 1);
    const sy = clamp(Math.floor((startWorld.y - minY) * scale), 0, gridH - 1);

    const srcData = wCtx.getImageData(0, 0, gridW, gridH).data;
    const startIdx = (sy * gridW + sx) * 4;
    const sr = srcData[startIdx];
    const sg = srcData[startIdx + 1];
    const sb = srcData[startIdx + 2];
    const sa = srcData[startIdx + 3];

    const tol = clamp(tolerance, 0, 120) * 2.55;
    const visited = new Uint8Array(gridW * gridH);
    const filled = new Uint8Array(gridW * gridH);

    const matchesTarget = (pixelOffset: number): boolean => {
      const idx = pixelOffset * 4;
      const a = srcData[idx + 3];
      if (sa < 12) {
        return a <= Math.max(24, tol * 0.7);
      }
      if (a < 12) return false;
      const dr = Math.abs(srcData[idx] - sr);
      const dg = Math.abs(srcData[idx + 1] - sg);
      const db = Math.abs(srcData[idx + 2] - sb);
      const da = Math.abs(a - sa);
      return dr <= tol && dg <= tol && db <= tol && da <= tol + 24;
    };

    const stack: number[] = [sx, sy];
    let filledCount = 0;

    while (stack.length > 0) {
      const cy = stack.pop()!;
      let cx = stack.pop()!;
      const rowOffset = cy * gridW;

      while (cx >= 0 && !visited[rowOffset + cx] && matchesTarget(rowOffset + cx)) {
        cx--;
      }
      cx++;

      let spanAbove = false;
      let spanBelow = false;

      while (
        cx < gridW &&
        !visited[rowOffset + cx] &&
        matchesTarget(rowOffset + cx)
      ) {
        const idx = rowOffset + cx;
        visited[idx] = 1;
        filled[idx] = 1;
        filledCount++;

        if (cy > 0) {
          const upIdx = idx - gridW;
          const upMatch = !visited[upIdx] && matchesTarget(upIdx);
          if (!spanAbove && upMatch) {
            stack.push(cx, cy - 1);
            spanAbove = true;
          } else if (spanAbove && !upMatch) {
            spanAbove = false;
          }
        }
        if (cy < gridH - 1) {
          const downIdx = idx + gridW;
          const downMatch = !visited[downIdx] && matchesTarget(downIdx);
          if (!spanBelow && downMatch) {
            stack.push(cx, cy + 1);
            spanBelow = true;
          } else if (spanBelow && !downMatch) {
            spanBelow = false;
          }
        }
        cx++;
      }
    }

    if (filledCount === 0) return null;

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = gridW;
    maskCanvas.height = gridH;
    const mCtx = maskCanvas.getContext('2d');
    if (!mCtx) return null;
    const outImg = mCtx.createImageData(gridW, gridH);
    const out = outImg.data;

    let minGx = gridW;
    let minGy = gridH;
    let maxGx = 0;
    let maxGy = 0;

    for (let y = 0; y < gridH; y++) {
      const row = y * gridW;
      for (let x = 0; x < gridW; x++) {
        const i = row + x;
        let on = filled[i] === 1;
        if (!on) {
          if (
            (x > 0 && filled[i - 1]) ||
            (x < gridW - 1 && filled[i + 1]) ||
            (y > 0 && filled[i - gridW]) ||
            (y < gridH - 1 && filled[i + gridW])
          ) {
            on = true;
          }
        }
        if (on) {
          const p = i * 4;
          out[p] = 255;
          out[p + 1] = 255;
          out[p + 2] = 255;
          out[p + 3] = 255;
          if (x < minGx) minGx = x;
          if (x > maxGx) maxGx = x;
          if (y < minGy) minGy = y;
          if (y > maxGy) maxGy = y;
        }
      }
    }
    mCtx.putImageData(outImg, 0, 0);

    const invScale = 1 / scale;
    const regionBounds: WorldBounds = {
      minX: Math.max(minX, Math.floor(minX + minGx * invScale) - 2),
      minY: Math.max(minY, Math.floor(minY + minGy * invScale) - 2),
      maxX: Math.min(maxX, Math.ceil(minX + (maxGx + 1) * invScale) + 2),
      maxY: Math.min(maxY, Math.ceil(minY + (maxGy + 1) * invScale) + 2),
    };

    return {
      maskCanvas,
      regionBounds,
      gridBounds: {minX, minY, maxX, maxY},
    };
  }

  public beginGradientSession(options: {
    layerId: LayerId;
    startWorld: Point2D;
    endWorld: Point2D;
    shape: GradientShape;
    stops: readonly GradientStop[];
    opacity: number;
    scope: GradientScope;
    viewportWorldBounds: WorldBounds;
    layers: readonly LayerConfig[];
    regionReference: GradientRegionReference;
    regionTolerance: number;
  }): {
    ok: boolean;
    resolvedScope?: 'selection' | 'area' | 'region';
    reason?: string;
  } {
    const page = this.pageBounds;
    const sortedStops = sortGradientStops(options.stops);
    const safeOpacity = clamp(options.opacity, 0.05, 1);

    // 1) Active Selection takes highest priority
    if (this.selectionMask && this.selectionMask.worldPoints.length >= 3) {
      let targetBounds: WorldBounds = {...this.selectionMask.bounds};
      if (page) {
        targetBounds = {
          minX: Math.max(0, targetBounds.minX),
          minY: Math.max(0, targetBounds.minY),
          maxX: Math.min(page.width, targetBounds.maxX),
          maxY: Math.min(page.height, targetBounds.maxY),
        };
        if (
          targetBounds.maxX <= targetBounds.minX ||
          targetBounds.maxY <= targetBounds.minY
        ) {
          return {ok: false, reason: '選択範囲が用紙の外側にあります'};
        }
      }
      this.activeGradientSession = {
        layerId: options.layerId,
        startWorld: {...options.startWorld},
        endWorld: {...options.endWorld},
        shape: options.shape,
        stops: sortedStops,
        opacity: safeOpacity,
        resolvedScope: 'selection',
        targetBounds,
        clipPolygon: this.selectionMask.worldPoints.map((p) => ({...p})),
        regionMaskCanvas: null,
        regionGridBounds: null,
      };
      return {ok: true, resolvedScope: 'selection'};
    }

    // 2) Closed Region (flood-fill mask computed once at drag start)
    if (options.scope === 'region') {
      const region = this.computeClosedRegionMask(
        options.layerId,
        options.startWorld,
        options.viewportWorldBounds,
        options.regionTolerance,
        options.layers,
        options.regionReference
      );
      if (!region) {
        return {
          ok: false,
          reason: page
            ? '用紙内の塗りつぶし可能な閉領域が見つかりませんでした'
            : '閉じた領域が見つかりませんでした',
        };
      }
      this.activeGradientSession = {
        layerId: options.layerId,
        startWorld: {...options.startWorld},
        endWorld: {...options.endWorld},
        shape: options.shape,
        stops: sortedStops,
        opacity: safeOpacity,
        resolvedScope: 'region',
        targetBounds: region.regionBounds,
        clipPolygon: null,
        regionMaskCanvas: region.maskCanvas,
        regionGridBounds: region.gridBounds,
      };
      return {ok: true, resolvedScope: 'region'};
    }

    // 3) Whole Page (ShiroBook) OR Snapshot of Visible Viewport (ShiroBoard)
    const targetBounds: WorldBounds = page
      ? {minX: 0, minY: 0, maxX: page.width, maxY: page.height}
      : {
          minX: Math.floor(options.viewportWorldBounds.minX),
          minY: Math.floor(options.viewportWorldBounds.minY),
          maxX: Math.ceil(options.viewportWorldBounds.maxX),
          maxY: Math.ceil(options.viewportWorldBounds.maxY),
        };

    this.activeGradientSession = {
      layerId: options.layerId,
      startWorld: {...options.startWorld},
      endWorld: {...options.endWorld},
      shape: options.shape,
      stops: sortedStops,
      opacity: safeOpacity,
      resolvedScope: 'area',
      targetBounds,
      clipPolygon: null,
      regionMaskCanvas: null,
      regionGridBounds: null,
    };
    return {ok: true, resolvedScope: 'area'};
  }

  public updateGradientSession(patch: {
    startWorld?: Point2D;
    endWorld?: Point2D;
    shape?: GradientShape;
    stops?: readonly GradientStop[];
    opacity?: number;
  }): boolean {
    const s = this.activeGradientSession;
    if (!s) return false;
    if (patch.startWorld) s.startWorld = {...patch.startWorld};
    if (patch.endWorld) s.endWorld = {...patch.endWorld};
    if (patch.shape) s.shape = patch.shape;
    if (patch.stops) s.stops = sortGradientStops(patch.stops);
    if (patch.opacity !== undefined) s.opacity = clamp(patch.opacity, 0.05, 1);
    return true;
  }

  public hasActiveGradientSession(): boolean {
    return this.activeGradientSession !== null;
  }

  public cancelGradientSession(): void {
    this.activeGradientSession = null;
  }

  private buildMaskedGradientCanvas(
    session: NonNullable<InfiniteCanvasEngine['activeGradientSession']>
  ): HTMLCanvasElement | null {
    const mask = session.regionMaskCanvas;
    const gridBounds = session.regionGridBounds;
    if (!mask || !gridBounds) return null;

    if (!this.gradientMaskScratchCanvas) {
      this.gradientMaskScratchCanvas = document.createElement('canvas');
    }
    const scratch = this.gradientMaskScratchCanvas;
    if (scratch.width !== mask.width || scratch.height !== mask.height) {
      scratch.width = mask.width;
      scratch.height = mask.height;
    }
    const sCtx = scratch.getContext('2d');
    if (!sCtx) return null;

    const worldW = Math.max(1, gridBounds.maxX - gridBounds.minX);
    const worldH = Math.max(1, gridBounds.maxY - gridBounds.minY);
    const scaleX = mask.width / worldW;
    const scaleY = mask.height / worldH;

    sCtx.save();
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.globalAlpha = 1;
    sCtx.globalCompositeOperation = 'copy';
    sCtx.drawImage(mask, 0, 0);

    sCtx.globalCompositeOperation = 'source-in';
    sCtx.scale(scaleX, scaleY);
    sCtx.translate(-gridBounds.minX, -gridBounds.minY);
    sCtx.fillStyle = buildCanvasGradient(
      sCtx,
      session.shape,
      session.startWorld.x,
      session.startWorld.y,
      session.endWorld.x,
      session.endWorld.y,
      session.stops,
      session.opacity
    );
    sCtx.fillRect(gridBounds.minX, gridBounds.minY, worldW, worldH);
    sCtx.restore();

    return scratch;
  }

  private renderGradientSessionOnWorldCtx(
    ctx: CanvasRenderingContext2D,
    session: NonNullable<InfiniteCanvasEngine['activeGradientSession']>,
    layerOpacity: number
  ): void {
    ctx.save();
    ctx.globalAlpha = layerOpacity;

    if (session.regionMaskCanvas && session.regionGridBounds) {
      const masked = this.buildMaskedGradientCanvas(session);
      if (masked) {
        const gb = session.regionGridBounds;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          masked,
          gb.minX,
          gb.minY,
          gb.maxX - gb.minX,
          gb.maxY - gb.minY
        );
      }
      ctx.restore();
      return;
    }

    if (session.clipPolygon && session.clipPolygon.length >= 3) {
      this.applyPolygonClip(ctx, session.clipPolygon);
    }

    const tb = session.targetBounds;
    ctx.fillStyle = buildCanvasGradient(
      ctx,
      session.shape,
      session.startWorld.x,
      session.startWorld.y,
      session.endWorld.x,
      session.endWorld.y,
      session.stops,
      session.opacity
    );
    ctx.fillRect(tb.minX, tb.minY, tb.maxX - tb.minX, tb.maxY - tb.minY);
    ctx.restore();
  }

  public commitGradientSession(): boolean {
    const session = this.activeGradientSession;
    if (!session) return false;
    this.activeGradientSession = null;

    const tb = session.targetBounds;
    if (tb.maxX <= tb.minX || tb.maxY <= tb.minY) {
      return false;
    }

    const entry: HistoryEntry = {tiles: new Map()};

    if (session.regionMaskCanvas && session.regionGridBounds) {
      const masked = this.buildMaskedGradientCanvas(session);
      if (!masked) return false;
      const gb = session.regionGridBounds;
      const gw = gb.maxX - gb.minX;
      const gh = gb.maxY - gb.minY;

      this.drawAcrossTiles(
        session.layerId,
        tb,
        entry,
        null,
        (tileCtx) => {
          tileCtx.imageSmoothingEnabled = true;
          tileCtx.imageSmoothingQuality = 'high';
          tileCtx.drawImage(masked, gb.minX, gb.minY, gw, gh);
        },
        true
      );
    } else {
      const hasClip = Boolean(
        session.clipPolygon && session.clipPolygon.length >= 3
      );
      this.drawAcrossTiles(
        session.layerId,
        tb,
        entry,
        null,
        (tileCtx) => {
          if (hasClip && session.clipPolygon) {
            this.applyPolygonClip(tileCtx, session.clipPolygon);
          }
          tileCtx.fillStyle = buildCanvasGradient(
            tileCtx,
            session.shape,
            session.startWorld.x,
            session.startWorld.y,
            session.endWorld.x,
            session.endWorld.y,
            session.stops,
            session.opacity
          );
          tileCtx.fillRect(
            tb.minX,
            tb.minY,
            tb.maxX - tb.minX,
            tb.maxY - tb.minY
          );
        },
        true
      );
    }

    this.finalizeHistoryEntry(entry);
    return true;
  }

  private drawBoardGrid(
    ctx: CanvasRenderingContext2D,
    worldBounds: WorldBounds,
    screenScale: number,
    grid?: BoardGridSettings
  ): void {
    if (!grid || !grid.visible || grid.opacity <= 0) return;

    const safeScale = Math.max(0.05, screenScale);
    const density = this.pageBounds ? 1 : this.worldDensityScale;
    const baseSpacing = clamp(Math.round(grid.spacing || 40), 16, 160) * density;
    const minScreenGap = grid.type === 'dot' ? 10 : 8;

    let step = baseSpacing;
    while (step * safeScale < minScreenGap && step < baseSpacing * 64) {
      step *= 2;
    }

    const spanX = Math.max(1, worldBounds.maxX - worldBounds.minX);
    const spanY = Math.max(1, worldBounds.maxY - worldBounds.minY);
    const maxLinesPerAxis = grid.type === 'dot' ? 140 : 320;
    while (
      (spanX / step > maxLinesPerAxis || spanY / step > maxLinesPerAxis) &&
      step < baseSpacing * 256
    ) {
      step *= 2;
    }

    const startX = Math.floor(worldBounds.minX / step) * step;
    const endX = Math.ceil(worldBounds.maxX / step) * step;
    const startY = Math.floor(worldBounds.minY / step) * step;
    const endY = Math.ceil(worldBounds.maxY / step) * step;

    ctx.save();
    ctx.globalAlpha = clamp(grid.opacity, 0.05, 1);

    if (grid.type === 'grid' || grid.type === 'ruled') {
      ctx.strokeStyle = grid.color;
      ctx.lineWidth = 1 / safeScale;
      ctx.beginPath();

      if (grid.type === 'grid') {
        for (let x = startX; x <= endX; x += step) {
          ctx.moveTo(x, worldBounds.minY);
          ctx.lineTo(x, worldBounds.maxY);
        }
      }
      for (let y = startY; y <= endY; y += step) {
        ctx.moveTo(worldBounds.minX, y);
        ctx.lineTo(worldBounds.maxX, y);
      }

      ctx.stroke();
    } else if (grid.type === 'dot') {
      ctx.fillStyle = grid.color;
      const dotRadius =
        clamp(1.25 * Math.sqrt(Math.max(0.25, safeScale)), 1.0, 2.2) /
        safeScale;
      ctx.beginPath();
      for (let y = startY; y <= endY; y += step) {
        for (let x = startX; x <= endX; x += step) {
          ctx.moveTo(x + dotRadius, y);
          ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        }
      }
      ctx.fill();
    }

    ctx.restore();
  }

  private getViewportContext(
    canvas: HTMLCanvasElement,
    desynchronized: boolean
  ): CanvasRenderingContext2D | null {
    const cached = this.viewportCtxCache.get(canvas);
    if (cached) return cached;

    let ctx: CanvasRenderingContext2D | null = null;
    if (desynchronized) {
      try {
        ctx = canvas.getContext('2d', {
          alpha: false,
          desynchronized: true,
        });
      } catch {
        ctx = null;
      }
    }
    if (!ctx) {
      try {
        ctx = canvas.getContext('2d', {alpha: false});
      } catch {
        ctx = canvas.getContext('2d');
      }
    }
    if (ctx) {
      this.viewportCtxCache.set(canvas, ctx);
    }
    return ctx;
  }

  private renderBackgroundAndGrid(
    ctx: CanvasRenderingContext2D,
    vw: number,
    vh: number,
    dpr: number,
    camera: CameraState,
    visibleBounds: WorldBounds,
    backgroundColor: string,
    grid?: BoardGridSettings
  ): void {
    const page = this.pageBounds;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = page ? '#E4E4E7' : backgroundColor;
    ctx.fillRect(0, 0, vw, vh);

    ctx.translate(vw / 2, vh / 2);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.rotate(camera.rotation);
    ctx.translate(-camera.x, -camera.y);

    if (page) {
      // Studio desk drop shadow & crisp paper sheet frame
      ctx.save();
      ctx.shadowColor = 'rgba(24, 24, 27, 0.14)';
      ctx.shadowBlur = 28;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 8;
      ctx.fillStyle = backgroundColor || '#FFFFFF';
      ctx.fillRect(0, 0, page.width, page.height);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, page.width, page.height);
      ctx.clip();
      const pageVisibleBounds: WorldBounds = {
        minX: Math.max(0, visibleBounds.minX),
        minY: Math.max(0, visibleBounds.minY),
        maxX: Math.min(page.width, visibleBounds.maxX),
        maxY: Math.min(page.height, visibleBounds.maxY),
      };
      this.drawBoardGrid(ctx, pageVisibleBounds, camera.zoom, grid);
      ctx.restore();

      const isFullBleedCoveringViewport =
        Math.abs(camera.rotation) < 1e-4 &&
        visibleBounds.minX >= -0.5 &&
        visibleBounds.minY >= -0.5 &&
        visibleBounds.maxX <= page.width + 0.5 &&
        visibleBounds.maxY <= page.height + 0.5;

      if (!isFullBleedCoveringViewport) {
        ctx.save();
        ctx.strokeStyle = 'rgba(24, 24, 27, 0.14)';
        ctx.lineWidth = Math.max(0.75, 1 / camera.zoom);
        ctx.strokeRect(0, 0, page.width, page.height);
        ctx.restore();
      }
      return;
    }

    this.drawBoardGrid(ctx, visibleBounds, camera.zoom, grid);

    // Subtle luminance-adaptive origin anchor mark at world (0,0)
    const bgRgb = hexToRgb(backgroundColor);
    const luminance = 0.299 * bgRgb.r + 0.587 * bgRgb.g + 0.114 * bgRgb.b;
    const crossHalf = 10 / camera.zoom;
    ctx.save();
    ctx.strokeStyle =
      luminance < 128
        ? 'rgba(255, 255, 255, 0.24)'
        : 'rgba(24, 24, 27, 0.14)';
    ctx.lineWidth = 1 / camera.zoom;
    ctx.beginPath();
    ctx.moveTo(-crossHalf, 0);
    ctx.lineTo(crossHalf, 0);
    ctx.moveTo(0, -crossHalf);
    ctx.lineTo(0, crossHalf);
    ctx.stroke();
    ctx.restore();
  }

  private renderSingleLayerLive(
    ctx: CanvasRenderingContext2D,
    layer: LayerConfig,
    camera: CameraState,
    visibleTileRange: {
      minTx: number;
      maxTx: number;
      minTy: number;
      maxTy: number;
    },
    screenScale: number
  ): void {
    const tileMap = this.layerTiles.get(layer.id);

    ctx.save();
    ctx.globalAlpha = layer.opacity;
    this.drawTileMapSeamless(ctx, tileMap, visibleTileRange, {
      maxStitchDim: 2560,
      desiredScreenScale: screenScale,
    });

    // Live semi-transparent ink preview layer before stroke commits
    if (
      this.activeStroke &&
      this.activeStroke.layerId === layer.id &&
      this.activeStroke.inkBufferTiles
    ) {
      ctx.globalAlpha =
        layer.opacity * clamp(this.activeStroke.settings.opacity, 0.05, 1);
      this.drawTileMapSeamless(
        ctx,
        this.activeStroke.inkBufferTiles,
        visibleTileRange,
        {
          maxStitchDim: 2560,
          desiredScreenScale: screenScale,
        }
      );
    }

    // Live watercolor preview layer before stroke commits
    if (
      this.activeStroke &&
      this.activeStroke.layerId === layer.id &&
      this.activeStroke.watercolorTiles
    ) {
      ctx.globalAlpha =
        layer.opacity * clamp(this.activeStroke.settings.opacity, 0.08, 0.92);
      this.drawTileMapSeamless(
        ctx,
        this.activeStroke.watercolorTiles,
        visibleTileRange,
        {
          maxStitchDim: 2560,
          desiredScreenScale: screenScale,
        }
      );
    }

    // Zero-lag transient chase & predicted tip preview for pen strokes
    if (
      this.activeStroke &&
      this.activeStroke.layerId === layer.id &&
      this.activeStroke.hasMoved &&
      this.activeStroke.tool === 'pen' &&
      this.activeStroke.globalPressure.lowLatencyPreview
    ) {
      const s = this.activeStroke;
      const previewChain: Point2D[] = [s.lastDrawnPoint];
      const pushIfDistinct = (pt: Point2D) => {
        const prev = previewChain[previewChain.length - 1];
        if (
          Math.hypot(pt.x - prev.x, pt.y - prev.y) >
          0.35 / Math.max(1, camera.zoom)
        ) {
          previewChain.push(pt);
        }
      };
      pushIfDistinct(s.lastWorld);
      pushIfDistinct(s.lastRawWorld);
      // Append up to 2 predicted pointer positions for ultra-responsive stylus feel
      for (let pi = 0; pi < Math.min(2, s.predictedPoints.length); pi++) {
        pushIfDistinct(s.predictedPoints[pi]);
      }

      if (previewChain.length >= 2) {
        ctx.save();
        const previewOpacity =
          s.settings.penVariant === 'pencil'
            ? clamp(
                layer.opacity * s.lastDrawnPencilPreviewAlpha * 0.65,
                0.03,
                0.38
              )
            : clamp(
                layer.opacity * s.settings.opacity * s.lastDrawnOpacityFactor,
                0.06,
                1
              );
        ctx.globalAlpha = previewOpacity;
        ctx.fillStyle = s.settings.color;
        const rBase = Math.max(0.35, s.lastDrawnRadius);
        for (let ci = 0; ci < previewChain.length - 1; ci++) {
          const a = previewChain[ci];
          const b = previewChain[ci + 1];
          const rA = ci === 0 ? rBase : rBase * 0.92;
          const rB =
            ci === previewChain.length - 2 ? rBase * 0.82 : rBase * 0.92;
          fillVariableWidthCapsule(ctx, a.x, a.y, rA, b.x, b.y, rB);
        }
        ctx.restore();
      }
    }

    // Live floating selection transform preview at each target layer's exact z-order
    const floatingEntry = this.floatingTransform?.entries.get(layer.id);
    if (this.floatingTransform && floatingEntry && floatingEntry.hasPixels) {
      const ft = this.floatingTransform;
      const w = ft.sourceBounds.maxX - ft.sourceBounds.minX;
      const h = ft.sourceBounds.maxY - ft.sourceBounds.minY;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(ft.transform.centerX, ft.transform.centerY);
      ctx.rotate(ft.transform.rotation);
      ctx.scale(
        ft.transform.scaleX * (ft.transform.flipX ? -1 : 1),
        ft.transform.scaleY * (ft.transform.flipY ? -1 : 1)
      );
      ctx.drawImage(floatingEntry.sourceCanvas, -w * 0.5, -h * 0.5, w, h);
      ctx.restore();
    }

    // Live interactive gradient preview at the target layer's exact z-order
    if (
      this.activeGradientSession &&
      this.activeGradientSession.layerId === layer.id
    ) {
      this.renderGradientSessionOnWorldCtx(
        ctx,
        this.activeGradientSession,
        layer.opacity
      );
    }

    ctx.restore();
  }

  private ensureStrokeCompositeCache(
    targetW: number,
    targetH: number,
    vw: number,
    vh: number,
    dpr: number,
    camera: CameraState,
    layers: LayerConfig[],
    activeLayerId: LayerId,
    backgroundColor: string,
    visibleBounds: WorldBounds,
    visibleTileRange: {
      minTx: number;
      maxTx: number;
      minTy: number;
      maxTy: number;
    },
    screenScale: number,
    grid?: BoardGridSettings
  ): StrokeCompositeCache | null {
    const activeIdx = layers.findIndex((l) => l.id === activeLayerId);
    if (activeIdx < 0) return null;

    const layerSig = layers
      .map((l) => `${l.id}:${l.visible ? 1 : 0}:${l.opacity.toFixed(2)}`)
      .join(',');
    const gridSig = grid
      ? `${grid.visible ? 1 : 0}:${grid.type}:${grid.color}:${grid.opacity.toFixed(2)}:${grid.spacing}`
      : 'none';
    const pageSig = this.pageBounds
      ? `${this.pageBounds.width}x${this.pageBounds.height}`
      : 'inf';
    const key = [
      this.boardId,
      activeLayerId,
      pageSig,
      targetW,
      targetH,
      dpr,
      camera.x.toFixed(2),
      camera.y.toFixed(2),
      camera.zoom.toFixed(4),
      camera.rotation.toFixed(4),
      backgroundColor,
      gridSig,
      layerSig,
    ].join('|');

    if (this.strokeCompositeCache && this.strokeCompositeCache.key === key) {
      return this.strokeCompositeCache;
    }

    const belowCanvas =
      this.strokeCompositeCache?.belowCanvas ?? document.createElement('canvas');
    if (belowCanvas.width !== targetW || belowCanvas.height !== targetH) {
      belowCanvas.width = targetW;
      belowCanvas.height = targetH;
    }
    const belowCtx = belowCanvas.getContext('2d');
    if (!belowCtx) return null;

    belowCtx.save();
    this.renderBackgroundAndGrid(
      belowCtx,
      vw,
      vh,
      dpr,
      camera,
      visibleBounds,
      backgroundColor,
      grid
    );
    if (this.pageBounds) {
      belowCtx.beginPath();
      belowCtx.rect(0, 0, this.pageBounds.width, this.pageBounds.height);
      belowCtx.clip();
    }
    for (let i = 0; i < activeIdx; i++) {
      const layer = layers[i];
      if (!layer.visible || layer.opacity <= 0) continue;
      const tileMap = this.layerTiles.get(layer.id);
      if (!tileMap || tileMap.size === 0) continue;
      belowCtx.save();
      belowCtx.globalAlpha = layer.opacity;
      this.drawTileMapSeamless(belowCtx, tileMap, visibleTileRange, {
        maxStitchDim: 2560,
        desiredScreenScale: screenScale,
      });
      belowCtx.restore();
    }
    belowCtx.restore();

    const aboveCanvas =
      this.strokeCompositeCache?.aboveCanvas ?? document.createElement('canvas');
    let hasAboveLayers = false;
    for (let i = activeIdx + 1; i < layers.length; i++) {
      const layer = layers[i];
      if (!layer.visible || layer.opacity <= 0) continue;
      const tileMap = this.layerTiles.get(layer.id);
      if (tileMap && tileMap.size > 0) {
        hasAboveLayers = true;
        break;
      }
    }

    if (hasAboveLayers) {
      if (aboveCanvas.width !== targetW || aboveCanvas.height !== targetH) {
        aboveCanvas.width = targetW;
        aboveCanvas.height = targetH;
      }
      const aboveCtx = aboveCanvas.getContext('2d');
      if (aboveCtx) {
        aboveCtx.save();
        aboveCtx.setTransform(1, 0, 0, 1, 0, 0);
        aboveCtx.clearRect(0, 0, targetW, targetH);
        aboveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        aboveCtx.translate(vw / 2, vh / 2);
        aboveCtx.scale(camera.zoom, camera.zoom);
        aboveCtx.rotate(camera.rotation);
        aboveCtx.translate(-camera.x, -camera.y);
        if (this.pageBounds) {
          aboveCtx.beginPath();
          aboveCtx.rect(0, 0, this.pageBounds.width, this.pageBounds.height);
          aboveCtx.clip();
        }
        for (let i = activeIdx + 1; i < layers.length; i++) {
          const layer = layers[i];
          if (!layer.visible || layer.opacity <= 0) continue;
          const tileMap = this.layerTiles.get(layer.id);
          if (!tileMap || tileMap.size === 0) continue;
          aboveCtx.save();
          aboveCtx.globalAlpha = layer.opacity;
          this.drawTileMapSeamless(aboveCtx, tileMap, visibleTileRange, {
            maxStitchDim: 2560,
            desiredScreenScale: screenScale,
          });
          aboveCtx.restore();
        }
        aboveCtx.restore();
      }
    }

    this.strokeCompositeCache = {
      key,
      belowCanvas,
      aboveCanvas,
      hasAboveLayers,
    };
    return this.strokeCompositeCache;
  }

  public renderToViewport(
    canvas: HTMLCanvasElement,
    vw: number,
    vh: number,
    camera: CameraState,
    layers: LayerConfig[],
    backgroundColor = '#FFFFFF',
    grid?: BoardGridSettings,
    options?: {desynchronized?: boolean}
  ): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(vw * dpr));
    const targetH = Math.max(1, Math.round(vh * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      this.strokeCompositeCache = null;
    }

    const ctx = this.getViewportContext(
      canvas,
      options?.desynchronized ?? false
    );
    if (!ctx) return;

    const visibleBounds = getVisibleWorldBounds(vw, vh, camera, 32);
    const visibleTileRange = getTileRangeForBounds(visibleBounds);
    const screenScale = camera.zoom * dpr;

    // O(1) active-stroke fast path: cache static layers above & below the active layer
    // so multi-layer boards (up to 20 layers) stay silky-smooth at 60–120fps on pen displays
    if (this.activeStroke && !this.floatingTransform) {
      const activeLayer = layers.find(
        (l) => l.id === this.activeStroke!.layerId
      );
      if (activeLayer && activeLayer.visible && activeLayer.opacity > 0) {
        const cache = this.ensureStrokeCompositeCache(
          targetW,
          targetH,
          vw,
          vh,
          dpr,
          camera,
          layers,
          activeLayer.id,
          backgroundColor,
          visibleBounds,
          visibleTileRange,
          screenScale,
          grid
        );
        if (cache) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'source-over';
          ctx.drawImage(cache.belowCanvas, 0, 0);

          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.translate(vw / 2, vh / 2);
          ctx.scale(camera.zoom, camera.zoom);
          ctx.rotate(camera.rotation);
          ctx.translate(-camera.x, -camera.y);
          if (this.pageBounds) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, this.pageBounds.width, this.pageBounds.height);
            ctx.clip();
            this.renderSingleLayerLive(
              ctx,
              activeLayer,
              camera,
              visibleTileRange,
              screenScale
            );
            ctx.restore();
          } else {
            this.renderSingleLayerLive(
              ctx,
              activeLayer,
              camera,
              visibleTileRange,
              screenScale
            );
          }

          if (cache.hasAboveLayers) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = 1;
            ctx.drawImage(cache.aboveCanvas, 0, 0);
          }
          ctx.restore();
          return;
        }
      }
    }

    ctx.save();
    this.renderBackgroundAndGrid(
      ctx,
      vw,
      vh,
      dpr,
      camera,
      visibleBounds,
      backgroundColor,
      grid
    );

    if (this.pageBounds) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.pageBounds.width, this.pageBounds.height);
      ctx.clip();
    }
    for (const layer of layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      this.renderSingleLayerLive(
        ctx,
        layer,
        camera,
        visibleTileRange,
        screenScale
      );
    }
    if (this.pageBounds) {
      ctx.restore();
    }

    ctx.restore();
  }

  /**
   * Exports either the entire current viewport OR a user-selected screen crop rect.
   * Respects current zoom, pan, rotation, layer visibility, opacity, optional ruling lines,
   * configurable exportScale (up to 6144px), and PNG pHYs DPI metadata.
   */
  public async exportImage(params: {
    cropRect: CropRectScreen | null;
    vw: number;
    vh: number;
    camera: CameraState;
    layers: LayerConfig[];
    format: ExportFormat;
    includeBackground: boolean;
    backgroundColor: string;
    grid?: BoardGridSettings;
    includeGrid?: boolean;
    exportScale?: number;
    maxDim?: number;
    dpi?: number;
  }): Promise<{
    blob: Blob;
    width: number;
    height: number;
    previewUrl: string;
    wasDownscaled?: boolean;
  }> {
    const {
      cropRect,
      vw,
      vh,
      camera,
      layers,
      format,
      includeBackground,
      backgroundColor,
      grid,
      includeGrid,
    } = params;
    const rect: CropRectScreen = cropRect ?? {x: 0, y: 0, width: vw, height: vh};

    const safeW = Math.max(8, Math.round(rect.width));
    const safeH = Math.max(8, Math.round(rect.height));

    const requestedScale = clamp(params.exportScale ?? 2, 0.5, 4);
    const maxDim = clamp(Math.round(params.maxDim ?? 6144), 512, 6144);
    const clampedScale = Math.min(
      requestedScale,
      maxDim / Math.max(safeW, safeH)
    );
    const targetW = Math.max(1, Math.round(safeW * clampedScale));
    const targetH = Math.max(1, Math.round(safeH * clampedScale));
    const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const quality = format === 'jpeg' ? 0.92 : undefined;

    const worldCorners = getScreenRectWorldCorners(
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      vw,
      vh,
      camera
    );
    const bounds = getBoundsOfPoints(worldCorners);
    const exportTileRange = getTileRangeForBounds(bounds, 1);

    const renderToCanvas = async (
      outW: number,
      outH: number
    ): Promise<{blob: Blob; canvas: HTMLCanvasElement} | null> => {
      const outCanvas = document.createElement('canvas');
      outCanvas.width = outW;
      outCanvas.height = outH;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) return null;

      if (includeBackground || format === 'jpeg') {
        ctx.fillStyle = backgroundColor || '#FFFFFF';
        ctx.fillRect(0, 0, outW, outH);
      }

      const scaleX = outW / safeW;
      const scaleY = outH / safeH;

      ctx.save();
      ctx.scale(scaleX, scaleY);
      ctx.translate(-rect.x, -rect.y);

      // Exact same camera transform as viewport
      ctx.translate(vw / 2, vh / 2);
      ctx.scale(camera.zoom, camera.zoom);
      ctx.rotate(camera.rotation);
      ctx.translate(-camera.x, -camera.y);

      if (includeGrid && grid?.visible) {
        this.drawBoardGrid(ctx, bounds, camera.zoom * scaleX, grid);
      }

      const stitchLimit = Math.min(6144, Math.max(3072, Math.max(outW, outH)));
      for (const layer of layers) {
        if (!layer.visible || layer.opacity <= 0) continue;
        const tileMap = this.layerTiles.get(layer.id);
        if (!tileMap || tileMap.size === 0) continue;

        ctx.save();
        ctx.globalAlpha = layer.opacity;
        this.drawTileMapSeamless(ctx, tileMap, exportTileRange, {
          maxStitchDim: stitchLimit,
          desiredScreenScale: camera.zoom * scaleX,
        });
        ctx.restore();
      }

      ctx.restore();

      const blob = await canvasToBlob(outCanvas, mime, quality);
      if (!blob || blob.size === 0) return null;
      return {blob, canvas: outCanvas};
    };

    let outW = targetW;
    let outH = targetH;
    let wasDownscaled = clampedScale < requestedScale - 0.01;
    let rendered = await renderToCanvas(outW, outH);

    // Graceful mobile Safari fallback if backing-store area exceeds ~16MP
    if (!rendered && outW * outH > 16_000_000) {
      const safeFactor = Math.sqrt(15_500_000 / (outW * outH));
      outW = Math.max(512, Math.floor(outW * safeFactor));
      outH = Math.max(512, Math.floor(outH * safeFactor));
      wasDownscaled = true;
      rendered = await renderToCanvas(outW, outH);
    }

    if (!rendered) {
      throw new Error('画像の書き出しに失敗しました');
    }

    let finalBlob = rendered.blob;
    if (format === 'png' && params.dpi && params.dpi > 0) {
      finalBlob = await injectPngDpi(finalBlob, params.dpi);
    }

    // Build a lightweight <=640px preview data URL
    const maxPreviewEdge = 640;
    const previewScale = Math.min(1, maxPreviewEdge / Math.max(outW, outH));
    let previewUrl = '';
    if (previewScale < 1) {
      const previewCanvas = document.createElement('canvas');
      previewCanvas.width = Math.max(16, Math.round(outW * previewScale));
      previewCanvas.height = Math.max(16, Math.round(outH * previewScale));
      const pCtx = previewCanvas.getContext('2d');
      if (pCtx) {
        pCtx.imageSmoothingEnabled = true;
        pCtx.imageSmoothingQuality = 'high';
        pCtx.drawImage(
          rendered.canvas,
          0,
          0,
          previewCanvas.width,
          previewCanvas.height
        );
        previewUrl = previewCanvas.toDataURL(mime, quality);
      }
    }
    if (!previewUrl) {
      previewUrl = rendered.canvas.toDataURL(mime, quality);
    }

    return {blob: finalBlob, width: outW, height: outH, previewUrl, wasDownscaled};
  }

  public generateThumbnail(
    vw: number,
    vh: number,
    camera: CameraState,
    layers: LayerConfig[],
    backgroundColor = '#FFFFFF',
    grid?: BoardGridSettings
  ): string {
    const thumbW = 320;
    const thumbH = 200;
    const c = document.createElement('canvas');
    c.width = thumbW;
    c.height = thumbH;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = backgroundColor || '#FFFFFF';
    ctx.fillRect(0, 0, thumbW, thumbH);

    const scaleX = thumbW / Math.max(1, vw);
    const scaleY = thumbH / Math.max(1, vh);
    const fitScale = Math.min(scaleX, scaleY);

    ctx.save();
    ctx.translate(thumbW / 2, thumbH / 2);
    ctx.scale(camera.zoom * fitScale, camera.zoom * fitScale);
    ctx.rotate(camera.rotation);
    ctx.translate(-camera.x, -camera.y);

    const visibleBounds = getVisibleWorldBounds(vw, vh, camera, 120);
    this.drawBoardGrid(ctx, visibleBounds, camera.zoom * fitScale, grid);

    const thumbTileRange = getTileRangeForBounds(visibleBounds);
    const thumbScale = camera.zoom * fitScale;

    for (const layer of layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      const tileMap = this.layerTiles.get(layer.id);
      if (!tileMap || tileMap.size === 0) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      this.drawTileMapSeamless(ctx, tileMap, thumbTileRange, {
        maxStitchDim: 1536,
        desiredScreenScale: thumbScale,
      });
      ctx.restore();
    }

    ctx.restore();
    return c.toDataURL('image/jpeg', 0.72);
  }

  /**
   * Merge upperLayerId down onto lowerLayerId (respecting upperOpacity) and clear upperLayerId.
   */
  public mergeLayerDown(
    upperLayerId: LayerId,
    lowerLayerId: LayerId,
    upperOpacity: number
  ): boolean {
    if (upperLayerId === lowerLayerId) return false;
    if (this.activeStroke) {
      this.endStroke();
    }
    const upperMap = this.layerTiles.get(upperLayerId);
    if (!upperMap || upperMap.size === 0) {
      return true;
    }

    const entry: HistoryEntry = {tiles: new Map()};
    const alpha = clamp(upperOpacity, 0, 1);

    for (const [localKey, upperCanvas] of upperMap.entries()) {
      const [txStr, tyStr] = localKey.split(',');
      const tx = Number(txStr);
      const ty = Number(tyStr);
      if (!Number.isInteger(tx) || !Number.isInteger(ty)) continue;

      this.snapshotTileForHistory(entry, lowerLayerId, tx, ty);
      this.snapshotTileForHistory(entry, upperLayerId, tx, ty);

      if (alpha > 0) {
        const lowerTile = this.getOrCreateTile(lowerLayerId, tx, ty);
        const lCtx = lowerTile.getContext('2d', {willReadFrequently: true});
        if (lCtx) {
          lCtx.save();
          lCtx.globalAlpha = alpha;
          lCtx.globalCompositeOperation = 'source-over';
          lCtx.drawImage(upperCanvas, 0, 0);
          lCtx.restore();
        }
      }

      const uCtx = upperCanvas.getContext('2d', {willReadFrequently: true});
      uCtx?.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
    }

    this.finalizeHistoryEntry(entry);
    this.strokeCompositeCache = null;
    return true;
  }

  /**
   * Exports the full fixed page rect [0..pageWidth, 0..pageHeight] cleanly at native resolution
   * (up to 6144px), embedding PNG pHYs DPI metadata when provided and falling back gracefully
   * if a mobile browser rejects very large backing-store canvas allocations.
   */
  public async exportFullPageImage(params: {
    layers: LayerConfig[];
    format: ExportFormat;
    includeBackground: boolean;
    backgroundColor: string;
    grid?: BoardGridSettings;
    includeGrid?: boolean;
    dpi?: number;
  }): Promise<{
    blob: Blob;
    width: number;
    height: number;
    previewUrl: string;
    wasDownscaled?: boolean;
  }> {
    const page = this.pageBounds;
    if (!page) {
      throw new Error('固定ページモードではありません');
    }
    const nativeW = Math.max(1, page.width);
    const nativeH = Math.max(1, page.height);
    const mime = params.format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const quality = params.format === 'jpeg' ? 0.92 : undefined;

    const renderToCanvas = async (
      targetW: number,
      targetH: number
    ): Promise<{blob: Blob; canvas: HTMLCanvasElement} | null> => {
      const outCanvas = document.createElement('canvas');
      outCanvas.width = targetW;
      outCanvas.height = targetH;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) return null;

      if (params.includeBackground || params.format === 'jpeg') {
        ctx.fillStyle = params.backgroundColor || '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
      }

      const scaleX = targetW / nativeW;
      const scaleY = targetH / nativeH;
      const isNativeOneToOne = targetW === nativeW && targetH === nativeH;

      ctx.save();
      if (!isNativeOneToOne) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.scale(scaleX, scaleY);
      }

      const pageBoundsWorld: WorldBounds = {
        minX: 0,
        minY: 0,
        maxX: nativeW,
        maxY: nativeH,
      };

      if (params.includeGrid && params.grid?.visible) {
        this.drawBoardGrid(ctx, pageBoundsWorld, scaleX, params.grid);
      }

      const tileRange = getTileRangeForBounds(pageBoundsWorld, 0);
      for (const layer of params.layers) {
        if (!layer.visible || layer.opacity <= 0) continue;
        const tileMap = this.layerTiles.get(layer.id);
        if (!tileMap || tileMap.size === 0) continue;
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        if (isNativeOneToOne) {
          // Exact integer 1:1 coordinates eliminate subpixel seams and avoid extra full-page stitch RAM
          for (let ty = tileRange.minTy; ty <= tileRange.maxTy; ty++) {
            for (let tx = tileRange.minTx; tx <= tileRange.maxTx; tx++) {
              const tile = tileMap.get(`${tx}:${ty}`);
              if (!tile) continue;
              ctx.drawImage(tile, tx * TILE_SIZE, ty * TILE_SIZE);
            }
          }
        } else {
          this.drawTileMapSeamless(ctx, tileMap, tileRange, {
            maxStitchDim: 4096,
          });
        }
        ctx.restore();
      }
      ctx.restore();

      const blob = await canvasToBlob(outCanvas, mime, quality);
      if (!blob || blob.size === 0) return null;
      return {blob, canvas: outCanvas};
    };

    let outW = nativeW;
    let outH = nativeH;
    let wasDownscaled = false;
    let rendered = await renderToCanvas(nativeW, nativeH);

    // Graceful mobile Safari fallback if backing-store area exceeds ~16MP
    if (!rendered && nativeW * nativeH > 16_000_000) {
      const safeFactor = Math.sqrt(15_500_000 / (nativeW * nativeH));
      outW = Math.max(512, Math.floor(nativeW * safeFactor));
      outH = Math.max(512, Math.floor(nativeH * safeFactor));
      wasDownscaled = true;
      rendered = await renderToCanvas(outW, outH);
    }

    if (!rendered) {
      throw new Error('ページ画像の書き出しに失敗しました');
    }

    let finalBlob = rendered.blob;
    if (params.format === 'png' && params.dpi && params.dpi > 0) {
      const effectiveDpi = wasDownscaled
        ? Math.max(72, Math.round(params.dpi * (outW / nativeW)))
        : params.dpi;
      finalBlob = await injectPngDpi(finalBlob, effectiveDpi);
    }

    // Build a lightweight <=640px preview data URL to avoid holding multi-MB base64 strings in state
    const maxPreviewEdge = 640;
    const previewScale = Math.min(1, maxPreviewEdge / Math.max(outW, outH));
    let previewUrl = '';
    if (previewScale < 1) {
      const previewCanvas = document.createElement('canvas');
      previewCanvas.width = Math.max(16, Math.round(outW * previewScale));
      previewCanvas.height = Math.max(16, Math.round(outH * previewScale));
      const pCtx = previewCanvas.getContext('2d');
      if (pCtx) {
        pCtx.imageSmoothingEnabled = true;
        pCtx.imageSmoothingQuality = 'high';
        pCtx.drawImage(
          rendered.canvas,
          0,
          0,
          previewCanvas.width,
          previewCanvas.height
        );
        previewUrl = previewCanvas.toDataURL(mime, quality);
      }
    }
    if (!previewUrl) {
      previewUrl = rendered.canvas.toDataURL(mime, quality);
    }

    return {blob: finalBlob, width: outW, height: outH, previewUrl, wasDownscaled};
  }

  /**
   * Generates a crisp aspect-preserving thumbnail of the entire fixed page.
   */
  public generatePageThumbnail(
    layers: LayerConfig[],
    backgroundColor = '#FFFFFF',
    grid?: BoardGridSettings
  ): string {
    const page = this.pageBounds;
    if (!page) return '';
    const maxThumbSide = 320;
    const scale = Math.min(
      1,
      maxThumbSide / Math.max(page.width, page.height)
    );
    const thumbW = Math.max(16, Math.round(page.width * scale));
    const thumbH = Math.max(16, Math.round(page.height * scale));
    const c = document.createElement('canvas');
    c.width = thumbW;
    c.height = thumbH;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = backgroundColor || '#FFFFFF';
    ctx.fillRect(0, 0, thumbW, thumbH);

    ctx.save();
    ctx.scale(scale, scale);
    const pageWorld: WorldBounds = {
      minX: 0,
      minY: 0,
      maxX: page.width,
      maxY: page.height,
    };
    this.drawBoardGrid(ctx, pageWorld, scale, grid);

    const tileRange = getTileRangeForBounds(pageWorld, 0);
    for (const layer of layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      const tileMap = this.layerTiles.get(layer.id);
      if (!tileMap || tileMap.size === 0) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      this.drawTileMapSeamless(ctx, tileMap, tileRange, {
        maxStitchDim: 1536,
        desiredScreenScale: scale,
      });
      ctx.restore();
    }
    ctx.restore();
    return c.toDataURL('image/jpeg', 0.78);
  }

  private schedulePersist(): void {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
    }
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      void this.flushDirtyTiles();
    }, 450);
  }

  public async flushDirtyTiles(): Promise<void> {
    const targetBoardId = this.boardId;
    if (!targetBoardId || this.dirtyTileKeys.size === 0) return;

    const pendingKeys = Array.from(this.dirtyTileKeys);
    this.dirtyTileKeys.clear();

    const toSave: TileRecord[] = [];
    const toDelete: string[] = [];
    const now = Date.now();

    // Snapshot tile references synchronously before async blob encoding so
    // a board/page switch mid-flush can never mis-key or drop another page's tiles.
    const snapshotJobs: Array<{
      layerId: LayerId;
      tx: number;
      ty: number;
      dbKey: string;
      tile: HTMLCanvasElement;
    }> = [];

    for (const composite of pendingKeys) {
      const [layerIdStr, txStr, tyStr] = composite.split('|');
      const layerId = layerIdStr as LayerId;
      const tx = Number(txStr);
      const ty = Number(tyStr);
      const dbKey = makeTileDbKey(targetBoardId, layerId, tx, ty);
      const layerMap = this.layerTiles.get(layerId);
      const tile = layerMap?.get(tileLocalKey(tx, ty));

      if (!tile || isCanvasEmpty(tile)) {
        layerMap?.delete(tileLocalKey(tx, ty));
        toDelete.push(dbKey);
        continue;
      }

      snapshotJobs.push({layerId, tx, ty, dbKey, tile});
    }

    for (const job of snapshotJobs) {
      const blob = await canvasToBlob(job.tile, 'image/png');
      if (blob) {
        toSave.push({
          key: job.dbKey,
          boardId: targetBoardId,
          layerId: job.layerId,
          tx: job.tx,
          ty: job.ty,
          blob,
          updatedAt: now,
        });
      }
    }

    if (this.tileStorageBridge) {
      await this.tileStorageBridge.saveTilesBatch(toSave, toDelete);
    } else {
      await saveTilesBatch(toSave, toDelete);
    }
    if (this.boardId === targetBoardId) {
      this.onDirtyChange?.();
    }
  }
}
