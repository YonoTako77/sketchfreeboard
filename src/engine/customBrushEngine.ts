import {
  CustomBrushRecord,
  CustomBrushRuntimeAssets,
  CustomBrushStampSettings,
  MAX_BRUSH_TIP_DIM,
  usesCustomStampEngine,
} from '../types/customBrush';
import {clamp, degToRad, hexToRgb} from './cameraMath';
import {
  PencilGraphiteRenderer,
  computePencilDabSample,
} from './pencilEngine';
import {
  AirbrushDabSample,
  AirbrushRenderer,
  computeAirbrushDabAlpha,
} from './airbrushEngine';
import {computeStrokeDynamicsFactors} from './strokeDynamics';

export interface StampDabSample {
  x: number;
  y: number;
  radiusX: number;
  radiusY: number;
  angle: number;
  alpha: number;
  flipX: boolean;
  flipY: boolean;
  /** 0..1 effective pressure/bite for grain modulation */
  bite: number;
}

const DEFAULT_PAPER_SIZE = 128;

function generatePaperHeightmap(size = DEFAULT_PAPER_SIZE): Float32Array {
  const out = new Float32Array(size * size);
  const hashGrid = (gx: number, gy: number, period: number, seed: number) => {
    const x = ((gx % period) + period) % period;
    const y = ((gy % period) + period) % period;
    const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
    return s - Math.floor(s);
  };
  const samplePeriodic = (
    u: number,
    v: number,
    period: number,
    seed: number
  ) => {
    const fx = u * period;
    const fy = v * period;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);

    const n00 = hashGrid(x0, y0, period, seed);
    const n10 = hashGrid(x0 + 1, y0, period, seed);
    const n01 = hashGrid(x0, y0 + 1, period, seed);
    const n11 = hashGrid(x0 + 1, y0 + 1, period, seed);
    return (
      n00 +
      (n10 - n00) * sx +
      (n01 - n00 + (n00 - n10 - n01 + n11) * sx) * sy
    );
  };

  let minV = Infinity;
  let maxV = -Infinity;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const val =
        samplePeriodic(u, v, 8, 2.1) * 0.24 +
        samplePeriodic(u, v, 20, 6.3) * 0.36 +
        samplePeriodic(u, v, 44, 13.7) * 0.26 +
        hashGrid(x, y, size, 31.1) * 0.14;
      out[y * size + x] = val;
      if (val < minV) minV = val;
      if (val > maxV) maxV = val;
    }
  }
  const invSpan = 1 / Math.max(1e-4, maxV - minV);
  for (let i = 0; i < out.length; i++) {
    out[i] = clamp((out[i] - minV) * invSpan, 0, 1);
  }
  return out;
}

/**
 * Normalizes any uploaded image (PNG/WebP/JPEG/Canvas) into a clean white-RGB + alpha
 * mask canvas capped at MAX_BRUSH_TIP_DIM. Automatically detects whether the image uses
 * transparency, white-on-black (Procreate/ABR), or black-on-white (scanned ink) semantics.
 */
