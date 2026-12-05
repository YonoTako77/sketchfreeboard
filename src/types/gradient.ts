import {clamp} from '../engine/cameraMath';

export type GradientShape = 'linear' | 'radial' | 'conic';
export type GradientScope = 'area' | 'region';
export type GradientRegionReference = 'all' | 'active';
export type DynamicGradientTemplateId =
  | 'fg-transparent'
  | 'fg-white'
  | 'fg-black';

export const MIN_GRADIENT_STOPS = 2;
export const MAX_GRADIENT_STOPS = 8;
export const MAX_CUSTOM_GRADIENT_PRESETS = 60;

export interface GradientStop {
  id: string;
  /** Normalized position 0..1 */
  offset: number;
  /** Hex color (#RRGGBB) */
  color: string;
  /** Per-stop opacity 0..1 */
  opacity: number;
}

export interface GradientSettings {
  shape: GradientShape;
  scope: GradientScope;
  regionReference: GradientRegionReference;
  regionTolerance: number; // 0..90
  opacity: number; // 0.05..1
  angleSnap15: boolean;
  stops: GradientStop[];
  activePresetId: string | null;
  dynamicTemplateId: DynamicGradientTemplateId | null;
}

export interface BuiltInGradientTemplate {
  id: string;
  name: string;
  defaultShape?: GradientShape;
  stops: ReadonlyArray<{offset: number; color: string; opacity: number}>;
}

export interface CustomGradientPreset {
  id: string;
  name: string;
  stops: GradientStop[];
  defaultShape?: GradientShape;
  createdAt: number;
  updatedAt: number;
}

const CUSTOM_GRADIENTS_STORAGE_KEY = 'shiroboard-custom-gradients-v1';
const GRADIENT_SETTINGS_STORAGE_KEY = 'shiroboard-gradient-settings-v1';

