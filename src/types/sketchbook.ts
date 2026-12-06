import {
  BoardGridSettings,
  CameraState,
  DEFAULT_CANVAS_BG,
  LayerConfig,
  createDefaultGridSettings,
  createDefaultLayers,
  normalizeLayersList,
} from './board';

export type AppMode = 'board' | 'sketchbook';

export interface PageBounds {
  width: number;
  height: number;
}

export const MAX_SKETCHBOOK_LAYERS = 50;
export const MIN_PAGE_DIM = 512;
export const MAX_PAGE_DIM = 6144;
export const MIN_DPI = 72;
export const MAX_DPI = 600;
export const DEFAULT_PRINT_DPI = 300;
export const DEFAULT_SCREEN_DPI = 144;
export const DPI_PRESETS = [72, 150, 300, 350, 600] as const;
export const RESOLUTION_SCALE_OPTIONS = [1, 1.5, 2, 3] as const;
export const HIGH_RES_PIXEL_THRESHOLD = 6_000_000;
export const HEAVY_RES_PIXEL_THRESHOLD = 16_000_000;
export const HIGH_RES_LAYER_ADVISORY = 30;
export const HIGH_RES_TILE_ADVISORY_TOUCH = 350;
export const HIGH_RES_TILE_ADVISORY_DESKTOP = 800;

export type SketchbookSizePresetId =
  | 'device'
  | 'a4'
  | 'a4-light'
  | 'b5'
  | 'b5-light'
  | 'postcard'
  | 'wide16x9'
  | 'qhd16x9'
  | 'square'
  | 'custom';

export type SketchbookPresetKind = 'screen' | 'physical';

export type SketchbookResizeMode = 'resample' | 'crop-pad';

export type ResizeAnchor =
  | 'tl'
  | 'tc'
  | 'tr'
  | 'ml'
  | 'mc'
  | 'mr'
  | 'bl'
  | 'bc'
  | 'br';

export interface SketchbookSizePreset {
  id: SketchbookSizePresetId;
  label: string;
  subLabel: string;
  desc: string;
  kind: SketchbookPresetKind;
  width: number;
  height: number;
  widthMm?: number;
  heightMm?: number;
  defaultDpi: number;
}

export interface ClampedDimensionsResult {
  width: number;
  height: number;
  wasClamped: boolean;
  appliedFactor: number;
}

export interface CanvasLoadEstimate {
  pixels: number;
  megapixels: number;
  tileCols: number;
  tileRows: number;
  tilesPerFullLayer: number;
  estMbPerFullLayer: number;
  level: 'light' | 'medium' | 'heavy';
  recommendedMaxLayersTouch: number;
}

export function clampDpi(dpi: number): number {
  if (!Number.isFinite(dpi)) return DEFAULT_PRINT_DPI;
  return Math.max(MIN_DPI, Math.min(MAX_DPI, Math.round(dpi)));
}

export function clampResolutionScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.max(0.5, Math.min(4, Math.round(scale * 100) / 100));
}

export function mmToPixels(mm: number, dpi: number): number {
  const safeMm = Math.max(10, Number.isFinite(mm) ? mm : 100);
  const safeDpi = clampDpi(dpi);
  return Math.round((safeMm / 25.4) * safeDpi);
}

export function pixelsToMm(px: number, dpi: number): number {
  const safePx = Math.max(1, Number.isFinite(px) ? px : MIN_PAGE_DIM);
  const safeDpi = clampDpi(dpi);
  return Math.round(((safePx / safeDpi) * 25.4) * 10) / 10;
}

/**
 * Scales dimensions proportionally when exceeding maxDim so aspect ratio is never distorted.
 */
export function fitDimensionsWithinLimits(
  rawWidth: number,
  rawHeight: number,
  minDim = MIN_PAGE_DIM,
  maxDim = MAX_PAGE_DIM
): ClampedDimensionsResult {
  const safeW = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 1920;
  const safeH = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 1080;
  const longEdge = Math.max(safeW, safeH);
  const shortEdge = Math.min(safeW, safeH);

  let appliedFactor = 1;
  let wasClamped = false;

  if (longEdge > maxDim) {
    appliedFactor = maxDim / longEdge;
    wasClamped = true;
  } else if (shortEdge < minDim) {
    const upFactor = minDim / shortEdge;
    if (longEdge * upFactor <= maxDim) {
      appliedFactor = upFactor;
    }
    wasClamped = true;
  }

  const width = Math.max(
    minDim,
    Math.min(maxDim, Math.round(safeW * appliedFactor))
  );
  const height = Math.max(
    minDim,
    Math.min(maxDim, Math.round(safeH * appliedFactor))
  );

  return {
    width,
    height,
    wasClamped,
    appliedFactor,
  };
}

