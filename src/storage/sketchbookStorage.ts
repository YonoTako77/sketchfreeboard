import {LayerId, TileRecord} from '../types/board';
import {
  SketchbookPageRecord,
  SketchbookRecord,
  SketchbookStorageKind,
  SketchbookStorageStatus,
  SketchbookWorkspaceMeta,
  normalizeSketchbookPage,
} from '../types/sketchbook';
import {makeTileDbKey} from './boardDb';

// File System Access API ambient typings (supported on Chromium Desktop)
interface FileSystemWritableLike {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemFileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableLike>;
}

interface FileSystemDirectoryHandleLike {
  kind: 'directory';
  name: string;
  getDirectoryHandle(
    name: string,
    options?: {create?: boolean}
  ): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(
    name: string,
    options?: {create?: boolean}
  ): Promise<FileSystemFileHandleLike>;
  removeEntry(name: string, options?: {recursive?: boolean}): Promise<void>;
  values(): AsyncIterableIterator<
    FileSystemFileHandleLike | FileSystemDirectoryHandleLike
  >;
  queryPermission?: (descriptor?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (descriptor?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<'granted' | 'denied' | 'prompt'>;
}

type WindowWithFsAccess = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'pictures';
  }) => Promise<FileSystemDirectoryHandleLike>;
};

export interface SketchbookStorageAdapter {
  readonly kind: SketchbookStorageKind;
  readonly directoryName: string | null;
  listBooks(): Promise<SketchbookRecord[]>;
  getBook(bookId: string): Promise<SketchbookRecord | null>;
  saveBook(book: SketchbookRecord): Promise<void>;
  deleteBook(bookId: string): Promise<void>;
  loadPage(
    bookId: string,
    pageId: string
  ): Promise<SketchbookPageRecord | null>;
  savePage(page: SketchbookPageRecord): Promise<void>;
  deletePage(bookId: string, pageId: string): Promise<void>;
  loadPageTiles(bookId: string, pageId: string): Promise<TileRecord[]>;
  savePageTilesBatch(
    bookId: string,
    pageId: string,
    toSave: TileRecord[],
    toDeleteKeys: string[]
  ): Promise<void>;
  loadWorkspaceMeta(): Promise<SketchbookWorkspaceMeta | null>;
  saveWorkspaceMeta(meta: SketchbookWorkspaceMeta): Promise<void>;
}

// ---------- Handle persistence DB (stores FileSystemDirectoryHandle across reloads) ----------