export function normalizeImageToBrushMaskCanvas(
  source: HTMLImageElement | HTMLCanvasElement | ImageBitmap,
  options: {
    maxDim?: number;
    invert?: boolean;
    forceOpaqueLuminance?: boolean;
  } = {}
): HTMLCanvasElement {
  const maxDim = options.maxDim ?? MAX_BRUSH_TIP_DIM;
  const srcW =
    source instanceof HTMLImageElement
      ? source.naturalWidth || source.width
      : source.width;
  const srcH =
    source instanceof HTMLImageElement
      ? source.naturalHeight || source.height
      : source.height;

  const scale = Math.min(1, maxDim / Math.max(1, srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', {willReadFrequently: true})!;
  ctx.drawImage(source, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const totalPixels = w * h;

  let transparentCount = 0;
  let visibleLumaSum = 0;
  let visibleCount = 0;

  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a < 245) transparentCount++;
    if (a > 24) {
      visibleLumaSum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      visibleCount++;
    }
  }

  const hasTransparency =
    !options.forceOpaqueLuminance && transparentCount > totalPixels * 0.02;

  // Detect corner background luminance for opaque images (white-on-black vs black-on-white)
  let cornerLuma = 255;
  if (!hasTransparency) {
    const sampleCoords = [
      [0, 0],
      [w - 1, 0],
      [0, h - 1],
      [w - 1, h - 1],
      [Math.floor(w * 0.5), 0],
      [0, Math.floor(h * 0.5)],
    ];
    let sum = 0;
    for (const [cx, cy] of sampleCoords) {
      const idx = (cy * w + cx) * 4;
      sum += d[idx] * 0.299 + d[idx + 1] * 0.587 + d[idx + 2] * 0.114;
    }
    cornerLuma = sum / sampleCoords.length;
  }

  const darkOnLight = !hasTransparency && cornerLuma >= 140;
  const avgVisibleLuma = visibleCount > 0 ? visibleLumaSum / visibleCount : 255;
  // If transparent image is mostly dark strokes (e.g. black ink on transparent PNG), pure alpha is mask.
  // If transparent image has luminance shading across semi-opaque regions, still preserve alpha directly.
  const usePureAlpha = hasTransparency && avgVisibleLuma >= 0;

  for (let i = 0; i < d.length; i += 4) {
    const luma = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    let maskAlpha: number;
    if (usePureAlpha) {
      maskAlpha = d[i + 3];
    } else if (darkOnLight) {
      maskAlpha = 255 - luma;
    } else {
      maskAlpha = luma;
    }
    if (options.invert) {
      maskAlpha = 255 - maskAlpha;
    }
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = Math.round(clamp(maskAlpha, 0, 255));
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Inverts the alpha channel of a white-RGB mask canvas in place on a fresh canvas.
 */
export function invertMaskCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = source.width;
  out.height = source.height;
  const ctx = out.getContext('2d', {willReadFrequently: true})!;
  ctx.drawImage(source, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = 255 - d[i + 3];
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/**
 * Creates a crisp preview thumbnail (dark ink on transparent/light) from a white-alpha mask canvas.
 */
export function renderTipMaskPreviewDataUrl(
  maskCanvas: HTMLCanvasElement,
  size = 64
): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const pad = 4;
  const avail = size - pad * 2;
  const scale = Math.min(avail / maskCanvas.width, avail / maskCanvas.height);
  const dw = maskCanvas.width * scale;
  const dh = maskCanvas.height * scale;
  ctx.drawImage(maskCanvas, (size - dw) * 0.5, (size - dh) * 0.5, dw, dh);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = '#18181B';
  ctx.fillRect(0, 0, size, size);
  return c.toDataURL('image/png');
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('PNG変換に失敗しました'));
      }
    }, 'image/png');
  });
}

export async function decodeBlobToCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return c;
    } catch {
      // fallback to HTMLImageElement
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      resolve(c);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('ブラシ画像のデコードに失敗しました'));
    };
    img.src = url;
  });
}

/**
 * Decodes and caches tip/grain HTMLCanvasElements for all saved custom brushes
 * so real-time stroke loops never await async image decoding.
 */
export class CustomBrushAssetCache {
  private entries = new Map<
    string,
    {
      tipBlob?: Blob;
      grainBlob?: Blob;
      assets: CustomBrushRuntimeAssets;
    }
  >();

  public getSync(brushId: string): CustomBrushRuntimeAssets {
    return (
      this.entries.get(brushId)?.assets ?? {
        tipCanvas: null,
        grainCanvas: null,
      }
    );
  }

  public setDirect(
    brushId: string,
    tipBlob: Blob | undefined,
    grainBlob: Blob | undefined,
    assets: CustomBrushRuntimeAssets
  ): void {
    this.entries.set(brushId, {tipBlob, grainBlob, assets});
  }

  public async ensureLoaded(
    brush: CustomBrushRecord
  ): Promise<CustomBrushRuntimeAssets> {
    const existing = this.entries.get(brush.id);
    if (
      existing &&
      existing.tipBlob === brush.tipBlob &&
      existing.grainBlob === brush.grainBlob
    ) {
      return existing.assets;
    }

    let tipCanvas =
      existing && existing.tipBlob === brush.tipBlob
        ? existing.assets.tipCanvas
        : null;
    let grainCanvas =
      existing && existing.grainBlob === brush.grainBlob
        ? existing.assets.grainCanvas
        : null;

    if (brush.tipBlob && existing?.tipBlob !== brush.tipBlob) {
      try {
        tipCanvas = await decodeBlobToCanvas(brush.tipBlob);
      } catch {
        tipCanvas = null;
      }
    } else if (!brush.tipBlob) {
      tipCanvas = null;
    }

    if (brush.grainBlob && existing?.grainBlob !== brush.grainBlob) {
      try {
        grainCanvas = await decodeBlobToCanvas(brush.grainBlob);
      } catch {
        grainCanvas = null;
      }
    } else if (!brush.grainBlob) {
      grainCanvas = null;
    }

    const assets: CustomBrushRuntimeAssets = {tipCanvas, grainCanvas};
    this.entries.set(brush.id, {
      tipBlob: brush.tipBlob,
      grainBlob: brush.grainBlob,
      assets,
    });
    return assets;
  }

