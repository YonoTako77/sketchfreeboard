import {
  BrushSettings,
  PencilHardness,
  ToolType,
} from './board';

export type CustomBrushEngineKind =
  | 'stamp'
  | 'pencil'
  | 'ink'
  | 'watercolor'
  | 'oil'
  | 'spray'
  | 'eraser';

export type CustomBrushCategory =
  | 'pen'
  | 'texture'
  | 'stamp'
  | 'paint'
  | 'eraser';

export type CustomBrushSourceFormat =
  | 'native'
  | 'abr'
  | 'procreate'
  | 'image';

export type CustomBrushTipKind = 'round' | 'image';

export type CustomBrushAngleMode = 'fixed' | 'follow' | 'tilt';

export type CustomBrushGrainKind = 'none' | 'paper' | 'image';

export interface CustomBrushStampSettings {
  tipKind: CustomBrushTipKind;
  /** 0..1 (procedural round softness or tip edge contrast) */
  hardness: number;
  /** 0.1..1 (minor/major aspect ratio) */
  roundness: number;
  /** 0..360 base rotation degrees */
  baseAngleDeg: number;
  /** 0.03..3.0 dab spacing relative to diameter */
  spacing: number;
  angleMode: CustomBrushAngleMode;
  /** 0..1 random rotation jitter (1 = +/-180 deg) */
  angleJitter: number;
  /** 0..1 random size variation */
  sizeJitter: number;
  /** 0..1 random opacity variation */
  opacityJitter: number;
  /** 0..3.0 perpendicular/radial scatter radius relative to diameter */
  scatter: number;
  /** 1..8 stamps emitted per step */
  scatterCount: number;
  flipXRandom: boolean;
  flipYRandom: boolean;
  grainKind: CustomBrushGrainKind;
  /** 0..1 texture bite/contrast strength */
  grainStrength: number;
  /** 0.25..4.0 texture scale multiplier */
  grainScale: number;
  /** Lock grain tile to world coordinates (paper tooth) vs stamp-local */
  grainWorldLocked: boolean;
}

export interface CustomBrushFolder {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface CustomBrushRecord {
  id: string;
  name: string;
  category: CustomBrushCategory;
  engineKind: CustomBrushEngineKind;
  sourceFormat: CustomBrushSourceFormat;
  folderId?: string | null;
  createdAt: number;
  updatedAt: number;
  sortOrder: number;

  // Common stroke dynamics
  size: number; // 1..160 world px
  opacity: number; // 0.05..1
  smoothing: number; // 0..100
  pressureEnabled: boolean;
  pressureSizeEnabled: boolean;
  pressureMinSize: number; // 0.05..1
  pressureOpacityEnabled: boolean;
  pressureMinOpacity: number; // 0.02..1
  taperEnabled: boolean;
  taperStrength: number; // 0..1

  // Existing engine-specific overrides (used when engineKind is pencil / oil / spray(airbrush))
  pencilHardness: PencilHardness;
  pencilGrain: number; // 0..1
  pencilTiltEnabled: boolean;
  oilMix: number; // 0..1
  oilLoad: number; // 0.1..1
  airbrushHardness: number; // 0..1
  airbrushGrain: number; // 0..1

  // Stamp / custom tip settings (used when engineKind === 'stamp' or custom-tip 'eraser')
  stamp: CustomBrushStampSettings;

