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
export const MAX_PAGE_DIM = 4096;
export const HIGH_RES_PIXEL_THRESHOLD = 6_000_000;
export const HIGH_RES_LAYER_ADVISORY = 30;
export const HIGH_RES_TILE_ADVISORY_TOUCH = 350;
export const HIGH_RES_TILE_ADVISORY_DESKTOP = 800;

export type SketchbookSizePresetId =
  | 'device'
  | 'a4'
  | 'a4-light'
  | 'b5'
  | 'b5-light'
  | 'wide16x9'
  | 'qhd16x9'
  | 'square'
  | 'custom';

export interface SketchbookSizePreset {
  id: SketchbookSizePresetId;
  label: string;
  desc: string;
  width: number;
  height: number;
}

export function computeDevicePageSize(): PageBounds {
  if (typeof window === 'undefined') {
    return {width: 1920, height: 1080};
  }
  const vw = Math.max(360, window.innerWidth || 1280);
  const vh = Math.max(360, window.innerHeight || 800);
  const dpr = Math.min(2, Math.max(1.25, window.devicePixelRatio || 1.5));
  let rawW = vw * dpr;
  let rawH = vh * dpr;
  const maxLongEdge = 2560;
  const longEdge = Math.max(rawW, rawH);
  if (longEdge > maxLongEdge) {
    const scale = maxLongEdge / longEdge;
    rawW *= scale;
    rawH *= scale;
  }
  const round8 = (n: number) =>
    Math.max(MIN_PAGE_DIM, Math.min(MAX_PAGE_DIM, Math.round(n / 8) * 8));
  return {
    width: round8(rawW),
    height: round8(rawH),
  };
}

export function getSketchbookSizePresets(): SketchbookSizePreset[] {
  const dev = computeDevicePageSize();
  return [
    {
      id: 'device',
      label: '端末サイズ',
      desc: `現在の画面にフィット (${dev.width}×${dev.height})`,
      width: dev.width,
      height: dev.height,
    },
    {
      id: 'a4-light',
      label: 'A4 軽快',
      desc: '日常スケッチ向け A4 比率 (1754×2480)',
      width: 1754,
      height: 2480,
    },
    {
      id: 'a4',
      label: 'A4 高精細',
      desc: '300dpi 相当の印刷品質 (2480×3508)',
      width: 2480,
      height: 3508,
    },
    {
      id: 'b5-light',
      label: 'B5 ノート',
      desc: 'コミック・ノート向け軽快サイズ (1516×2144)',
      width: 1516,
      height: 2144,
    },
    {
      id: 'b5',
      label: 'B5 高精細',
      desc: '300dpi 相当 B5 サイズ (2150×3035)',
      width: 2150,
      height: 3035,
    },
    {
      id: 'wide16x9',
      label: '16:9 HD',
      desc: '画面共有・絵コンテ向け (1920×1080)',
      width: 1920,
      height: 1080,
    },
    {
      id: 'qhd16x9',
      label: '16:9 高精細',
      desc: 'WQHD 横長キャンバス (2560×1440)',
      width: 2560,
      height: 1440,
    },
    {
      id: 'square',
      label: '正方形',
      desc: 'SNS・アイコン・クロッキー向け (2048×2048)',
      width: 2048,
      height: 2048,
    },
  ];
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

  const book: SketchbookRecord = {
    id: bookId,
    title: params.title.trim() || 'スケッチブック 1',
    pageWidth: clampPageDimension(params.pageWidth),
    pageHeight: clampPageDimension(params.pageHeight),
    sizePreset: params.sizePreset,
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
    layers: normalizedLayers.length > 0 ? normalizedLayers : createDefaultLayers(),
    backgroundColor:
      typeof raw.backgroundColor === 'string' && raw.backgroundColor.trim()
        ? raw.backgroundColor
        : DEFAULT_CANVAS_BG,
    grid: raw.grid ? {...createDefaultGridSettings(), ...raw.grid} : createDefaultGridSettings(),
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
  paddingPx = 64
): CameraState {
  const safeVw = Math.max(240, vw);
  const safeVh = Math.max(240, vh);
  const availW = Math.max(120, safeVw - paddingPx * 2);
  const availH = Math.max(120, safeVh - paddingPx * 2);
  const fitZoom = Math.min(availW / Math.max(1, pageW), availH / Math.max(1, pageH));
  const clampedZoom = Math.max(0.12, Math.min(4, fitZoom));
  return {
    x: pageW * 0.5,
    y: pageH * 0.5,
    zoom: clampedZoom,
    rotation: 0,
  };
}

export function clampCameraToPageBounds(
  camera: CameraState,
  bounds: PageBounds,
  vw: number,
  vh: number
): CameraState {
  // Allow comfortable margin around the paper so users can comfortably draw at edges even when rotated
  const marginX = Math.max(bounds.width * 0.35, (vw * 0.35) / Math.max(0.15, camera.zoom));
  const marginY = Math.max(bounds.height * 0.35, (vh * 0.35) / Math.max(0.15, camera.zoom));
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
  const isHighRes = pixels >= HIGH_RES_PIXEL_THRESHOLD;
  const tileThreshold = isTouchDevice
    ? HIGH_RES_TILE_ADVISORY_TOUCH
    : HIGH_RES_TILE_ADVISORY_DESKTOP;

  if (activeTileCount >= tileThreshold) {
    const estMb = Math.round(activeTileCount);
    return `描画メモリ目安が約 ${estMb}MB に達しています。動作を軽く保つには不要な層の結合をご検討ください。`;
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
