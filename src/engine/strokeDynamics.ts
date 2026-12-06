import {Point2D, clamp} from './cameraMath';
import {
  GlobalPressureSettings,
  MAX_PRESSURE_CURVE_POINTS,
  MIN_PRESSURE_CURVE_POINTS,
  MIN_PRESSURE_POINT_GAP,
  PressureCurvePoint,
  PressureCurvePreset,
  StrokeResponsePriority,
} from '../types/board';

export const PRESSURE_CURVE_PRESETS: Record<
  Exclude<PressureCurvePreset, 'custom'>,
  {
    label: string;
    desc: string;
    points: readonly PressureCurvePoint[];
    cp1: PressureCurvePoint;
    cp2: PressureCurvePoint;
  }
> = {
  soft: {
    label: '柔らかめ',
    desc: '軽い筆圧でも太く・濃く出やすい',
    points: [
      {x: 0, y: 0},
      {x: 0.3, y: 0.56},
      {x: 0.68, y: 0.88},
      {x: 1, y: 1},
    ],
    cp1: {x: 0.16, y: 0.52},
    cp2: {x: 0.56, y: 0.94},
  },
  standard: {
    label: '標準',
    desc: '入力筆圧に素直に反応（リニア）',
    points: [
      {x: 0, y: 0},
      {x: 1, y: 1},
    ],
    cp1: {x: 0.33, y: 0.33},
    cp2: {x: 0.67, y: 0.67},
  },
  firm: {
    label: '硬め',
    desc: '細線を保ちやすく強弱を付けやすい',
    points: [
      {x: 0, y: 0},
      {x: 0.32, y: 0.12},
      {x: 0.7, y: 0.44},
      {x: 1, y: 1},
    ],
    cp1: {x: 0.44, y: 0.08},
    cp2: {x: 0.84, y: 0.48},
  },
  's-curve': {
    label: 'S字',
    desc: '繊細な入り抜きと力強いメリハリを両立',
    points: [
      {x: 0, y: 0},
      {x: 0.28, y: 0.1},
      {x: 0.72, y: 0.9},
      {x: 1, y: 1},
    ],
    cp1: {x: 0.48, y: 0.06},
    cp2: {x: 0.52, y: 0.94},
  },
};

export function clonePressurePoints(
  points: readonly PressureCurvePoint[]
): PressureCurvePoint[] {
  return points.map((pt) => ({x: pt.x, y: pt.y}));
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

/**
 * Sanitizes a list of pressure spline points into 2..8 strictly x-ordered points
 * in [0, 1] x [0, 1] while keeping endpoints freely adjustable in both x and y.
 */
export function sanitizePressureCurvePoints(
  rawPoints: readonly Partial<PressureCurvePoint>[] | undefined,
  fallback: readonly PressureCurvePoint[] = PRESSURE_CURVE_PRESETS.standard
    .points
): PressureCurvePoint[] {
  if (!Array.isArray(rawPoints) || rawPoints.length < MIN_PRESSURE_CURVE_POINTS) {
    return clonePressurePoints(fallback);
  }

  const parsed: PressureCurvePoint[] = [];
  for (const pt of rawPoints) {
    if (
      pt &&
      typeof pt.x === 'number' &&
      Number.isFinite(pt.x) &&
      typeof pt.y === 'number' &&
      Number.isFinite(pt.y)
    ) {
      parsed.push({
        x: Number(clamp(pt.x, 0, 1).toFixed(3)),
        y: Number(clamp(pt.y, 0, 1).toFixed(3)),
      });
    }
    if (parsed.length >= MAX_PRESSURE_CURVE_POINTS) break;
  }

  if (parsed.length < MIN_PRESSURE_CURVE_POINTS) {
    return clonePressurePoints(fallback);
  }

  parsed.sort((a, b) => a.x - b.x);

  // Enforce strictly increasing x with minimum spacing so segments never collapse
  const gap = MIN_PRESSURE_POINT_GAP;
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i].x < parsed[i - 1].x + gap) {
      parsed[i].x = Number(Math.min(1, parsed[i - 1].x + gap).toFixed(3));
    }
  }
  for (let i = parsed.length - 2; i >= 0; i--) {
    if (parsed[i].x > parsed[i + 1].x - gap) {
      parsed[i].x = Number(Math.max(0, parsed[i + 1].x - gap).toFixed(3));
    }
  }

  return parsed;
}