  // Binary PNG assets persisted in IndexedDB (max 512x512)
  tipBlob?: Blob;
  grainBlob?: Blob;
  /** Lightweight stroke preview thumbnail for dock & studio list */
  previewDataUrl?: string;
}

export interface CustomBrushRuntimeAssets {
  tipCanvas: HTMLCanvasElement | null;
  grainCanvas: HTMLCanvasElement | null;
}

export interface ParsedBrushImportCandidate {
  tempId: string;
  brush: CustomBrushRecord;
  tipCanvas: HTMLCanvasElement | null;
  grainCanvas: HTMLCanvasElement | null;
  tipPreviewUrl: string | null;
  sourceLabel: string;
  resolutionLabel: string | null;
  notes: string[];
  selected: boolean;
}

export interface ParsedBrushImportResult {
  candidates: ParsedBrushImportCandidate[];
  /** Suggested folder name derived from filename, .brushset metadata, or .shirobrush folderName */
  suggestedFolderName: string | null;
  /** Optional multi-folder definitions when importing a full-library .shirobrush v2 package */
  importedFolders?: CustomBrushFolder[];
}

export const MAX_CUSTOM_BRUSHES = 200;
export const MAX_CUSTOM_BRUSH_FOLDERS = 64;
export const MAX_BRUSH_TIP_DIM = 512;

export const CUSTOM_BRUSH_ENGINE_META: ReadonlyArray<{
  id: CustomBrushEngineKind;
  label: string;
  desc: string;
  defaultCategory: CustomBrushCategory;
}> = [
  {
    id: 'stamp',
    label: 'スタンプ',
    desc: '先端画像・間隔・回転・散布・紙目テクスチャを自由に組み合わせ',
    defaultCategory: 'stamp',
  },
  {
    id: 'pencil',
    label: '鉛筆ベース',
    desc: 'デッサン鉛筆の芯硬さ・紙目・傾き表現をベースに調整',
    defaultCategory: 'pen',
  },
  {
    id: 'ink',
    label: 'インクベース',
    desc: '滑らかな可変幅ラインと入り抜きをベースに調整',
    defaultCategory: 'pen',
  },
  {
    id: 'watercolor',
    label: '水彩ベース',
    desc: '透明感のあるにじみと縁溜まり表現をベースに調整',
    defaultCategory: 'paint',
  },
  {
    id: 'oil',
    label: '油彩ベース',
    desc: '下地の色を拾う混色と絵具の伸びをベースに調整',
    defaultCategory: 'paint',
  },
  {
    id: 'spray',
    label: 'エアブラシベース',
    desc: '硬さ・粒子感を調整できる滑らかなエアブラシ表現をベースに調整',
    defaultCategory: 'paint',
  },
  {
    id: 'eraser',
    label: '消しゴム',
    desc: '通常消しゴムまたはカスタム先端形状での抜き消し',
    defaultCategory: 'eraser',
  },
];

export const CUSTOM_BRUSH_CATEGORY_LABELS: Record<CustomBrushCategory, string> = {
  pen: 'ペン',
  texture: '質感',
  stamp: 'スタンプ',
  paint: 'ペイント',
  eraser: '消しゴム',
};

export const CUSTOM_BRUSH_SOURCE_LABELS: Record<CustomBrushSourceFormat, string> = {
  native: '自作',
  abr: 'ABR',
  procreate: 'Procreate',
  image: '画像',
};

export function mapEngineKindToToolType(engineKind: CustomBrushEngineKind): ToolType {
  switch (engineKind) {
    case 'pencil':
    case 'ink':
    case 'stamp':
      return 'pen';
    case 'watercolor':
      return 'watercolor';
    case 'oil':
      return 'oil';
    case 'spray':
      return 'spray';
    case 'eraser':
      return 'eraser';
  }
}

export function createDefaultStampSettings(
  overrides?: Partial<CustomBrushStampSettings>
): CustomBrushStampSettings {
  return {
    tipKind: 'round',
    hardness: 0.78,
    roundness: 1,
    baseAngleDeg: 0,
    spacing: 0.16,
    angleMode: 'follow',
    angleJitter: 0,
    sizeJitter: 0,
    opacityJitter: 0,
    scatter: 0,
    scatterCount: 1,
    flipXRandom: false,
    flipYRandom: false,
    grainKind: 'none',
    grainStrength: 0.45,
    grainScale: 1,
    grainWorldLocked: true,
    ...overrides,
  };
}

export function generateCustomBrushId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `brush-${Date.now().toString(36)}-${rand}`;
}

export function generateCustomBrushFolderId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `folder-${Date.now().toString(36)}-${rand}`;
}

export function createNewCustomBrushFolder(
  name: string,
  sortOrder?: number
): CustomBrushFolder {
  const now = Date.now();
  return {
    id: generateCustomBrushFolderId(),
    name: name.trim().slice(0, 32) || '新しいフォルダ',
    sortOrder: typeof sortOrder === 'number' && Number.isFinite(sortOrder) ? sortOrder : now,
    createdAt: now,
    updatedAt: now,
  };
}

export function sanitizeCustomBrushFolder(
  raw: unknown,
  fallbackIndex = 0
): CustomBrushFolder {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const now = Date.now();
  const id =
    typeof rec.id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(rec.id.trim())
      ? rec.id.trim()
      : generateCustomBrushFolderId();
  const name =
    typeof rec.name === 'string' && rec.name.trim().length > 0
      ? rec.name.trim().slice(0, 32)
      : `フォルダ ${fallbackIndex + 1}`;
  return {
    id,
    name,
    sortOrder: clampNum(rec.sortOrder, -1e15, 1e15, fallbackIndex),
    createdAt: clampNum(rec.createdAt, 0, now + 86_400_000 * 365, now),
    updatedAt: clampNum(rec.updatedAt, 0, now + 86_400_000 * 365, now),
  };
}

