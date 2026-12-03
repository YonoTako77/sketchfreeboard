import {Point2D, clamp} from './cameraMath';
import {
  GlobalPressureSettings,
  PressureCurvePoint,
  PressureCurvePreset,
} from '../types/board';

export const PRESSURE_CURVE_PRESETS: Record<
  Exclude<PressureCurvePreset, 'custom'>,
  {
    label: string;
    desc: string;
    cp1: PressureCurvePoint;
    cp2: PressureCurvePoint;
  }
> = {
  soft: {
    label: '柔らかめ',
    desc: '軽い筆圧でも太く・濃く出やすい',
    cp1: {x: 0.16, y: 0.52},
    cp2: {x: 0.56, y: 0.94},
  },
  standard: {
    label: '標準',
    desc: '入力筆圧に素直に反応（リニア）',
    cp1: {x: 0.33, y: 0.33},
    cp2: {x: 0.67, y: 0.67},
  },
  firm: {
    label: '硬め',
    desc: '細線を保ちやすく強弱を付けやすい',
    cp1: {x: 0.44, y: 0.08},
    cp2: {x: 0.84, y: 0.48},
  },
  's-curve': {
    label: 'S字',
    desc: '繊細な入り抜きと力強いメリハリを両立',
    cp1: {x: 0.48, y: 0.06},
    cp2: {x: 0.52, y: 0.94},
  },
};

export function createDefaultGlobalPressureSettings(): GlobalPressureSettings {
  return {
    preset: 'standard',
    cp1: {...PRESSURE_CURVE_PRESETS.standard.cp1},
    cp2: {...PRESSURE_CURVE_PRESETS.standard.cp2},
    lowLatencyPreview: true,
  };
}

export function sanitizePressureCurvePoint(
  pt: Partial<PressureCurvePoint> | undefined,
  fallback: PressureCurvePoint
): PressureCurvePoint {
  const x =
    typeof pt?.x === 'number' && Number.isFinite(pt.x)
      ? clamp(pt.x, 0.02, 0.98)
      : fallback.x;
  const y =
    typeof pt?.y === 'number' && Number.isFinite(pt.y)
      ? clamp(pt.y, 0, 1)
      : fallback.y;
  return {x, y};
}

export function resolveGlobalPressureSettings(
  raw?: Partial<GlobalPressureSettings> | null
): GlobalPressureSettings {
  const def = createDefaultGlobalPressureSettings();
  if (!raw) return def;
  const preset: PressureCurvePreset =
    raw.preset === 'soft' ||
    raw.preset === 'standard' ||
    raw.preset === 'firm' ||
    raw.preset === 's-curve' ||
    raw.preset === 'custom'
      ? raw.preset
      : def.preset;
  const cp1 = sanitizePressureCurvePoint(raw.cp1, def.cp1);
  const cp2 = sanitizePressureCurvePoint(raw.cp2, def.cp2);
  // Keep x ordered so cubic curve remains single-valued over [0, 1]
  const orderedCp1 = cp1.x <= cp2.x ? cp1 : {x: cp2.x, y: cp1.y};
  const orderedCp2 = cp1.x <= cp2.x ? cp2 : {x: cp1.x, y: cp2.y};
  return {
    preset,
    cp1: orderedCp1,
    cp2: orderedCp2,
    lowLatencyPreview:
      typeof raw.lowLatencyPreview === 'boolean'
        ? raw.lowLatencyPreview
        : def.lowLatencyPreview,
  };
}

/**
 * Evaluates a 1D cubic Bezier curve from (0,0) -> cp1 -> cp2 -> (1,1)
 * solving x(t) = input via Newton-Raphson with binary search fallback.
 */
