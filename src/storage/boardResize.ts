import {
  BoardRecord,
  BoardResolutionScale,
  LayerId,
  TileRecord,
  clampBoardDpi,
  resolveBoardResolutionScale,
} from '../types/board';
import {MAX_ZOOM, MIN_ZOOM, TILE_SIZE, clamp} from '../engine/cameraMath';
import {
  loadBoardTiles,
  makeTileDbKey,
  saveBoard,
  saveTilesBatch,
} from './boardDb';

export interface ResizeInfiniteBoardOptions {
  newScale: BoardResolutionScale;
  newDpi: number;
  onProgress?: (info: {
    currentLayer: number;
    totalLayers: number;
    label: string;
  }) => void;
}

export interface ResizeInfiniteBoardResult {
  updatedBoard: BoardRecord;
  ratio: number;
  scaleChanged: boolean;
  sourceTileCount: number;
  outputTileCount: number;
}

interface DecodedSourceTile {
  tx: number;
  ty: number;
  source: CanvasImageSource;
  cleanup: () => void;
}

async function decodeTileBlob(
  blob: Blob
): Promise<{source: CanvasImageSource; cleanup: () => void} | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      return {
        source: bmp,
        cleanup: () => {
          try {
            bmp.close();
          } catch {
            // Ignore close errors
          }
        },
      };
    } catch {
      // Fallback to HTMLImageElement
    }
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({source: img, cleanup: () => {}});
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function isCanvasEmpty(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return false;
  }
  return true;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