export function createNewCustomBrush(
  options?: Partial<Omit<CustomBrushRecord, 'stamp'>> & {
    stamp?: Partial<CustomBrushStampSettings>;
  }
): CustomBrushRecord {
  const now = Date.now();
  const engineKind: CustomBrushEngineKind = options?.engineKind ?? 'stamp';
  const meta =
    CUSTOM_BRUSH_ENGINE_META.find((m) => m.id === engineKind) ??
    CUSTOM_BRUSH_ENGINE_META[0];

  const defaultSize =
    engineKind === 'stamp'
      ? 24
      : engineKind === 'watercolor'
        ? 28
        : engineKind === 'oil'
          ? 22
          : engineKind === 'spray'
            ? 36
            : engineKind === 'eraser'
              ? 24
              : 6;

  const defaultOpacity =
    engineKind === 'watercolor'
      ? 0.45
      : engineKind === 'oil'
        ? 0.92
        : engineKind === 'spray'
          ? 0.65
          : 1;

  return {
    id: options?.id ?? generateCustomBrushId(),
    name: options?.name?.trim() || 'カスタムブラシ',
    category: options?.category ?? meta.defaultCategory,
    engineKind,
    sourceFormat: options?.sourceFormat ?? 'native',
    folderId: options?.folderId ?? null,
    createdAt: options?.createdAt ?? now,
    updatedAt: options?.updatedAt ?? now,
    sortOrder: options?.sortOrder ?? now,
    size: options?.size ?? defaultSize,
    opacity: options?.opacity ?? defaultOpacity,
    smoothing: options?.smoothing ?? 20,
    pressureEnabled: options?.pressureEnabled ?? engineKind !== 'eraser',
    pressureSizeEnabled: options?.pressureSizeEnabled ?? true,
    pressureMinSize: options?.pressureMinSize ?? 0.22,
    pressureOpacityEnabled:
      options?.pressureOpacityEnabled ??
      (engineKind === 'pencil' || engineKind === 'watercolor' || engineKind === 'stamp'),
    pressureMinOpacity: options?.pressureMinOpacity ?? 0.2,
    taperEnabled:
      options?.taperEnabled ??
      (engineKind !== 'spray' && engineKind !== 'eraser'),
    taperStrength: options?.taperStrength ?? 0.35,
    pencilHardness: options?.pencilHardness ?? 'HB',
    pencilGrain: options?.pencilGrain ?? 0.55,
    pencilTiltEnabled: options?.pencilTiltEnabled ?? true,
    oilMix: options?.oilMix ?? 0.58,
    oilLoad: options?.oilLoad ?? 0.72,
    airbrushHardness: options?.airbrushHardness ?? 0.15,
    airbrushGrain: options?.airbrushGrain ?? 0,
    stamp: createDefaultStampSettings(options?.stamp),
    tipBlob: options?.tipBlob,
    grainBlob: options?.grainBlob,
    previewDataUrl: options?.previewDataUrl,
  };
}

function clampNum(v: unknown, min: number, max: number, fb: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fb;
  return Math.min(max, Math.max(min, v));
}

const VALID_ENGINES = new Set<CustomBrushEngineKind>([
  'stamp',
  'pencil',
  'ink',
  'watercolor',
  'oil',
  'spray',
  'eraser',
]);

const VALID_CATEGORIES = new Set<CustomBrushCategory>([
  'pen',
  'texture',
  'stamp',
  'paint',
  'eraser',
]);

const VALID_SOURCES = new Set<CustomBrushSourceFormat>([
  'native',
  'abr',
  'procreate',
  'image',
]);

const VALID_ANGLE_MODES = new Set<CustomBrushAngleMode>([
  'fixed',
  'follow',
  'tilt',
]);

const VALID_GRAIN_KINDS = new Set<CustomBrushGrainKind>([
  'none',
  'paper',
  'image',
]);

