export type LayerId = string;

export const MIN_LAYERS = 1;
export const MAX_LAYERS = 20;

export interface LayerConfig {
  id: LayerId;
  index: number; // 1 to N (bottom to top)
  name: string;
  visible: boolean;
  locked?: boolean;
  opacity: number; // 0 to 1
}

export type ToolType =
  | 'pen'
  | 'watercolor'
  | 'oil'
  | 'spray'
  | 'fill'
  | 'gradient'
  | 'select'
  | 'eyedropper'
  | 'eraser'
  | 'hand';

export type PenVariant = 'pencil' | 'ink';

export type PencilHardness = '2H' | 'HB' | '2B' | '6B';

export type AirbrushMode = 'paint' | 'blur';

export type StrokeResponsePriority = 'low-latency' | 'balanced';

export type FillMode = 'bucket' | 'rect' | 'lasso' | 'all';

export type SelectionShape = 'lasso' | 'rect' | 'ellipse';

export type SelectionLayerScope = 'active' | 'visible' | 'custom';

export type EyedropperSource = 'all' | 'active';

export type PressureCurvePreset =
  | 'soft'
  | 'standard'
  | 'firm'
  | 's-curve'
  | 'custom';

export const MIN_PRESSURE_CURVE_POINTS = 2;
export const MAX_PRESSURE_CURVE_POINTS = 8;
export const MIN_PRESSURE_POINT_GAP = 0.03;

export interface PressureCurvePoint {
  x: number; // 0..1 (input pressure)
  y: number; // 0..1 (output pressure)
}

export interface GlobalPressureSettings {
  preset: PressureCurvePreset;
  /** Multi-point monotone cubic spline control points (2..8 pts, endpoints adjustable in x & y) */
  points: PressureCurvePoint[];
  /** Legacy 2-point cubic Bezier fallback synced for backward compatibility */
  cp1: PressureCurvePoint;
  cp2: PressureCurvePoint;
  lowLatencyPreview: boolean;
  responsePriority: StrokeResponsePriority;
  desynchronizedCanvas: boolean;
  /** True only when the user explicitly opted into experimental desynchronized Canvas after v2 default-OFF migration */
  desynchronizedCanvasOptIn?: boolean;
}

export interface ToolBrushProfile {
  size: number;
  opacity: number;
  smoothing: number; // 0..100 (velocity-adaptive stabilizer)
  pressureEnabled: boolean;
  pressureSizeEnabled: boolean;
  pressureMinSize: number; // 0.05..1
  pressureOpacityEnabled: boolean;
  pressureMinOpacity: number; // 0.02..1
  taperEnabled: boolean;
  taperStrength: number; // 0..1
  pencilHardness?: PencilHardness;
  pencilGrain?: number; // 0..1 (world-locked paper tooth strength)
  pencilTiltEnabled?: boolean;
  airbrushMode?: AirbrushMode;
  airbrushHardness?: number; // 0..1 (0 = ultra-soft gradient, 1 = crisp edge)
  airbrushGrain?: number; // 0..1 (0 = silky smooth, >0 = subtle mist noise)
  airbrushBlurStrength?: number; // 0.1..1 (Gaussian blur strength in blur mode)
}

export interface BrushSettings {
  color: string;
  size: number; // px in world units
  opacity: number; // 0.05 to 1
  penVariant: PenVariant;
  pencilHardness: PencilHardness;
  pencilGrain: number; // 0 to 1
  pencilTiltEnabled: boolean;
  oilMix: number; // 0 to 1 (per-bristle wet color pickup strength)
  oilLoad: number; // 0.1 to 1 (paint stretch / reservoir length)
  airbrushMode: AirbrushMode;
  airbrushHardness: number; // 0 to 1
  airbrushGrain: number; // 0 to 1
  airbrushBlurStrength: number; // 0.1 to 1
  fillMode: FillMode;
  fillTolerance: number; // 0 to 100
  selectionShape: SelectionShape;
  eyedropperSource: EyedropperSource;
  smoothing: number; // 0 to 100
  pressureEnabled: boolean;
  pressureSizeEnabled: boolean;
  pressureMinSize: number; // 0.05 to 1
  pressureOpacityEnabled: boolean;
  pressureMinOpacity: number; // 0.02 to 1
  taperEnabled: boolean;
  taperStrength: number; // 0 to 1
}