export function evaluatePressureCurve(
  inputPressure: number,
  cp1: PressureCurvePoint,
  cp2: PressureCurvePoint
): number {
  const xTarget = clamp(inputPressure, 0, 1);
  if (xTarget <= 0) return 0;
  if (xTarget >= 1) return 1;

  const x1 = clamp(cp1.x, 0.01, 0.99);
  const y1 = clamp(cp1.y, 0, 1);
  const x2 = clamp(cp2.x, 0.01, 0.99);
  const y2 = clamp(cp2.y, 0, 1);

  const sampleX = (t: number) => {
    const omt = 1 - t;
    return 3 * omt * omt * t * x1 + 3 * omt * t * t * x2 + t * t * t;
  };
  const sampleDX = (t: number) => {
    const omt = 1 - t;
    return (
      3 * omt * omt * x1 +
      6 * omt * t * (x2 - x1) +
      3 * t * t * (1 - x2)
    );
  };
  const sampleY = (t: number) => {
    const omt = 1 - t;
    return 3 * omt * omt * t * y1 + 3 * omt * t * t * y2 + t * t * t;
  };

  let t = xTarget;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(t) - xTarget;
    if (Math.abs(err) < 1e-4) break;
    const dx = sampleDX(t);
    if (Math.abs(dx) < 1e-5) break;
    t = clamp(t - err / dx, 0, 1);
  }

  // Fallback bisection if Newton did not converge closely
  if (Math.abs(sampleX(t) - xTarget) > 2e-3) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) * 0.5;
      if (sampleX(mid) < xTarget) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    t = (lo + hi) * 0.5;
  }

  return clamp(sampleY(t), 0, 1);
}

/**
 * Computes effective stroke radius and opacity factor from raw curved pressure,
 * per-tool pressure reflection settings, and start/end taper multiplier.
 */
export function computeStrokeDynamicsFactors(params: {
  curvedPressure: number;
  hasRealPressure: boolean;
  pressureEnabled: boolean;
  pressureSizeEnabled: boolean;
  pressureMinSize: number;
  pressureOpacityEnabled: boolean;
  pressureMinOpacity: number;
  taperFactor: number; // 0..1 (1 = full body, <1 = tapered start/end)
  taperEnabled: boolean;
}): {sizeFactor: number; opacityFactor: number} {
  const {
    curvedPressure,
    hasRealPressure,
    pressureEnabled,
    pressureSizeEnabled,
    pressureMinSize,
    pressureOpacityEnabled,
    pressureMinOpacity,
    taperFactor,
    taperEnabled,
  } = params;

  const p = clamp(curvedPressure, 0, 1);
  const useStylusPressure = pressureEnabled && hasRealPressure;

  let sizeFactor = 1;
  if (useStylusPressure && pressureSizeEnabled) {
    const minS = clamp(pressureMinSize, 0.04, 1);
    sizeFactor = minS + (1 - minS) * p;
  }

  let opacityFactor = 1;
  if (useStylusPressure && pressureOpacityEnabled) {
    const minO = clamp(pressureMinOpacity, 0.05, 1);
    opacityFactor = minO + (1 - minO) * p;
  }

  if (taperEnabled && taperFactor < 0.999) {
    const tf = clamp(taperFactor, 0.08, 1);
    sizeFactor *= tf;
    // Softly blend opacity on extreme tips so tapered ends stay razor-clean without harsh blobs
    opacityFactor *= 0.45 + 0.55 * tf;
  }

  return {
    sizeFactor: clamp(sizeFactor, 0.04, 1.25),
    opacityFactor: clamp(opacityFactor, 0.05, 1),
  };
}

/**
 * Velocity-Adaptive One-Euro Filter for 2D pointer stabilization.
 * - Slow detail drawing: strongly damps hand jitter according to `smoothing` (0..100).
 * - Fast flicks/sketching: automatically raises cutoff frequency so pen tip follows with minimal lag.
 */
export class OneEuroPointFilter {
  private prevFiltered: Point2D;
  private prevRaw: Point2D;
  private prevVelX = 0;
  private prevVelY = 0;
  private prevTimeMs: number;
  private readonly smoothingNorm: number; // 0..1

  constructor(initial: Point2D, timestampMs: number, smoothingPercent: number) {
    this.prevFiltered = {...initial};
    this.prevRaw = {...initial};
    this.prevTimeMs = timestampMs;
    this.smoothingNorm = clamp(smoothingPercent / 100, 0, 1);
  }