export function sanitizeCustomBrushRecord(
  raw: unknown,
  fallbackIndex = 0
): CustomBrushRecord {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const engineKind: CustomBrushEngineKind = VALID_ENGINES.has(
    rec.engineKind as CustomBrushEngineKind
  )
    ? (rec.engineKind as CustomBrushEngineKind)
    : 'stamp';

  const base = createNewCustomBrush({engineKind});
  const now = Date.now();
  const id =
    typeof rec.id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(rec.id.trim())
      ? rec.id.trim()
      : generateCustomBrushId();
  const name =
    typeof rec.name === 'string' && rec.name.trim().length > 0
      ? rec.name.trim().slice(0, 48)
      : `カスタムブラシ ${fallbackIndex + 1}`;
  const category: CustomBrushCategory = VALID_CATEGORIES.has(
    rec.category as CustomBrushCategory
  )
    ? (rec.category as CustomBrushCategory)
    : base.category;
  const sourceFormat: CustomBrushSourceFormat = VALID_SOURCES.has(
    rec.sourceFormat as CustomBrushSourceFormat
  )
    ? (rec.sourceFormat as CustomBrushSourceFormat)
    : 'native';

  const rawHardness = rec.pencilHardness;
  const pencilHardness: PencilHardness =
    rawHardness === '2H' ||
    rawHardness === 'HB' ||
    rawHardness === '2B' ||
    rawHardness === '6B'
      ? rawHardness
      : base.pencilHardness;

  const rawStamp = (
    rec.stamp && typeof rec.stamp === 'object' ? rec.stamp : {}
  ) as Record<string, unknown>;

  const tipBlob = rec.tipBlob instanceof Blob ? rec.tipBlob : undefined;
  const grainBlob = rec.grainBlob instanceof Blob ? rec.grainBlob : undefined;

  const rawTipKind = rawStamp.tipKind === 'image' ? 'image' : 'round';
  const rawGrainKind: CustomBrushGrainKind = VALID_GRAIN_KINDS.has(
    rawStamp.grainKind as CustomBrushGrainKind
  )
    ? (rawStamp.grainKind as CustomBrushGrainKind)
    : 'none';

  const previewDataUrl =
    typeof rec.previewDataUrl === 'string' &&
    rec.previewDataUrl.length <= 250_000 &&
    /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(rec.previewDataUrl)
      ? rec.previewDataUrl
      : undefined;

  const folderId =
    typeof rec.folderId === 'string' &&
    /^[A-Za-z0-9_-]{3,80}$/.test(rec.folderId.trim())
      ? rec.folderId.trim()
      : null;

  return {
    id,
    name,
    category,
    engineKind,
    sourceFormat,
    folderId,
    createdAt: clampNum(rec.createdAt, 0, now + 86_400_000 * 365, now),
    updatedAt: clampNum(rec.updatedAt, 0, now + 86_400_000 * 365, now),
    sortOrder: clampNum(rec.sortOrder, -1e15, 1e15, now + fallbackIndex),
    size: Math.round(clampNum(rec.size, 1, 160, base.size)),
    opacity: clampNum(rec.opacity, 0.05, 1, base.opacity),
    smoothing: Math.round(clampNum(rec.smoothing, 0, 100, base.smoothing)),
    pressureEnabled:
      typeof rec.pressureEnabled === 'boolean'
        ? rec.pressureEnabled
        : base.pressureEnabled,
    pressureSizeEnabled:
      typeof rec.pressureSizeEnabled === 'boolean'
        ? rec.pressureSizeEnabled
        : base.pressureSizeEnabled,
    pressureMinSize: clampNum(rec.pressureMinSize, 0.05, 1, base.pressureMinSize),
    pressureOpacityEnabled:
      typeof rec.pressureOpacityEnabled === 'boolean'
        ? rec.pressureOpacityEnabled
        : base.pressureOpacityEnabled,
    pressureMinOpacity: clampNum(
      rec.pressureMinOpacity,
      0.02,
      1,
      base.pressureMinOpacity
    ),
    taperEnabled:
      typeof rec.taperEnabled === 'boolean' ? rec.taperEnabled : base.taperEnabled,
    taperStrength: clampNum(rec.taperStrength, 0, 1, base.taperStrength),
    pencilHardness,
    pencilGrain: clampNum(rec.pencilGrain, 0, 1, base.pencilGrain),
    pencilTiltEnabled:
      typeof rec.pencilTiltEnabled === 'boolean'
        ? rec.pencilTiltEnabled
        : base.pencilTiltEnabled,
    oilMix: clampNum(rec.oilMix, 0, 1, base.oilMix),
    oilLoad: clampNum(rec.oilLoad, 0.1, 1, base.oilLoad),
    airbrushHardness: clampNum(
      rec.airbrushHardness,
      0,
      1,
      base.airbrushHardness
    ),
    airbrushGrain: clampNum(rec.airbrushGrain, 0, 1, base.airbrushGrain),
    stamp: {
      tipKind: rawTipKind,
      hardness: clampNum(rawStamp.hardness, 0, 1, base.stamp.hardness),
      roundness: clampNum(rawStamp.roundness, 0.1, 1, base.stamp.roundness),
      baseAngleDeg: clampNum(rawStamp.baseAngleDeg, 0, 360, base.stamp.baseAngleDeg),
      spacing: clampNum(rawStamp.spacing, 0.03, 3, base.stamp.spacing),
      angleMode: VALID_ANGLE_MODES.has(rawStamp.angleMode as CustomBrushAngleMode)
        ? (rawStamp.angleMode as CustomBrushAngleMode)
        : base.stamp.angleMode,
      angleJitter: clampNum(rawStamp.angleJitter, 0, 1, base.stamp.angleJitter),
      sizeJitter: clampNum(rawStamp.sizeJitter, 0, 1, base.stamp.sizeJitter),
      opacityJitter: clampNum(rawStamp.opacityJitter, 0, 1, base.stamp.opacityJitter),
      scatter: clampNum(rawStamp.scatter, 0, 3, base.stamp.scatter),
      scatterCount: Math.round(
        clampNum(rawStamp.scatterCount, 1, 8, base.stamp.scatterCount)
      ),
      flipXRandom: Boolean(rawStamp.flipXRandom),
      flipYRandom: Boolean(rawStamp.flipYRandom),
      grainKind: rawGrainKind,
      grainStrength: clampNum(
        rawStamp.grainStrength,
        0,
        1,
        base.stamp.grainStrength
      ),
      grainScale: clampNum(rawStamp.grainScale, 0.25, 4, base.stamp.grainScale),
      grainWorldLocked:
        typeof rawStamp.grainWorldLocked === 'boolean'
          ? rawStamp.grainWorldLocked
          : true,
    },
    ...(tipBlob ? {tipBlob} : {}),
    ...(grainBlob ? {grainBlob} : {}),
    ...(previewDataUrl ? {previewDataUrl} : {}),
  };
}

