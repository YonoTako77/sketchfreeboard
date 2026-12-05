import {LayerConfig, LayerId, TileRecord} from '../types/board';
import {
  MAX_PAGE_DIM,
  MIN_PAGE_DIM,
  ResizeAnchor,
  SketchbookRecord,
  SketchbookResizeMode,
  SketchbookSizePresetId,
  clampDpi,
  clampResolutionScale,
  fitDimensionsWithinLimits,
} from '../types/sketchbook';
import {TILE_SIZE} from '../engine/cameraMath';
import {makeTileDbKey} from './boardDb';
import {SketchbookStorageAdapter} from './sketchbookStorage';

export interface ResizeSketchbookOptions {
  newWidth: number;
  newHeight: number;
  newDpi: number;
  newResolutionScale: number;
  newSizePreset: SketchbookSizePresetId;
  mode: SketchbookResizeMode;
  anchor: ResizeAnchor;
  onProgress?: (info: {
    currentPage: number;
    totalPages: number;
    label: string;
  }) => void;
}

export interface ResizeSketchbookResult {
  updatedBook: SketchbookRecord;
  dimensionsChanged: boolean;
  pagesProcessed: number;
}

interface DecodedSourceTile {
  tx: number;
  ty: number;
  source: CanvasImageSource;
  cleanup: () => void;
}