export interface CameraState {
  x: number; // World coordinate at viewport center
  y: number;
  zoom: number; // 0.1 to 12
  rotation: number; // Radians
}

export type BoardGridType = 'grid' | 'ruled' | 'dot';

export interface BoardGridSettings {
  visible: boolean;
  type: BoardGridType;
  color: string;
  opacity: number; // 0.05 to 1
  spacing: number; // 16 to 160 world px
}

export type BoardResolutionScale = 1 | 1.5 | 2;

export const BOARD_RESOLUTION_SCALE_OPTIONS: readonly BoardResolutionScale[] = [
  1, 1.5, 2,
] as const;

export const BOARD_MIN_DPI = 72;
export const BOARD_MAX_DPI = 600;
export const BOARD_DPI_PRESETS = [72, 150, 300, 350, 600] as const;

export interface BoardRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  camera: CameraState;
  backgroundColor: string;
  grid?: BoardGridSettings;
  layers: LayerConfig[];
  thumbnailDataUrl?: string;
  /** Internal pixel density multiplier for infinite canvas (1 = standard, 1.5 = hi-res, 2 = ultra hi-res) */
  resolutionScale?: number;
  /** Reference DPI used for export metadata and physical print size readout */
  dpi?: number;
}

export interface TileRecord {
  key: string; // `${boardId}:${layerId}:${tx}:${ty}`
  boardId: string;
  layerId: LayerId;
  tx: number;
  ty: number;
  blob: Blob;
  updatedAt: number;
}

