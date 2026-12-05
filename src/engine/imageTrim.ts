export type ImageTrimShape = 'rect' | 'ellipse';

export type ImageTrimAspectPreset =
  | 'free'
  | '1:1'
  | '4:3'
  | '3:4'
  | '16:9'
  | '9:16';

export interface ImageTrimSpec {
  shape: ImageTrimShape;
  aspectPreset: ImageTrimAspectPreset;
  /** Normalized [0..1] left edge in original image space */
  x: number;
  /** Normalized [0..1] top edge in original image space */
  y: number;
  /** Normalized (0..1] width in original image space */
  w: number;
  /** Normalized (0..1] height in original image space */
  h: number;
}

export type ImageTrimHandleId =
  | 'move'
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w';

export const DEFAULT_IMAGE_TRIM_SPEC: ImageTrimSpec = {
  shape: 'rect',
  aspectPreset: 'free',
  x: 0,
  y: 0,
  w: 1,
  h: 1,
};

export const IMAGE_TRIM_ASPECT_PRESETS: ReadonlyArray<{
  id: ImageTrimAspectPreset;
  label: string;
  ratio: number | null;
}> = [
  {id: 'free', label: '自由', ratio: null},
  {id: '1:1', label: '1:1', ratio: 1},
  {id: '4:3', label: '4:3', ratio: 4 / 3},
  {id: '3:4', label: '3:4', ratio: 3 / 4},
  {id: '16:9', label: '16:9', ratio: 16 / 9},
  {id: '9:16', label: '9:16', ratio: 9 / 16},
];

export function getTrimAspectRatioValue(
  preset: ImageTrimAspectPreset
): number | null {
  return (
    IMAGE_TRIM_ASPECT_PRESETS.find((p) => p.id === preset)?.ratio ?? null
  );
}

export function isImageTrimActive(spec: ImageTrimSpec): boolean {
  return (
    spec.shape !== 'rect' ||
    spec.x > 0.001 ||
    spec.y > 0.001 ||
    spec.w < 0.999 ||
    spec.h < 0.999
  );
}