  private alpha(cutoffHz: number, dtSec: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoffHz));
    return 1 / (1 + tau / Math.max(0.0005, dtSec));
  }

  public filter(
    raw: Point2D,
    timestampMs: number,
    zoom = 1
  ): {point: Point2D; speedScreenPxPerSec: number} {
    const dtSec = clamp((timestampMs - this.prevTimeMs) / 1000, 0.001, 0.08);
    this.prevTimeMs = timestampMs;

    const dxWorld = raw.x - this.prevRaw.x;
    const dyWorld = raw.y - this.prevRaw.y;
    this.prevRaw = {...raw};

    const safeZoom = Math.max(0.1, zoom);
    const velX = (dxWorld * safeZoom) / dtSec;
    const velY = (dyWorld * safeZoom) / dtSec;

    // Smooth derivative slightly to prevent speed spikes
    const dAlpha = this.alpha(14, dtSec);
    this.prevVelX = this.prevVelX + (velX - this.prevVelX) * dAlpha;
    this.prevVelY = this.prevVelY + (velY - this.prevVelY) * dAlpha;
    const speedScreenPxPerSec = Math.hypot(this.prevVelX, this.prevVelY);

    if (this.smoothingNorm <= 0.005) {
      this.prevFiltered = {...raw};
      return {point: {...raw}, speedScreenPxPerSec};
    }

    // Map smoothing 0..1 to minCutoff (lower = heavier damping at low speed)
    // and beta (higher = faster snap-to-tip during rapid movement)
    const s = this.smoothingNorm;
    const minCutoff = 16 * Math.pow(0.085, s); // ~16Hz at 0% -> ~1.36Hz at 100%
    const beta = 0.018 * (1 - 0.55 * s); // still adapts quickly on fast flicks
    const cutoff = minCutoff + beta * speedScreenPxPerSec;

    const a = this.alpha(cutoff, dtSec);
    const fx = this.prevFiltered.x + (raw.x - this.prevFiltered.x) * a;
    const fy = this.prevFiltered.y + (raw.y - this.prevFiltered.y) * a;
    this.prevFiltered = {x: fx, y: fy};

    return {point: {x: fx, y: fy}, speedScreenPxPerSec};
  }

  public get current(): Point2D {
    return this.prevFiltered;
  }
}

/**
 * Draws a smooth variable-width capsule (exact tangent polygon + end-cap circles)
 * connecting (x0, y0, r0) to (x1, y1, r1) so ink lines stay razor-crisp with zero scalloping.
 */
export function fillVariableWidthCapsule(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number
): void {
  const rad0 = Math.max(0.25, r0);
  const rad1 = Math.max(0.25, r1);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.hypot(dx, dy);

  // If one circle fully contains the other, just draw the larger circle
  if (d <= Math.abs(rad1 - rad0) + 0.02) {
    const cx = rad1 >= rad0 ? x1 : x0;
    const cy = rad1 >= rad0 ? y1 : y0;
    const cr = Math.max(rad0, rad1);
    ctx.beginPath();
    ctx.arc(cx, cy, cr, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Exact external tangent angle between two circles of radii rad0 and rad1
  const baseAngle = Math.atan2(dy, dx);
  const sinAlpha = clamp((rad0 - rad1) / d, -0.999, 0.999);
  const offset = Math.acos(sinAlpha);

  const a1 = baseAngle + offset;
  const a2 = baseAngle - offset;

  const p0x = x0 + Math.cos(a1) * rad0;
  const p0y = y0 + Math.sin(a1) * rad0;
  const p1x = x1 + Math.cos(a1) * rad1;
  const p1y = y1 + Math.sin(a1) * rad1;
  const p2x = x1 + Math.cos(a2) * rad1;
  const p2y = y1 + Math.sin(a2) * rad1;
  const p3x = x0 + Math.cos(a2) * rad0;
  const p3y = y0 + Math.sin(a2) * rad0;

  ctx.beginPath();
  ctx.moveTo(p0x, p0y);
  ctx.lineTo(p1x, p1y);
  ctx.arc(x1, y1, rad1, a1, a2, true);
  ctx.lineTo(p3x, p3y);
  ctx.arc(x0, y0, rad0, a2, a1, true);
  ctx.closePath();
  ctx.fill();
}