/**
 * Computes Fritsch-Carlson monotone cubic Hermite tangents (PCHIP).
 * Guarantees C1 smoothness and zero overshoot across all 2..8 control points.
 */
function computePchipTangents(points: readonly PressureCurvePoint[]): number[] {
  const n = points.length;
  if (n < 2) return [0];
  if (n === 2) {
    const dx = Math.max(1e-5, points[1].x - points[0].x);
    const slope = (points[1].y - points[0].y) / dx;
    return [slope, slope];
  }

  const h = new Array<number>(n - 1);
  const d = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-5, points[i + 1].x - points[i].x);
    d[i] = (points[i + 1].y - points[i].y) / h[i];
  }

  const m = new Array<number>(n).fill(0);

  // Interior tangents via weighted harmonic mean (zero at local extrema / flats)
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] === 0 || d[i] === 0 || d[i - 1] * d[i] < 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }

  // One-sided 3-point endpoint slopes clamped for strict monotonicity
  let m0 = ((2 * h[0] + h[1]) * d[0] - h[0] * d[1]) / (h[0] + h[1]);
  if (m0 * d[0] <= 0) {
    m0 = 0;
  } else if (d[0] * d[1] <= 0 && Math.abs(m0) > 3 * Math.abs(d[0])) {
    m0 = 3 * d[0];
  }
  m[0] = m0;

  const last = n - 1;
  let mn =
    ((2 * h[last - 1] + h[last - 2]) * d[last - 1] -
      h[last - 1] * d[last - 2]) /
    (h[last - 1] + h[last - 2]);
  if (mn * d[last - 1] <= 0) {
    mn = 0;
  } else if (
    d[last - 1] * d[last - 2] <= 0 &&
    Math.abs(mn) > 3 * Math.abs(d[last - 1])
  ) {
    mn = 3 * d[last - 1];
  }
  m[last] = mn;

  // Fritsch-Carlson overshoot guard
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-7) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i] / d[i];
      const beta = m[i + 1] / d[i];
      const sq = alpha * alpha + beta * beta;
      if (sq > 9) {
        const tau = 3 / Math.sqrt(sq);
        m[i] = tau * alpha * d[i];
        m[i + 1] = tau * beta * d[i];
      }
    }
  }

  return m;
}

/**
 * Evaluates a multi-point monotone cubic spline (PCHIP) over [0, 1].
 * Inputs below the first point's x return the start y (threshold/deadzone plateau),
 * and inputs above the last point's x return the end y (max saturation plateau).
 */