export interface CropRectScreen {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ExportScope = 'viewport' | 'selection';
export type ExportFormat = 'png' | 'jpeg';

export type CreativeToolType =
  | 'pen'
  | 'watercolor'
  | 'oil'
  | 'spray'
  | 'fill'
  | 'gradient'
  | 'select';
export type DockPosition = 'top' | 'bottom' | 'left' | 'right';
export type DockPopover = 'tool' | 'layers' | 'ruler' | 'more' | null;

export type RulerType = 'line' | 'parallel' | 'ellipse' | 'symmetry';
export type StraightLineMode = 'preview' | 'realtime';
export type SymmetryCount = 2 | 3 | 4 | 6 | 8 | 12;

export const SYMMETRY_COUNT_OPTIONS: readonly SymmetryCount[] = [
  2, 3, 4, 6, 8, 12,
] as const;

export interface RulerSettings {
  enabled: boolean;
  type: RulerType;
  locked: boolean;
  angleSnap15: boolean;
  /** World-space center of the active ruler */
  centerX: number;
  centerY: number;
  /** Orientation angle in radians (0 = horizontal, PI/2 = vertical) */
  angleRad: number;
  /** Ellipse semi-axes in world px */
  ellipseRx: number;
  ellipseRy: number;
  ellipseLockCircle: boolean;
  ellipseConcentric: boolean;
  /** Symmetry divisions (2 = bilateral mirror, 3..12 = radial/kaleidoscope) */
  symmetryCount: SymmetryCount;
  symmetryMirror: boolean;
  /** Hold-key straight-line drawing behavior */
  straightLineMode: StraightLineMode;
  straightLineAngleSnap15: boolean;
  /** Whether the ruler has been positioned on the canvas at least once */
  initializedOnCanvas: boolean;
}

export function createDefaultRulerSettings(): RulerSettings {
  return {
    enabled: false,
    type: 'line',
    locked: false,
    angleSnap15: true,
    centerX: 0,
    centerY: 0,
    angleRad: 0,
    ellipseRx: 220,
    ellipseRy: 160,
    ellipseLockCircle: false,
    ellipseConcentric: false,
    symmetryCount: 2,
    symmetryMirror: true,
    straightLineMode: 'preview',
    straightLineAngleSnap15: true,
    initializedOnCanvas: false,
  };
}

export function resolveRulerSettings(raw: unknown): RulerSettings {
  const def = createDefaultRulerSettings();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Partial<RulerSettings>;
  const validType: RulerType =
    r.type === 'line' ||
    r.type === 'parallel' ||
    r.type === 'ellipse' ||
    r.type === 'symmetry'
      ? r.type
      : def.type;
  const validSym: SymmetryCount =
    r.symmetryCount === 2 ||
    r.symmetryCount === 3 ||
    r.symmetryCount === 4 ||
    r.symmetryCount === 6 ||
    r.symmetryCount === 8 ||
    r.symmetryCount === 12
      ? r.symmetryCount
      : def.symmetryCount;
  return {
    enabled: Boolean(r.enabled),
    type: validType,
    locked: Boolean(r.locked),
    angleSnap15:
      typeof r.angleSnap15 === 'boolean' ? r.angleSnap15 : def.angleSnap15,
    centerX:
      typeof r.centerX === 'number' && Number.isFinite(r.centerX)
        ? r.centerX
        : def.centerX,
    centerY:
      typeof r.centerY === 'number' && Number.isFinite(r.centerY)
        ? r.centerY
        : def.centerY,
    angleRad:
      typeof r.angleRad === 'number' && Number.isFinite(r.angleRad)
        ? r.angleRad
        : def.angleRad,
    ellipseRx:
      typeof r.ellipseRx === 'number' && Number.isFinite(r.ellipseRx)
        ? Math.max(16, Math.min(20000, r.ellipseRx))
        : def.ellipseRx,
    ellipseRy:
      typeof r.ellipseRy === 'number' && Number.isFinite(r.ellipseRy)
        ? Math.max(16, Math.min(20000, r.ellipseRy))
        : def.ellipseRy,
    ellipseLockCircle: Boolean(r.ellipseLockCircle),
    ellipseConcentric: Boolean(r.ellipseConcentric),
    symmetryCount: validSym,
    symmetryMirror:
      typeof r.symmetryMirror === 'boolean'
        ? r.symmetryMirror
        : def.symmetryMirror,
    straightLineMode:
      r.straightLineMode === 'realtime' ? 'realtime' : 'preview',
    straightLineAngleSnap15:
      typeof r.straightLineAngleSnap15 === 'boolean'
        ? r.straightLineAngleSnap15
        : def.straightLineAngleSnap15,
    initializedOnCanvas: Boolean(r.initializedOnCanvas),
  };
}

export const FIXED_LAYER_IDS: readonly LayerId[] = [
  'layer-1',
  'layer-2',
  'layer-3',
  'layer-4',
] as const;

export const MIN_HISTORY_LIMIT = 30;
export const MAX_HISTORY_LIMIT = 300;
export const DEFAULT_HISTORY_LIMIT = 100;
export const HISTORY_LIMIT_PRESETS: readonly number[] = [
  30, 50, 100, 200, 300,
] as const;

export function normalizeHistoryLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_HISTORY_LIMIT;
  }
  return Math.max(
    MIN_HISTORY_LIMIT,
    Math.min(MAX_HISTORY_LIMIT, Math.round(value))
  );
}

export function isSafeLayerId(value: unknown): value is LayerId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

export function isLayerEditable(layer: LayerConfig): boolean {
  return layer.visible && !layer.locked;
}

export function reindexLayers(layers: readonly LayerConfig[]): LayerConfig[] {
  return layers.map((layer, idx) => ({
    ...layer,
    index: idx + 1,
  }));
}

