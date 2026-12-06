import {ClipboardSelectionData} from '../engine/InfiniteCanvasEngine';
import {Point2D, WorldBounds} from '../engine/cameraMath';
import {
  SelectionRegion,
  createSelectionRegion,
} from '../engine/selectionMath';

const SHARED_CLIPBOARD_DB_NAME = 'shiro-shared-clipboard-db';
const SHARED_CLIPBOARD_DB_VERSION = 1;
const SHARED_CLIPBOARD_STORE = 'entries';
const SHARED_CLIPBOARD_KEY = 'latest';
const SHARED_CLIPBOARD_CHANNEL = 'shiro-shared-clipboard-v1';
const SHARED_CLIPBOARD_PING_KEY = 'shiro-shared-clipboard-ping-v1';

const MAX_EXTERNAL_IMAGE_BYTES = 30 * 1024 * 1024; // 30 MiB guard
const MAX_CLIPBOARD_CANVAS_DIM = 2400;

interface StoredClipboardRecord {
  id: string;
  pngBlob: Blob;
  sourceBounds: WorldBounds;
  originCenter: Point2D;
  baseRegion: SelectionRegion;
  sourceBoardId: string;
  sourceTitle?: string;
  sourceMode?: 'board' | 'sketchbook' | 'external';
  sourceWidthPx: number;
  sourceHeightPx: number;
  sourceLayerCount: number;
  wasCut: boolean;
  previewDataUrl: string;
  copiedAt: number;
}

export type SharedClipboardSyncEvent =
  | {type: 'updated'; copiedAt: number; senderId: string}
  | {type: 'cleared'; clearedAt: number; senderId: string};

const TAB_SENDER_ID = `tab-${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2, 8)}`;

let dbPromise: Promise<IDBDatabase | null> | null = null;
let sharedChannel: BroadcastChannel | null = null;

/**
 * Tracks the last transparent PNG written by this tab to the OS clipboard so
 * pressing Cmd/Ctrl+V inside the same session prefers our richer internal
 * selection data (preserving polygon shape & source metadata) rather than
 * misidentifying our own PNG as an external image.
 */
let lastWrittenOsPngMeta: {
  byteLength: number;
  width: number;
  height: number;
  copiedAt: number;
} | null = null;

function openClipboardDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(
        SHARED_CLIPBOARD_DB_NAME,
        SHARED_CLIPBOARD_DB_VERSION
      );
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SHARED_CLIPBOARD_STORE)) {
          db.createObjectStore(SHARED_CLIPBOARD_STORE, {keyPath: 'id'});
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function getBroadcastChannel(): BroadcastChannel | null {
  if (sharedChannel) return sharedChannel;
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    sharedChannel = new BroadcastChannel(SHARED_CLIPBOARD_CHANNEL);
    return sharedChannel;
  } catch {
    return null;
  }
}

function notifySiblingTabs(event: SharedClipboardSyncEvent): void {
  try {
    getBroadcastChannel()?.postMessage(event);
  } catch {
    // Ignore BroadcastChannel errors
  }
  try {
    window.localStorage.setItem(
      SHARED_CLIPBOARD_PING_KEY,
      JSON.stringify(event)
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

function createPreviewDataUrl(canvas: HTMLCanvasElement): string {
  const maxThumb = 96;
  const scale = Math.min(
    1,
    maxThumb / Math.max(1, canvas.width, canvas.height)
  );
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const thumb = document.createElement('canvas');
  thumb.width = w;
  thumb.height = h;
  const ctx = thumb.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, w, h);
  try {
    return thumb.toDataURL('image/png');
  } catch {
    return '';
  }
}

async function decodeBlobToCanvas(
  blob: Blob,
  maxDim = MAX_CLIPBOARD_CANVAS_DIM
): Promise<HTMLCanvasElement | null> {
  if (blob.size <= 0 || blob.size > MAX_EXTERNAL_IMAGE_BYTES) {
    return null;
  }

  // Prefer createImageBitmap when available (fast, off-main-thread decoding)
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob);
      const srcW = Math.max(1, bitmap.width);
      const srcH = Math.max(1, bitmap.height);
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d', {willReadFrequently: true});
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, dstW, dstH);
      return canvas;
    } catch {
      // Fall through to HTMLImageElement decoder
    } finally {
      bitmap?.close();
    }
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const srcW = Math.max(1, img.naturalWidth || img.width);
        const srcH = Math.max(1, img.naturalHeight || img.height);
        const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
        const dstW = Math.max(1, Math.round(srcW * scale));
        const dstH = Math.max(1, Math.round(srcH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = dstW;
        canvas.height = dstH;
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, dstW, dstH);
        resolve(canvas);
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Best-effort write of the selection transparent PNG into the OS clipboard
 * so standalone apps / other origins / external tools can receive it.
 */
async function writePngBlobToOsClipboard(
  pngBlob: Blob,
  width: number,
  height: number,
  copiedAt: number
): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return false;
  }
  try {
    const item = new ClipboardItem({'image/png': pngBlob});
    await navigator.clipboard.write([item]);
    lastWrittenOsPngMeta = {
      byteLength: pngBlob.size,
      width,
      height,
      copiedAt,
    };
    return true;
  } catch {
    return false;
  }
}