  public delete(brushId: string): void {
    this.entries.delete(brushId);
  }

  public clear(): void {
    this.entries.clear();
  }
}

/**
 * Generates one or more stamp dabs for a single sampled point along a stroke,
 * applying spacing flow compensation, scatter, angle mode, jitter, and tilt.
 */
export function computeStampDabsForStep(params: {
  x: number;
  y: number;
  baseRadius: number;
  stepDist: number;
  curvedPressure: number;
  hasRealPressure: boolean;
  pressureEnabled: boolean;
  pressureOpacityEnabled: boolean;
  pressureMinOpacity: number;
  toolOpacity: number;
  taperFactor: number;
  taperEnabled: boolean;
  strokeAngle: number;
  tiltAmount: number;
  tiltAzimuth: number;
  stamp: CustomBrushStampSettings;
  rng?: () => number;
}): StampDabSample[] {
  const {
    x,
    y,
    baseRadius,
    stepDist,
    curvedPressure,
    hasRealPressure,
    pressureEnabled,
    pressureOpacityEnabled,
    pressureMinOpacity,
    toolOpacity,
    taperFactor,
    taperEnabled,
    strokeAngle,
    tiltAmount,
    tiltAzimuth,
    stamp,
    rng = Math.random,
  } = params;

  const usePressure = pressureEnabled && hasRealPressure;
  let targetPassAlpha = clamp(toolOpacity, 0.05, 1);
  if (usePressure && pressureOpacityEnabled) {
    const minOp = clamp(pressureMinOpacity, 0.02, 1);
    targetPassAlpha *= minOp + (1 - minOp) * clamp(curvedPressure, 0, 1);
  }
  if (taperEnabled && taperFactor < 0.999) {
    targetPassAlpha *= 0.28 + 0.72 * clamp(taperFactor, 0.08, 1);
  }
  targetPassAlpha = clamp(targetPassAlpha, 0.02, 0.99);

  // Flow compensation for dense stamp spacing so translucent brushes stay smooth
  const effectiveOverlap = clamp(
    (baseRadius * 1.55) / Math.max(0.4, stepDist),
    1.0,
    8.5
  );
  const count = clamp(Math.round(stamp.scatterCount), 1, 8);
  const effectiveCountFactor = stamp.scatter > 0.35 ? 1 : Math.sqrt(count);
  const baseDabAlpha =
    targetPassAlpha >= 0.97 && stamp.spacing <= 0.25 && stamp.hardness >= 0.85
      ? 0.98
      : clamp(
          1 -
            Math.pow(
              1 - targetPassAlpha,
              1 / (effectiveOverlap * effectiveCountFactor)
            ),
          0.02,
          0.98
        );

  const baseAngleRad = degToRad(stamp.baseAngleDeg);
  let anchorAngle = baseAngleRad;
  if (stamp.angleMode === 'follow') {
    anchorAngle = strokeAngle + baseAngleRad;
  } else if (stamp.angleMode === 'tilt') {
    anchorAngle =
      tiltAmount > 0.04 ? tiltAzimuth + baseAngleRad : strokeAngle + baseAngleRad;
  }

  const diameter = baseRadius * 2;
  const scatterRadius = stamp.scatter * diameter;
  const roundness = clamp(stamp.roundness, 0.1, 1);
  const bite = usePressure ? clamp(curvedPressure, 0.08, 1) : 0.72;

  const perpX = -Math.sin(strokeAngle);
  const perpY = Math.cos(strokeAngle);
  const fwdX = Math.cos(strokeAngle);
  const fwdY = Math.sin(strokeAngle);

  const out: StampDabSample[] = [];
  for (let c = 0; c < count; c++) {
    let dx = 0;
    let dy = 0;
    if (scatterRadius > 0.01) {
      const lateral = (rng() * 2 - 1) * scatterRadius;
      const along = (rng() * 2 - 1) * scatterRadius * 0.45;
      dx = perpX * lateral + fwdX * along;
      dy = perpY * lateral + fwdY * along;
    }

    const sizeMul =
      stamp.sizeJitter > 0.001
        ? clamp(1 - rng() * stamp.sizeJitter * 0.88, 0.12, 1)
        : 1;
    const opMul =
      stamp.opacityJitter > 0.001
        ? clamp(1 - rng() * stamp.opacityJitter * 0.9, 0.08, 1)
        : 1;
    const angleOffset =
      stamp.angleJitter > 0.001
        ? (rng() * 2 - 1) * Math.PI * stamp.angleJitter
        : 0;

    const rX = Math.max(0.45, baseRadius * sizeMul);
    const rY = Math.max(0.45, rX * roundness);

    out.push({
      x: x + dx,
      y: y + dy,
      radiusX: rX,
      radiusY: rY,
      angle: anchorAngle + angleOffset,
      alpha: clamp(baseDabAlpha * opMul, 0.018, 1),
      flipX: stamp.flipXRandom ? rng() < 0.5 : false,
      flipY: stamp.flipYRandom ? rng() < 0.5 : false,
      bite,
    });
  }

  return out;
}