export function createNextLayer(existing: readonly LayerConfig[]): LayerConfig {
  const existingIds = new Set(existing.map((l) => l.id));
  const existingNames = new Set(existing.map((l) => l.name.trim()));
  let num = existing.length + 1;
  while (existingNames.has(`レイヤー ${num}`)) {
    num += 1;
  }

  let id = `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  while (existingIds.has(id)) {
    id = `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  return {
    id,
    index: existing.length + 1,
    name: `レイヤー ${num}`,
    visible: true,
    locked: false,
    opacity: 1,
  };
}

export function normalizeLayersList(raw: unknown): LayerConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return createDefaultLayers();
  }
  const seen = new Set<string>();
  const out: LayerConfig[] = [];
  for (const item of raw) {
    if (out.length >= MAX_LAYERS) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<LayerConfig>;
    if (!isSafeLayerId(rec.id) || seen.has(rec.id)) continue;
    seen.add(rec.id);
    const idx = out.length + 1;
    const name =
      typeof rec.name === 'string' && rec.name.trim().length > 0
        ? rec.name.trim().slice(0, 40)
        : `レイヤー ${idx}`;
    const opacity =
      typeof rec.opacity === 'number' && Number.isFinite(rec.opacity)
        ? Math.min(1, Math.max(0, rec.opacity))
        : 1;
    out.push({
      id: rec.id,
      index: idx,
      name,
      visible: typeof rec.visible === 'boolean' ? rec.visible : true,
      locked: typeof rec.locked === 'boolean' ? rec.locked : false,
      opacity,
    });
  }
  return out.length >= MIN_LAYERS ? out : createDefaultLayers();
}

export function resolveSelectionTargetLayerIds(
  layers: readonly LayerConfig[],
  activeLayerId: LayerId,
  scope: SelectionLayerScope,
  customLayerIds: readonly LayerId[]
): LayerId[] {
  if (scope === 'active') {
    const active = layers.find((l) => l.id === activeLayerId);
    return active && isLayerEditable(active) ? [active.id] : [];
  }
  if (scope === 'visible') {
    return layers.filter(isLayerEditable).map((l) => l.id);
  }
  const selectedSet = new Set<LayerId>(customLayerIds);
  return layers
    .filter((l) => selectedSet.has(l.id) && isLayerEditable(l))
    .map((l) => l.id);
}

export function createDefaultLayers(): LayerConfig[] {
  return [
    {id: 'layer-1', index: 1, name: 'レイヤー 1', visible: true, locked: false, opacity: 1},
    {id: 'layer-2', index: 2, name: 'レイヤー 2', visible: true, locked: false, opacity: 1},
    {id: 'layer-3', index: 3, name: 'レイヤー 3', visible: true, locked: false, opacity: 1},
    {id: 'layer-4', index: 4, name: 'レイヤー 4', visible: true, locked: false, opacity: 1},
  ];
}

export function resolveBoardResolutionScale(
  board?: Pick<BoardRecord, 'resolutionScale'> | null
): BoardResolutionScale {
  const raw = board?.resolutionScale;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1;
  if (raw >= 1.75) return 2;
  if (raw >= 1.25) return 1.5;
  return 1;
}

export function getDefaultDpiForBoardScale(scale: BoardResolutionScale): number {
  if (scale >= 2) return 300;
  if (scale >= 1.5) return 216;
  return 144;
}

export function clampBoardDpi(dpi: number): number {
  if (!Number.isFinite(dpi)) return 144;
  return Math.max(BOARD_MIN_DPI, Math.min(BOARD_MAX_DPI, Math.round(dpi)));
}

export function resolveBoardDpi(
  board?: Pick<BoardRecord, 'dpi' | 'resolutionScale'> | null
): number {
  if (board && typeof board.dpi === 'number' && Number.isFinite(board.dpi)) {
    return clampBoardDpi(board.dpi);
  }
  return getDefaultDpiForBoardScale(resolveBoardResolutionScale(board));
}

export function createDefaultCamera(resolutionScale = 1): CameraState {
  const safeScale =
    Number.isFinite(resolutionScale) && resolutionScale > 0
      ? resolutionScale
      : 1;
  return {x: 0, y: 0, zoom: 1 / safeScale, rotation: 0};
}