export function getImageTrimOutputSize(
  spec: ImageTrimSpec,
  imageWidth: number,
  imageHeight: number
): {width: number; height: number} {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  return {
    width: Math.max(1, Math.round(spec.w * safeW)),
    height: Math.max(1, Math.round(spec.h * safeH)),
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getMinPxSize(imageWidth: number, imageHeight: number): number {
  return Math.max(1, Math.min(24, Math.floor(Math.min(imageWidth, imageHeight) * 0.25)));
}

/**
 * Fits a crop box of the selected pixel aspect ratio around the current box center,
 * staying completely within [0..imageWidth] x [0..imageHeight].
 */
export function fitImageTrimToAspectPreset(
  current: ImageTrimSpec,
  preset: ImageTrimAspectPreset,
  imageWidth: number,
  imageHeight: number
): ImageTrimSpec {
  const ratio = getTrimAspectRatioValue(preset);
  if (ratio === null) {
    return {...current, aspectPreset: 'free'};
  }

  const imgW = Math.max(1, imageWidth);
  const imgH = Math.max(1, imageHeight);
  const minPx = getMinPxSize(imgW, imgH);

  const curW = current.w * imgW;
  const curH = current.h * imgH;
  const cx = (current.x + current.w * 0.5) * imgW;
  const cy = (current.y + current.h * 0.5) * imgH;

  // Target largest box matching `ratio` that fits inside current box (or expands gently if tiny)
  let nextW = curW;
  let nextH = nextW / ratio;
  if (nextH > curH) {
    nextH = curH;
    nextW = nextH * ratio;
  }

  // Enforce minimum readable dimensions while respecting image bounds
  const minW = Math.min(imgW, Math.max(minPx, minPx * ratio));
  const minH = minW / ratio;
  if (nextW < minW || nextH < minH) {
    nextW = minW;
    nextH = minH;
  }

  // Clamp to image dimensions while keeping ratio exact
  if (nextW > imgW) {
    nextW = imgW;
    nextH = nextW / ratio;
  }
  if (nextH > imgH) {
    nextH = imgH;
    nextW = nextH * ratio;
  }

  const left = clamp(cx - nextW * 0.5, 0, Math.max(0, imgW - nextW));
  const top = clamp(cy - nextH * 0.5, 0, Math.max(0, imgH - nextH));

  return {
    ...current,
    aspectPreset: preset,
    x: left / imgW,
    y: top / imgH,
    w: nextW / imgW,
    h: nextH / imgH,
  };
}

/**
 * Computes the updated normalized trim box when dragging any of the 8 handles or moving the box.
 * All arithmetic is performed in original image pixel space so aspect ratio locking is exact
 * regardless of whether the source image is portrait, landscape, or square.
 */
export function updateImageTrimByHandle(
  start: ImageTrimSpec,
  handle: ImageTrimHandleId,
  dxNorm: number,
  dyNorm: number,
  imageWidth: number,
  imageHeight: number
): ImageTrimSpec {
  const imgW = Math.max(1, imageWidth);
  const imgH = Math.max(1, imageHeight);
  const minPx = getMinPxSize(imgW, imgH);

  const sx = start.x * imgW;
  const sy = start.y * imgH;
  const sw = start.w * imgW;
  const sh = start.h * imgH;
  const sRight = sx + sw;
  const sBottom = sy + sh;
  const dx = dxNorm * imgW;
  const dy = dyNorm * imgH;

  if (handle === 'move') {
    const nx = clamp(sx + dx, 0, Math.max(0, imgW - sw));
    const ny = clamp(sy + dy, 0, Math.max(0, imgH - sh));
    return {
      ...start,
      x: nx / imgW,
      y: ny / imgH,
    };
  }

  const ratio = getTrimAspectRatioValue(start.aspectPreset);

  // Free aspect ratio: independent edge clamping
  if (ratio === null) {
    let left = sx;
    let right = sRight;
    let top = sy;
    let bottom = sBottom;

    if (handle.includes('w')) {
      left = clamp(sx + dx, 0, sRight - minPx);
    }
    if (handle.includes('e')) {
      right = clamp(sRight + dx, sx + minPx, imgW);
    }
    if (handle.includes('n')) {
      top = clamp(sy + dy, 0, sBottom - minPx);
    }
    if (handle.includes('s')) {
      bottom = clamp(sBottom + dy, sy + minPx, imgH);
    }

    return {
      ...start,
      x: left / imgW,
      y: top / imgH,
      w: Math.max(1, right - left) / imgW,
      h: Math.max(1, bottom - top) / imgH,
    };
  }

  // Aspect-locked resizing
  const minW = Math.min(imgW, ratio >= 1 ? minPx * ratio : minPx);
  const minH = minW / ratio;

  // 4 Corner handles: anchor opposite corner
  if (
    handle === 'nw' ||
    handle === 'ne' ||
    handle === 'se' ||
    handle === 'sw'
  ) {
    const anchorX = handle.includes('w') ? sRight : sx;
    const anchorY = handle.includes('n') ? sBottom : sy;
    const maxAvailW = handle.includes('w') ? anchorX : imgW - anchorX;
    const maxAvailH = handle.includes('n') ? anchorY : imgH - anchorY;
    const maxW = Math.min(maxAvailW, maxAvailH * ratio);

    const rawW = handle.includes('w') ? sw - dx : sw + dx;
    const rawH = handle.includes('n') ? sh - dy : sh + dy;

    // Pick dominant axis change so diagonal dragging feels smooth and predictable
    const wFromX = rawW;
    const wFromY = rawH * ratio;
    const desiredW =
      Math.abs(dx) / Math.max(1, sw) >= Math.abs(dy) / Math.max(1, sh)
        ? wFromX
        : wFromY;

    const nextW = clamp(desiredW, Math.min(minW, maxW), Math.max(1, maxW));
    const nextH = nextW / ratio;

    const left = handle.includes('w') ? anchorX - nextW : anchorX;
    const top = handle.includes('n') ? anchorY - nextH : anchorY;

    return {
      ...start,
      x: clamp(left, 0, imgW - nextW) / imgW,
      y: clamp(top, 0, imgH - nextH) / imgH,
      w: nextW / imgW,
      h: nextH / imgH,
    };
  }

  // Horizontal edge handles (e / w): anchor opposite vertical edge, expand/shrink vertically around centerY
  if (handle === 'e' || handle === 'w') {
    const anchorX = handle === 'w' ? sRight : sx;
    const centerY = sy + sh * 0.5;
    const maxAvailW = handle === 'w' ? anchorX : imgW - anchorX;
    const maxHalfH = Math.min(centerY, imgH - centerY);
    const maxHFromCenter = maxHalfH * 2;
    const maxW = Math.min(maxAvailW, Math.min(imgH, Math.max(minH, maxHFromCenter)) * ratio);

    const rawW = handle === 'w' ? sw - dx : sw + dx;
    const nextW = clamp(rawW, Math.min(minW, maxW), Math.max(1, maxW));
    const nextH = nextW / ratio;

    const left = handle === 'w' ? anchorX - nextW : anchorX;
    const top = clamp(centerY - nextH * 0.5, 0, Math.max(0, imgH - nextH));

    return {
      ...start,
      x: clamp(left, 0, imgW - nextW) / imgW,
      y: top / imgH,
      w: nextW / imgW,
      h: nextH / imgH,
    };
  }

  // Vertical edge handles (n / s): anchor opposite horizontal edge, expand/shrink horizontally around centerX
  const anchorY = handle === 'n' ? sBottom : sy;
  const centerX = sx + sw * 0.5;
  const maxAvailH = handle === 'n' ? anchorY : imgH - anchorY;
  const maxHalfW = Math.min(centerX, imgW - centerX);
  const maxWFromCenter = maxHalfW * 2;
  const maxH = Math.min(maxAvailH, Math.min(imgW, Math.max(minW, maxWFromCenter)) / ratio);

  const rawH = handle === 'n' ? sh - dy : sh + dy;
  const nextH = clamp(rawH, Math.min(minH, maxH), Math.max(1, maxH));
  const nextW = nextH * ratio;

  const top = handle === 'n' ? anchorY - nextH : anchorY;
  const left = clamp(centerX - nextW * 0.5, 0, Math.max(0, imgW - nextW));

  return {
    ...start,
    x: left / imgW,
    y: clamp(top, 0, imgH - nextH) / imgH,
    w: nextW / imgW,
    h: nextH / imgH,
  };
}

/**
 * Generates an offscreen canvas cropped (and optionally ellipse-masked with anti-aliased transparency)
 * directly from the untouched original image canvas.
 */
export function renderTrimmedImageCanvas(
  originalCanvas: HTMLCanvasElement,
  spec: ImageTrimSpec
): HTMLCanvasElement {
  const srcW = Math.max(1, originalCanvas.width);
  const srcH = Math.max(1, originalCanvas.height);

  const sx = clamp(Math.round(spec.x * srcW), 0, Math.max(0, srcW - 1));
  const sy = clamp(Math.round(spec.y * srcH), 0, Math.max(0, srcH - 1));
  const sw = clamp(Math.round(spec.w * srcW), 1, srcW - sx);
  const sh = clamp(Math.round(spec.h * srcH), 1, srcH - sy);

  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  ctx.save();
  if (spec.shape === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(sw * 0.5, sh * 0.5, sw * 0.5, sh * 0.5, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(originalCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  ctx.restore();

  return out;
}
