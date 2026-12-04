/**
 * Smooth Airbrush Tip Renderer & Premultiplied-Alpha Gaussian Blur Processor
 *
 * Provides:
 * 1) C2-continuous Mach-band-free radial hardness falloff (0% ultra-soft .. 100% crisp)
 * 2) Cached offscreen airbrush tip canvases (with optional fine rotated grain variants)
 * 3) Flow-compensated cumulative buildup alpha independent of size & spacing
 * 4) Browser-independent premultiplied-alpha separable 3-pass Gaussian blur for Blur Mode
 */

export interface AirbrushDabSample {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  variantIndex: number;
  rotationRad: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function hexToRgb(hex: string): {r: number; g: number; b: number} {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return {r: 17, g: 24, b: 39};
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

/**
 * C2-continuous radial falloff from 1 at center to 0 at normDist >= 1.
 * Zero derivative at both inner core edge and outer rim eliminates Mach banding.
 */
export function evaluateAirbrushFalloff(
  normDist: number,
  hardness: number
): number {
  if (normDist >= 1) return 0;
  if (normDist <= 0) return 1;

  const h = clamp(hardness, 0, 1);
  if (h >= 0.995) {
    // Crisp anti-aliased edge
    const edgeStart = 0.94;
    if (normDist <= edgeStart) return 1;
    const t = clamp((1 - normDist) / (1 - edgeStart), 0, 1);
    return t * t * (3 - 2 * t);
  }

  const inner = h * 0.92;
  if (normDist <= inner) return 1;

  const u = clamp((normDist - inner) / (1 - inner), 0, 1);
  // Gently shape soft brushes toward a natural Gaussian mist cone while keeping exact zero rim slope
  const shapedU = Math.pow(u, 0.72 + 0.28 * h);
  const t = 1 - shapedU;
  // Quintic smootherstep: C2 continuous at t=0 and t=1
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Computes flow-compensated per-dab alpha so a single stroke pass lays down a silky,
 * size-independent veil while repeated passes gradually build up to full saturation.
 */
export function computeAirbrushDabAlpha(
  opacity: number,
  opacityFactor: number,
  radius: number,
  stepDist: number,
  hardness: number
): number {
  const targetFlow = clamp(opacity * opacityFactor, 0.01, 1);
  const overlap = Math.max(1, (2 * radius) / Math.max(0.5, stepDist));
  const chordFactor = 0.46 + 0.46 * clamp(hardness, 0, 1);
  const effN = Math.max(1, overlap * chordFactor);

  // Classic airbrush buildup curve: gentle single-pass veil that smoothly compounds on overlap
  const passCoverage =
    targetFlow >= 0.99
      ? 0.94
      : clamp(Math.pow(targetFlow, 1.15) * 0.68, 0.015, 0.91);
  const rawAlpha = 1 - Math.pow(1 - passCoverage, 1 / effN);
  // Stay safely above 8-bit alpha quantization floor (1/255)
  return clamp(rawAlpha, 0.012, 1);
}

/**
 * Computes dense arc-length dab spacing for silky, bead-free airbrush paint strokes.
 */
export function computeAirbrushPaintStepDist(radius: number): number {
  return clamp(radius * 0.14, 0.9, 4.5);
}

/**
 * Computes balanced dab spacing for smooth, 60fps cross-tile Gaussian blur strokes.
 */
export function computeAirbrushBlurStepDist(radius: number): number {
  return clamp(radius * 0.26, 1.5, 8.5);
}

/**
 * Deterministic hash-based PRNG for reproducible fine mist grain across tip variants.
 */
function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIP_RESOLUTION = 128;
const GRAIN_VARIANT_COUNT = 6;
const MAX_TIP_CACHE_ENTRIES = 28;

interface CachedTipSet {
  canvases: HTMLCanvasElement[];
}

export class AirbrushRenderer {
  private tipCache = new Map<string, CachedTipSet>();

  public clearCache(): void {
    this.tipCache.clear();
  }

  private getOrBuildTipSet(
    color: string,
    hardness: number,
    grain: number
  ): CachedTipSet {
    const hQ = Math.round(clamp(hardness, 0, 1) * 100);
    const gQ = Math.round(clamp(grain, 0, 1) * 50);
    const key = `${color.toLowerCase()}|${hQ}|${gQ}`;

    const cached = this.tipCache.get(key);
    if (cached) {
      // LRU touch
      this.tipCache.delete(key);
      this.tipCache.set(key, cached);
      return cached;
    }

    const rgb = hexToRgb(color);
    const hVal = hQ / 100;
    const gVal = gQ / 50;
    const variantCount = gQ === 0 ? 1 : GRAIN_VARIANT_COUNT;
    const canvases: HTMLCanvasElement[] = [];

    const size = TIP_RESOLUTION;
    const half = size * 0.5;
    const invRadius = 1 / (half - 1);

    for (let v = 0; v < variantCount; v++) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        canvases.push(canvas);
        continue;
      }

      const img = ctx.createImageData(size, size);
      const data = img.data;
      const rng = gQ > 0 ? mulberry32(0x9e3779b9 ^ (v * 2654435761) ^ (hQ * 97)) : null;

      for (let py = 0; py < size; py++) {
        const dy = (py + 0.5 - half) * invRadius;
        const dy2 = dy * dy;
        const rowOffset = py * size * 4;
        for (let px = 0; px < size; px++) {
          const dx = (px + 0.5 - half) * invRadius;
          const dist2 = dx * dx + dy2;
          if (dist2 >= 1) continue;

          const normDist = Math.sqrt(dist2);
          let alpha = evaluateAirbrushFalloff(normDist, hVal);
          if (alpha <= 0.0005) continue;

          if (rng && gVal > 0) {
            // Fine organic airbrush atomization: preserve smoothness at low grain,
            // introduce crisp micro-stipple speckling as grain approaches 100%
            const n = rng();
            const threshold = gVal * (0.35 + normDist * 0.42);
            let grainMask: number;
            if (n < threshold) {
              grainMask = 0;
            } else {
              // Slight contrast lift on surviving micro-droplets keeps perceived density stable
              const remapped = (n - threshold) / Math.max(0.05, 1 - threshold);
              grainMask = 0.45 + 0.55 * Math.pow(remapped, 0.7);
            }
            alpha = alpha * (1 - gVal + gVal * grainMask * 1.28);
            alpha = clamp(alpha, 0, 1);
          }

          const outA = Math.round(alpha * 255);
          if (outA <= 0) continue;

          const i = rowOffset + px * 4;
          data[i] = rgb.r;
          data[i + 1] = rgb.g;
          data[i + 2] = rgb.b;
          data[i + 3] = outA;
        }
      }

      ctx.putImageData(img, 0, 0);
      canvases.push(canvas);
    }

    const entry: CachedTipSet = {canvases};
    this.tipCache.set(key, entry);
    if (this.tipCache.size > MAX_TIP_CACHE_ENTRIES) {
      const oldestKey = this.tipCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.tipCache.delete(oldestKey);
      }
    }
    return entry;
  }