/**
 * GPU-friendly Canvas 2D Custom Stamp Brush Renderer.
 * Supports procedural round tips (hardness 0..1), custom alpha-mask PNG tips
 * (from ABR / Procreate / image upload), world-locked or stamp-local paper/custom grain,
 * and both normal paint & custom-tip eraser compositing.
 */
export class CustomStampRenderer {
  private readonly paperHeightmap: Float32Array;
  private roundMaskCache = new Map<number, HTMLCanvasElement>();
  private tintedTipCache = new Map<string, HTMLCanvasElement>();
  private grainTileCache = new Map<string, HTMLCanvasElement>();
  private scratchCanvas: HTMLCanvasElement;
  private scratchCtx: CanvasRenderingContext2D;

  constructor() {
    this.paperHeightmap = generatePaperHeightmap(DEFAULT_PAPER_SIZE);
    this.scratchCanvas = document.createElement('canvas');
    this.scratchCanvas.width = 256;
    this.scratchCanvas.height = 256;
    this.scratchCtx = this.scratchCanvas.getContext('2d')!;
  }

  private getProceduralRoundMask(hardness: number): HTMLCanvasElement {
    const bucket = clamp(Math.round(hardness * 20), 0, 20);
    const cached = this.roundMaskCache.get(bucket);
    if (cached) return cached;

    const size = 96;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const h = bucket / 20;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const r = size * 0.48;

    if (h >= 0.98) {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const innerR = r * clamp(h * 0.92, 0, 0.92);
      const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, r);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(
        clamp(0.45 + h * 0.45, 0.45, 0.95),
        `rgba(255,255,255,${(0.42 + h * 0.45).toFixed(2)})`
      );
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    }