/**
 * Applies a CustomBrushRecord onto the active BrushSettings while keeping color
 * and non-brush tool settings (fill, selection, eyedropper) untouched.
 */
export function applyCustomBrushToSettings(
  current: BrushSettings,
  brush: CustomBrushRecord
): BrushSettings {
  return {
    ...current,
    size: brush.size,
    opacity: brush.opacity,
    smoothing: brush.smoothing,
    penVariant: brush.engineKind === 'ink' ? 'ink' : 'pencil',
    pencilHardness: brush.pencilHardness,
    pencilGrain: brush.pencilGrain,
    pencilTiltEnabled: brush.pencilTiltEnabled,
    oilMix: brush.oilMix,
    oilLoad: brush.oilLoad,
    ...(brush.engineKind === 'spray'
      ? {
          airbrushMode: 'paint' as const,
          airbrushHardness: brush.airbrushHardness,
          airbrushGrain: brush.airbrushGrain,
        }
      : {}),
    pressureEnabled: brush.pressureEnabled,
    pressureSizeEnabled: brush.pressureSizeEnabled,
    pressureMinSize: brush.pressureMinSize,
    pressureOpacityEnabled: brush.pressureOpacityEnabled,
    pressureMinOpacity: brush.pressureMinOpacity,
    taperEnabled: brush.taperEnabled,
    taperStrength: brush.taperStrength,
  };
}

/**
 * Returns whether a custom brush should route through CustomStampRenderer
 * instead of one of the built-in procedural brush pipelines.
 */
export function usesCustomStampEngine(brush: CustomBrushRecord): boolean {
  if (brush.engineKind === 'stamp') return true;
  if (
    brush.engineKind === 'eraser' &&
    (brush.stamp.tipKind === 'image' ||
      brush.stamp.hardness < 0.96 ||
      brush.stamp.roundness < 0.96 ||
      brush.stamp.scatter > 0.01 ||
      brush.stamp.grainKind !== 'none')
  ) {
    return true;
  }
  return false;
}