  public renderDabBatch(
    ctx: CanvasRenderingContext2D,
    color: string,
    hardness: number,
    grain: number,
    dabs: readonly AirbrushDabSample[]
  ): void {
    if (dabs.length === 0) return;
    const tipSet = this.getOrBuildTipSet(color, hardness, grain);
    const hasGrain = tipSet.canvases.length > 1;
    const prevSmooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;

    for (let i = 0; i < dabs.length; i++) {
      const d = dabs[i];
      if (d.radius <= 0.1 || d.alpha <= 0.001) continue;
      const tip =
        tipSet.canvases[
          hasGrain ? Math.abs(d.variantIndex) % tipSet.canvases.length : 0
        ];
      const dia = d.radius * 2;
      ctx.globalAlpha = clamp(d.alpha, 0.005, 1);

      if (hasGrain) {
        ctx.save();
        ctx.translate(d.x, d.y);
        ctx.rotate(d.rotationRad);
        ctx.drawImage(tip, -d.radius, -d.radius, dia, dia);
        ctx.restore();
      } else {
        ctx.drawImage(tip, d.x - d.radius, d.y - d.radius, dia, dia);
      }
    }

    ctx.imageSmoothingEnabled = prevSmooth;
  }
}

// Reusable scratch buffers for zero-GC 60fps premultiplied Gaussian blur
let blurScratchCapacity = 0;
let bufPrA = new Float32Array(0);
let bufPgA = new Float32Array(0);
let bufPbA = new Float32Array(0);
let bufPaA = new Float32Array(0);
let bufPrB = new Float32Array(0);
let bufPgB = new Float32Array(0);
let bufPbB = new Float32Array(0);
let bufPaB = new Float32Array(0);