const HANDLE_DB_NAME = 'shirobook-fs-handles';
const HANDLE_DB_VERSION = 1;
const HANDLE_STORE = 'handles';
const ROOT_DIR_KEY = 'os-root-directory';

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(HANDLE_DB_NAME, HANDLE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HANDLE_STORE)) {
          db.createObjectStore(HANDLE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveSavedOsDirectoryHandle(
  handle: FileSystemDirectoryHandleLike | null
): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      if (handle) {
        tx.objectStore(HANDLE_STORE).put(handle, ROOT_DIR_KEY);
      } else {
        tx.objectStore(HANDLE_STORE).delete(ROOT_DIR_KEY);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function loadSavedOsDirectoryHandle(): Promise<FileSystemDirectoryHandleLike | null> {
  const db = await openHandleDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readonly');
      const req = tx.objectStore(HANDLE_STORE).get(ROOT_DIR_KEY);
      req.onsuccess = () =>
        resolve((req.result as FileSystemDirectoryHandleLike | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// ---------- Helper functions for FileSystemDirectoryHandle (shared by OS Folder & OPFS) ----------

function sanitizePathSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function tileFileName(layerId: LayerId, tx: number, ty: number): string {
  return `${sanitizePathSegment(layerId)}__${tx}__${ty}.png`;
}

function parseTileFileName(
  fileName: string
): {layerId: LayerId; tx: number; ty: number} | null {
  if (!fileName.endsWith('.png')) return null;
  const stem = fileName.slice(0, -4);
  const parts = stem.split('__');
  if (parts.length < 3) return null;
  const ty = Number(parts.pop());
  const tx = Number(parts.pop());
  const layerId = parts.join('__');
  if (!layerId || !Number.isInteger(tx) || !Number.isInteger(ty)) return null;
  return {layerId, tx, ty};
}

function parseTileDbKey(
  dbKey: string
): {layerId: LayerId; tx: number; ty: number} | null {
  const parts = dbKey.split(':');
  if (parts.length < 4) return null;
  const ty = Number(parts.pop());
  const tx = Number(parts.pop());
  const layerId = parts.pop() ?? '';
  if (!layerId || !Number.isInteger(tx) || !Number.isInteger(ty)) return null;
  return {layerId, tx, ty};
}

async function readJsonFile<T>(
  dir: FileSystemDirectoryHandleLike,
  name: string
): Promise<T | null> {
  try {
    const fileHandle = await dir.getFileHandle(name);
    const file = await fileHandle.getFile();
    const text = await file.text();
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function writeJsonFile(
  dir: FileSystemDirectoryHandleLike,
  name: string,
  data: unknown
): Promise<void> {
  const fileHandle = await dir.getFileHandle(name, {create: true});
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(data));
  await writable.close();
}

async function writeBlobFile(
  dir: FileSystemDirectoryHandleLike,
  name: string,
  blob: Blob
): Promise<void> {
  const fileHandle = await dir.getFileHandle(name, {create: true});
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

async function safeGetSubDir(
  parent: FileSystemDirectoryHandleLike,
  name: string,
  create: boolean
): Promise<FileSystemDirectoryHandleLike | null> {
  try {
    return await parent.getDirectoryHandle(name, {create});
  } catch {
    return null;
  }
}

/**
 * Shared FileSystemDirectoryHandle adapter used identically by:
 * 1) PC OS Local Folder (File System Access API: showDirectoryPicker)
 * 2) Tablet / Non-FS-Access Browser OPFS (navigator.storage.getDirectory)
 */
class DirectoryHandleSketchbookAdapter implements SketchbookStorageAdapter {
  public readonly kind: SketchbookStorageKind;
  public readonly directoryName: string | null;
  private readonly root: FileSystemDirectoryHandleLike;

  constructor(
    root: FileSystemDirectoryHandleLike,
    kind: SketchbookStorageKind,
    directoryName: string | null
  ) {
    this.root = root;
    this.kind = kind;
    this.directoryName = directoryName;
  }

  private async getBooksDir(
    create: boolean
  ): Promise<FileSystemDirectoryHandleLike | null> {
    return safeGetSubDir(this.root, 'books', create);
  }

  private async getBookDir(
    bookId: string,
    create: boolean
  ): Promise<FileSystemDirectoryHandleLike | null> {
    const booksDir = await this.getBooksDir(create);
    if (!booksDir) return null;
    return safeGetSubDir(booksDir, sanitizePathSegment(bookId), create);
  }

  private async getPageDir(
    bookId: string,
    pageId: string,
    create: boolean
  ): Promise<FileSystemDirectoryHandleLike | null> {
    const bookDir = await this.getBookDir(bookId, create);
    if (!bookDir) return null;
    const pagesDir = await safeGetSubDir(bookDir, 'pages', create);
    if (!pagesDir) return null;
    return safeGetSubDir(pagesDir, sanitizePathSegment(pageId), create);
  }

  public async loadWorkspaceMeta(): Promise<SketchbookWorkspaceMeta | null> {
    return readJsonFile<SketchbookWorkspaceMeta>(this.root, 'workspace.json');
  }

  public async saveWorkspaceMeta(meta: SketchbookWorkspaceMeta): Promise<void> {
    await writeJsonFile(this.root, 'workspace.json', meta);
  }

  public async listBooks(): Promise<SketchbookRecord[]> {
    const booksDir = await this.getBooksDir(false);
    if (!booksDir) return [];
    const results: SketchbookRecord[] = [];
    try {
      for await (const entry of booksDir.values()) {
        if (entry.kind !== 'directory') continue;
        const book = await readJsonFile<SketchbookRecord>(entry, 'book.json');
        if (book && typeof book.id === 'string') {
          results.push(book);
        }
      }
    } catch {
      // Ignore iteration errors
    }
    results.sort((a, b) => b.updatedAt - a.updatedAt);
    return results;
  }

  public async getBook(bookId: string): Promise<SketchbookRecord | null> {
    const bookDir = await this.getBookDir(bookId, false);
    if (!bookDir) return null;
    return readJsonFile<SketchbookRecord>(bookDir, 'book.json');
  }

  public async saveBook(book: SketchbookRecord): Promise<void> {
    const bookDir = await this.getBookDir(book.id, true);
    if (!bookDir) return;
    await writeJsonFile(bookDir, 'book.json', book);
  }

  public async deleteBook(bookId: string): Promise<void> {
    const booksDir = await this.getBooksDir(false);
    if (!booksDir) return;
    try {
      await booksDir.removeEntry(sanitizePathSegment(bookId), {
        recursive: true,
      });
    } catch {
      // Ignore if already deleted
    }
  }

  public async loadPage(
    bookId: string,
    pageId: string
  ): Promise<SketchbookPageRecord | null> {
    const pageDir = await this.getPageDir(bookId, pageId, false);
    if (!pageDir) return null;
    const raw = await readJsonFile<SketchbookPageRecord>(pageDir, 'page.json');
    if (!raw) return null;
    return normalizeSketchbookPage(raw, bookId);
  }

  public async savePage(page: SketchbookPageRecord): Promise<void> {
    const pageDir = await this.getPageDir(page.bookId, page.id, true);
    if (!pageDir) return;
    await writeJsonFile(pageDir, 'page.json', page);
  }

  public async deletePage(bookId: string, pageId: string): Promise<void> {
    const bookDir = await this.getBookDir(bookId, false);
    if (!bookDir) return;
    const pagesDir = await safeGetSubDir(bookDir, 'pages', false);
    if (!pagesDir) return;
    try {
      await pagesDir.removeEntry(sanitizePathSegment(pageId), {
        recursive: true,
      });
    } catch {
      // Ignore if already removed
    }
  }

  public async loadPageTiles(
    bookId: string,
    pageId: string
  ): Promise<TileRecord[]> {
    const pageDir = await this.getPageDir(bookId, pageId, false);
    if (!pageDir) return [];
    const tilesDir = await safeGetSubDir(pageDir, 'tiles', false);
    if (!tilesDir) return [];

    const records: TileRecord[] = [];
    try {
      for await (const entry of tilesDir.values()) {
        if (entry.kind !== 'file') continue;
        const parsed = parseTileFileName(entry.name);
        if (!parsed) continue;
        try {
          const file = await entry.getFile();
          records.push({
            key: makeTileDbKey(pageId, parsed.layerId, parsed.tx, parsed.ty),
            boardId: pageId,
            layerId: parsed.layerId,
            tx: parsed.tx,
            ty: parsed.ty,
            blob: file,
            updatedAt: file.lastModified || Date.now(),
          });
        } catch {
          // Skip unreadable tile
        }
      }
    } catch {
      // Ignore directory iteration errors
    }
    return records;
  }

  public async savePageTilesBatch(
    bookId: string,
    pageId: string,
    toSave: TileRecord[],
    toDeleteKeys: string[]
  ): Promise<void> {
    if (toSave.length === 0 && toDeleteKeys.length === 0) return;
    const pageDir = await this.getPageDir(bookId, pageId, true);
    if (!pageDir) return;
    const tilesDir = await safeGetSubDir(pageDir, 'tiles', true);
    if (!tilesDir) return;

    for (const delKey of toDeleteKeys) {
      const parsed = parseTileDbKey(delKey);
      if (!parsed) continue;
      try {
        await tilesDir.removeEntry(
          tileFileName(parsed.layerId, parsed.tx, parsed.ty)
        );
      } catch {
        // File already absent
      }
    }

    for (const tile of toSave) {
      await writeBlobFile(
        tilesDir,
        tileFileName(tile.layerId, tile.tx, tile.ty),
        tile.blob
      );
    }
  }
}

// ---------- Fallback IndexedDB Adapter (for restricted frames where OPFS is unavailable) ----------

const FALLBACK_DB_NAME = 'shirobook-fallback-db';
const FALLBACK_DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BOOKS = 'books';
const STORE_PAGES = 'pages';
const STORE_TILES = 'tiles';

class IndexedDbSketchbookAdapter implements SketchbookStorageAdapter {
  public readonly kind: SketchbookStorageKind = 'indexeddb';
  public readonly directoryName: string | null = null;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memMeta: SketchbookWorkspaceMeta | null = null;
  private memBooks = new Map<string, SketchbookRecord>();
  private memPages = new Map<string, SketchbookPageRecord>();
  private memTiles = new Map<string, TileRecord>();

  private open(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }
    this.dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(FALLBACK_DB_NAME, FALLBACK_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META);
          }
          if (!db.objectStoreNames.contains(STORE_BOOKS)) {
            db.createObjectStore(STORE_BOOKS, {keyPath: 'id'});
          }
          if (!db.objectStoreNames.contains(STORE_PAGES)) {
            const pageStore = db.createObjectStore(STORE_PAGES, {
              keyPath: 'id',
            });
            pageStore.createIndex('bookId', 'bookId', {unique: false});
          }
          if (!db.objectStoreNames.contains(STORE_TILES)) {
            const tileStore = db.createObjectStore(STORE_TILES, {
              keyPath: 'key',
            });
            tileStore.createIndex('boardId', 'boardId', {unique: false});
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  public async loadWorkspaceMeta(): Promise<SketchbookWorkspaceMeta | null> {
    const db = await this.open();
    if (!db) return this.memMeta;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get('workspace');
      req.onsuccess = () =>
        resolve((req.result as SketchbookWorkspaceMeta | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  }

  public async saveWorkspaceMeta(meta: SketchbookWorkspaceMeta): Promise<void> {
    const db = await this.open();
    if (!db) {
      this.memMeta = meta;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(meta, 'workspace');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public async listBooks(): Promise<SketchbookRecord[]> {
    const db = await this.open();
    if (!db) {
      return Array.from(this.memBooks.values()).sort(
        (a, b) => b.updatedAt - a.updatedAt
      );
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_BOOKS, 'readonly');
      const req = tx.objectStore(STORE_BOOKS).getAll();
      req.onsuccess = () => {
        const list = (req.result as SketchbookRecord[]) ?? [];
        list.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  }

  public async getBook(bookId: string): Promise<SketchbookRecord | null> {
    const db = await this.open();
    if (!db) return this.memBooks.get(bookId) ?? null;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_BOOKS, 'readonly');
      const req = tx.objectStore(STORE_BOOKS).get(bookId);
      req.onsuccess = () =>
        resolve((req.result as SketchbookRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  }

  public async saveBook(book: SketchbookRecord): Promise<void> {
    const db = await this.open();
    if (!db) {
      this.memBooks.set(book.id, book);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      tx.objectStore(STORE_BOOKS).put(book);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public async deleteBook(bookId: string): Promise<void> {
    const book = await this.getBook(bookId);
    if (book) {
      for (const pageId of book.pageIds) {
        await this.deletePage(bookId, pageId);
      }
    }
    const db = await this.open();
    if (!db) {
      this.memBooks.delete(bookId);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      tx.objectStore(STORE_BOOKS).delete(bookId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public async loadPage(
    bookId: string,
    pageId: string
  ): Promise<SketchbookPageRecord | null> {
    const db = await this.open();
    if (!db) {
      const found = this.memPages.get(pageId);
      return found ? normalizeSketchbookPage(found, bookId) : null;
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const req = tx.objectStore(STORE_PAGES).get(pageId);
      req.onsuccess = () => {
        const raw = req.result as SketchbookPageRecord | undefined;
        resolve(raw ? normalizeSketchbookPage(raw, bookId) : null);
      };
      req.onerror = () => resolve(null);
    });
  }

  public async savePage(page: SketchbookPageRecord): Promise<void> {
    const db = await this.open();
    if (!db) {
      this.memPages.set(page.id, page);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PAGES, 'readwrite');
      tx.objectStore(STORE_PAGES).put(page);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public async deletePage(_bookId: string, pageId: string): Promise<void> {
    const db = await this.open();
    if (!db) {
      this.memPages.delete(pageId);
      for (const [k, v] of this.memTiles.entries()) {
        if (v.boardId === pageId) this.memTiles.delete(k);
      }
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PAGES, STORE_TILES], 'readwrite');
      tx.objectStore(STORE_PAGES).delete(pageId);
      const tileStore = tx.objectStore(STORE_TILES);
      const idx = tileStore.index('boardId');
      const curReq = idx.openCursor(IDBKeyRange.only(pageId));
      curReq.onsuccess = () => {
        const cursor = curReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public async loadPageTiles(
    _bookId: string,
    pageId: string
  ): Promise<TileRecord[]> {
    const db = await this.open();
    if (!db) {
      return Array.from(this.memTiles.values()).filter(
        (t) => t.boardId === pageId
      );
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_TILES, 'readonly');
      const idx = tx.objectStore(STORE_TILES).index('boardId');
      const req = idx.getAll(IDBKeyRange.only(pageId));
      req.onsuccess = () => resolve((req.result as TileRecord[]) ?? []);
      req.onerror = () => resolve([]);
    });
  }

  public async savePageTilesBatch(
    _bookId: string,
    _pageId: string,
    toSave: TileRecord[],
    toDeleteKeys: string[]
  ): Promise<void> {
    if (toSave.length === 0 && toDeleteKeys.length === 0) return;
    const db = await this.open();
    if (!db) {
      for (const k of toDeleteKeys) this.memTiles.delete(k);
      for (const t of toSave) this.memTiles.set(t.key, t);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_TILES, 'readwrite');
      const store = tx.objectStore(STORE_TILES);
      for (const k of toDeleteKeys) store.delete(k);
      for (const t of toSave) store.put(t);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

// ---------- Hybrid Storage Manager (OS Folder on PC / OPFS on Tablet / IDB Fallback) ----------

export function supportsOsDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithFsAccess).showDirectoryPicker === 'function'
  );
}

async function createOpfsOrFallbackAdapter(): Promise<{
  adapter: SketchbookStorageAdapter;
  isPersistentStorageGranted: boolean | null;
}> {
  let persistentGranted: boolean | null = null;
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.persist === 'function'
  ) {
    try {
      persistentGranted = await navigator.storage.persist();
    } catch {
      persistentGranted = null;
    }
  }

  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.getDirectory === 'function'
  ) {
    try {
      const opfsRoot =
        (await navigator.storage.getDirectory()) as unknown as FileSystemDirectoryHandleLike;
      const appDir = await opfsRoot.getDirectoryHandle('shirobook-workspace', {
        create: true,
      });
      return {
        adapter: new DirectoryHandleSketchbookAdapter(appDir, 'opfs', null),
        isPersistentStorageGranted: persistentGranted,
      };
    } catch {
      // Fall through to IndexedDB fallback
    }
  }

  return {
    adapter: new IndexedDbSketchbookAdapter(),
    isPersistentStorageGranted: persistentGranted,
  };
}

export interface InitializedSketchbookStorage {
  adapter: SketchbookStorageAdapter;
  status: SketchbookStorageStatus;
  savedHandle: FileSystemDirectoryHandleLike | null;
}

export async function initializeSketchbookStorage(): Promise<InitializedSketchbookStorage> {
  const canPickOs = supportsOsDirectoryPicker();
  const savedHandle = canPickOs ? await loadSavedOsDirectoryHandle() : null;

  if (savedHandle && savedHandle.queryPermission) {
    try {
      const perm = await savedHandle.queryPermission({mode: 'readwrite'});
      if (perm === 'granted') {
        const adapter = new DirectoryHandleSketchbookAdapter(
          savedHandle,
          'fs-access',
          savedHandle.name
        );
        return {
          adapter,
          savedHandle,
          status: {
            kind: 'fs-access',
            label: `OSフォルダ直結: ${savedHandle.name}`,
            directoryName: savedHandle.name,
            supportsOsFolderPicker: canPickOs,
            needsPermissionReconnect: false,
            savedDirectoryName: savedHandle.name,
            isPersistentStorageGranted: true,
          },
        };
      }
    } catch {
      // Permission check failed; fall through to OPFS with reconnect prompt
    }
  }

  const {adapter, isPersistentStorageGranted} =
    await createOpfsOrFallbackAdapter();
  return {
    adapter,
    savedHandle,
    status: {
      kind: adapter.kind,
      label:
        adapter.kind === 'opfs'
          ? 'ブラウザ高速保存 (OPFS)'
          : 'ローカル保存 (IndexedDB)',
      directoryName: null,
      supportsOsFolderPicker: canPickOs,
      needsPermissionReconnect: Boolean(savedHandle),
      savedDirectoryName: savedHandle?.name ?? null,
      isPersistentStorageGranted,
    },
  };
}

export async function reconnectSavedOsDirectory(
  savedHandle: FileSystemDirectoryHandleLike | null
): Promise<InitializedSketchbookStorage | null> {
  if (!savedHandle || !savedHandle.requestPermission) return null;
  try {
    const perm = await savedHandle.requestPermission({mode: 'readwrite'});
    if (perm !== 'granted') return null;
    const adapter = new DirectoryHandleSketchbookAdapter(
      savedHandle,
      'fs-access',
      savedHandle.name
    );
    return {
      adapter,
      savedHandle,
      status: {
        kind: 'fs-access',
        label: `OSフォルダ直結: ${savedHandle.name}`,
        directoryName: savedHandle.name,
        supportsOsFolderPicker: true,
        needsPermissionReconnect: false,
        savedDirectoryName: savedHandle.name,
        isPersistentStorageGranted: true,
      },
    };
  } catch {
    return null;
  }
}

export async function pickAndConnectOsDirectory(
  migrateFromAdapter?: SketchbookStorageAdapter | null,
  onProgress?: (label: string) => void
): Promise<InitializedSketchbookStorage | null> {
  const picker = (window as WindowWithFsAccess).showDirectoryPicker;
  if (!picker) return null;

  let dirHandle: FileSystemDirectoryHandleLike;
  try {
    dirHandle = await picker({
      id: 'shirobook-workspace',
      mode: 'readwrite',
      startIn: 'documents',
    });
  } catch {
    return null;
  }

  await saveSavedOsDirectoryHandle(dirHandle);
  const nextAdapter = new DirectoryHandleSketchbookAdapter(
    dirHandle,
    'fs-access',
    dirHandle.name
  );

  // If connecting from OPFS/IDB and target OS folder has no books yet (or merging non-conflicting books), copy books over
  if (migrateFromAdapter && migrateFromAdapter.kind !== 'fs-access') {
    const sourceBooks = await migrateFromAdapter.listBooks();
    const existingTargetBooks = await nextAdapter.listBooks();
    const existingIds = new Set(existingTargetBooks.map((b) => b.id));
    for (let i = 0; i < sourceBooks.length; i++) {
      const book = sourceBooks[i];
      if (existingIds.has(book.id)) continue;
      onProgress?.(`OSフォルダへ移行中 (${i + 1}/${sourceBooks.length})...`);
      await nextAdapter.saveBook(book);
      for (const pageId of book.pageIds) {
        const page = await migrateFromAdapter.loadPage(book.id, pageId);
        if (page) {
          await nextAdapter.savePage(page);
        }
        const tiles = await migrateFromAdapter.loadPageTiles(book.id, pageId);
        if (tiles.length > 0) {
          await nextAdapter.savePageTilesBatch(book.id, pageId, tiles, []);
        }
      }
    }
  }

  return {
    adapter: nextAdapter,
    savedHandle: dirHandle,
    status: {
      kind: 'fs-access',
      label: `OSフォルダ直結: ${dirHandle.name}`,
      directoryName: dirHandle.name,
      supportsOsFolderPicker: true,
      needsPermissionReconnect: false,
      savedDirectoryName: dirHandle.name,
      isPersistentStorageGranted: true,
    },
  };
}

export async function disconnectOsDirectory(): Promise<InitializedSketchbookStorage> {
  await saveSavedOsDirectoryHandle(null);
  const {adapter, isPersistentStorageGranted} =
    await createOpfsOrFallbackAdapter();
  return {
    adapter,
    savedHandle: null,
    status: {
      kind: adapter.kind,
      label:
        adapter.kind === 'opfs'
          ? 'ブラウザ高速保存 (OPFS)'
          : 'ローカル保存 (IndexedDB)',
      directoryName: null,
      supportsOsFolderPicker: supportsOsDirectoryPicker(),
      needsPermissionReconnect: false,
      savedDirectoryName: null,
      isPersistentStorageGranted,
    },
  };
}