export function evaluatePressureSpline(
  inputPressure: number,
  points: readonly PressureCurvePoint[]
): number {
  const x = clamp(inputPressure, 0, 1);
  const n = points.length;
  if (n === 0) return x;
  if (n === 1) return clamp(points[0].y, 0, 1);
  if (x <= points[0].x) return clamp(points[0].y, 0, 1);
  if (x >= points[n - 1].x) return clamp(points[n - 1].y, 0, 1);

  const tangents = computePchipTangents(points);

  let seg = 0;
  for (let i = 0; i < n - 1; i++) {
    if (x >= points[i].x && x <= points[i + 1].x) {
      seg = i;
      break;
    }
  }

  const p0 = points[seg];
  const p1 = points[seg + 1];
  const h = Math.max(1e-5, p1.x - p0.x);
  const t = clamp((x - p0.x) / h, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const y =
    h00 * p0.y +
    h10 * h * tangents[seg] +
    h01 * p1.y +
    h11 * h * tangents[seg + 1];
  return clamp(y, 0, 1);
}

/**
 * Evaluates pressure output from GlobalPressureSettings (multi-point spline primary,
 * legacy Bezier fallback).
 */
export function evaluatePressureFromSettings(
  inputPressure: number,
  settings: GlobalPressureSettings
): number {
  if (settings.points && settings.points.length >= MIN_PRESSURE_CURVE_POINTS) {
    return evaluatePressureSpline(inputPressure, settings.points);
  }
  return evaluatePressureCurve(inputPressure, settings.cp1, settings.cp2);
}

export function deriveLegacyBeziersFromPoints(
  points: readonly PressureCurvePoint[]
): {cp1: PressureCurvePoint; cp2: PressureCurvePoint} {
  return {
    cp1: {
      x: 0.33,
      y: Number(evaluatePressureSpline(0.33, points).toFixed(3)),
    },
    cp2: {
      x: 0.67,
      y: Number(evaluatePressureSpline(0.67, points).toFixed(3)),
    },
  };
}

/**
 * Generates an accurate SVG path string for a multi-point pressure curve,
 * including flat endpoint threshold/saturation plateaus across x in [0, 1].
 */
export function buildPressureCurveSvgPath(
  points: readonly PressureCurvePoint[],
  mapToSvg: (x: number, y: number) => {sx: number; sy: number},
  samples = 72
): string {
  const safePts =
    points.length >= MIN_PRESSURE_CURVE_POINTS
      ? points
      : PRESSURE_CURVE_PRESETS.standard.points;

  const xs = new Set<number>([0, 1]);
  for (const pt of safePts) {
    xs.add(clamp(pt.x, 0, 1));
  }
  for (let i = 1; i < samples; i++) {
    xs.add(i / samples);
  }
  const sortedX = Array.from(xs).sort((a, b) => a - b);

  let d = '';
  for (let i = 0; i < sortedX.length; i++) {
    const x = sortedX[i];
    const y = evaluatePressureSpline(x, safePts);
    const {sx, sy} = mapToSvg(x, y);
    d += `${i === 0 ? 'M' : ' L'} ${sx.toFixed(1)} ${sy.toFixed(1)}`;
  }
  return d;
}

/**
 * Generates an SVG path string covering only a sub-interval [startX, endX]
 * for highlighting the active influence span of a selected or dragged point.
 */
export function buildPressureSegmentSvgPath(
  points: readonly PressureCurvePoint[],
  startX: number,
  endX: number,
  mapToSvg: (x: number, y: number) => {sx: number; sy: number},
  samples = 36
): string {
  const safePts =
    points.length >= MIN_PRESSURE_CURVE_POINTS
      ? points
      : PRESSURE_CURVE_PRESETS.standard.points;
  const lo = clamp(Math.min(startX, endX), 0, 1);
  const hi = clamp(Math.max(startX, endX), 0, 1);
  if (hi - lo < 1e-4) return '';

  const xs = new Set<number>([lo, hi]);
  for (const pt of safePts) {
    if (pt.x > lo && pt.x < hi) xs.add(pt.x);
  }
  for (let i = 1; i < samples; i++) {
    xs.add(lo + ((hi - lo) * i) / samples);
  }
  const sortedX = Array.from(xs).sort((a, b) => a - b);

  let d = '';
  for (let i = 0; i < sortedX.length; i++) {
    const x = sortedX[i];
    const y = evaluatePressureSpline(x, safePts);
    const {sx, sy} = mapToSvg(x, y);
    d += `${i === 0 ? 'M' : ' L'} ${sx.toFixed(1)} ${sy.toFixed(1)}`;
  }
  return d;
}

export function createDefaultGlobalPressureSettings(): GlobalPressureSettings {
  return {
    preset: 'standard',
    points: clonePressurePoints(PRESSURE_CURVE_PRESETS.standard.points),
    cp1: {...PRESSURE_CURVE_PRESETS.standard.cp1},
    cp2: {...PRESSURE_CURVE_PRESETS.standard.cp2},
    lowLatencyPreview: true,
    responsePriority: 'low-latency',
    desynchronizedCanvas: false,
    desynchronizedCanvasOptIn: false,
  };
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
  // Keep x ordered so legacy cubic curve remains single-valued over [0, 1]
  const orderedCp1 = cp1.x <= cp2.x ? cp1 : {x: cp2.x, y: cp1.y};
  const orderedCp2 = cp1.x <= cp2.x ? cp2 : {x: cp1.x, y: cp2.y};

  let points: PressureCurvePoint[];
  if (Array.isArray(raw.points) && raw.points.length >= MIN_PRESSURE_CURVE_POINTS) {
    points = sanitizePressureCurvePoints(raw.points, def.points);
  } else if (preset !== 'custom') {
    points = clonePressurePoints(PRESSURE_CURVE_PRESETS[preset].points);
  } else {
    // Seamlessly convert legacy 2-point cubic Bezier custom curve into 4-point spline
    points = sanitizePressureCurvePoints([
      {x: 0, y: 0},
      {x: 0.33, y: evaluatePressureCurve(0.33, orderedCp1, orderedCp2)},
      {x: 0.67, y: evaluatePressureCurve(0.67, orderedCp1, orderedCp2)},
      {x: 1, y: 1},
    ]);
  }

  const syncedLegacy = deriveLegacyBeziersFromPoints(points);
  const responsePriority: StrokeResponsePriority =
    raw.responsePriority === 'low-latency' ||
    raw.responsePriority === 'balanced'
      ? raw.responsePriority
      : def.responsePriority;
  const optedInDesync =
    raw.desynchronizedCanvasOptIn === true && raw.desynchronizedCanvas === true;
  return {
    preset,
    points,
    cp1: raw.points ? syncedLegacy.cp1 : orderedCp1,
    cp2: raw.points ? syncedLegacy.cp2 : orderedCp2,
    lowLatencyPreview:
      typeof raw.lowLatencyPreview === 'boolean'
        ? raw.lowLatencyPreview
        : def.lowLatencyPreview,
    responsePriority,
    desynchronizedCanvas: optedInDesync,
    desynchronizedCanvasOptIn: optedInDesync,
  };
}

/**
 * Evaluates a legacy 1D cubic Bezier curve from (0,0) -> cp1 -> cp2 -> (1,1)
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
 * Frame-rate-independent exponential smoothing factor for pressure & tilt
 * across 60Hz, 120Hz, 200Hz, and 300Hz digitizers.
 */
export function expSmoothingAlpha(dtSec: number, tauSec: number): number {
  const safeDt = clamp(dtSec, 0.00025, 0.1);
  const safeTau = Math.max(0.001, tauSec);
  return 1 - Math.exp(-safeDt / safeTau);
}

export interface StylusTiltInput {
  /** Normalized tilt shading intensity: 0 (upright <= 22°) .. 1 (flat >= 72°) */
  tiltAmount: number;
  /** Raw lean angle from vertical in degrees (0 = upright, 90 = flat) */
  tiltDeg: number;
  /** World-space azimuth angle in radians pointing along the tilted barrel */
  azimuthRad: number;
  /** True when the pointer actually supplied tilt coordinates */
  hasTilt: boolean;
}

export const ZERO_STYLUS_TILT: StylusTiltInput = {
  tiltAmount: 0,
  tiltDeg: 0,
  azimuthRad: 0,
  hasTilt: false,
};

/**
 * Extracts normalized stylus tilt magnitude and world-space azimuth from a PointerEvent.
 * Supports both Pointer Events Level 3 (altitudeAngle / azimuthAngle) and Level 2 (tiltX / tiltY).
 * Applies an ergonomic 22° deadzone so normal upright writing stays crisp, while laying the nib
 * down smoothly transitions into wide side-shading.
 */
export function extractStylusTilt(
  ev: {
    pointerType?: string;
    tiltX?: number;
    tiltY?: number;
    altitudeAngle?: number;
    azimuthAngle?: number;
  },
  canvasRotationRad = 0
): StylusTiltInput {
  if (ev.pointerType !== 'pen') {
    return ZERO_STYLUS_TILT;
  }

  let tiltAngleRad = 0;
  let screenAzimuth = 0;
  let hasTilt = false;

  const alt = ev.altitudeAngle;
  const az = ev.azimuthAngle;
  if (
    typeof alt === 'number' &&
    Number.isFinite(alt) &&
    typeof az === 'number' &&
    Number.isFinite(az) &&
    alt < Math.PI * 0.5 - 0.015
  ) {
    tiltAngleRad = clamp(Math.PI * 0.5 - alt, 0, Math.PI * 0.5);
    screenAzimuth = az;
    hasTilt = true;
  } else {
    const tx = typeof ev.tiltX === 'number' && Number.isFinite(ev.tiltX) ? ev.tiltX : 0;
    const ty = typeof ev.tiltY === 'number' && Number.isFinite(ev.tiltY) ? ev.tiltY : 0;
    if (Math.abs(tx) > 0.5 || Math.abs(ty) > 0.5) {
      const rx = clamp(tx, -89, 89) * (Math.PI / 180);
      const ry = clamp(ty, -89, 89) * (Math.PI / 180);
      const tanX = Math.tan(rx);
      const tanY = Math.tan(ry);
      tiltAngleRad = Math.atan(Math.hypot(tanX, tanY));
      screenAzimuth = Math.atan2(tanY, tanX);
      hasTilt = true;
    }
  }

  if (!hasTilt) {
    return ZERO_STYLUS_TILT;
  }

  const tiltDeg = clamp((tiltAngleRad * 180) / Math.PI, 0, 90);
  // Ergonomic deadzone: 0..22° stays crisp tip, 22..72° smoothly opens into wide side shading
  const deadzoneDeg = 22;
  const fullTiltDeg = 72;
  const rawNorm = clamp((tiltDeg - deadzoneDeg) / (fullTiltDeg - deadzoneDeg), 0, 1);
  const tiltAmount = rawNorm * rawNorm * (3 - 2 * rawNorm);

  return {
    tiltAmount,
    tiltDeg,
    azimuthRad: screenAzimuth - canvasRotationRad,
    hasTilt: true,
  };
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
    const minO = clamp(pressureMinOpacity, 0.02, 1);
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
    opacityFactor: clamp(opacityFactor, 0.02, 1),
  };
}