function ensureBlurScratch(pixelCount: number): void {
  if (pixelCount <= blurScratchCapacity) return;
  const nextCap = Math.max(pixelCount, 16384);
  bufPrA = new Float32Array(nextCap);
  bufPgA = new Float32Array(nextCap);
  bufPbA = new Float32Array(nextCap);
  bufPaA = new Float32Array(nextCap);
  bufPrB = new Float32Array(nextCap);
  bufPgB = new Float32Array(nextCap);
  bufPbB = new Float32Array(nextCap);
  bufPaB = new Float32Array(nextCap);
  blurScratchCapacity = nextCap;
}

function boxBlurHorizontal(
  srcR: Float32Array,
  srcG: Float32Array,
  srcB: Float32Array,
  srcA: Float32Array,
  dstR: Float32Array,
  dstG: Float32Array,
  dstB: Float32Array,
  dstA: Float32Array,
  w: number,
  h: number,
  k: number
): void {
  const invSpan = 1 / (k * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sumR = srcR[row] * (k + 1);
    let sumG = srcG[row] * (k + 1);
    let sumB = srcB[row] * (k + 1);
    let sumA = srcA[row] * (k + 1);

    for (let i = 1; i <= k; i++) {
      const idx = row + (i < w ? i : w - 1);
      sumR += srcR[idx];
      sumG += srcG[idx];
      sumB += srcB[idx];
      sumA += srcA[idx];
    }

    for (let x = 0; x < w; x++) {
      const outIdx = row + x;
      dstR[outIdx] = sumR * invSpan;
      dstG[outIdx] = sumG * invSpan;
      dstB[outIdx] = sumB * invSpan;
      dstA[outIdx] = sumA * invSpan;

      const addX = x + k + 1;
      const subX = x - k;
      const addIdx = row + (addX < w ? addX : w - 1);
      const subIdx = row + (subX > 0 ? subX : 0);

      sumR += srcR[addIdx] - srcR[subIdx];
      sumG += srcG[addIdx] - srcG[subIdx];
      sumB += srcB[addIdx] - srcB[subIdx];
      sumA += srcA[addIdx] - srcA[subIdx];
    }
  }
}

function boxBlurVertical(
  srcR: Float32Array,
  srcG: Float32Array,
  srcB: Float32Array,
  srcA: Float32Array,
  dstR: Float32Array,
  dstG: Float32Array,
  dstB: Float32Array,
  dstA: Float32Array,
  w: number,
  h: number,
  k: number
): void {
  const invSpan = 1 / (k * 2 + 1);
  const lastRow = (h - 1) * w;

  for (let x = 0; x < w; x++) {
    let sumR = srcR[x] * (k + 1);
    let sumG = srcG[x] * (k + 1);
    let sumB = srcB[x] * (k + 1);
    let sumA = srcA[x] * (k + 1);

    for (let i = 1; i <= k; i++) {
      const idx = (i < h ? i * w : lastRow) + x;
      sumR += srcR[idx];
      sumG += srcG[idx];
      sumB += srcB[idx];
      sumA += srcA[idx];
    }

    for (let y = 0; y < h; y++) {
      const outIdx = y * w + x;
      dstR[outIdx] = sumR * invSpan;
      dstG[outIdx] = sumG * invSpan;
      dstB[outIdx] = sumB * invSpan;
      dstA[outIdx] = sumA * invSpan;

      const addY = y + k + 1;
      const subY = y - k;
      const addIdx = (addY < h ? addY * w : lastRow) + x;
      const subIdx = (subY > 0 ? subY * w : 0) + x;

      sumR += srcR[addIdx] - srcR[subIdx];
      sumG += srcG[addIdx] - srcG[subIdx];
      sumB += srcB[addIdx] - srcB[subIdx];
      sumA += srcA[addIdx] - srcA[subIdx];
    }
  }
}

