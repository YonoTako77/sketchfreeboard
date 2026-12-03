export type LayerId = 'layer-1' | 'layer-2' | 'layer-3' | 'layer-4';

export interface LayerConfig {
  id: LayerId;
  index: number; // 1 to 4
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
  | 'select'
  | 'eyedropper'
  | 'eraser'
  | 'hand';

export type PenVariant = 'pencil' | 'ink';

export type FillMode = 'bucket' | 'rect' | 'lasso' | 'all';

export type SelectionShape = 'lasso' | 'rect' | 'ellipse';

export type SelectionLayerScope = 'active' | 'visible' | 'custom';

export type EyedropperSource = 'all' | 'active';

export interface BrushSettings {
  color: string;
  size: number; // px in world units
  opacity: number; // 0.05 to 1
  penVariant: PenVariant;
  oilMix: number; // 0 to 1 (per-bristle wet color pickup strength)
  oilLoad: number; // 0.1 to 1 (paint stretch / reservoir length)
  fillMode: FillMode;
  fillTolerance: number; // 0 to 100
  selectionShape: SelectionShape;
  eyedropperSource: EyedropperSource;
  pressureEnabled: boolean;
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

export interface BoardRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  camera: CameraState;
  backgroundColor: string;
  grid?: BoardGridSettings;
  layers: [LayerConfig, LayerConfig, LayerConfig, LayerConfig];
  thumbnailDataUrl?: string;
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
  | 'select';
export type DockPosition = 'top' | 'bottom' | 'left' | 'right';
export type DockPopover = 'tool' | 'layers' | 'more' | null;

export const FIXED_LAYER_IDS: readonly [LayerId, LayerId, LayerId, LayerId] = [
  'layer-1',
  'layer-2',
  'layer-3',
  'layer-4',
] as const;

export function isLayerEditable(layer: LayerConfig): boolean {
  return layer.visible && !layer.locked;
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

export function createDefaultLayers(): [
  LayerConfig,
  LayerConfig,
  LayerConfig,
  LayerConfig,
] {
  return [
    {id: 'layer-1', index: 1, name: 'レイヤー 1', visible: true, locked: false, opacity: 1},
    {id: 'layer-2', index: 2, name: 'レイヤー 2', visible: true, locked: false, opacity: 1},
    {id: 'layer-3', index: 3, name: 'レイヤー 3', visible: true, locked: false, opacity: 1},
    {id: 'layer-4', index: 4, name: 'レイヤー 4', visible: true, locked: false, opacity: 1},
  ];
}

export function createDefaultCamera(): CameraState {
  return {x: 0, y: 0, zoom: 1, rotation: 0};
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

export function createNewBoard(title: string): BoardRecord {
  const now = Date.now();
  return {
    id: `board-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title,
    createdAt: now,
    updatedAt: now,
    camera: createDefaultCamera(),
    backgroundColor: DEFAULT_CANVAS_BG,
    grid: createDefaultGridSettings(),
    layers: createDefaultLayers(),
  };
}

export const DEFAULT_TOOL_SIZES: Record<ToolType, number> = {
  pen: 4,
  watercolor: 28,
  oil: 22,
  spray: 36,
  fill: 10,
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
  select: 1,
  eyedropper: 1,
  eraser: 1,
  hand: 1,
};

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
