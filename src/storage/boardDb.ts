import {
  BoardRecord,
  DEFAULT_CANVAS_BG,
  LayerId,
  TileRecord,
  createDefaultCamera,
  createNewBoard,
  normalizeLayersList,
} from '../types/board';
import {
  CustomBrushFolder,
  CustomBrushRecord,
  sanitizeCustomBrushFolder,
  sanitizeCustomBrushRecord,
} from '../types/customBrush';

const DB_NAME = 'shiroboard-offline-db';
const DB_VERSION = 3;
const STORE_BOARDS = 'boards';
const STORE_TILES = 'tiles';
const STORE_CUSTOM_BRUSHES = 'customBrushes';
const STORE_CUSTOM_BRUSH_FOLDERS = 'customBrushFolders';

// Fallback memory store if IndexedDB is blocked in a restricted environment
const memoryBoards = new Map<string, BoardRecord>();
const memoryTiles = new Map<string, TileRecord>();
const memoryCustomBrushes = new Map<string, CustomBrushRecord>();
const memoryCustomBrushFolders = new Map<string, CustomBrushFolder>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_BOARDS)) {
          const boardStore = db.createObjectStore(STORE_BOARDS, {keyPath: 'id'});
          boardStore.createIndex('updatedAt', 'updatedAt', {unique: false});
        }
        if (!db.objectStoreNames.contains(STORE_TILES)) {
          const tileStore = db.createObjectStore(STORE_TILES, {keyPath: 'key'});
          tileStore.createIndex('boardId', 'boardId', {unique: false});
        }
        if (!db.objectStoreNames.contains(STORE_CUSTOM_BRUSHES)) {
          const brushStore = db.createObjectStore(STORE_CUSTOM_BRUSHES, {
            keyPath: 'id',
          });
          brushStore.createIndex('sortOrder', 'sortOrder', {unique: false});
        }
        if (!db.objectStoreNames.contains(STORE_CUSTOM_BRUSH_FOLDERS)) {
          const folderStore = db.createObjectStore(STORE_CUSTOM_BRUSH_FOLDERS, {
            keyPath: 'id',
          });
          folderStore.createIndex('sortOrder', 'sortOrder', {unique: false});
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

export function makeTileDbKey(
  boardId: string,
  layerId: LayerId,
  tx: number,
  ty: number
): string {
  return `${boardId}:${layerId}:${tx}:${ty}`;
}

export async function listBoards(): Promise<BoardRecord[]> {
  const db = await openDb();
  if (!db) {
    return Array.from(memoryBoards.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );
  }

  return new Promise((resolve) => {
    const tx = db.transaction(STORE_BOARDS, 'readonly');
    const store = tx.objectStore(STORE_BOARDS);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = (req.result as BoardRecord[]).map(normalizeBoardRecord);
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => resolve([]);
  });
}

function normalizeBoardRecord(board: BoardRecord): BoardRecord {
  return {
    ...board,
    camera: board.camera ?? createDefaultCamera(),
    backgroundColor:
      typeof board.backgroundColor === 'string' &&
      board.backgroundColor.trim().length > 0
        ? board.backgroundColor
        : DEFAULT_CANVAS_BG,
    layers: normalizeLayersList(board.layers),
  };
}

export async function saveBoard(board: BoardRecord): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryBoards.set(board.id, board);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOARDS, 'readwrite');
    tx.objectStore(STORE_BOARDS).put(board);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteBoard(boardId: string): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryBoards.delete(boardId);
    for (const [key, tile] of memoryTiles.entries()) {
      if (tile.boardId === boardId) memoryTiles.delete(key);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOARDS, STORE_TILES], 'readwrite');
    tx.objectStore(STORE_BOARDS).delete(boardId);

    const tileStore = tx.objectStore(STORE_TILES);
    const idx = tileStore.index('boardId');
    const cursorReq = idx.openCursor(IDBKeyRange.only(boardId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteBoardLayerTiles(
  boardId: string,
  layerId: LayerId
): Promise<void> {
  const db = await openDb();
  if (!db) {
    for (const [key, tile] of memoryTiles.entries()) {
      if (tile.boardId === boardId && tile.layerId === layerId) {
        memoryTiles.delete(key);
      }
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TILES, 'readwrite');
    const tileStore = tx.objectStore(STORE_TILES);
    const idx = tileStore.index('boardId');
    const cursorReq = idx.openCursor(IDBKeyRange.only(boardId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        const rec = cursor.value as TileRecord;
        if (rec.layerId === layerId) {
          cursor.delete();
        }
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadBoardTiles(boardId: string): Promise<TileRecord[]> {
  const db = await openDb();
  if (!db) {
    return Array.from(memoryTiles.values()).filter(
      (t) => t.boardId === boardId
    );
  }

  return new Promise((resolve) => {
    const tx = db.transaction(STORE_TILES, 'readonly');
    const idx = tx.objectStore(STORE_TILES).index('boardId');
    const req = idx.getAll(IDBKeyRange.only(boardId));
    req.onsuccess = () => resolve(req.result as TileRecord[]);
    req.onerror = () => resolve([]);
  });
}

export async function saveTilesBatch(
  tilesToSave: TileRecord[],
  keysToDelete: string[]
): Promise<void> {
  if (tilesToSave.length === 0 && keysToDelete.length === 0) return;

  const db = await openDb();
  if (!db) {
    for (const tile of tilesToSave) {
      memoryTiles.set(tile.key, tile);
    }
    for (const key of keysToDelete) {
      memoryTiles.delete(key);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TILES, 'readwrite');
    const store = tx.objectStore(STORE_TILES);
    for (const tile of tilesToSave) {
      store.put(tile);
    }
    for (const key of keysToDelete) {
      store.delete(key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function duplicateBoard(
  sourceBoard: BoardRecord,
  newTitle: string
): Promise<BoardRecord> {
  const cloned = createNewBoard(newTitle, {
    resolutionScale:
      sourceBoard.resolutionScale === 1.5 || sourceBoard.resolutionScale === 2
        ? sourceBoard.resolutionScale
        : 1,
    dpi: sourceBoard.dpi,
  });
  cloned.camera = {...sourceBoard.camera};
  cloned.backgroundColor = sourceBoard.backgroundColor ?? DEFAULT_CANVAS_BG;
  cloned.grid = sourceBoard.grid ? {...sourceBoard.grid} : undefined;
  cloned.layers = sourceBoard.layers.map((l) => ({...l})) as BoardRecord['layers'];
  cloned.thumbnailDataUrl = sourceBoard.thumbnailDataUrl;

  const sourceTiles = await loadBoardTiles(sourceBoard.id);
  const newTiles: TileRecord[] = sourceTiles.map((tile) => ({
    ...tile,
    boardId: cloned.id,
    key: makeTileDbKey(cloned.id, tile.layerId, tile.tx, tile.ty),
    updatedAt: Date.now(),
  }));

  await saveBoard(cloned);
  await saveTilesBatch(newTiles, []);
  return cloned;
}

export async function loadAllTiles(): Promise<TileRecord[]> {
  const db = await openDb();
  if (!db) {
    return Array.from(memoryTiles.values());
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TILES, 'readonly');
    const req = tx.objectStore(STORE_TILES).getAll();
    req.onsuccess = () => resolve(req.result as TileRecord[]);
    req.onerror = () => reject(req.error);
  });
}

export async function importBoardsAndTiles(
  boards: BoardRecord[],
  tiles: TileRecord[],
  mode: 'merge' | 'replace'
): Promise<void> {
  const db = await openDb();
  if (!db) {
    if (mode === 'replace') {
      memoryBoards.clear();
      memoryTiles.clear();
    }
    for (const board of boards) {
      memoryBoards.set(board.id, normalizeBoardRecord(board));
    }
    for (const tile of tiles) {
      memoryTiles.set(tile.key, tile);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOARDS, STORE_TILES], 'readwrite');
    const boardStore = tx.objectStore(STORE_BOARDS);
    const tileStore = tx.objectStore(STORE_TILES);

    if (mode === 'replace') {
      boardStore.clear();
      tileStore.clear();
    }

    for (const board of boards) {
      boardStore.put(normalizeBoardRecord(board));
    }
    for (const tile of tiles) {
      tileStore.put(tile);
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function listCustomBrushes(): Promise<CustomBrushRecord[]> {
  const db = await openDb();
  if (!db) {
    return Array.from(memoryCustomBrushes.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
    );
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_CUSTOM_BRUSHES, 'readonly');
      const req = tx.objectStore(STORE_CUSTOM_BRUSHES).getAll();
      req.onsuccess = () => {
        const items = (req.result as unknown[]).map((r, idx) =>
          sanitizeCustomBrushRecord(r, idx)
        );
        items.sort(
          (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
        );
        resolve(items);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function saveCustomBrush(brush: CustomBrushRecord): Promise<void> {
  const sanitized = sanitizeCustomBrushRecord(brush);
  const db = await openDb();
  if (!db) {
    memoryCustomBrushes.set(sanitized.id, sanitized);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSHES, 'readwrite');
    tx.objectStore(STORE_CUSTOM_BRUSHES).put(sanitized);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveCustomBrushesBatch(
  brushes: readonly CustomBrushRecord[]
): Promise<void> {
  if (brushes.length === 0) return;
  const sanitized = brushes.map((b, idx) => sanitizeCustomBrushRecord(b, idx));
  const db = await openDb();
  if (!db) {
    for (const b of sanitized) {
      memoryCustomBrushes.set(b.id, b);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSHES, 'readwrite');
    const store = tx.objectStore(STORE_CUSTOM_BRUSHES);
    for (const b of sanitized) {
      store.put(b);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCustomBrush(brushId: string): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryCustomBrushes.delete(brushId);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSHES, 'readwrite');
    tx.objectStore(STORE_CUSTOM_BRUSHES).delete(brushId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCustomBrushesBatch(
  brushIds: readonly string[]
): Promise<void> {
  if (brushIds.length === 0) return;
  const uniqueIds = Array.from(new Set(brushIds));
  const db = await openDb();
  if (!db) {
    for (const id of uniqueIds) {
      memoryCustomBrushes.delete(id);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSHES, 'readwrite');
    const store = tx.objectStore(STORE_CUSTOM_BRUSHES);
    for (const id of uniqueIds) {
      store.delete(id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
}

export async function importCustomBrushesToDb(
  brushes: readonly CustomBrushRecord[],
  mode: 'merge' | 'replace'
): Promise<void> {
  const sanitized = brushes.map((b, idx) => sanitizeCustomBrushRecord(b, idx));
  const db = await openDb();
  if (!db) {
    if (mode === 'replace') {
      memoryCustomBrushes.clear();
    }
    for (const b of sanitized) {
      memoryCustomBrushes.set(b.id, b);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSHES, 'readwrite');
    const store = tx.objectStore(STORE_CUSTOM_BRUSHES);
    if (mode === 'replace') {
      store.clear();
    }
    for (const b of sanitized) {
      store.put(b);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
  });
}

export async function listCustomBrushFolders(): Promise<CustomBrushFolder[]> {
  const db = await openDb();
  if (!db) {
    return Array.from(memoryCustomBrushFolders.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
    );
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_CUSTOM_BRUSH_FOLDERS, 'readonly');
      const req = tx.objectStore(STORE_CUSTOM_BRUSH_FOLDERS).getAll();
      req.onsuccess = () => {
        const items = (req.result as unknown[]).map((r, idx) =>
          sanitizeCustomBrushFolder(r, idx)
        );
        items.sort(
          (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
        );
        resolve(items);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function saveCustomBrushFolder(
  folder: CustomBrushFolder
): Promise<void> {
  const sanitized = sanitizeCustomBrushFolder(folder);
  const db = await openDb();
  if (!db) {
    memoryCustomBrushFolders.set(sanitized.id, sanitized);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSH_FOLDERS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_BRUSH_FOLDERS).put(sanitized);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveCustomBrushFoldersBatch(
  folders: readonly CustomBrushFolder[]
): Promise<void> {
  if (folders.length === 0) return;
  const sanitized = folders.map((f, idx) => sanitizeCustomBrushFolder(f, idx));
  const db = await openDb();
  if (!db) {
    for (const f of sanitized) {
      memoryCustomBrushFolders.set(f.id, f);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSH_FOLDERS, 'readwrite');
    const store = tx.objectStore(STORE_CUSTOM_BRUSH_FOLDERS);
    for (const f of sanitized) {
      store.put(f);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCustomBrushFolder(
  folderId: string,
  mode: 'keep-brushes' | 'delete-brushes' = 'keep-brushes'
): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryCustomBrushFolders.delete(folderId);
    for (const [id, brush] of memoryCustomBrushes.entries()) {
      if (brush.folderId === folderId) {
        if (mode === 'delete-brushes') {
          memoryCustomBrushes.delete(id);
        } else {
          memoryCustomBrushes.set(id, {
            ...brush,
            folderId: null,
            updatedAt: Date.now(),
          });
        }
      }
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_CUSTOM_BRUSH_FOLDERS, STORE_CUSTOM_BRUSHES],
      'readwrite'
    );
    const folderStore = tx.objectStore(STORE_CUSTOM_BRUSH_FOLDERS);
    const brushStore = tx.objectStore(STORE_CUSTOM_BRUSHES);
    folderStore.delete(folderId);

    const req = brushStore.getAll();
    req.onsuccess = () => {
      const now = Date.now();
      for (const raw of req.result as unknown[]) {
        const brush = sanitizeCustomBrushRecord(raw);
        if (brush.folderId === folderId) {
          if (mode === 'delete-brushes') {
            brushStore.delete(brush.id);
          } else {
            brushStore.put({
              ...brush,
              folderId: null,
              updatedAt: now,
            });
          }
        }
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
  });
}

export async function importCustomBrushFoldersToDb(
  folders: readonly CustomBrushFolder[],
  mode: 'merge' | 'replace'
): Promise<void> {
  const sanitized = folders.map((f, idx) => sanitizeCustomBrushFolder(f, idx));
  const db = await openDb();
  if (!db) {
    if (mode === 'replace') {
      memoryCustomBrushFolders.clear();
    }
    for (const f of sanitized) {
      memoryCustomBrushFolders.set(f.id, f);
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_BRUSH_FOLDERS, 'readwrite');
    const store = tx.objectStore(STORE_CUSTOM_BRUSH_FOLDERS);
    if (mode === 'replace') {
      store.clear();
    }
    for (const f of sanitized) {
      store.put(f);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
  });
}