export function computeScaledDevicePageSize(
  viewportWidth?: number,
  viewportHeight?: number,
  resolutionScale = 1
): ClampedDimensionsResult & {effectiveScale: number; baseWidth: number; baseHeight: number} {
  const fallbackW =
    typeof window !== 'undefined' ? window.innerWidth || 1280 : 1920;
  const fallbackH =
    typeof window !== 'undefined' ? window.innerHeight || 800 : 1080;
  const vw = Math.max(
    320,
    viewportWidth && viewportWidth > 0 ? viewportWidth : fallbackW
  );
  const vh = Math.max(
    320,
    viewportHeight && viewportHeight > 0 ? viewportHeight : fallbackH
  );
  const dpr =
    typeof window !== 'undefined'
      ? Math.min(2, Math.max(1.25, window.devicePixelRatio || 1.5))
      : 1;
  let baseW = vw * dpr;
  let baseH = vh * dpr;
  const maxBaseLongEdge = 2560;
  const baseLongEdge = Math.max(baseW, baseH);
  if (baseLongEdge > maxBaseLongEdge) {
    const scale = maxBaseLongEdge / baseLongEdge;
    baseW *= scale;
    baseH *= scale;
  }
  const roundedBaseW = Math.max(MIN_PAGE_DIM, Math.round(baseW));
  const roundedBaseH = Math.max(MIN_PAGE_DIM, Math.round(baseH));

  const safeMult = clampResolutionScale(resolutionScale);
  const fitted = fitDimensionsWithinLimits(
    roundedBaseW * safeMult,
    roundedBaseH * safeMult,
    MIN_PAGE_DIM,
    MAX_PAGE_DIM
  );
  const effectiveScale =
    Math.round((fitted.width / Math.max(1, roundedBaseW)) * 100) / 100;

  return {
    ...fitted,
    effectiveScale,
    baseWidth: roundedBaseW,
    baseHeight: roundedBaseH,
  };
}

export function computeDevicePageSize(
  viewportWidth?: number,
  viewportHeight?: number,
  resolutionScale = 1
): PageBounds {
  const res = computeScaledDevicePageSize(
    viewportWidth,
    viewportHeight,
    resolutionScale
  );
  return {
    width: res.width,
    height: res.height,
  };
}

export function computePhysicalPageSize(
  widthMm: number,
  heightMm: number,
  dpi: number
): ClampedDimensionsResult & {effectiveDpi: number} {
  const safeDpi = clampDpi(dpi);
  const rawW = (widthMm / 25.4) * safeDpi;
  const rawH = (heightMm / 25.4) * safeDpi;
  const fitted = fitDimensionsWithinLimits(
    rawW,
    rawH,
    MIN_PAGE_DIM,
    MAX_PAGE_DIM
  );
  const effectiveDpi = clampDpi(
    Math.round((fitted.width / Math.max(1, widthMm)) * 25.4)
  );
  return {
    ...fitted,
    effectiveDpi,
  };
}