export const DEFAULT_CANVAS_BG = '#FFFFFF';

export const CANVAS_BG_PRESETS: ReadonlyArray<{
  name: string;
  color: string;
}> = [
  {name: '純白', color: '#FFFFFF'},
  {name: '生成り', color: '#FAF7F0'},
  {name: 'クラフト', color: '#EFE6D5'},
  {name: 'ライトグレー', color: '#ECEEF2'},
  {name: 'スレートグレー', color: '#4B5563'},
  {name: 'ダークスレート', color: '#18181B'},
  {name: '黒板グリーン', color: '#1E352F'},
];

export const GRID_COLOR_PRESETS: ReadonlyArray<{
  name: string;
  color: string;
}> = [
  {name: 'スレート', color: '#94A3B8'},
  {name: 'グラファイト', color: '#52525B'},
  {name: '製図ブルー', color: '#3B82F6'},
  {name: 'ティール', color: '#0D9488'},
  {name: 'レッド', color: '#E11D48'},
  {name: 'チョーク白', color: '#FFFFFF'},
];

export function createDefaultGridSettings(): BoardGridSettings {
  return {
    visible: false,
    type: 'grid',
    color: '#94A3B8',
    opacity: 0.35,
    spacing: 40,
  };
}

export function resolveBoardGridSettings(
  grid?: Partial<BoardGridSettings> | null
): BoardGridSettings {
  const def = createDefaultGridSettings();
  if (!grid) return def;
  const type: BoardGridType =
    grid.type === 'grid' || grid.type === 'ruled' || grid.type === 'dot'
      ? grid.type
      : def.type;
  const opacity =
    typeof grid.opacity === 'number' && Number.isFinite(grid.opacity)
      ? Math.min(1, Math.max(0.05, grid.opacity))
      : def.opacity;
  const spacing =
    typeof grid.spacing === 'number' && Number.isFinite(grid.spacing)
      ? Math.min(160, Math.max(16, Math.round(grid.spacing)))
      : def.spacing;
  return {
    visible: typeof grid.visible === 'boolean' ? grid.visible : def.visible,
    type,
    color:
      typeof grid.color === 'string' && grid.color.trim().length > 0
        ? grid.color.trim()
        : def.color,
    opacity,
    spacing,
  };
}