export function generateGradientStopId(): string {
  return `gst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function generateCustomGradientPresetId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `cgrad-${crypto.randomUUID()}`;
  }
  return `cgrad-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeHexColor(hex: string, fallback = '#18181B'): string {
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

export function hexToRgbTuple(hex: string): {r: number; g: number; b: number} {
  const clean = normalizeHexColor(hex).slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function rgbTupleToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.round(clamp(n, 0, 255))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function stopToRgbaString(
  stop: Pick<GradientStop, 'color' | 'opacity'>,
  masterOpacity = 1
): string {
  const {r, g, b} = hexToRgbTuple(stop.color);
  const a = clamp(stop.opacity * masterOpacity, 0, 1);
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(4))})`;
}

export function sortGradientStops(
  stops: readonly GradientStop[]
): GradientStop[] {
  return [...stops]
    .map((s) => ({
      ...s,
      offset: clamp(Number.isFinite(s.offset) ? s.offset : 0, 0, 1),
      color: normalizeHexColor(s.color),
      opacity: clamp(Number.isFinite(s.opacity) ? s.opacity : 1, 0, 1),
    }))
    .sort((a, b) => a.offset - b.offset);
}

export function buildDynamicTemplateStops(
  templateId: DynamicGradientTemplateId,
  foregroundColor: string
): GradientStop[] {
  const fg = normalizeHexColor(foregroundColor, '#18181B');
  if (templateId === 'fg-transparent') {
    return [
      {id: 'dyn-0', offset: 0, color: fg, opacity: 1},
      {id: 'dyn-1', offset: 1, color: fg, opacity: 0},
    ];
  }
  if (templateId === 'fg-white') {
    return [
      {id: 'dyn-0', offset: 0, color: fg, opacity: 1},
      {id: 'dyn-1', offset: 1, color: '#FFFFFF', opacity: 1},
    ];
  }
  return [
    {id: 'dyn-0', offset: 0, color: fg, opacity: 1},
    {id: 'dyn-1', offset: 1, color: '#09090B', opacity: 1},
  ];
}

export const DYNAMIC_GRADIENT_TEMPLATES: ReadonlyArray<{
  id: DynamicGradientTemplateId;
  name: string;
}> = [
  {id: 'fg-transparent', name: '描画色→透明'},
  {id: 'fg-white', name: '描画色→白'},
  {id: 'fg-black', name: '描画色→黒'},
];

export const BUILTIN_GRADIENT_TEMPLATES: readonly BuiltInGradientTemplate[] = [
  {
    id: 'tpl-sky-day',
    name: '青空',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#2563EB', opacity: 1},
      {offset: 0.55, color: '#60A5FA', opacity: 1},
      {offset: 1, color: '#E0F2FE', opacity: 1},
    ],
  },
  {
    id: 'tpl-dawn',
    name: '朝焼け',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#312E81', opacity: 1},
      {offset: 0.45, color: '#F472B6', opacity: 1},
      {offset: 0.8, color: '#FDBA74', opacity: 1},
      {offset: 1, color: '#FEF3C7', opacity: 1},
    ],
  },
  {
    id: 'tpl-sunset',
    name: '夕暮れ',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#1E1B4B', opacity: 1},
      {offset: 0.35, color: '#9D174D', opacity: 1},
      {offset: 0.72, color: '#EA580C', opacity: 1},
      {offset: 1, color: '#FDE047', opacity: 1},
    ],
  },
  {
    id: 'tpl-night',
    name: '夜空',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#020617', opacity: 1},
      {offset: 0.55, color: '#1E293B', opacity: 1},
      {offset: 1, color: '#3B82F6', opacity: 0.85},
    ],
  },
  {
    id: 'tpl-ocean',
    name: '深い海',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#083344', opacity: 1},
      {offset: 0.5, color: '#0E7490', opacity: 1},
      {offset: 1, color: '#67E8F9', opacity: 1},
    ],
  },
  {
    id: 'tpl-forest',
    name: '森林',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#064E3B', opacity: 1},
      {offset: 0.52, color: '#15803D', opacity: 1},
      {offset: 1, color: '#BEF264', opacity: 1},
    ],
  },
  {
    id: 'tpl-sakura',
    name: '桜',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#FB7185', opacity: 1},
      {offset: 0.55, color: '#FBCFE8', opacity: 1},
      {offset: 1, color: '#FFF1F2', opacity: 1},
    ],
  },
  {
    id: 'tpl-sepia',
    name: 'セピア',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#451A03', opacity: 1},
      {offset: 0.5, color: '#B45309', opacity: 1},
      {offset: 1, color: '#FEF3C7', opacity: 1},
    ],
  },
  {
    id: 'tpl-mono-shade',
    name: '陰影フェード',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#09090B', opacity: 0.85},
      {offset: 1, color: '#09090B', opacity: 0},
    ],
  },
  {
    id: 'tpl-mono-tone',
    name: 'モノクロ階調',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#18181B', opacity: 1},
      {offset: 0.5, color: '#71717A', opacity: 1},
      {offset: 1, color: '#F4F4F5', opacity: 1},
    ],
  },
  {
    id: 'tpl-pastel',
    name: 'パステル',
    defaultShape: 'linear',
    stops: [
      {offset: 0, color: '#C4B5FD', opacity: 1},
      {offset: 0.5, color: '#F9A8D4', opacity: 1},
      {offset: 1, color: '#A5F3FC', opacity: 1},
    ],
  },
  {
    id: 'tpl-prism',
    name: 'プリズム',
    defaultShape: 'conic',
    stops: [
      {offset: 0, color: '#EF4444', opacity: 1},
      {offset: 0.2, color: '#F59E0B', opacity: 1},
      {offset: 0.4, color: '#10B981', opacity: 1},
      {offset: 0.6, color: '#3B82F6', opacity: 1},
      {offset: 0.8, color: '#8B5CF6', opacity: 1},
      {offset: 1, color: '#EF4444', opacity: 1},
    ],
  },
];

export function instantiateTemplateStops(
  template: BuiltInGradientTemplate
): GradientStop[] {
  return template.stops.map((s, idx) => ({
    id: `tpl-${template.id}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
    offset: clamp(s.offset, 0, 1),
    color: normalizeHexColor(s.color),
    opacity: clamp(s.opacity, 0, 1),
  }));
}

export function cloneGradientStops(stops: readonly GradientStop[]): GradientStop[] {
  return sortGradientStops(stops).map((s) => ({
    ...s,
    id: generateGradientStopId(),
  }));
}

/**
 * Samples interpolated hex color & opacity at a normalized offset (0..1)
 * so tapping anywhere on the gradient bar inserts a natural stop.
 */
