import {LayerId, TileRecord} from '../types/board';
import {
  SketchbookPageRecord,
  SketchbookRecord,
  clampPageDimension,
  generatePageId,
  generateSketchbookId,
  normalizeSketchbookPage,
} from '../types/sketchbook';
import {makeTileDbKey} from './boardDb';
import {SketchbookStorageAdapter} from './sketchbookStorage';

const BOOK_ARCHIVE_MAGIC = 'SHIROBK1';
const HEADER_BYTES = 16; // 8 magic + 4 version + 4 manifestLength
const FORMAT_VERSION = 1;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_TILES = 150_000;

interface ArchiveTileEntry {
  pageIndex: number;
  layerId: LayerId;
  tx: number;
  ty: number;
  byteLength: number;
  mimeType: string;
  updatedAt: number;
}

interface SketchbookArchiveManifest {
  formatVersion: 1;
  exportedAt: number;
  book: SketchbookRecord;
  pages: SketchbookPageRecord[];
  tileEntries: ArchiveTileEntry[];
}

export async function exportSketchbookArchive(
  adapter: SketchbookStorageAdapter,
  book: SketchbookRecord
): Promise<{blob: Blob; fileName: string; pageCount: number; tileCount: number}> {
  const pages: SketchbookPageRecord[] = [];
  const tileEntries: ArchiveTileEntry[] = [];
  const blobs: Blob[] = [];

  for (let pIdx = 0; pIdx < book.pageIds.length; pIdx++) {
    const pageId = book.pageIds[pIdx];
    const page = await adapter.loadPage(book.id, pageId);
    if (!page) continue;
    pages.push(page);
    const tiles = await adapter.loadPageTiles(book.id, pageId);
    for (const tile of tiles) {
      if (!tile.blob || tile.blob.size === 0) continue;
      tileEntries.push({
        pageIndex: pages.length - 1,
        layerId: tile.layerId,
        tx: tile.tx,
        ty: tile.ty,
        byteLength: tile.blob.size,
        mimeType: tile.blob.type || 'image/png',
        updatedAt: tile.updatedAt || Date.now(),
      });
      blobs.push(tile.blob);
    }
  }

  const manifest: SketchbookArchiveManifest = {
    formatVersion: FORMAT_VERSION,
    exportedAt: Date.now(),
    book: {
      ...book,
      pageIds: pages.map((p) => p.id),
      lastOpenedPageId: pages.some((p) => p.id === book.lastOpenedPageId)
        ? book.lastOpenedPageId
        : pages[0]?.id ?? book.lastOpenedPageId,
    },
    pages,
    tileEntries,
  };

  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const headerBuf = new ArrayBuffer(HEADER_BYTES);
  const headerView = new DataView(headerBuf);
  const headerBytes = new Uint8Array(headerBuf);
  for (let i = 0; i < 8; i++) {
    headerBytes[i] = BOOK_ARCHIVE_MAGIC.charCodeAt(i);
  }
  headerView.setUint32(8, FORMAT_VERSION, true);
  headerView.setUint32(12, manifestBytes.byteLength, true);

  const archiveBlob = new Blob([headerBuf, manifestBytes, ...blobs], {
    type: 'application/octet-stream',
  });
  const safeTitle = book.title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 48);
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const fileName = `${safeTitle || 'sketchbook'}_${dateStamp}.shirobook`;

  return {
    blob: archiveBlob,
    fileName,
    pageCount: pages.length,
    tileCount: tileEntries.length,
  };
}

export async function importSketchbookArchive(
  adapter: SketchbookStorageAdapter,
  file: File
): Promise<{book: SketchbookRecord; pageCount: number}> {
  if (file.size < HEADER_BYTES) {
    throw new Error('ファイル形式が正しくありません（.shirobook 非対応）');
  }
  const headerBuf = await file.slice(0, HEADER_BYTES).arrayBuffer();
  const headerBytes = new Uint8Array(headerBuf);
  const magic = String.fromCharCode(...headerBytes.slice(0, 8));
  if (magic !== BOOK_ARCHIVE_MAGIC) {
    throw new Error('ShiroBook 形式（.shirobook）のファイルではありません');
  }

  const view = new DataView(headerBuf);
  const version = view.getUint32(8, true);
  const manifestLength = view.getUint32(12, true);
  if (version !== FORMAT_VERSION) {
    throw new Error(`未対応のファイルバージョンです (v${version})`);
  }
  if (
    manifestLength === 0 ||
    manifestLength > MAX_MANIFEST_BYTES ||
    HEADER_BYTES + manifestLength > file.size
  ) {
    throw new Error('ブック情報の読み込みに失敗しました');
  }

  const manifestText = await file
    .slice(HEADER_BYTES, HEADER_BYTES + manifestLength)
    .text();
  const manifest = JSON.parse(manifestText) as SketchbookArchiveManifest;
  if (
    !manifest.book ||
    !Array.isArray(manifest.pages) ||
    !Array.isArray(manifest.tileEntries) ||
    manifest.tileEntries.length > MAX_TILES
  ) {
    throw new Error('ブック構造が破損しています');
  }

  const now = Date.now();
  const newBookId = generateSketchbookId();
  const remappedPages: SketchbookPageRecord[] = manifest.pages.map((p) => {
    const normalized = normalizeSketchbookPage(p, newBookId);
    return {
      ...normalized,
      id: generatePageId(),
      bookId: newBookId,
      updatedAt: now,
    };
  });

  if (remappedPages.length === 0) {
    throw new Error('ページが含まれていないブックです');
  }

  const newBook: SketchbookRecord = {
    ...manifest.book,
    id: newBookId,
    title: manifest.book.title?.trim() || '読み込んだスケッチブック',
    pageWidth: clampPageDimension(manifest.book.pageWidth),
    pageHeight: clampPageDimension(manifest.book.pageHeight),
    pageIds: remappedPages.map((p) => p.id),
    lastOpenedPageId: remappedPages[0].id,
    createdAt: now,
    updatedAt: now,
  };

  await adapter.saveBook(newBook);
  for (const page of remappedPages) {
    await adapter.savePage(page);
  }

  // Group tile entries by pageIndex and extract lazily with File.slice
  let offset = HEADER_BYTES + manifestLength;
  const pageTileBuckets = new Map<number, TileRecord[]>();
  for (const entry of manifest.tileEntries) {
    const start = offset;
    const end = start + entry.byteLength;
    offset = end;
    if (end > file.size) {
      throw new Error('タイルデータが途中で切れています');
    }
    const targetPage = remappedPages[entry.pageIndex];
    if (!targetPage) continue;
    const blob = file.slice(start, end, entry.mimeType || 'image/png');
    const rec: TileRecord = {
      key: makeTileDbKey(targetPage.id, entry.layerId, entry.tx, entry.ty),
      boardId: targetPage.id,
      layerId: entry.layerId,
      tx: entry.tx,
      ty: entry.ty,
      blob,
      updatedAt: entry.updatedAt || now,
    };
    const bucket = pageTileBuckets.get(entry.pageIndex);
    if (bucket) bucket.push(rec);
    else pageTileBuckets.set(entry.pageIndex, [rec]);
  }

  for (const [pageIdx, tiles] of pageTileBuckets.entries()) {
    const targetPage = remappedPages[pageIdx];
    if (!targetPage || tiles.length === 0) continue;
    await adapter.savePageTilesBatch(newBook.id, targetPage.id, tiles, []);
  }

  return {book: newBook, pageCount: remappedPages.length};
}