    this.roundMaskCache.set(bucket, c);
    return c;
  }

  private resolveRawMask(
    stamp: CustomBrushStampSettings,
    assets: CustomBrushRuntimeAssets
  ): {mask: HTMLCanvasElement; maskKey: string} {
    if (stamp.tipKind === 'image' && assets.tipCanvas) {
      return {
        mask: assets.tipCanvas,
        maskKey: `img:${assets.tipCanvas.width}x${assets.tipCanvas.height}`,
      };
    }
    const bucket = clamp(Math.round(stamp.hardness * 20), 0, 20);
    return {
      mask: this.getProceduralRoundMask(stamp.hardness),
      maskKey: `round:${bucket}`,
    };
  }

  private getTintedTip(
    brushId: string,
    mask: HTMLCanvasElement,
    maskKey: string,
    color: string,
    isEraser: boolean
  ): HTMLCanvasElement {
    const tintColor = isEraser ? '#000000' : color;
    const key = `${brushId}|${maskKey}|${tintColor}`;
    const cached = this.tintedTipCache.get(key);
    if (cached) return cached;

    const c = document.createElement('canvas');
    c.width = mask.width;
    c.height = mask.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = tintColor;
    ctx.fillRect(0, 0, c.width, c.height);

    if (this.tintedTipCache.size > 48) {
      const first = this.tintedTipCache.keys().next().value;
      if (first) this.tintedTipCache.delete(first);
    }
    this.tintedTipCache.set(key, c);
    return c;
  }

  private getPaperGrainTile(
    color: string,
    strengthBucket: number,
    biteBucket: number,
    isEraser: boolean
  ): HTMLCanvasElement {
    const tint = isEraser ? '#000000' : color;
    const key = `paper|${tint}|${strengthBucket}|${biteBucket}`;
    const cached = this.grainTileCache.get(key);
    if (cached) return cached;

    const rgb = hexToRgb(tint);
    const strength = strengthBucket / 5;
    const bite = 0.2 + (biteBucket / 3) * 0.78;
    const c = document.createElement('canvas');
    c.width = DEFAULT_PAPER_SIZE;
    c.height = DEFAULT_PAPER_SIZE;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(DEFAULT_PAPER_SIZE, DEFAULT_PAPER_SIZE);
    const d = img.data;

    const valleyCutoff = (1 - bite) * 0.65 * strength;
    const transition = 0.26 + (1 - strength) * 0.36;

    for (let i = 0; i < this.paperHeightmap.length; i++) {
      const h = this.paperHeightmap[i];
      const frac = clamp((h - valleyCutoff) / transition, 0, 1);
      const smooth = frac * frac * (3 - 2 * frac);
      const alphaNorm = 1 - strength + strength * (0.06 + 0.94 * smooth);
      const p = i * 4;
      d[p] = rgb.r;
      d[p + 1] = rgb.g;
      d[p + 2] = rgb.b;
      d[p + 3] = Math.round(clamp(alphaNorm * 255, 0, 255));
    }
    ctx.putImageData(img, 0, 0);

    if (this.grainTileCache.size > 64) {
      const first = this.grainTileCache.keys().next().value;
      if (first) this.grainTileCache.delete(first);
    }
    this.grainTileCache.set(key, c);
    return c;
  }

  private getCustomGrainTile(
    brushId: string,
    grainCanvas: HTMLCanvasElement,
    color: string,
    strengthBucket: number,
    scaleBucket: number,
    isEraser: boolean
  ): HTMLCanvasElement {
    const tint = isEraser ? '#000000' : color;
    const key = `custom|${brushId}|${tint}|${strengthBucket}|${scaleBucket}`;
    const cached = this.grainTileCache.get(key);
    if (cached) return cached;

    const scale = clamp(scaleBucket / 4, 0.25, 4);
    const targetDim = clamp(
      Math.round(Math.min(grainCanvas.width, 256) * scale),
      32,
      384
    );
    const c = document.createElement('canvas');
    c.width = targetDim;
    c.height = targetDim;
    const ctx = c.getContext('2d', {willReadFrequently: true})!;
    ctx.drawImage(grainCanvas, 0, 0, targetDim, targetDim);
    const img = ctx.getImageData(0, 0, targetDim, targetDim);
    const d = img.data;
    const rgb = hexToRgb(tint);
    const strength = strengthBucket / 5;

    for (let i = 0; i < d.length; i += 4) {
      const gAlpha = d[i + 3] / 255;
      const eff = 1 - strength + strength * gAlpha;
      d[i] = rgb.r;
      d[i + 1] = rgb.g;
      d[i + 2] = rgb.b;
      d[i + 3] = Math.round(clamp(eff * 255, 0, 255));
    }
    ctx.putImageData(img, 0, 0);

    if (this.grainTileCache.size > 64) {
      const first = this.grainTileCache.keys().next().value;
      if (first) this.grainTileCache.delete(first);
    }
    this.grainTileCache.set(key, c);
    return c;
  }

  public invalidateBrushCache(brushId: string): void {
    const prefix = `${brushId}|`;
    for (const key of this.tintedTipCache.keys()) {
      if (key.startsWith(prefix)) this.tintedTipCache.delete(key);
    }
    const gPrefix = `custom|${brushId}|`;
    for (const key of this.grainTileCache.keys()) {
      if (key.startsWith(gPrefix)) this.grainTileCache.delete(key);
    }
  }

  public renderDabBatch(
    ctx: CanvasRenderingContext2D,
    options: {
      brushId: string;
      color: string;
      isEraser: boolean;
      stamp: CustomBrushStampSettings;
      assets: CustomBrushRuntimeAssets;
    },
    dabs: readonly StampDabSample[]
  ): void {
    if (dabs.length === 0) return;

    const {brushId, color, isEraser, stamp, assets} = options;
    const {mask, maskKey} = this.resolveRawMask(stamp, assets);
    const aspect = mask.width / Math.max(1, mask.height);

    const strengthBucket = clamp(Math.round(stamp.grainStrength * 5), 0, 5);
    const useGrain =
      strengthBucket > 0 &&
      (stamp.grainKind === 'paper' ||
        (stamp.grainKind === 'image' && assets.grainCanvas !== null));

    const prevOp = ctx.globalCompositeOperation;
    if (isEraser) {
      ctx.globalCompositeOperation = 'destination-out';
    }

    // Fast path without grain: direct GPU blit of tinted tip
    if (!useGrain) {
      const tinted = this.getTintedTip(brushId, mask, maskKey, color, isEraser);
      for (let i = 0; i < dabs.length; i++) {
        const dab = dabs[i];
        const rx = aspect >= 1 ? dab.radiusX : dab.radiusX * aspect;
        const ry = aspect >= 1 ? dab.radiusY / aspect : dab.radiusY;
        ctx.save();
        ctx.globalAlpha = dab.alpha;
        ctx.translate(dab.x, dab.y);
        if (Math.abs(dab.angle) > 0.001) {
          ctx.rotate(dab.angle);
        }
        if (dab.flipX || dab.flipY) {
          ctx.scale(dab.flipX ? -1 : 1, dab.flipY ? -1 : 1);
        }
        ctx.drawImage(tinted, -rx, -ry, rx * 2, ry * 2);
        ctx.restore();
      }
      ctx.globalCompositeOperation = prevOp;
      return;
    }

    // Grain path: composite tip mask + world-locked (or stamp-local) grain tile on reusable scratch canvas
    const sCtx = this.scratchCtx;
    const scaleBucket = clamp(Math.round(stamp.grainScale * 4), 1, 16);
    const patterns = new Map<
      number,
      {pattern: CanvasPattern | null; tileSize: number}
    >();

    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i];
      const rx = aspect >= 1 ? dab.radiusX : dab.radiusX * aspect;
      const ry = aspect >= 1 ? dab.radiusY / aspect : dab.radiusY;
      const maxR = Math.hypot(rx, ry);
      const boxSize = Math.max(8, Math.ceil((maxR + 2) * 2));

      if (
        boxSize > this.scratchCanvas.width ||
        boxSize > this.scratchCanvas.height
      ) {
        const nextDim = Math.max(boxSize, this.scratchCanvas.width, 256);
        this.scratchCanvas.width = nextDim;
        this.scratchCanvas.height = nextDim;
      }

      const biteBucket =
        stamp.grainKind === 'paper' ? clamp(Math.round(dab.bite * 3), 0, 3) : 0;
      let patEntry = patterns.get(biteBucket);
      if (!patEntry) {
        const tile =
          stamp.grainKind === 'image' && assets.grainCanvas
            ? this.getCustomGrainTile(
                brushId,
                assets.grainCanvas,
                color,
                strengthBucket,
                scaleBucket,
                isEraser
              )
            : this.getPaperGrainTile(color, strengthBucket, biteBucket, isEraser);
        patEntry = {
          pattern: sCtx.createPattern(tile, 'repeat'),
          tileSize: tile.width,
        };
        patterns.set(biteBucket, patEntry);
      }

      const half = boxSize * 0.5;
      sCtx.setTransform(1, 0, 0, 1, 0, 0);
      sCtx.globalCompositeOperation = 'source-over';
      sCtx.globalAlpha = 1;
      sCtx.clearRect(0, 0, boxSize, boxSize);

      // 1) Draw tip mask
      sCtx.save();
      sCtx.translate(half, half);
      if (Math.abs(dab.angle) > 0.001) {
        sCtx.rotate(dab.angle);
      }
      if (dab.flipX || dab.flipY) {
        sCtx.scale(dab.flipX ? -1 : 1, dab.flipY ? -1 : 1);
      }
      sCtx.drawImage(mask, -rx, -ry, rx * 2, ry * 2);
      sCtx.restore();

      // 2) Intersect with grain pattern
      if (patEntry.pattern) {
        const tileDim = patEntry.tileSize;
        const ox = stamp.grainWorldLocked
          ? -(((dab.x - half) % tileDim) + tileDim) % tileDim
          : 0;
        const oy = stamp.grainWorldLocked
          ? -(((dab.y - half) % tileDim) + tileDim) % tileDim
          : 0;
        sCtx.save();
        sCtx.globalCompositeOperation = 'source-in';
        sCtx.translate(ox, oy);
        sCtx.fillStyle = patEntry.pattern;
        sCtx.fillRect(-ox, -oy, boxSize, boxSize);
        sCtx.restore();
      } else {
        sCtx.save();
        sCtx.globalCompositeOperation = 'source-in';
        sCtx.fillStyle = isEraser ? '#000000' : color;
        sCtx.fillRect(0, 0, boxSize, boxSize);
        sCtx.restore();
      }

      // 3) Blit textured stamp onto destination context
      ctx.globalAlpha = dab.alpha;
      ctx.drawImage(
        this.scratchCanvas,
        0,
        0,
        boxSize,
        boxSize,
        dab.x - half,
        dab.y - half,
        boxSize,
        boxSize
      );
    }

    ctx.globalCompositeOperation = prevOp;
  }
}