export function createNewBoard(
  title: string,
  options?: {
    resolutionScale?: BoardResolutionScale;
    dpi?: number;
  }
): BoardRecord {
  const now = Date.now();
  const resolutionScale: BoardResolutionScale = options?.resolutionScale ?? 1;
  const dpi =
    options?.dpi !== undefined
      ? clampBoardDpi(options.dpi)
      : getDefaultDpiForBoardScale(resolutionScale);
  return {
    id: `board-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title,
    createdAt: now,
    updatedAt: now,
    camera: createDefaultCamera(resolutionScale),
    backgroundColor: DEFAULT_CANVAS_BG,
    grid: createDefaultGridSettings(),
    layers: createDefaultLayers(),
    resolutionScale,
    dpi,
  };
}

export const DEFAULT_TOOL_SIZES: Record<ToolType, number> = {
  pen: 4,
  watercolor: 28,
  oil: 22,
  spray: 36,
  fill: 10,
  gradient: 10,
  select: 10,
  eyedropper: 10,
  eraser: 24,
  hand: 10,
};

export const DEFAULT_TOOL_OPACITIES: Record<ToolType, number> = {
  pen: 1,
  watercolor: 0.45,
  oil: 0.92,
  spray: 0.65,
  fill: 1,
  gradient: 1,
  select: 1,
  eyedropper: 1,
  eraser: 1,
  hand: 1,
};

export type BrushProfileKey =
  | 'pen-pencil'
  | 'pen-ink'
  | 'watercolor'
  | 'oil'
  | 'spray'
  | 'eraser';

export type ToolBrushProfileMap = Record<BrushProfileKey, ToolBrushProfile>;

export function getBrushProfileKey(
  tool: ToolType,
  penVariant: PenVariant
): BrushProfileKey | null {
  if (tool === 'pen') {
    return penVariant === 'ink' ? 'pen-ink' : 'pen-pencil';
  }
  if (
    tool === 'watercolor' ||
    tool === 'oil' ||
    tool === 'spray' ||
    tool === 'eraser'
  ) {
    return tool;
  }
  return null;
}

export function createDefaultToolBrushProfiles(): ToolBrushProfileMap {
  return {
    'pen-pencil': {
      size: DEFAULT_TOOL_SIZES.pen,
      opacity: DEFAULT_TOOL_OPACITIES.pen,
      smoothing: 14,
      pressureEnabled: true,
      pressureSizeEnabled: true,
      pressureMinSize: 0.25,
      pressureOpacityEnabled: true,
      pressureMinOpacity: 0.06,
      taperEnabled: true,
      taperStrength: 0.35,
      pencilHardness: 'HB',
      pencilGrain: 0.55,
      pencilTiltEnabled: true,
    },
    'pen-ink': {
      size: DEFAULT_TOOL_SIZES.pen,
      opacity: DEFAULT_TOOL_OPACITIES.pen,
      smoothing: 34,
      pressureEnabled: true,
      pressureSizeEnabled: true,
      pressureMinSize: 0.12,
      pressureOpacityEnabled: false,
      pressureMinOpacity: 0.5,
      taperEnabled: true,
      taperStrength: 0.55,
    },
    watercolor: {
      size: DEFAULT_TOOL_SIZES.watercolor,
      opacity: DEFAULT_TOOL_OPACITIES.watercolor,
      smoothing: 20,
      pressureEnabled: true,
      pressureSizeEnabled: true,
      pressureMinSize: 0.35,
      pressureOpacityEnabled: true,
      pressureMinOpacity: 0.25,
      taperEnabled: true,
      taperStrength: 0.25,
    },
    oil: {
      size: DEFAULT_TOOL_SIZES.oil,
      opacity: DEFAULT_TOOL_OPACITIES.oil,
      smoothing: 24,
      pressureEnabled: true,
      pressureSizeEnabled: true,
      pressureMinSize: 0.3,
      pressureOpacityEnabled: false,
      pressureMinOpacity: 0.4,
      taperEnabled: true,
      taperStrength: 0.2,
    },
    spray: {
      size: DEFAULT_TOOL_SIZES.spray,
      opacity: DEFAULT_TOOL_OPACITIES.spray,
      smoothing: 18,
      pressureEnabled: true,
      pressureSizeEnabled: true,
      pressureMinSize: 0.35,
      pressureOpacityEnabled: true,
      pressureMinOpacity: 0.15,
      taperEnabled: false,
      taperStrength: 0.2,
      airbrushMode: 'paint',
      airbrushHardness: 0.15,
      airbrushGrain: 0,
      airbrushBlurStrength: 0.55,
    },
    eraser: {
      size: DEFAULT_TOOL_SIZES.eraser,
      opacity: DEFAULT_TOOL_OPACITIES.eraser,
      smoothing: 16,
      pressureEnabled: false,
      pressureSizeEnabled: true,
      pressureMinSize: 0.35,
      pressureOpacityEnabled: false,
      pressureMinOpacity: 0.4,
      taperEnabled: false,
      taperStrength: 0.15,
    },
  };
}

export function resolveToolBrushProfileMap(
  raw?: Partial<Record<BrushProfileKey, Partial<ToolBrushProfile>>> | null
): ToolBrushProfileMap {
  const defaults = createDefaultToolBrushProfiles();
  if (!raw || typeof raw !== 'object') return defaults;
  const clampNum = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.min(max, Math.max(min, v))
      : fb;

  const keys: BrushProfileKey[] = [
    'pen-pencil',
    'pen-ink',
    'watercolor',
    'oil',
    'spray',
    'eraser',
  ];
  const out = {...defaults};
  for (const key of keys) {
    const src = raw[key];
    if (!src || typeof src !== 'object') continue;
    const def = defaults[key];
    const rawHardness = src.pencilHardness;
    const validHardness: PencilHardness | undefined =
      rawHardness === '2H' ||
      rawHardness === 'HB' ||
      rawHardness === '2B' ||
      rawHardness === '6B'
        ? rawHardness
        : def.pencilHardness;

    out[key] = {
      size: Math.round(clampNum(src.size, 1, 120, def.size)),
      opacity: clampNum(src.opacity, 0.05, 1, def.opacity),
      smoothing: Math.round(clampNum(src.smoothing, 0, 100, def.smoothing)),
      pressureEnabled:
        typeof src.pressureEnabled === 'boolean'
          ? src.pressureEnabled
          : def.pressureEnabled,
      pressureSizeEnabled:
        typeof src.pressureSizeEnabled === 'boolean'
          ? src.pressureSizeEnabled
          : def.pressureSizeEnabled,
      pressureMinSize: clampNum(src.pressureMinSize, 0.05, 1, def.pressureMinSize),
      pressureOpacityEnabled:
        typeof src.pressureOpacityEnabled === 'boolean'
          ? src.pressureOpacityEnabled
          : def.pressureOpacityEnabled,
      pressureMinOpacity: clampNum(
        src.pressureMinOpacity,
        0.02,
        1,
        def.pressureMinOpacity
      ),
      taperEnabled:
        typeof src.taperEnabled === 'boolean'
          ? src.taperEnabled
          : def.taperEnabled,
      taperStrength: clampNum(src.taperStrength, 0, 1, def.taperStrength),
      ...(validHardness !== undefined ? {pencilHardness: validHardness} : {}),
      ...(def.pencilGrain !== undefined || src.pencilGrain !== undefined
        ? {
            pencilGrain: clampNum(
              src.pencilGrain,
              0,
              1,
              def.pencilGrain ?? 0.55
            ),
          }
        : {}),
      ...(def.pencilTiltEnabled !== undefined ||
      src.pencilTiltEnabled !== undefined
        ? {
            pencilTiltEnabled:
              typeof src.pencilTiltEnabled === 'boolean'
                ? src.pencilTiltEnabled
                : (def.pencilTiltEnabled ?? true),
          }
        : {}),
      ...(def.airbrushMode !== undefined || src.airbrushMode !== undefined
        ? {
            airbrushMode:
              src.airbrushMode === 'blur'
                ? 'blur'
                : src.airbrushMode === 'paint'
                  ? 'paint'
                  : (def.airbrushMode ?? 'paint'),
          }
        : {}),
      ...(def.airbrushHardness !== undefined ||
      src.airbrushHardness !== undefined
        ? {
            airbrushHardness: clampNum(
              src.airbrushHardness,
              0,
              1,
              def.airbrushHardness ?? 0.15
            ),
          }
        : {}),
      ...(def.airbrushGrain !== undefined || src.airbrushGrain !== undefined
        ? {
            airbrushGrain: clampNum(
              src.airbrushGrain,
              0,
              1,
              def.airbrushGrain ?? 0
            ),
          }
        : {}),
      ...(def.airbrushBlurStrength !== undefined ||
      src.airbrushBlurStrength !== undefined
        ? {
            airbrushBlurStrength: clampNum(
              src.airbrushBlurStrength,
              0.1,
              1,
              def.airbrushBlurStrength ?? 0.55
            ),
          }
        : {}),
    };
  }
  return out;
}

export const PRESET_SWATCHES: readonly string[] = [
  '#111827', // Sumi Ink
  '#52525B', // Graphite
  '#DC2626', // Vermilion
  '#EA580C', // Burnt Orange
  '#D97706', // Ochre
  '#16A34A', // Forest
  '#0D9488', // Teal
  '#2563EB', // Cobalt
  '#4F46E5', // Ultramarine
  '#9333EA', // Violet
  '#DB2777', // Rose
  '#FFFFFF', // White
];