/**
 * Applies a browser-independent premultiplied-alpha 3-pass separable Gaussian blur
 * in-place on `data` inside the circular airbrush footprint, smoothly blended with
 * the exact radial hardness falloff mask.
 *
 * Returns `false` if the patch is completely transparent (no-op optimization).
 */
export function applyPremultipliedGaussianBlurPatch(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  centerX: number,
  centerY: number,
  radius: number,
  hardness: number,
  kernelRadius: number,
  blendAmount: number
): boolean {
  const pixelCount = w * h;
  if (pixelCount <= 0 || radius <= 0.25 || blendAmount <= 0.001) return false;

  // Quick scan to skip empty canvas patches cleanly
  let hasAlpha = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) {
      hasAlpha = true;
      break;
    }
  }
  if (!hasAlpha) return false;

  ensureBlurScratch(pixelCount);

  // 1) Convert RGBA to premultiplied alpha space so transparent pixels never bleed black halos
  for (let p = 0; p < pixelCount; p++) {
    const i = p * 4;
    const a = data[i + 3];
    if (a === 0) {
      bufPrA[p] = 0;
      bufPgA[p] = 0;
      bufPbA[p] = 0;
      bufPaA[p] = 0;
    } else {
      const a01 = a * (1 / 255);
      bufPrA[p] = data[i] * a01;
      bufPgA[p] = data[i + 1] * a01;
      bufPbA[p] = data[i + 2] * a01;
      bufPaA[p] = a;
    }
  }

  // 2) 3-pass separable box blur approximates true Gaussian blur to <1% error in O(w*h)
  const k = Math.max(1, Math.min(18, Math.round(kernelRadius)));
  for (let pass = 0; pass < 3; pass++) {
    boxBlurHorizontal(
      bufPrA,
      bufPgA,
      bufPbA,
      bufPaA,
      bufPrB,
      bufPgB,
      bufPbB,
      bufPaB,
      w,
      h,
      k
    );
    boxBlurVertical(
      bufPrB,
      bufPgB,
      bufPbB,
      bufPaB,
      bufPrA,
      bufPgA,
      bufPbA,
      bufPaA,
      w,
      h,
      k
    );
  }

  // 3) Premultiplied linear interpolation between original & blurred pixel via radial hardness mask
  const invR = 1 / radius;
  const r2 = radius * radius;
  const effBlend = clamp(blendAmount, 0.01, 0.96);

  for (let py = 0; py < h; py++) {
    const dy = py + 0.5 - centerY;
    const dy2 = dy * dy;
    if (dy2 >= r2) continue;
    const rowP = py * w;

    for (let px = 0; px < w; px++) {
      const dx = px + 0.5 - centerX;
      const dist2 = dx * dx + dy2;
      if (dist2 >= r2) continue;

      const normDist = Math.sqrt(dist2) * invR;
      const falloff = evaluateAirbrushFalloff(normDist, hardness);
      const wMask = falloff * effBlend;
      if (wMask <= 0.0008) continue;

      const p = rowP + px;
      const i = p * 4;
      const origA = data[i + 3];
      const origA01 = origA * (1 / 255);
      const keep = 1 - wMask;

      const outPa = origA * keep + bufPaA[p] * wMask;
      if (outPa < 0.5) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
        continue;
      }

      const outPr = data[i] * origA01 * keep + bufPrA[p] * wMask;
      const outPg = data[i + 1] * origA01 * keep + bufPgA[p] * wMask;
      const outPb = data[i + 2] * origA01 * keep + bufPbA[p] * wMask;
      const invOutA = 255 / outPa;

      data[i] = Math.round(clamp(outPr * invOutA, 0, 255));
      data[i + 1] = Math.round(clamp(outPg * invOutA, 0, 255));
      data[i + 2] = Math.round(clamp(outPb * invOutA, 0, 255));
      data[i + 3] = Math.round(clamp(outPa, 0, 255));
    }
  }

  return true;
}