function getAnchorOffset(
  oldW: number,
  oldH: number,
  newW: number,
  newH: number,
  anchor: ResizeAnchor
): {offsetX: number; offsetY: number} {
  const dx = newW - oldW;
  const dy = newH - oldH;
  const offsetX =
    anchor[1] === 'l'
      ? 0
      : anchor[1] === 'r'
        ? dx
        : Math.round(dx / 2);
  const offsetY =
    anchor[0] === 't'
      ? 0
      : anchor[0] === 'b'
        ? dy
        : Math.round(dy / 2);
  return {offsetX, offsetY};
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

async function renderThumbnailFromTiles(
  width: number,
  height: number,
  backgroundColor: string,
  layers: readonly LayerConfig[],
  tilesByLayer: Map<LayerId, TileRecord[]>
): Promise<string> {
  const maxThumbSide = 320;
  const scale = Math.min(1, maxThumbSide / Math.max(width, height));
  const thumbW = Math.max(16, Math.round(width * scale));
  const thumbH = Math.max(16, Math.round(height * scale));
  const c = document.createElement('canvas');
  c.width = thumbW;
  c.height = thumbH;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = backgroundColor || '#FFFFFF';
  ctx.fillRect(0, 0, thumbW, thumbH);
  ctx.save();
  ctx.scale(scale, scale);

  for (const layer of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const layerTiles = tilesByLayer.get(layer.id);
    if (!layerTiles || layerTiles.length === 0) continue;
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    for (const tile of layerTiles) {
      const decoded = await decodeTileBlob(tile.blob);
      if (!decoded) continue;
      ctx.drawImage(decoded.source, tile.tx * TILE_SIZE, tile.ty * TILE_SIZE);
      decoded.cleanup();
    }
    ctx.restore();
  }

  ctx.restore();
  try {
    return c.toDataURL('image/jpeg', 0.78);
  } catch {
    return '';
  }
}

/**
 * Resizes an entire ShiroBook across all pages and layers using memory-safe
 * 512x512 tile streaming so even 6144px canvases work reliably on tablets.
 */
export async function resizeSketchbookAllPages(
  adapter: SketchbookStorageAdapter,
  book: SketchbookRecord,
  options: ResizeSketchbookOptions
): Promise<ResizeSketchbookResult> {
  const fitted = fitDimensionsWithinLimits(
    options.newWidth,
    options.newHeight,
    MIN_PAGE_DIM,
    MAX_PAGE_DIM
  );
  const newW = fitted.width;
  const newH = fitted.height;
  const oldW = Math.max(1, book.pageWidth);
  const oldH = Math.max(1, book.pageHeight);
  const newDpi = clampDpi(options.newDpi);
  const newScale = clampResolutionScale(options.newResolutionScale);
  const dimensionsChanged = newW !== oldW || newH !== oldH;
  const now = Date.now();

  // Fast path: metadata-only change (DPI / scale / preset without pixel geometry change)
  if (!dimensionsChanged) {
    const updatedBook: SketchbookRecord = {
      ...book,
      dpi: newDpi,
      resolutionScale: newScale,
      sizePreset: options.newSizePreset,
      updatedAt: now,
    };
    await adapter.saveBook(updatedBook);
    return {
      updatedBook,
      dimensionsChanged: false,
      pagesProcessed: 0,
    };
  }

  const scaleX = newW / oldW;
  const scaleY = newH / oldH;
  const uniformScale = Math.sqrt(scaleX * scaleY);
  const {offsetX, offsetY} = getAnchorOffset(
    oldW,
    oldH,
    newW,
    newH,
    options.anchor
  );

  const dstCols = Math.ceil(newW / TILE_SIZE);
  const dstRows = Math.ceil(newH / TILE_SIZE);

  // Reusable single 512x512 destination tile scratch canvas (~1MB RAM total)
  const dstTileCanvas = document.createElement('canvas');
  dstTileCanvas.width = TILE_SIZE;
  dstTileCanvas.height = TILE_SIZE;
  const dstCtx = dstTileCanvas.getContext('2d', {willReadFrequently: true});
  if (!dstCtx) {
    throw new Error('描画コンテキストの初期化に失敗しました');
  }

  let coverThumbnailUrl = book.coverThumbnailUrl;
  const totalPages = book.pageIds.length;

  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const pageId = book.pageIds[pIdx];
    options.onProgress?.({
      currentPage: pIdx + 1,
      totalPages,
      label: `ページ ${pIdx + 1} / ${totalPages} を変換中...`,
    });

    const page = await adapter.loadPage(book.id, pageId);
    if (!page) continue;

    const existingTiles = await adapter.loadPageTiles(book.id, pageId);
    const oldKeys = new Set(existingTiles.map((t) => t.key));

    // Group existing tiles by layerId
    const srcByLayer = new Map<LayerId, TileRecord[]>();
    for (const tile of existingTiles) {
      const bucket = srcByLayer.get(tile.layerId);
      if (bucket) bucket.push(tile);
      else srcByLayer.set(tile.layerId, [tile]);
    }

    const toSave: TileRecord[] = [];
    const newTilesByLayer = new Map<LayerId, TileRecord[]>();

    // Process one layer at a time to keep peak memory minimal on tablets
    for (const [layerId, layerSrcTiles] of srcByLayer.entries()) {
      if (layerSrcTiles.length === 0) continue;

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
        const layerOutTiles: TileRecord[] = [];

        for (let dstTy = 0; dstTy < dstRows; dstTy++) {
          const dstY0 = dstTy * TILE_SIZE;
          const dstY1 = dstY0 + TILE_SIZE;
          const clipY0 = Math.max(0, -dstY0);
          const clipY1 = Math.min(TILE_SIZE, newH - dstY0);
          if (clipY1 <= clipY0) continue;

          for (let dstTx = 0; dstTx < dstCols; dstTx++) {
            const dstX0 = dstTx * TILE_SIZE;
            const dstX1 = dstX0 + TILE_SIZE;
            const clipX0 = Math.max(0, -dstX0);
            const clipX1 = Math.min(TILE_SIZE, newW - dstX0);
            if (clipX1 <= clipX0) continue;

            // Compute overlapping source tile range
            let srcMinX: number;
            let srcMaxX: number;
            let srcMinY: number;
            let srcMaxY: number;
            if (options.mode === 'resample') {
              const pad = 2;
              srcMinX = (dstX0 - pad) / scaleX;
              srcMaxX = (dstX1 + pad) / scaleX;
              srcMinY = (dstY0 - pad) / scaleY;
              srcMaxY = (dstY1 + pad) / scaleY;
            } else {
              srcMinX = dstX0 - offsetX;
              srcMaxX = dstX1 - offsetX;
              srcMinY = dstY0 - offsetY;
              srcMaxY = dstY1 - offsetY;
            }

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
            dstCtx.beginPath();
            dstCtx.rect(clipX0, clipY0, clipX1 - clipX0, clipY1 - clipY0);
            dstCtx.clip();

            if (options.mode === 'resample') {
              dstCtx.imageSmoothingEnabled = true;
              dstCtx.imageSmoothingQuality = 'high';
              dstCtx.translate(-dstX0, -dstY0);
              dstCtx.scale(scaleX, scaleY);
            } else {
              dstCtx.imageSmoothingEnabled = false;
              dstCtx.translate(offsetX - dstX0, offsetY - dstY0);
            }

            for (const srcItem of overlapping) {
              dstCtx.drawImage(
                srcItem.source,
                srcItem.tx * TILE_SIZE,
                srcItem.ty * TILE_SIZE
              );
            }
            dstCtx.restore();

            if (isCanvasEmpty(dstCtx, TILE_SIZE, TILE_SIZE)) continue;

            const blob = await canvasToPngBlob(dstTileCanvas);
            if (!blob) continue;

            const key = makeTileDbKey(pageId, layerId, dstTx, dstTy);
            const rec: TileRecord = {
              key,
              boardId: pageId,
              layerId,
              tx: dstTx,
              ty: dstTy,
              blob,
              updatedAt: now,
            };
            toSave.push(rec);
            layerOutTiles.push(rec);
          }
        }

        if (layerOutTiles.length > 0) {
          newTilesByLayer.set(layerId, layerOutTiles);
        }
      } finally {
        for (const item of decodedMap.values()) {
          item.cleanup();
        }
        decodedMap.clear();
      }
    }

    const savedKeys = new Set(toSave.map((t) => t.key));
    const toDeleteKeys: string[] = [];
    for (const oldKey of oldKeys) {
      if (!savedKeys.has(oldKey)) {
        toDeleteKeys.push(oldKey);
      }
    }

    await adapter.savePageTilesBatch(book.id, pageId, toSave, toDeleteKeys);

    const nextGrid = page.grid
      ? options.mode === 'resample'
        ? {
            ...page.grid,
            spacing: Math.max(
              16,
              Math.min(160, Math.round(page.grid.spacing * uniformScale))
            ),
          }
        : page.grid
      : undefined;

    const thumbUrl = await renderThumbnailFromTiles(
      newW,
      newH,
      page.backgroundColor,
      page.layers,
      newTilesByLayer
    );

    const updatedPage = {
      ...page,
      grid: nextGrid,
      thumbnailDataUrl: thumbUrl || page.thumbnailDataUrl,
      updatedAt: now,
    };
    await adapter.savePage(updatedPage);

    if (pIdx === 0 && thumbUrl) {
      coverThumbnailUrl = thumbUrl;
    }

    await yieldToBrowser();
  }

  const nextDefaultGrid =
    options.mode === 'resample'
      ? {
          ...book.defaultGrid,
          spacing: Math.max(
            16,
            Math.min(160, Math.round(book.defaultGrid.spacing * uniformScale))
          ),
        }
      : book.defaultGrid;

  const updatedBook: SketchbookRecord = {
    ...book,
    pageWidth: newW,
    pageHeight: newH,
    sizePreset: options.newSizePreset,
    dpi: newDpi,
    resolutionScale: newScale,
    defaultGrid: nextDefaultGrid,
    coverThumbnailUrl,
    updatedAt: now,
  };
  await adapter.saveBook(updatedBook);

  return {
    updatedBook,
    dimensionsChanged: true,
    pagesProcessed: totalPages,
  };
}