export function getSketchbookSizePresets(
  viewportWidth?: number,
  viewportHeight?: number
): SketchbookSizePreset[] {
  const dev = computeDevicePageSize(viewportWidth, viewportHeight, 1);
  return [
    {
      id: 'device',
      label: '端末サイズ',
      subLabel: '全面フィット',
      desc: `現在の画面に全面フィット (${dev.width}×${dev.height})`,
      kind: 'screen',
      width: dev.width,
      height: dev.height,
      defaultDpi: DEFAULT_SCREEN_DPI,
    },
    {
      id: 'a4',
      label: 'A4',
      subLabel: '210×297 mm',
      desc: '印刷・イラスト標準サイズ (210×297mm)',
      kind: 'physical',
      width: mmToPixels(210, DEFAULT_PRINT_DPI),
      height: mmToPixels(297, DEFAULT_PRINT_DPI),
      widthMm: 210,
      heightMm: 297,
      defaultDpi: DEFAULT_PRINT_DPI,
    },
    {
      id: 'b5',
      label: 'B5',
      subLabel: '182×257 mm',
      desc: 'ノート・コミック標準サイズ (182×257mm)',
      kind: 'physical',
      width: mmToPixels(182, DEFAULT_PRINT_DPI),
      height: mmToPixels(257, DEFAULT_PRINT_DPI),
      widthMm: 182,
      heightMm: 257,
      defaultDpi: DEFAULT_PRINT_DPI,
    },
    {
      id: 'postcard',
      label: 'はがき',
      subLabel: '100×148 mm',
      desc: 'ポストカード・小型イラスト向け (100×148mm)',
      kind: 'physical',
      width: mmToPixels(100, DEFAULT_PRINT_DPI),
      height: mmToPixels(148, DEFAULT_PRINT_DPI),
      widthMm: 100,
      heightMm: 148,
      defaultDpi: DEFAULT_PRINT_DPI,
    },
    {
      id: 'wide16x9',
      label: '16:9 ワイド',
      subLabel: '1920×1080 基準',
      desc: '画面共有・背景・絵コンテ向け (16:9)',
      kind: 'screen',
      width: 1920,
      height: 1080,
      defaultDpi: DEFAULT_SCREEN_DPI,
    },
    {
      id: 'square',
      label: '正方形',
      subLabel: '2048×2048 基準',
      desc: 'SNS・アイコン・クロッキー向け (1:1)',
      kind: 'screen',
      width: 2048,
      height: 2048,
      defaultDpi: DEFAULT_SCREEN_DPI,
    },
  ];
}

export function computeCanvasLoadEstimate(
  width: number,
  height: number
): CanvasLoadEstimate {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const pixels = safeW * safeH;
  const megapixels = Math.round(pixels / 100_000) / 10;
  const tileCols = Math.ceil(safeW / 512);
  const tileRows = Math.ceil(safeH / 512);
  const tilesPerFullLayer = tileCols * tileRows;
  // Each 512x512 RGBA tile occupies 1 MB of uncompressed canvas backing memory
  const estMbPerFullLayer = tilesPerFullLayer;
  const level: CanvasLoadEstimate['level'] =
    pixels >= HEAVY_RES_PIXEL_THRESHOLD
      ? 'heavy'
      : pixels >= HIGH_RES_PIXEL_THRESHOLD
        ? 'medium'
        : 'light';
  const recommendedMaxLayersTouch =
    level === 'heavy' ? 20 : level === 'medium' ? 30 : MAX_SKETCHBOOK_LAYERS;

  return {
    pixels,
    megapixels,
    tileCols,
    tileRows,
    tilesPerFullLayer,
    estMbPerFullLayer,
    level,
    recommendedMaxLayersTouch,
  };
}

export function resolveBookDpi(
  book?: Pick<SketchbookRecord, 'dpi' | 'sizePreset'> | null
): number {
  if (book && typeof book.dpi === 'number' && Number.isFinite(book.dpi)) {
    return clampDpi(book.dpi);
  }
  if (
    book &&
    (book.sizePreset === 'device' ||
      book.sizePreset === 'wide16x9' ||
      book.sizePreset === 'qhd16x9' ||
      book.sizePreset === 'square')
  ) {
    return DEFAULT_SCREEN_DPI;
  }
  return DEFAULT_PRINT_DPI;
}