export function sampleGradientAtOffset(
  stops: readonly GradientStop[],
  rawOffset: number
): {color: string; opacity: number} {
  const sorted = sortGradientStops(stops);
  const offset = clamp(rawOffset, 0, 1);
  if (sorted.length === 0) {
    return {color: '#18181B', opacity: 1};
  }
  if (offset <= sorted[0].offset) {
    return {color: sorted[0].color, opacity: sorted[0].opacity};
  }
  const last = sorted[sorted.length - 1];
  if (offset >= last.offset) {
    return {color: last.color, opacity: last.opacity};
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (offset >= a.offset && offset <= b.offset) {
      const span = Math.max(1e-6, b.offset - a.offset);
      const t = clamp((offset - a.offset) / span, 0, 1);
      const rgbA = hexToRgbTuple(a.color);
      const rgbB = hexToRgbTuple(b.color);
      return {
        color: rgbTupleToHex(
          rgbA.r + (rgbB.r - rgbA.r) * t,
          rgbA.g + (rgbB.g - rgbA.g) * t,
          rgbA.b + (rgbB.b - rgbA.b) * t
        ),
        opacity: Number((a.opacity + (b.opacity - a.opacity) * t).toFixed(3)),
      };
    }
  }
  return {color: last.color, opacity: last.opacity};
}

export function reverseGradientStops(
  stops: readonly GradientStop[]
): GradientStop[] {
  return sortGradientStops(
    stops.map((s) => ({
      ...s,
      offset: Number((1 - clamp(s.offset, 0, 1)).toFixed(4)),
    }))
  );
}

export function distributeGradientStopsEvenly(
  stops: readonly GradientStop[]
): GradientStop[] {
  const sorted = sortGradientStops(stops);
  if (sorted.length <= 1) return sorted;
  const denom = sorted.length - 1;
  return sorted.map((s, idx) => ({
    ...s,
    offset: Number((idx / denom).toFixed(4)),
  }));
}

export function buildGradientCssBackground(
  stops: readonly GradientStop[],
  options?: {shape?: GradientShape; masterOpacity?: number}
): string {
  const sorted = sortGradientStops(stops);
  if (sorted.length === 0) return 'transparent';
  const masterOpacity = options?.masterOpacity ?? 1;
  const colorList = sorted
    .map(
      (s) =>
        `${stopToRgbaString(s, masterOpacity)} ${(s.offset * 100).toFixed(1)}%`
    )
    .join(', ');
  const shape = options?.shape ?? 'linear';
  if (shape === 'radial') {
    return `radial-gradient(circle at center, ${colorList})`;
  }
  if (shape === 'conic') {
    return `conic-gradient(from 0deg at center, ${colorList})`;
  }
  return `linear-gradient(90deg, ${colorList})`;
}

/**
 * Builds a CanvasGradient in world coordinates for linear, radial, or conic shapes.
 * Includes a safe linear fallback if createConicGradient is unavailable on a legacy engine.
 */
export function buildCanvasGradient(
  ctx: CanvasRenderingContext2D,
  shape: GradientShape,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  stops: readonly GradientStop[],
  masterOpacity = 1
): CanvasGradient {
  const sorted = sortGradientStops(stops);
  const dx = endX - startX;
  const dy = endY - startY;
  const dist = Math.max(0.5, Math.hypot(dx, dy));

  let grad: CanvasGradient;
  if (shape === 'radial') {
    grad = ctx.createRadialGradient(startX, startY, 0, startX, startY, dist);
  } else if (shape === 'conic' && typeof ctx.createConicGradient === 'function') {
    const startAngle = Math.atan2(dy, dx);
    grad = ctx.createConicGradient(startAngle, startX, startY);
  } else {
    grad = ctx.createLinearGradient(startX, startY, endX, endY);
  }

  for (const s of sorted) {
    grad.addColorStop(clamp(s.offset, 0, 1), stopToRgbaString(s, masterOpacity));
  }
  return grad;
}

export function createDefaultGradientSettings(
  foregroundColor = '#18181B'
): GradientSettings {
  return {
    shape: 'linear',
    scope: 'area',
    regionReference: 'all',
    regionTolerance: 28,
    opacity: 1,
    angleSnap15: false,
    stops: buildDynamicTemplateStops('fg-transparent', foregroundColor),
    activePresetId: 'fg-transparent',
    dynamicTemplateId: 'fg-transparent',
  };
}