async function yieldToBrowser(): Promise<void> {
  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

/**
 * Resamples an infinite ShiroBoard to a new internal pixel density (1x / 1.5x / 2x)
 * using sparse-tile streaming (O(N_tiles) union of occupied coordinates, supporting
 * negative and widely separated world coordinates without allocating a giant canvas).
 */
export async function resizeInfiniteBoardResolution(
  board: BoardRecord,
  options: ResizeInfiniteBoardOptions
): Promise<ResizeInfiniteBoardResult> {
  const oldScale = resolveBoardResolutionScale(board);
  const newScale = options.newScale;
  const newDpi = clampBoardDpi(options.newDpi);
  const now = Date.now();
  const ratio = newScale / oldScale;
  const scaleChanged = Math.abs(ratio - 1) > 0.001;

  // Metadata-only fast path (only DPI changed)
  if (!scaleChanged) {
    const updatedBoard: BoardRecord = {
      ...board,
      resolutionScale: newScale,
      dpi: newDpi,
      updatedAt: now,
    };
    await saveBoard(updatedBoard);
    return {
      updatedBoard,
      ratio: 1,
      scaleChanged: false,
      sourceTileCount: 0,
      outputTileCount: 0,
    };
  }

  const existingTiles = await loadBoardTiles(board.id);
  const oldKeys = new Set(existingTiles.map((t) => t.key));

  // Group tiles by layerId
  const srcByLayer = new Map<LayerId, TileRecord[]>();
  for (const tile of existingTiles) {
    const bucket = srcByLayer.get(tile.layerId);
    if (bucket) bucket.push(tile);
    else srcByLayer.set(tile.layerId, [tile]);
  }

  const dstTileCanvas = document.createElement('canvas');
  dstTileCanvas.width = TILE_SIZE;
  dstTileCanvas.height = TILE_SIZE;
  const dstCtx = dstTileCanvas.getContext('2d', {willReadFrequently: true});
  if (!dstCtx) {
    throw new Error('描画コンテキストの初期化に失敗しました');
  }

  const toSave: TileRecord[] = [];
  const layerEntries = Array.from(srcByLayer.entries());
  const totalLayers = Math.max(1, layerEntries.length);

  for (let lIdx = 0; lIdx < layerEntries.length; lIdx++) {
    const [layerId, layerSrcTiles] = layerEntries[lIdx];
    const layerMeta = board.layers.find((l) => l.id === layerId);
    options.onProgress?.({
      currentLayer: lIdx + 1,
      totalLayers,
      label: `${layerMeta?.name ?? `レイヤー ${lIdx + 1}`} (${lIdx + 1}/${totalLayers}) を変換中...`,
    });

    if (layerSrcTiles.length === 0) continue;

    // Build sparse union of candidate destination tile coordinates around real artwork
    const candidateDstMap = new Map<string, {tx: number; ty: number}>();
    const pad = 2;
    for (const src of layerSrcTiles) {
      const dstMinX = src.tx * TILE_SIZE * ratio - pad;
      const dstMaxX = (src.tx + 1) * TILE_SIZE * ratio + pad;
      const dstMinY = src.ty * TILE_SIZE * ratio - pad;
      const dstMaxY = (src.ty + 1) * TILE_SIZE * ratio + pad;

      const dMinTx = Math.floor(dstMinX / TILE_SIZE);
      const dMaxTx = Math.floor((dstMaxX - 0.0001) / TILE_SIZE);
      const dMinTy = Math.floor(dstMinY / TILE_SIZE);
      const dMaxTy = Math.floor((dstMaxY - 0.0001) / TILE_SIZE);

      for (let dty = dMinTy; dty <= dMaxTy; dty++) {
        for (let dtx = dMinTx; dtx <= dMaxTx; dtx++) {
          const coordKey = `${dtx}:${dty}`;
          if (!candidateDstMap.has(coordKey)) {
            candidateDstMap.set(coordKey, {tx: dtx, ty: dty});
          }
        }
      }
    }

    const decodedMap = new Map<string, DecodedSourceTile>();
    try {
      for (const srcTile of layerSrcTiles) {
        const decoded = await decodeTileBlob(srcTile.blob);
        if (!decoded) continue;
        decodedMap.set(`${srcTile.tx}:${srcTile.ty}`, {
          tx: srcTile.tx,
          ty: srcTile.ty,
          source: decoded.source,
          cleanup: decoded.cleanup,
        });
      }

      if (decodedMap.size === 0) continue;

      let processedInLayer = 0;
      for (const {tx: dstTx, ty: dstTy} of candidateDstMap.values()) {
        const dstX0 = dstTx * TILE_SIZE;
        const dstY0 = dstTy * TILE_SIZE;
        const dstX1 = dstX0 + TILE_SIZE;
        const dstY1 = dstY0 + TILE_SIZE;

        const srcMinX = (dstX0 - pad) / ratio;
        const srcMaxX = (dstX1 + pad) / ratio;
        const srcMinY = (dstY0 - pad) / ratio;
        const srcMaxY = (dstY1 + pad) / ratio;

        const minSrcTx = Math.floor(srcMinX / TILE_SIZE);
        const maxSrcTx = Math.floor((srcMaxX - 0.0001) / TILE_SIZE);
        const minSrcTy = Math.floor(srcMinY / TILE_SIZE);
        const maxSrcTy = Math.floor((srcMaxY - 0.0001) / TILE_SIZE);

        const overlapping: DecodedSourceTile[] = [];
        for (let sy = minSrcTy; sy <= maxSrcTy; sy++) {
          for (let sx = minSrcTx; sx <= maxSrcTx; sx++) {
            const hit = decodedMap.get(`${sx}:${sy}`);
            if (hit) overlapping.push(hit);
          }
        }

        if (overlapping.length === 0) continue;

        dstCtx.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
        dstCtx.save();
        dstCtx.imageSmoothingEnabled = true;
        dstCtx.imageSmoothingQuality = 'high';
        dstCtx.translate(-dstX0, -dstY0);
        dstCtx.scale(ratio, ratio);
        for (const item of overlapping) {
          dstCtx.drawImage(
            item.source,
            item.tx * TILE_SIZE,
            item.ty * TILE_SIZE
          );
        }
        dstCtx.restore();

        if (isCanvasEmpty(dstCtx, TILE_SIZE, TILE_SIZE)) continue;

        const blob = await canvasToPngBlob(dstTileCanvas);
        if (!blob) continue;

        toSave.push({
          key: makeTileDbKey(board.id, layerId, dstTx, dstTy),
          boardId: board.id,
          layerId,
          tx: dstTx,
          ty: dstTy,
          blob,
          updatedAt: now,
        });

        processedInLayer++;
        if (processedInLayer % 16 === 0) {
          await yieldToBrowser();
        }
      }
    } finally {
      for (const item of decodedMap.values()) {
        item.cleanup();
      }
      decodedMap.clear();
    }

    await yieldToBrowser();
  }

  const savedKeys = new Set(toSave.map((t) => t.key));
  const toDeleteKeys: string[] = [];
  for (const oldKey of oldKeys) {
    if (!savedKeys.has(oldKey)) {
      toDeleteKeys.push(oldKey);
    }
  }

  await saveTilesBatch(toSave, toDeleteKeys);

  // Preserve the user's exact visual viewport position & scale after density change
  const nextCamera = {
    x: board.camera.x * ratio,
    y: board.camera.y * ratio,
    zoom: clamp(board.camera.zoom / ratio, MIN_ZOOM, MAX_ZOOM),
    rotation: board.camera.rotation,
  };

  const updatedBoard: BoardRecord = {
    ...board,
    resolutionScale: newScale,
    dpi: newDpi,
    camera: nextCamera,
    updatedAt: now,
  };
  await saveBoard(updatedBoard);

  return {
    updatedBoard,
    ratio,
    scaleChanged: true,
    sourceTileCount: existingTiles.length,
    outputTileCount: toSave.length,
  };
}