export function isLikelySelfWrittenOsClipboardImage(
  fileSize: number,
  currentClipboardCopiedAt?: number | null
): boolean {
  if (!lastWrittenOsPngMeta) return false;
  if (
    typeof currentClipboardCopiedAt === 'number' &&
    lastWrittenOsPngMeta.copiedAt !== currentClipboardCopiedAt
  ) {
    return false;
  }
  return lastWrittenOsPngMeta.byteLength === fileSize;
}

/**
 * Persists a ClipboardSelectionData to IndexedDB (shared across boards, books,
 * modes, reloads, and same-origin tabs), broadcasts sync, and writes PNG to OS clipboard.
 */
export async function saveSharedClipboard(
  data: ClipboardSelectionData,
  options?: {writeToOsClipboard?: boolean}
): Promise<void> {
  const pngBlob = await canvasToPngBlob(data.sourceCanvas);
  if (!pngBlob) return;

  const shouldWriteOs = options?.writeToOsClipboard !== false;

  const record: StoredClipboardRecord = {
    id: SHARED_CLIPBOARD_KEY,
    pngBlob,
    sourceBounds: {...data.sourceBounds},
    originCenter: {...data.originCenter},
    baseRegion: {
      shape: data.baseRegion.shape,
      worldPoints: data.baseRegion.worldPoints.map((pt) => ({
        x: pt.x,
        y: pt.y,
      })),
      bounds: {...data.baseRegion.bounds},
    },
    sourceBoardId: data.sourceBoardId,
    sourceTitle: data.sourceTitle,
    sourceMode: data.sourceMode,
    sourceWidthPx: data.sourceWidthPx,
    sourceHeightPx: data.sourceHeightPx,
    sourceLayerCount: data.sourceLayerCount,
    wasCut: data.wasCut,
    previewDataUrl: data.previewDataUrl,
    copiedAt: data.copiedAt,
  };

  const dbTask = (async () => {
    const db = await openClipboardDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(SHARED_CLIPBOARD_STORE, 'readwrite');
        tx.objectStore(SHARED_CLIPBOARD_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
    notifySiblingTabs({
      type: 'updated',
      copiedAt: data.copiedAt,
      senderId: TAB_SENDER_ID,
    });
  })();

  const osTask = shouldWriteOs
    ? writePngBlobToOsClipboard(
        pngBlob,
        data.sourceCanvas.width,
        data.sourceCanvas.height,
        data.copiedAt
      )
    : Promise.resolve(false);

  await Promise.all([dbTask, osTask]);
}

/**
 * Loads the latest persisted shared clipboard selection from IndexedDB.
 */
export async function loadSharedClipboard(): Promise<ClipboardSelectionData | null> {
  const db = await openClipboardDb();
  if (!db) return null;

  const record = await new Promise<StoredClipboardRecord | null>((resolve) => {
    try {
      const tx = db.transaction(SHARED_CLIPBOARD_STORE, 'readonly');
      const req = tx
        .objectStore(SHARED_CLIPBOARD_STORE)
        .get(SHARED_CLIPBOARD_KEY);
      req.onsuccess = () =>
        resolve((req.result as StoredClipboardRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  if (!record || !(record.pngBlob instanceof Blob)) {
    return null;
  }

  const canvas = await decodeBlobToCanvas(record.pngBlob);
  if (!canvas) return null;

  return {
    sourceCanvas: canvas,
    sourceBounds: {...record.sourceBounds},
    originCenter: {...record.originCenter},
    baseRegion: {
      shape: record.baseRegion.shape,
      worldPoints: record.baseRegion.worldPoints.map((pt) => ({
        x: pt.x,
        y: pt.y,
      })),
      bounds: {...record.baseRegion.bounds},
    },
    sourceBoardId: record.sourceBoardId,
    sourceTitle: record.sourceTitle,
    sourceMode: record.sourceMode,
    sourceWidthPx:
      typeof record.sourceWidthPx === 'number' && record.sourceWidthPx > 0
        ? record.sourceWidthPx
        : canvas.width,
    sourceHeightPx:
      typeof record.sourceHeightPx === 'number' && record.sourceHeightPx > 0
        ? record.sourceHeightPx
        : canvas.height,
    sourceLayerCount: Math.max(1, record.sourceLayerCount || 1),
    wasCut: Boolean(record.wasCut),
    previewDataUrl: record.previewDataUrl || createPreviewDataUrl(canvas),
    copiedAt: record.copiedAt || Date.now(),
  };
}

/**
 * Clears the persisted shared clipboard and notifies sibling tabs.
 */
export async function clearSharedClipboard(): Promise<void> {
  lastWrittenOsPngMeta = null;
  const db = await openClipboardDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(SHARED_CLIPBOARD_STORE, 'readwrite');
        tx.objectStore(SHARED_CLIPBOARD_STORE).delete(SHARED_CLIPBOARD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  notifySiblingTabs({
    type: 'cleared',
    clearedAt: Date.now(),
    senderId: TAB_SENDER_ID,
  });
}

/**
 * Subscribes to cross-tab updates/clears via BroadcastChannel + localStorage ping.
 */
export function subscribeSharedClipboard(
  onEvent: (event: SharedClipboardSyncEvent) => void
): () => void {
  const handleEvent = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const evt = raw as Partial<SharedClipboardSyncEvent>;
    if (evt.senderId === TAB_SENDER_ID) return;
    if (evt.type === 'updated' && typeof evt.copiedAt === 'number') {
      onEvent({
        type: 'updated',
        copiedAt: evt.copiedAt,
        senderId: evt.senderId ?? '',
      });
    } else if (evt.type === 'cleared' && typeof evt.clearedAt === 'number') {
      onEvent({
        type: 'cleared',
        clearedAt: evt.clearedAt,
        senderId: evt.senderId ?? '',
      });
    }
  };

  const bc = getBroadcastChannel();
  const onBcMessage = (e: MessageEvent) => handleEvent(e.data);
  if (bc) {
    bc.addEventListener('message', onBcMessage);
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key !== SHARED_CLIPBOARD_PING_KEY || !e.newValue) return;
    try {
      handleEvent(JSON.parse(e.newValue));
    } catch {
      // Ignore malformed storage ping
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    if (bc) {
      bc.removeEventListener('message', onBcMessage);
    }
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Decodes an external image Blob (e.g., from OS clipboard paste or standalone PWA)
 * into a ClipboardSelectionData ready for beginPasteTransform.
 */
export async function decodeImageBlobToClipboardData(
  blob: Blob,
  sourceTitle = 'OSクリップボード'
): Promise<ClipboardSelectionData | null> {
  const canvas = await decodeBlobToCanvas(blob, MAX_CLIPBOARD_CANVAS_DIM);
  if (!canvas) return null;

  const w = Math.max(1, canvas.width);
  const h = Math.max(1, canvas.height);
  const sourceBounds: WorldBounds = {
    minX: 0,
    minY: 0,
    maxX: w,
    maxY: h,
  };
  const originCenter: Point2D = {
    x: w * 0.5,
    y: h * 0.5,
  };
  const rectPoints: Point2D[] = [
    {x: 0, y: 0},
    {x: w, y: 0},
    {x: w, y: h},
    {x: 0, y: h},
  ];
  const baseRegion = createSelectionRegion('rect', rectPoints) ?? {
    shape: 'rect' as const,
    worldPoints: rectPoints,
    bounds: sourceBounds,
  };

  return {
    sourceCanvas: canvas,
    sourceBounds,
    originCenter,
    baseRegion,
    sourceBoardId: '__external_os_clipboard__',
    sourceTitle,
    sourceMode: 'external',
    sourceWidthPx: w,
    sourceHeightPx: h,
    sourceLayerCount: 1,
    wasCut: false,
    previewDataUrl: createPreviewDataUrl(canvas),
    copiedAt: Date.now(),
  };
}

/**
 * Attempts to read an image directly from the OS clipboard via the Async Clipboard API.
 * Used for explicit touch/menu paste actions (e.g., iPad / cross-PWA pasting without keyboard).
 */
export async function readOsClipboardImageBlob(): Promise<
  | {status: 'ok'; blob: Blob}
  | {status: 'empty'}
  | {status: 'unsupported'}
  | {status: 'denied'}
> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.read !== 'function'
  ) {
    return {status: 'unsupported'};
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const preferredType =
        item.types.find((t) => t === 'image/png') ??
        item.types.find((t) => t.startsWith('image/'));
      if (preferredType) {
        const blob = await item.getType(preferredType);
        if (blob && blob.size > 0) {
          return {status: 'ok', blob};
        }
      }
    }
    return {status: 'empty'};
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      return {status: 'denied'};
    }
    return {status: 'empty'};
  }
}