export function sanitizeGradientStops(raw: unknown): GradientStop[] {
  if (!Array.isArray(raw)) {
    return buildDynamicTemplateStops('fg-transparent', '#18181B');
  }
  const clean: GradientStop[] = [];
  for (let i = 0; i < raw.length && clean.length < MAX_GRADIENT_STOPS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const offset =
      typeof obj.offset === 'number' && Number.isFinite(obj.offset)
        ? clamp(obj.offset, 0, 1)
        : i / Math.max(1, raw.length - 1);
    const color =
      typeof obj.color === 'string'
        ? normalizeHexColor(obj.color, '#18181B')
        : '#18181B';
    const opacity =
      typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
        ? clamp(obj.opacity, 0, 1)
        : 1;
    const id =
      typeof obj.id === 'string' && obj.id.trim().length > 0
        ? obj.id.trim().slice(0, 64)
        : generateGradientStopId();
    clean.push({id, offset, color, opacity});
  }
  if (clean.length < MIN_GRADIENT_STOPS) {
    return buildDynamicTemplateStops('fg-transparent', '#18181B');
  }
  return sortGradientStops(clean);
}

export function sanitizeCustomGradientPresets(
  raw: unknown
): CustomGradientPreset[] {
  if (!Array.isArray(raw)) return [];
  const now = Date.now();
  const seen = new Set<string>();
  const result: CustomGradientPreset[] = [];
  for (let i = 0; i < raw.length && result.length < MAX_CUSTOM_GRADIENT_PRESETS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id =
      typeof obj.id === 'string' && obj.id.trim().length > 0 && !seen.has(obj.id.trim())
        ? obj.id.trim().slice(0, 80)
        : generateCustomGradientPresetId();
    seen.add(id);
    const name =
      typeof obj.name === 'string' && obj.name.trim().length > 0
        ? obj.name.trim().slice(0, 32)
        : `マイグラデ ${result.length + 1}`;
    const defaultShape: GradientShape | undefined =
      obj.defaultShape === 'linear' ||
      obj.defaultShape === 'radial' ||
      obj.defaultShape === 'conic'
        ? obj.defaultShape
        : undefined;
    const createdAt =
      typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
        ? obj.createdAt
        : now;
    const updatedAt =
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : createdAt;

    result.push({
      id,
      name,
      stops: sanitizeGradientStops(obj.stops),
      ...(defaultShape ? {defaultShape} : {}),
      createdAt,
      updatedAt,
    });
  }
  return result;
}

export function loadCustomGradientPresets(): CustomGradientPreset[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_GRADIENTS_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeCustomGradientPresets(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveCustomGradientPresets(
  presets: readonly CustomGradientPreset[]
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      CUSTOM_GRADIENTS_STORAGE_KEY,
      JSON.stringify(presets.slice(0, MAX_CUSTOM_GRADIENT_PRESETS))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadGradientSettings(foregroundColor: string): GradientSettings {
  const def = createDefaultGradientSettings(foregroundColor);
  if (typeof window === 'undefined') return def;
  try {
    const raw = window.localStorage.getItem(GRADIENT_SETTINGS_STORAGE_KEY);
    if (!raw) return def;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return def;

    const shape: GradientShape =
      obj.shape === 'linear' || obj.shape === 'radial' || obj.shape === 'conic'
        ? obj.shape
        : def.shape;
    const scope: GradientScope =
      obj.scope === 'area' || obj.scope === 'region' ? obj.scope : def.scope;
    const regionReference: GradientRegionReference =
      obj.regionReference === 'all' || obj.regionReference === 'active'
        ? obj.regionReference
        : def.regionReference;
    const regionTolerance =
      typeof obj.regionTolerance === 'number' &&
      Number.isFinite(obj.regionTolerance)
        ? Math.round(clamp(obj.regionTolerance, 0, 90))
        : def.regionTolerance;
    const opacity =
      typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
        ? clamp(obj.opacity, 0.05, 1)
        : def.opacity;
    const angleSnap15 = Boolean(obj.angleSnap15);
    const dynamicTemplateId: DynamicGradientTemplateId | null =
      obj.dynamicTemplateId === 'fg-transparent' ||
      obj.dynamicTemplateId === 'fg-white' ||
      obj.dynamicTemplateId === 'fg-black'
        ? obj.dynamicTemplateId
        : null;
    const activePresetId =
      typeof obj.activePresetId === 'string' && obj.activePresetId.length > 0
        ? obj.activePresetId
        : null;
    const stops = dynamicTemplateId
      ? buildDynamicTemplateStops(dynamicTemplateId, foregroundColor)
      : sanitizeGradientStops(obj.stops);

    return {
      shape,
      scope,
      regionReference,
      regionTolerance,
      opacity,
      angleSnap15,
      stops,
      activePresetId,
      dynamicTemplateId,
    };
  } catch {
    return def;
  }
}

export function saveGradientSettings(settings: GradientSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      GRADIENT_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings)
    );
  } catch {
    // Ignore storage quota errors
  }
}