/**
 * Velocity-Adaptive One-Euro Filter for 2D pointer stabilization.
 * - Uses true monotonic event timestamps (`ev.timeStamp`) down to sub-millisecond intervals
 *   so 200Hz–300Hz liquid pen displays never suffer velocity spikes on coalesced bursts.
 * - Supports 'low-latency' priority (snappy nib tracking) and 'balanced' priority.
 */
export class OneEuroPointFilter {
  private prevFiltered: Point2D;
  private prevRaw: Point2D;
  private prevVelX = 0;
  private prevVelY = 0;
  private prevTimeMs: number;
  private readonly smoothingNorm: number; // 0..1
  private readonly responsePriority: StrokeResponsePriority;

  constructor(
    initial: Point2D,
    timestampMs: number,
    smoothingPercent: number,
    responsePriority: StrokeResponsePriority = 'low-latency'
  ) {
    this.prevFiltered = {...initial};
    this.prevRaw = {...initial};
    this.prevTimeMs = timestampMs;
    this.smoothingNorm = clamp(smoothingPercent / 100, 0, 1);
    this.responsePriority = responsePriority;
  }

  private alpha(cutoffHz: number, dtSec: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoffHz));
    return 1 / (1 + tau / Math.max(0.00025, dtSec));
  }

  public filter(
    raw: Point2D,
    timestampMs: number,
    zoom = 1
  ): {point: Point2D; speedScreenPxPerSec: number; dtSec: number} {
    const rawDeltaMs = timestampMs - this.prevTimeMs;
    const safeDeltaMs =
      rawDeltaMs > 0.25 ? Math.min(rawDeltaMs, 80) : 2.0;
    const dtSec = safeDeltaMs / 1000;
    this.prevTimeMs =
      timestampMs > this.prevTimeMs ? timestampMs : this.prevTimeMs + safeDeltaMs;

    const dxWorld = raw.x - this.prevRaw.x;
    const dyWorld = raw.y - this.prevRaw.y;
    this.prevRaw = {...raw};

    const safeZoom = Math.max(0.1, zoom);
    const velX = (dxWorld * safeZoom) / dtSec;
    const velY = (dyWorld * safeZoom) / dtSec;

    // Smooth derivative slightly to prevent speed spikes on quantized digitizer grids
    const dCutoff = this.responsePriority === 'low-latency' ? 18 : 14;
    const dAlpha = this.alpha(dCutoff, dtSec);
    this.prevVelX = this.prevVelX + (velX - this.prevVelX) * dAlpha;
    this.prevVelY = this.prevVelY + (velY - this.prevVelY) * dAlpha;
    const speedScreenPxPerSec = Math.hypot(this.prevVelX, this.prevVelY);

    if (this.smoothingNorm <= 0.005) {
      this.prevFiltered = {...raw};
      return {point: {...raw}, speedScreenPxPerSec, dtSec};
    }

    const s = this.smoothingNorm;
    let minCutoff: number;
    let beta: number;
    if (this.responsePriority === 'low-latency') {
      // Pen-display optimized: damps slow jitter while snapping immediately on fast movement
      minCutoff = 21 * Math.pow(0.11, s); // ~21Hz at 0% -> ~2.3Hz at 100%
      beta = 0.034 * (1 - 0.42 * s);
    } else {
      minCutoff = 16 * Math.pow(0.085, s); // ~16Hz at 0% -> ~1.36Hz at 100%
      beta = 0.018 * (1 - 0.55 * s);
    }
    const cutoff = minCutoff + beta * speedScreenPxPerSec;

    const a = this.alpha(cutoff, dtSec);
    const fx = this.prevFiltered.x + (raw.x - this.prevFiltered.x) * a;
    const fy = this.prevFiltered.y + (raw.y - this.prevFiltered.y) * a;
    this.prevFiltered = {x: fx, y: fy};

    return {point: {x: fx, y: fy}, speedScreenPxPerSec, dtSec};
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