export interface SketchbookPageRecord {
  id: string;
  bookId: string;
  layers: LayerConfig[];
  backgroundColor: string;
  grid?: BoardGridSettings;
  thumbnailDataUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SketchbookRecord {
  id: string;
  title: string;
  pageWidth: number;
  pageHeight: number;
  sizePreset: SketchbookSizePresetId;
  dpi?: number;
  resolutionScale?: number;
  defaultBackgroundColor: string;
  defaultGrid: BoardGridSettings;
  pageIds: string[];
  lastOpenedPageId: string;
  coverThumbnailUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SketchbookWorkspaceMeta {
  version: 1;
  activeBookId: string | null;
  bookIds: string[];
  updatedAt: number;
}

export type SketchbookStorageKind = 'fs-access' | 'opfs' | 'indexeddb';

export interface SketchbookStorageStatus {
  kind: SketchbookStorageKind;
  label: string;
  directoryName: string | null;
  supportsOsFolderPicker: boolean;
  needsPermissionReconnect: boolean;
  savedDirectoryName: string | null;
  isPersistentStorageGranted: boolean | null;
}

export function generateSketchbookId(): string {
  return `book-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function generatePageId(): string {
  return `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function clampPageDimension(val: number): number {
  if (!Number.isFinite(val)) return 1920;
  return Math.max(MIN_PAGE_DIM, Math.min(MAX_PAGE_DIM, Math.round(val)));
}

export function createNewSketchbookPage(
  book: Pick<
    SketchbookRecord,
    'id' | 'defaultBackgroundColor' | 'defaultGrid'
  >
): SketchbookPageRecord {
  const now = Date.now();
  return {
    id: generatePageId(),
    bookId: book.id,
    layers: createDefaultLayers(),
    backgroundColor: book.defaultBackgroundColor || DEFAULT_CANVAS_BG,
    grid: {...book.defaultGrid},
    createdAt: now,
    updatedAt: now,
  };
}

export function createNewSketchbook(params: {
  title: string;
  pageWidth: number;
  pageHeight: number;
  sizePreset: SketchbookSizePresetId;
  dpi?: number;
  resolutionScale?: number;
  defaultBackgroundColor?: string;
  defaultGrid?: BoardGridSettings;
}): {book: SketchbookRecord; firstPage: SketchbookPageRecord} {
  const now = Date.now();
  const bookId = generateSketchbookId();
  const defaultBackgroundColor =
    params.defaultBackgroundColor || DEFAULT_CANVAS_BG;
  const defaultGrid = params.defaultGrid ?? createDefaultGridSettings();
  const firstPage = createNewSketchbookPage({
    id: bookId,
    defaultBackgroundColor,
    defaultGrid,
  });

  const fitted = fitDimensionsWithinLimits(
    params.pageWidth,
    params.pageHeight,
    MIN_PAGE_DIM,
    MAX_PAGE_DIM
  );

  const book: SketchbookRecord = {
    id: bookId,
    title: params.title.trim() || 'スケッチブック 1',
    pageWidth: fitted.width,
    pageHeight: fitted.height,
    sizePreset: params.sizePreset,
    dpi:
      params.dpi !== undefined
        ? clampDpi(params.dpi)
        : params.sizePreset === 'device' ||
            params.sizePreset === 'wide16x9' ||
            params.sizePreset === 'square'
          ? DEFAULT_SCREEN_DPI
          : DEFAULT_PRINT_DPI,
    resolutionScale:
      params.resolutionScale !== undefined
        ? clampResolutionScale(params.resolutionScale)
        : 1,
    defaultBackgroundColor,
    defaultGrid,
    pageIds: [firstPage.id],
    lastOpenedPageId: firstPage.id,
    createdAt: now,
    updatedAt: now,
  };

  return {book, firstPage};
}

export function normalizeSketchbookPage(
  raw: SketchbookPageRecord,
  fallbackBookId: string
): SketchbookPageRecord {
  const now = Date.now();
  const normalizedLayers = normalizeLayersList(raw.layers).slice(
    0,
    MAX_SKETCHBOOK_LAYERS
  );
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : generatePageId(),
    bookId:
      typeof raw.bookId === 'string' && raw.bookId
        ? raw.bookId
        : fallbackBookId,
    layers:
      normalizedLayers.length > 0 ? normalizedLayers : createDefaultLayers(),
    backgroundColor:
      typeof raw.backgroundColor === 'string' && raw.backgroundColor.trim()
        ? raw.backgroundColor
        : DEFAULT_CANVAS_BG,
    grid: raw.grid
      ? {...createDefaultGridSettings(), ...raw.grid}
      : createDefaultGridSettings(),
    thumbnailDataUrl:
      typeof raw.thumbnailDataUrl === 'string'
        ? raw.thumbnailDataUrl
        : undefined,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  };
}

export function computeFitPageCamera(
  pageW: number,
  pageH: number,
  vw: number,
  vh: number,
  paddingPx = 64,
  options?: {fullBleed?: boolean}
): CameraState {
  const safeVw = Math.max(240, vw);
  const safeVh = Math.max(240, vh);
  const safePageW = Math.max(1, pageW);
  const safePageH = Math.max(1, pageH);

  let fitZoom: number;
  if (options?.fullBleed) {
    const zoomX = safeVw / safePageW;
    const zoomY = safeVh / safePageH;
    const relDiff = Math.abs(zoomX - zoomY) / Math.max(zoomX, zoomY);
    // Cover tiny rounding drift (<1.5%) edge-to-edge; contain cleanly if rotated/different screen ratio
    fitZoom = relDiff < 0.015 ? Math.max(zoomX, zoomY) : Math.min(zoomX, zoomY);
  } else {
    const availW = Math.max(120, safeVw - paddingPx * 2);
    const availH = Math.max(120, safeVh - paddingPx * 2);
    fitZoom = Math.min(availW / safePageW, availH / safePageH);
  }

  const clampedZoom = Math.max(0.05, Math.min(4, fitZoom));
  return {
    x: safePageW * 0.5,
    y: safePageH * 0.5,
    zoom: clampedZoom,
    rotation: 0,
  };
}

export function computeBookFitCamera(
  book: Pick<SketchbookRecord, 'pageWidth' | 'pageHeight' | 'sizePreset'>,
  vw: number,
  vh: number
): CameraState {
  const isDevicePreset = book.sizePreset === 'device';
  return computeFitPageCamera(
    book.pageWidth,
    book.pageHeight,
    vw,
    vh,
    isDevicePreset ? 0 : 64,
    {fullBleed: isDevicePreset}
  );
}

export function clampCameraToPageBounds(
  camera: CameraState,
  bounds: PageBounds,
  vw: number,
  vh: number
): CameraState {
  // Allow comfortable margin around the paper so users can comfortably draw at edges even when rotated
  const marginX = Math.max(
    bounds.width * 0.35,
    (vw * 0.35) / Math.max(0.06, camera.zoom)
  );
  const marginY = Math.max(
    bounds.height * 0.35,
    (vh * 0.35) / Math.max(0.06, camera.zoom)
  );
  const minX = -marginX;
  const maxX = bounds.width + marginX;
  const minY = -marginY;
  const maxY = bounds.height + marginY;
  return {
    ...camera,
    x: Math.max(minX, Math.min(maxX, camera.x)),
    y: Math.max(minY, Math.min(maxY, camera.y)),
  };
}

export function computeSketchbookMemoryAdvisory(params: {
  pageWidth: number;
  pageHeight: number;
  layerCount: number;
  activeTileCount: number;
  isTouchDevice: boolean;
}): string | null {
  const {pageWidth, pageHeight, layerCount, activeTileCount, isTouchDevice} =
    params;
  const pixels = pageWidth * pageHeight;
  const isHeavyRes = pixels >= HEAVY_RES_PIXEL_THRESHOLD;
  const isHighRes = pixels >= HIGH_RES_PIXEL_THRESHOLD;
  const tileThreshold = isTouchDevice
    ? HIGH_RES_TILE_ADVISORY_TOUCH
    : HIGH_RES_TILE_ADVISORY_DESKTOP;

  if (activeTileCount >= tileThreshold) {
    const estMb = Math.round(activeTileCount);
    return `描画メモリ目安が約 ${estMb}MB に達しています。動作を軽く保つには不要な層の結合をご検討ください。`;
  }
  if (isHeavyRes && layerCount >= (isTouchDevice ? 20 : 25)) {
    return `超高解像度用紙（${pageWidth}×${pageHeight}）で ${layerCount} 層使用中です。タブレットでは不要な層の結合を推奨します。`;
  }
  if (isHighRes && layerCount >= HIGH_RES_LAYER_ADVISORY) {
    return `高解像度用紙（${pageWidth}×${pageHeight}）で ${layerCount} 層使用中です。端末によっては動作が重くなる場合があります。`;
  }
  return null;
}

export function detectAppModeFromLocation(): AppMode {
  if (typeof window === 'undefined') return 'board';
  const envDefault = (import.meta.env?.VITE_DEFAULT_APP ?? '')
    .toString()
    .trim()
    .toLowerCase();
  const path = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  const queryMode = (params.get('mode') ?? '').toLowerCase();

  if (
    queryMode === 'board' ||
    hash === '#/board' ||
    hash === '#board'
  ) {
    return 'board';
  }
  if (
    queryMode === 'sketchbook' ||
    path.endsWith('/sketchbook') ||
    path.includes('/sketchbook/') ||
    hash.startsWith('#/sketchbook') ||
    hash === '#sketchbook'
  ) {
    return 'sketchbook';
  }
  if (envDefault === 'sketchbook') {
    return 'sketchbook';
  }
  return 'board';
}

/**
 * Resolves the optional external standalone ShiroBook URL configured via VITE_SHIROBOOK_URL.
 * Strictly allows only http: and https: schemes to avoid unsafe navigation targets.
 */
export function resolveExternalShiroBookUrl(): string | null {
  const raw = (import.meta.env?.VITE_SHIROBOOK_URL ?? '').toString().trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