/**
 * Deterministic PRNG for consistent brush stroke preview thumbnails.
 */
function createSeededRng(seedInit = 1337): () => number {
  let s = seedInit >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let sharedPreviewStampRenderer: CustomStampRenderer | null = null;
let sharedPreviewPencilRenderer: PencilGraphiteRenderer | null = null;

/**
 * Generates a crisp S-curve stroke thumbnail (220x48 PNG data URL) accurately
 * reflecting the custom brush's engine, tip, spacing, scatter, grain, and taper.
 */
export function renderCustomBrushStrokePreviewDataUrl(
  brush: CustomBrushRecord,
  assets: CustomBrushRuntimeAssets,
  color = '#18181B'
): string {
  const width = 220;
  const height = 48;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;

  if (brush.engineKind === 'eraser') {
    // Draw subtle graphite band first, then erase across it so eraser shape is visible
    ctx.fillStyle = '#E4E4E7';
    ctx.fillRect(10, 10, width - 20, height - 20);
  }

  const previewRadius = clamp(brush.size * 0.38, 2.2, 13.5);
  const startX = 18;
  const endX = width - 18;
  const midY = height * 0.5;
  const amp = 9.5;
  const totalSpan = endX - startX;

  const isStamp = usesCustomStampEngine(brush);
  const stepPx = isStamp
    ? clamp(previewRadius * 2 * brush.stamp.spacing, 0.85, 26)
    : brush.engineKind === 'spray'
      ? Math.max(2.5, previewRadius * 0.45)
      : Math.max(1.2, previewRadius * 0.35);

  const steps = Math.max(8, Math.min(260, Math.round(totalSpan / stepPx)));
  const rng = createSeededRng(4242);

  if (isStamp) {
    if (!sharedPreviewStampRenderer) {
      sharedPreviewStampRenderer = new CustomStampRenderer();
    }
    const dabs: StampDabSample[] = [];
    let prevX = startX;
    let prevY = midY;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = startX + totalSpan * u;
      const y = midY - Math.sin(u * Math.PI * 2) * amp;
      const pressure = Math.sin(u * Math.PI);
      const curvedP = clamp(0.18 + 0.82 * Math.pow(pressure, 0.72), 0.1, 1);
      const {sizeFactor} = computeStrokeDynamicsFactors({
        curvedPressure: curvedP,
        hasRealPressure: true,
        pressureEnabled: brush.pressureEnabled,
        pressureSizeEnabled: brush.pressureSizeEnabled,
        pressureMinSize: brush.pressureMinSize,
        pressureOpacityEnabled: brush.pressureOpacityEnabled,
        pressureMinOpacity: brush.pressureMinOpacity,
        taperFactor: clamp(Math.sin(u * Math.PI) * 2.2, 0.12, 1),
        taperEnabled: brush.taperEnabled,
      });
      const angle = i === 0 ? -0.45 : Math.atan2(y - prevY, x - prevX);
      prevX = x;
      prevY = y;

      const stepDabs = computeStampDabsForStep({
        x,
        y,
        baseRadius: Math.max(0.9, previewRadius * sizeFactor),
        stepDist: stepPx,
        curvedPressure: curvedP,
        hasRealPressure: true,
        pressureEnabled: brush.pressureEnabled,
        pressureOpacityEnabled: brush.pressureOpacityEnabled,
        pressureMinOpacity: brush.pressureMinOpacity,
        toolOpacity: brush.opacity,
        taperFactor: clamp(Math.sin(u * Math.PI) * 2.2, 0.12, 1),
        taperEnabled: brush.taperEnabled,
        strokeAngle: angle,
        tiltAmount: 0,
        tiltAzimuth: 0,
        stamp: brush.stamp,
        rng,
      });
      for (const d of stepDabs) dabs.push(d);
    }

    sharedPreviewStampRenderer.invalidateBrushCache(`preview-${brush.id}`);
    sharedPreviewStampRenderer.renderDabBatch(
      ctx,
      {
        brushId: `preview-${brush.id}`,
        color,
        isEraser: brush.engineKind === 'eraser',
        stamp: brush.stamp,
        assets,
      },
      dabs
    );
    return c.toDataURL('image/png');
  }

  if (brush.engineKind === 'pencil') {
    if (!sharedPreviewPencilRenderer) {
      sharedPreviewPencilRenderer = new PencilGraphiteRenderer();
    }
    const dabs = [];
    let prevX = startX;
    let prevY = midY;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = startX + totalSpan * u;
      const y = midY - Math.sin(u * Math.PI * 2) * amp;
      const curvedP = clamp(0.16 + 0.84 * Math.sin(u * Math.PI), 0.1, 1);
      const angle = i === 0 ? -0.45 : Math.atan2(y - prevY, x - prevX);
      prevX = x;
      prevY = y;
      dabs.push(
        computePencilDabSample({
          x,
          y,
          baseRadius: Math.max(0.8, previewRadius * (0.4 + 0.6 * curvedP)),
          stepDist: stepPx,
          curvedPressure: curvedP,
          hasRealPressure: true,
          pressureEnabled: brush.pressureEnabled,
          pressureOpacityEnabled: brush.pressureOpacityEnabled,
          pressureMinOpacity: brush.pressureMinOpacity,
          toolOpacity: brush.opacity,
          taperFactor: clamp(Math.sin(u * Math.PI) * 2.2, 0.12, 1),
          taperEnabled: brush.taperEnabled,
          hardness: brush.pencilHardness,
          grainStrength: brush.pencilGrain,
          tiltEnabled: brush.pencilTiltEnabled,
          tiltAmount: 0.15,
          azimuthRad: angle,
          strokeAngle: angle,
        })
      );
    }
    sharedPreviewPencilRenderer.renderDabBatch(
      ctx,
      color,
      brush.pencilGrain,
      dabs
    );
    return c.toDataURL('image/png');
  }

  // Ink / Watercolor / Oil / Spray / Standard Eraser preview
  const isEraser = brush.engineKind === 'eraser';
  if (isEraser) {
    ctx.globalCompositeOperation = 'destination-out';
  }
  const rgb = hexToRgb(color);
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const x = startX + totalSpan * u;
    const y = midY - Math.sin(u * Math.PI * 2) * amp;
    const curvedP = clamp(0.18 + 0.82 * Math.sin(u * Math.PI), 0.1, 1);
    const r = Math.max(
      1,
      previewRadius *
        (brush.pressureEnabled && brush.pressureSizeEnabled
          ? brush.pressureMinSize + (1 - brush.pressureMinSize) * curvedP
          : 1)
    );

    if (brush.engineKind === 'spray') {
      const airbrushRenderer = new AirbrushRenderer();
      const dabs: AirbrushDabSample[] = [];
      const airSteps = Math.max(steps * 2, 72);
      const stepSpan = totalSpan / airSteps;
      for (let j = 0; j <= airSteps; j++) {
        const uu = j / airSteps;
        const ax = startX + totalSpan * uu;
        const ay = midY - Math.sin(uu * Math.PI * 2) * amp;
        const cp = clamp(0.18 + 0.82 * Math.sin(uu * Math.PI), 0.1, 1);
        const ar = Math.max(
          1.2,
          previewRadius *
            (brush.pressureEnabled && brush.pressureSizeEnabled
              ? brush.pressureMinSize + (1 - brush.pressureMinSize) * cp
              : 1)
        );
        const opFactor =
          brush.pressureEnabled && brush.pressureOpacityEnabled
            ? brush.pressureMinOpacity + (1 - brush.pressureMinOpacity) * cp
            : 1;
        dabs.push({
          x: ax,
          y: ay,
          radius: ar,
          alpha: computeAirbrushDabAlpha(
            brush.opacity,
            opFactor,
            ar,
            Math.max(1, stepSpan),
            brush.airbrushHardness ?? 0.15
          ),
          variantIndex: j,
          rotationRad: (j * 2.399963229728653) % (Math.PI * 2),
        });
      }
      airbrushRenderer.renderDabBatch(
        ctx,
        color,
        brush.airbrushHardness ?? 0.15,
        brush.airbrushGrain ?? 0,
        dabs
      );
      break;
    } else if (brush.engineKind === 'watercolor') {
      const grad = ctx.createRadialGradient(x, y, r * 0.15, x, y, r * 1.2);
      grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},${(brush.opacity * 0.18).toFixed(3)})`);
      grad.addColorStop(0.72, `rgba(${rgb.r},${rgb.g},${rgb.b},${(brush.opacity * 0.24).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r * 1.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (brush.engineKind === 'oil') {
      ctx.globalAlpha = clamp(brush.opacity * 0.65, 0.25, 0.95);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, y, r * 1.08, r * 0.78, -0.3, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalAlpha = isEraser ? 1 : clamp(brush.opacity, 0.15, 1);
      ctx.fillStyle = isEraser ? '#000000' : color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  return c.toDataURL('image/png');
}
