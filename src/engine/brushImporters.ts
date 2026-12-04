import {
  CustomBrushFolder,
  CustomBrushRecord,
  MAX_BRUSH_TIP_DIM,
  MAX_CUSTOM_BRUSH_FOLDERS,
  ParsedBrushImportCandidate,
  ParsedBrushImportResult,
  createDefaultStampSettings,
  createNewCustomBrush,
  generateCustomBrushId,
  sanitizeCustomBrushFolder,
  sanitizeCustomBrushRecord,
} from '../types/customBrush';
import {clamp} from './cameraMath';
import {
  canvasToPngBlob,
  decodeBlobToCanvas,
  normalizeImageToBrushMaskCanvas,
  renderTipMaskPreviewDataUrl,
} from './customBrushEngine';

const MAX_IMPORT_FILE_BYTES = 120 * 1024 * 1024; // 120 MiB guard
const MAX_CANDIDATES_PER_FILE = 120;
const MAX_TIP_SOURCE_PIXELS = 4096 * 4096;

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').trim() || 'インポートブラシ';
}

function makeTempId(prefix: string, idx: number): string {
  return `${prefix}-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Scales a grayscale Uint8Array alpha buffer (0..255) into a white-RGB alpha mask canvas
 * capped at MAX_BRUSH_TIP_DIM so rendering stays fast on all devices.
 */
function grayscaleAlphaToMaskCanvas(
  alphaPixels: Uint8Array,
  width: number,
  height: number
): HTMLCanvasElement {
  const src = document.createElement('canvas');
  src.width = width;
  src.height = height;
  const sCtx = src.getContext('2d')!;
  const img = sCtx.createImageData(width, height);
  const d = img.data;
  const count = Math.min(alphaPixels.length, width * height);
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    d[p] = 255;
    d[p + 1] = 255;
    d[p + 2] = 255;
    d[p + 3] = alphaPixels[i];
  }
  sCtx.putImageData(img, 0, 0);

  if (width <= MAX_BRUSH_TIP_DIM && height <= MAX_BRUSH_TIP_DIM) {
    return src;
  }
  const scale = MAX_BRUSH_TIP_DIM / Math.max(width, height);
  const nw = Math.max(1, Math.round(width * scale));
  const nh = Math.max(1, Math.round(height * scale));
  const dst = document.createElement('canvas');
  dst.width = nw;
  dst.height = nh;
  const dCtx = dst.getContext('2d')!;
  dCtx.imageSmoothingEnabled = true;
  dCtx.imageSmoothingQuality = 'high';
  dCtx.drawImage(src, 0, 0, nw, nh);
  return dst;
}

// ============================================================================
// 1) Photoshop ABR Parser (v1/v2 + v6..v10 8BIM samp & desc)
// ============================================================================

function decodePackBitsRows(
  bytes: Uint8Array,
  startOffset: number,
  width: number,
  height: number,
  depth: number
): {alpha: Uint8Array; endOffset: number} | null {
  const bytesPerPixel = depth === 16 ? 2 : 1;
  const rowByteWidth = width * bytesPerPixel;
  const rowLengthsEnd = startOffset + height * 2;
  if (rowLengthsEnd > bytes.byteLength) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rowLengths = new Uint16Array(height);
  for (let r = 0; r < height; r++) {
    rowLengths[r] = view.getUint16(startOffset + r * 2, false);
  }

  let cursor = rowLengthsEnd;
  const alpha = new Uint8Array(width * height);
  const rowBuf = bytesPerPixel === 2 ? new Uint8Array(rowByteWidth) : null;

  for (let r = 0; r < height; r++) {
    const compLen = rowLengths[r];
    if (cursor + compLen > bytes.byteLength) {
      return null;
    }
    const rowEnd = cursor + compLen;
    let outIdx = 0;

    while (cursor < rowEnd && outIdx < rowByteWidth) {
      let n = bytes[cursor++];
      if (n > 127) n -= 256;

      if (n >= 0 && n <= 127) {
        const count = n + 1;
        for (let i = 0; i < count && cursor < rowEnd; i++) {
          const val = bytes[cursor++];
          if (outIdx < rowByteWidth) {
            if (rowBuf) {
              rowBuf[outIdx] = val;
            } else {
              alpha[r * width + outIdx] = val;
            }
            outIdx++;
          }
        }
      } else if (n >= -127 && n <= -1) {
        const count = -n + 1;
        if (cursor >= rowEnd) break;
        const val = bytes[cursor++];
        for (let i = 0; i < count; i++) {
          if (outIdx < rowByteWidth) {
            if (rowBuf) {
              rowBuf[outIdx] = val;
            } else {
              alpha[r * width + outIdx] = val;
            }
            outIdx++;
          }
        }
      }
      // n === -128 is a PackBits no-op
    }
    cursor = rowEnd;

    if (rowBuf) {
      const dstBase = r * width;
      for (let x = 0; x < width; x++) {
        // High byte of big-endian 16-bit grayscale
        alpha[dstBase + x] = rowBuf[x * 2];
      }
    }
  }

  return {alpha, endOffset: cursor};
}

interface AbrSampleEntry {
  uuid: string;
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
}

interface AbrDescriptorBrush {
  name: string;
  sampledDataUuid?: string;
  diameter?: number;
  spacing?: number;
  angleDeg?: number;
  roundness?: number;
  hardness?: number;
  scatter?: number;
  scatterCount?: number;
  angleJitter?: number;
  sizeJitter?: number;
  opacityJitter?: number;
  flipX?: boolean;
  flipY?: boolean;
  angleFollow?: boolean;
}

function readAscii(bytes: Uint8Array, offset: number, len: number): string {
  let s = '';
  const end = Math.min(bytes.length, offset + len);
  for (let i = offset; i < end; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function readUtf16Be(bytes: Uint8Array, offset: number, charCount: number): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let out = '';
  for (let i = 0; i < charCount; i++) {
    const pos = offset + i * 2;
    if (pos + 2 > bytes.byteLength) break;
    const code = view.getUint16(pos, false);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * Minimal Photoshop Action Descriptor ('desc' block) reader for extracting
 * brush preset names, spacing, angle, roundness, hardness, scatter, and UUID links.
 */
class PsDescriptorReader {
  private view: DataView;
  private bytes: Uint8Array;
  public offset: number;

  constructor(bytes: Uint8Array, startOffset = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = startOffset;
  }

  private ensure(n: number): boolean {
    return this.offset + n <= this.bytes.byteLength;
  }

  private readUint32(): number {
    if (!this.ensure(4)) throw new Error('EOF');
    const v = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return v;
  }

  private readInt32(): number {
    if (!this.ensure(4)) throw new Error('EOF');
    const v = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return v;
  }

  private readFloat64(): number {
    if (!this.ensure(8)) throw new Error('EOF');
    const v = this.view.getFloat64(this.offset, false);
    this.offset += 8;
    return v;
  }

  private readUnicodeString(): string {
    const len = this.readUint32();
    if (len > 4096 || !this.ensure(len * 2)) throw new Error('Invalid string');
    const str = readUtf16Be(this.bytes, this.offset, len);
    this.offset += len * 2;
    return str;
  }

  private readClassId(): string {
    const len = this.readUint32();
    const byteLen = len === 0 ? 4 : len;
    if (byteLen > 512 || !this.ensure(byteLen)) throw new Error('Invalid key');
    const str = readAscii(this.bytes, this.offset, byteLen);
    this.offset += byteLen;
    return str;
  }

  public readDescriptor(): Record<string, unknown> {
    this.readUnicodeString(); // class name
    this.readClassId(); // class id
    const count = this.readUint32();
    if (count > 2048) throw new Error('Invalid descriptor count');
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < count; i++) {
      const key = this.readClassId();
      obj[key] = this.readOsTypeValue();
    }
    return obj;
  }

  private readOsTypeValue(): unknown {
    if (!this.ensure(4)) throw new Error('EOF');
    const type = readAscii(this.bytes, this.offset, 4);
    this.offset += 4;

    switch (type) {
      case 'Objc':
      case 'GlbO':
        return this.readDescriptor();
      case 'VlLs': {
        const count = this.readUint32();
        if (count > 4096) throw new Error('Invalid list');
        const list: unknown[] = [];
        for (let i = 0; i < count; i++) {
          list.push(this.readOsTypeValue());
        }
        return list;
      }
      case 'doub':
        return this.readFloat64();
      case 'UntF': {
        const unit = readAscii(this.bytes, this.offset, 4);
        this.offset += 4;
        const value = this.readFloat64();
        return {unit, value};
      }
      case 'TEXT':
        return this.readUnicodeString();
      case 'enum': {
        const enumType = this.readClassId();
        const enumVal = this.readClassId();
        return {enumType, enumVal};
      }
      case 'long':
        return this.readInt32();
      case 'comp':
        this.offset += 8;
        return 0;
      case 'bool': {
        if (!this.ensure(1)) throw new Error('EOF');
        return this.bytes[this.offset++] !== 0;
      }
      case 'type':
      case 'GlbC':
        this.readUnicodeString();
        return this.readClassId();
      case 'alis':
      case 'tdta': {
        const len = this.readUint32();
        if (!this.ensure(len)) throw new Error('Invalid raw data');
        const slice = this.bytes.subarray(this.offset, this.offset + len);
        this.offset += len;
        return slice;
      }
      case 'obj ': {
        const count = this.readUint32();
        for (let i = 0; i < count; i++) {
          const refType = readAscii(this.bytes, this.offset, 4);
          this.offset += 4;
          if (refType === 'prop') {
            this.readUnicodeString();
            this.readClassId();
            this.readClassId();
          } else if (refType === 'Clss') {
            this.readUnicodeString();
            this.readClassId();
          } else if (refType === 'Enmr') {
            this.readUnicodeString();
            this.readClassId();
            this.readClassId();
            this.readClassId();
          } else if (refType === 'rele') {
            this.readUnicodeString();
            this.readClassId();
            this.readUint32();
          } else if (refType === 'Idnt' || refType === 'indx') {
            this.readUint32();
          } else if (refType === 'name') {
            this.readUnicodeString();
          }
        }
        return null;
      }
      default:
        throw new Error(`Unsupported OSType: ${type}`);
    }
  }
}

function readUntFNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val === 'object' && 'value' in val) {
    const n = (val as {value?: unknown}).value;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return undefined;
}

function extractAbrDescriptors(descBlock: Uint8Array): AbrDescriptorBrush[] {
  const results: AbrDescriptorBrush[] = [];
  if (descBlock.length < 24) return results;

  // 'desc' block begins with 4-byte descriptor version (usually 16) followed by root Objc
  const candidateOffsets = [4, 0, 22, 26];
  let root: Record<string, unknown> | null = null;
  for (const off of candidateOffsets) {
    try {
      const reader = new PsDescriptorReader(descBlock, off);
      root = reader.readDescriptor();
      if (root && typeof root === 'object') break;
    } catch {
      root = null;
    }
  }
  if (!root) return results;

  const brushList = root['Brsh'];
  if (!Array.isArray(brushList)) return results;

  for (const item of brushList) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const name =
      typeof entry['Nm  '] === 'string' && entry['Nm  '].trim().length > 0
        ? entry['Nm  '].trim()
        : '';
    const brsh = (
      entry['Brsh'] && typeof entry['Brsh'] === 'object' ? entry['Brsh'] : {}
    ) as Record<string, unknown>;

    const sampledDataUuid =
      typeof brsh['sampledData'] === 'string'
        ? brsh['sampledData'].trim()
        : undefined;
    const diameter = readUntFNumber(brsh['Dmtr']);
    const spacingPct = readUntFNumber(brsh['Spcn']);
    const angleDeg = readUntFNumber(brsh['Angl']);
    const roundnessPct = readUntFNumber(brsh['Rndn']);
    const hardnessPct = readUntFNumber(brsh['Hrdn']);
    const flipX = typeof brsh['flipX'] === 'boolean' ? brsh['flipX'] : undefined;
    const flipY = typeof brsh['flipY'] === 'boolean' ? brsh['flipY'] : undefined;

    let scatter: number | undefined;
    let scatterCount: number | undefined;
    if (entry['useScatter'] === true) {
      const sc = readUntFNumber(entry['Sctr']);
      if (sc !== undefined) scatter = clamp(sc / 100, 0, 3);
      const cnt = readUntFNumber(entry['Cnt ']);
      if (cnt !== undefined) scatterCount = clamp(Math.round(cnt), 1, 8);
    }

    let sizeJitter: number | undefined;
    let angleJitter: number | undefined;
    let angleFollow: boolean | undefined;
    if (entry['useTipDynamics'] === true) {
      const szVr = entry['szVr'] as Record<string, unknown> | undefined;
      if (szVr) {
        const j = readUntFNumber(szVr['jitter']);
        if (j !== undefined) sizeJitter = clamp(j / 100, 0, 1);
      }
      const angDyn = entry['angleDynamics'] as Record<string, unknown> | undefined;
      if (angDyn) {
        const j = readUntFNumber(angDyn['jitter']);
        if (j !== undefined) angleJitter = clamp(j / 100, 0, 1);
        const ctrl = angDyn['bVTy'];
        if (ctrl === 6) {
          // 6 = Direction in Photoshop
          angleFollow = true;
        }
      }
    }

    let opacityJitter: number | undefined;
    if (entry['usePaintDynamics'] === true) {
      const opDyn = entry['opVr'] as Record<string, unknown> | undefined;
      if (opDyn) {
        const j = readUntFNumber(opDyn['jitter']);
        if (j !== undefined) opacityJitter = clamp(j / 100, 0, 1);
      }
    }

    results.push({
      name,
      sampledDataUuid,
      diameter,
      spacing: spacingPct !== undefined ? clamp(spacingPct / 100, 0.03, 3) : undefined,
      angleDeg,
      roundness:
        roundnessPct !== undefined ? clamp(roundnessPct / 100, 0.1, 1) : undefined,
      hardness:
        hardnessPct !== undefined ? clamp(hardnessPct / 100, 0, 1) : undefined,
      scatter,
      scatterCount,
      angleJitter,
      sizeJitter,
      opacityJitter,
      flipX,
      flipY,
      angleFollow,
    });
  }

  return results;
}

function tryDecodeSampEntryAt(
  entryBytes: Uint8Array,
  boundsOffset: number
): {width: number; height: number; canvas: HTMLCanvasElement} | null {
  if (boundsOffset + 19 > entryBytes.byteLength) return null;
  const view = new DataView(
    entryBytes.buffer,
    entryBytes.byteOffset,
    entryBytes.byteLength
  );
  const top = view.getInt32(boundsOffset, false);
  const left = view.getInt32(boundsOffset + 4, false);
  const bottom = view.getInt32(boundsOffset + 8, false);
  const right = view.getInt32(boundsOffset + 12, false);
  const depth = view.getUint16(boundsOffset + 16, false);
  const compression = entryBytes[boundsOffset + 18];

  const width = right - left;
  const height = bottom - top;
  if (
    width <= 0 ||
    height <= 0 ||
    width > 4096 ||
    height > 4096 ||
    width * height > MAX_TIP_SOURCE_PIXELS
  ) {
    return null;
  }
  if (depth !== 8 && depth !== 16) return null;
  if (compression !== 0 && compression !== 1) return null;

  const dataStart = boundsOffset + 19;
  if (compression === 0) {
    const bytesPerPixel = depth === 16 ? 2 : 1;
    const needed = width * height * bytesPerPixel;
    if (dataStart + needed > entryBytes.byteLength) return null;
    const alpha = new Uint8Array(width * height);
    if (bytesPerPixel === 1) {
      alpha.set(entryBytes.subarray(dataStart, dataStart + needed));
    } else {
      for (let i = 0; i < width * height; i++) {
        alpha[i] = entryBytes[dataStart + i * 2];
      }
    }
    return {
      width,
      height,
      canvas: grayscaleAlphaToMaskCanvas(alpha, width, height),
    };
  }

  const decoded = decodePackBitsRows(entryBytes, dataStart, width, height, depth);
  if (!decoded) return null;
  return {
    width,
    height,
    canvas: grayscaleAlphaToMaskCanvas(decoded.alpha, width, height),
  };
}

function parseAbrV6Samples(
  sampBlock: Uint8Array,
  minorVersion: number
): AbrSampleEntry[] {
  const samples: AbrSampleEntry[] = [];
  const view = new DataView(
    sampBlock.buffer,
    sampBlock.byteOffset,
    sampBlock.byteLength
  );

  let pos = 0;
  while (pos + 4 <= sampBlock.byteLength && samples.length < MAX_CANDIDATES_PER_FILE) {
    const entryLen = view.getUint32(pos, false);
    pos += 4;
    if (entryLen <= 0 || pos + entryLen > sampBlock.byteLength) break;

    const entryBytes = sampBlock.subarray(pos, pos + entryLen);
    // Advance to next 4-byte aligned entry
    const padded = (entryLen + 3) & ~3;
    pos += padded;

    if (entryBytes.length < 48) continue;

    // Sample ID is stored as a Pascal string (1-byte length + ASCII UUID)
    const idLen = entryBytes[0];
    let uuid = '';
    let afterId = 1;
    if (idLen > 0 && idLen <= 64 && 1 + idLen < entryBytes.length) {
      uuid = readAscii(entryBytes, 1, idLen).replace(/\0/g, '').trim();
      afterId = 1 + idLen;
    }

    // Standard offsets:
    // v6.1: afterId + 10 (or 47 from start)
    // v6.2: afterId + 264 (or 301 from start)
    const candidateOffsets =
      minorVersion === 1
        ? [afterId + 10, 47, afterId + 264, 301]
        : [afterId + 264, 301, afterId + 10, 47];

    let decoded: {width: number; height: number; canvas: HTMLCanvasElement} | null =
      null;
    for (const off of candidateOffsets) {
      decoded = tryDecodeSampEntryAt(entryBytes, off);
      if (decoded) break;
    }

    if (decoded) {
      samples.push({
        uuid,
        width: decoded.width,
        height: decoded.height,
        canvas: decoded.canvas,
      });
    }
  }

  return samples;
}

function parseAbrV1V2(
  bytes: Uint8Array,
  version: number,
  baseName: string
): ParsedBrushImportCandidate[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 4) return [];
  const count = view.getUint16(2, false);
  let pos = 4;
  const candidates: ParsedBrushImportCandidate[] = [];

  for (let i = 0; i < count && pos + 6 <= bytes.byteLength; i++) {
    if (candidates.length >= MAX_CANDIDATES_PER_FILE) break;
    const brushType = view.getUint16(pos, false);
    const brushSize = view.getUint32(pos + 2, false);
    pos += 6;
    if (pos + brushSize > bytes.byteLength) break;
    const entryEnd = pos + brushSize;

    if (brushType === 1 && brushSize >= 14) {
      // Computed round brush
      const spacingPct = view.getUint16(pos + 4, false);
      const diameter = view.getUint16(pos + 6, false);
      const roundnessPct = view.getUint16(pos + 8, false);
      const angleDeg = view.getInt16(pos + 10, false);
      const hardnessPct = view.getUint16(pos + 12, false);

      const brush = createNewCustomBrush({
        name: `${baseName} #${candidates.length + 1}`,
        engineKind: 'stamp',
        sourceFormat: 'abr',
        size: clamp(Math.round(diameter || 24), 2, 160),
        stamp: {
          tipKind: 'round',
          spacing: clamp((spacingPct || 20) / 100, 0.03, 3),
          roundness: clamp((roundnessPct || 100) / 100, 0.1, 1),
          baseAngleDeg: ((angleDeg % 360) + 360) % 360,
          hardness: clamp((hardnessPct || 80) / 100, 0, 1),
        },
      });
      candidates.push({
        tempId: makeTempId('abr', candidates.length),
        brush,
        tipCanvas: null,
        grainCanvas: null,
        tipPreviewUrl: null,
        sourceLabel: `ABR v${version}`,
        resolutionLabel: '丸型プロシージャル',
        notes: [],
        selected: true,
      });
    } else if (brushType === 2 && brushSize > 32) {
      // Sampled brush
      let cur = pos + 4; // skip misc
      const spacingPct = view.getUint16(cur, false);
      cur += 2;

      let brushName = `${baseName} #${candidates.length + 1}`;
      if (version === 2 && cur + 4 <= entryEnd) {
        const nameChars = view.getUint32(cur, false);
        cur += 4;
        if (nameChars > 0 && nameChars < 256 && cur + nameChars * 2 <= entryEnd) {
          const decodedName = readUtf16Be(bytes, cur, nameChars).trim();
          if (decodedName) brushName = decodedName;
          cur += nameChars * 2;
        }
      }

      cur += 1; // antialias
      cur += 8; // short bounds (top, left, bottom, right int16)
      if (cur + 19 <= entryEnd) {
        const top = view.getInt32(cur, false);
        const left = view.getInt32(cur + 4, false);
        const bottom = view.getInt32(cur + 8, false);
        const right = view.getInt32(cur + 12, false);
        const depth = view.getUint16(cur + 16, false);
        const compression = bytes[cur + 18];
        cur += 19;

        const w = right - left;
        const h = bottom - top;
        if (
          w > 0 &&
          h > 0 &&
          w <= 4096 &&
          h <= 4096 &&
          w * h <= MAX_TIP_SOURCE_PIXELS
        ) {
          let alpha: Uint8Array | null = null;
          if (compression === 0 && cur + w * h <= entryEnd) {
            alpha = bytes.slice(cur, cur + w * h);
          } else if (compression === 1) {
            const dec = decodePackBitsRows(bytes, cur, w, h, depth || 8);
            if (dec) alpha = dec.alpha;
          }

          if (alpha) {
            const tipCanvas = grayscaleAlphaToMaskCanvas(alpha, w, h);
            const brush = createNewCustomBrush({
              name: brushName.slice(0, 48),
              engineKind: 'stamp',
              sourceFormat: 'abr',
              size: clamp(Math.round(Math.max(w, h) * 0.35), 4, 140),
              stamp: {
                tipKind: 'image',
                spacing: clamp((spacingPct || 20) / 100, 0.03, 3),
                angleMode: 'fixed',
              },
            });
            candidates.push({
              tempId: makeTempId('abr', candidates.length),
              brush,
              tipCanvas,
              grainCanvas: null,
              tipPreviewUrl: renderTipMaskPreviewDataUrl(tipCanvas),
              sourceLabel: `ABR v${version}`,
              resolutionLabel: `${w}×${h}`,
              notes: [],
              selected: true,
            });
          }
        }
      }
    }

    pos = entryEnd;
  }

  return candidates;
}

async function parseAbrFile(
  buffer: ArrayBuffer,
  fileName: string
): Promise<ParsedBrushImportCandidate[]> {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 12) {
    throw new Error('ABR ファイルのデータが短すぎます');
  }

  const view = new DataView(buffer);
  const majorVersion = view.getUint16(0, false);
  const minorVersion = view.getUint16(2, false);
  const baseName = stripExtension(fileName);

  if (majorVersion === 1 || majorVersion === 2) {
    const out = parseAbrV1V2(bytes, majorVersion, baseName);
    if (out.length === 0) {
      throw new Error('ABR ファイル内に読み込めるブラシが見つかりませんでした');
    }
    return out;
  }

  if (majorVersion < 6 || majorVersion > 10) {
    throw new Error(
      `非対応の ABR バージョン（v${majorVersion}.${minorVersion}）です`
    );
  }

  let sampBlock: Uint8Array | null = null;
  let descBlock: Uint8Array | null = null;
  let pos = 4;

  while (pos + 12 <= bytes.byteLength) {
    const sig = readAscii(bytes, pos, 4);
    if (sig !== '8BIM') {
      // Scan forward slightly in case of non-standard padding between 8BIM chunks
      let found = -1;
      for (let probe = pos + 1; probe < Math.min(bytes.byteLength - 12, pos + 16); probe++) {
        if (readAscii(bytes, probe, 4) === '8BIM') {
          found = probe;
          break;
        }
      }
      if (found === -1) break;
      pos = found;
    }

    const key = readAscii(bytes, pos + 4, 4);
    const len = view.getUint32(pos + 8, false);
    pos += 12;
    if (pos + len > bytes.byteLength) break;

    if (key === 'samp') {
      sampBlock = bytes.subarray(pos, pos + len);
    } else if (key === 'desc') {
      descBlock = bytes.subarray(pos, pos + len);
    }

    // 8BIM blocks are padded to 4-byte boundaries (some writers pad to 2 bytes; loop recovery handles both)
    const nextPos = pos + ((len + 3) & ~3);
    pos = nextPos <= bytes.byteLength ? nextPos : pos + len;
  }

  const samples = sampBlock ? parseAbrV6Samples(sampBlock, minorVersion) : [];
  const descriptors = descBlock ? extractAbrDescriptors(descBlock) : [];

  const sampleByUuid = new Map<string, AbrSampleEntry>();
  for (const s of samples) {
    if (s.uuid) sampleByUuid.set(s.uuid, s);
  }

  const candidates: ParsedBrushImportCandidate[] = [];
  const usedSampleUuids = new Set<string>();

  // 1) Pair descriptors with sampled tips first (preserves brush names & dynamics)
  for (let i = 0; i < descriptors.length && candidates.length < MAX_CANDIDATES_PER_FILE; i++) {
    const desc = descriptors[i];
    const matchedSample = desc.sampledDataUuid
      ? sampleByUuid.get(desc.sampledDataUuid)
      : undefined;

    if (matchedSample) {
      usedSampleUuids.add(matchedSample.uuid);
    }

    const hasSample = Boolean(matchedSample);
    const brushName =
      desc.name || `${baseName} #${candidates.length + 1}`;
    const brush = createNewCustomBrush({
      name: brushName.slice(0, 48),
      engineKind: 'stamp',
      sourceFormat: 'abr',
      size: clamp(
        Math.round(
          desc.diameter ??
            (matchedSample ? Math.max(matchedSample.width, matchedSample.height) * 0.3 : 24)
        ),
        2,
        160
      ),
      stamp: {
        tipKind: hasSample ? 'image' : 'round',
        spacing: desc.spacing ?? 0.18,
        hardness: desc.hardness ?? 0.85,
        roundness: desc.roundness ?? 1,
        baseAngleDeg:
          desc.angleDeg !== undefined
            ? ((desc.angleDeg % 360) + 360) % 360
            : 0,
        angleMode: desc.angleFollow ? 'follow' : 'fixed',
        angleJitter: desc.angleJitter ?? 0,
        sizeJitter: desc.sizeJitter ?? 0,
        opacityJitter: desc.opacityJitter ?? 0,
        scatter: desc.scatter ?? 0,
        scatterCount: desc.scatterCount ?? 1,
        flipXRandom: Boolean(desc.flipX),
        flipYRandom: Boolean(desc.flipY),
      },
    });

    candidates.push({
      tempId: makeTempId('abr', candidates.length),
      brush,
      tipCanvas: matchedSample ? matchedSample.canvas : null,
      grainCanvas: null,
      tipPreviewUrl: matchedSample
        ? renderTipMaskPreviewDataUrl(matchedSample.canvas)
        : null,
      sourceLabel: `ABR v${majorVersion}.${minorVersion}`,
      resolutionLabel: matchedSample
        ? `${matchedSample.width}×${matchedSample.height}`
        : '丸型プロシージャル',
      notes: [],
      selected: true,
    });
  }

  // 2) Emit any remaining unmatched sampled brush tips directly so nothing is dropped
  for (const s of samples) {
    if (candidates.length >= MAX_CANDIDATES_PER_FILE) break;
    if (s.uuid && usedSampleUuids.has(s.uuid)) continue;

    const brush = createNewCustomBrush({
      name: `${baseName} #${candidates.length + 1}`.slice(0, 48),
      engineKind: 'stamp',
      sourceFormat: 'abr',
      size: clamp(Math.round(Math.max(s.width, s.height) * 0.3), 4, 140),
      stamp: {
        tipKind: 'image',
        spacing: 0.16,
        angleMode: 'fixed',
      },
    });
    candidates.push({
      tempId: makeTempId('abr', candidates.length),
      brush,
      tipCanvas: s.canvas,
      grainCanvas: null,
      tipPreviewUrl: renderTipMaskPreviewDataUrl(s.canvas),
      sourceLabel: `ABR v${majorVersion}.${minorVersion}`,
      resolutionLabel: `${s.width}×${s.height}`,
      notes: [],
      selected: true,
    });
  }

  if (candidates.length === 0) {
    throw new Error(
      'ABR ファイル内に読み込めるブラシデータが見つかりませんでした'
    );
  }

  return candidates;
}

// ============================================================================
// 2) Pure-TS ZIP Reader (DecompressionStream 'deflate-raw') + Binary Plist
//    for Procreate .brush / .brushset
// ============================================================================

interface ZipEntryRecord {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function parseZipDirectory(buffer: ArrayBuffer): ZipEntryRecord[] {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Locate End of Central Directory (PK\x05\x06) scanning backwards from EOF
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ZIP アーカイブ構造が見つかりませんでした');
  }

  const cdCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntryRecord[] = [];
  let pos = cdOffset;

  for (let i = 0; i < cdCount && pos + 46 <= bytes.byteLength; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

async function extractZipEntryBytes(
  buffer: ArrayBuffer,
  entry: ZipEntryRecord
): Promise<Uint8Array> {
  const view = new DataView(buffer);
  const off = entry.localHeaderOffset;
  if (off + 30 > buffer.byteLength || view.getUint32(off, true) !== 0x04034b50) {
    throw new Error('ZIP ローカルヘッダが破損しています');
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.byteLength) {
    throw new Error('ZIP エントリが途中で途切れています');
  }

  const rawSlice = new Uint8Array(buffer, dataStart, entry.compressedSize);
  if (entry.compressionMethod === 0) {
    return rawSlice.slice();
  }
  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error(
        'このブラウザ環境では ZIP 展開（DecompressionStream）に対応していません'
      );
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([rawSlice]).stream().pipeThrough(ds);
    const outBuf = await new Response(stream).arrayBuffer();
    return new Uint8Array(outBuf);
  }
  throw new Error(`未対応の ZIP 圧縮方式（${entry.compressionMethod}）です`);
}

interface BplistUid {
  __bplistUid: number;
}

function readBigEndianUInt(
  bytes: Uint8Array,
  offset: number,
  byteCount: number
): number {
  let value = 0;
  for (let i = 0; i < byteCount; i++) {
    value = value * 256 + bytes[offset + i];
  }
  return value;
}

/**
 * Pure TypeScript Apple Binary Plist (bplist00) parser for Procreate Brush.archive & brushset.plist.
 */
function parseBinaryPlist(bytes: Uint8Array): unknown {
  if (bytes.byteLength < 40 || readAscii(bytes, 0, 6) !== 'bplist') {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const trailerOffset = bytes.byteLength - 32;
  const offsetIntSize = bytes[trailerOffset + 6];
  const objectRefSize = bytes[trailerOffset + 7];
  const numObjects = readBigEndianUInt(bytes, trailerOffset + 8, 8);
  const topObject = readBigEndianUInt(bytes, trailerOffset + 16, 8);
  const offsetTableOffset = readBigEndianUInt(bytes, trailerOffset + 24, 8);

  if (
    numObjects <= 0 ||
    numObjects > 200_000 ||
    offsetTableOffset + numObjects * offsetIntSize > trailerOffset
  ) {
    return null;
  }

  const offsets = new Array<number>(numObjects);
  for (let i = 0; i < numObjects; i++) {
    offsets[i] = readBigEndianUInt(
      bytes,
      offsetTableOffset + i * offsetIntSize,
      offsetIntSize
    );
  }

  const cache = new Map<number, unknown>();

  const parseObject = (objIdx: number, depth = 0): unknown => {
    if (depth > 64 || objIdx < 0 || objIdx >= numObjects) return null;
    if (cache.has(objIdx)) return cache.get(objIdx);

    const pos = offsets[objIdx];
    if (pos >= bytes.byteLength) return null;
    const marker = bytes[pos];
    const kind = (marker & 0xf0) >> 4;
    const info = marker & 0x0f;

    const readLen = (): {len: number; dataStart: number} => {
      if (info !== 0x0f) {
        return {len: info, dataStart: pos + 1};
      }
      const intMarker = bytes[pos + 1];
      const intBytes = 1 << (intMarker & 0x0f);
      const len = readBigEndianUInt(bytes, pos + 2, intBytes);
      return {len, dataStart: pos + 2 + intBytes};
    };

    let result: unknown = null;

    if (kind === 0x0) {
      if (info === 0x08) result = false;
      else if (info === 0x09) result = true;
      else result = null;
    } else if (kind === 0x1) {
      const byteLen = 1 << info;
      if (byteLen <= 8) {
        result = readBigEndianUInt(bytes, pos + 1, byteLen);
      }
    } else if (kind === 0x2) {
      const byteLen = 1 << info;
      if (byteLen === 4) {
        result = view.getFloat32(pos + 1, false);
      } else if (byteLen === 8) {
        result = view.getFloat64(pos + 1, false);
      }
    } else if (kind === 0x3) {
      result = view.getFloat64(pos + 1, false);
    } else if (kind === 0x4) {
      const {len, dataStart} = readLen();
      result = bytes.subarray(dataStart, dataStart + len);
    } else if (kind === 0x5) {
      const {len, dataStart} = readLen();
      result = readAscii(bytes, dataStart, len);
    } else if (kind === 0x6) {
      const {len, dataStart} = readLen();
      result = readUtf16Be(bytes, dataStart, len);
    } else if (kind === 0x8) {
      const byteLen = info + 1;
      result = {
        __bplistUid: readBigEndianUInt(bytes, pos + 1, byteLen),
      } as BplistUid;
    } else if (kind === 0xa || kind === 0xc) {
      const {len, dataStart} = readLen();
      const arr: unknown[] = [];
      cache.set(objIdx, arr);
      for (let i = 0; i < len; i++) {
        const ref = readBigEndianUInt(
          bytes,
          dataStart + i * objectRefSize,
          objectRefSize
        );
        arr.push(parseObject(ref, depth + 1));
      }
      return arr;
    } else if (kind === 0xd) {
      const {len, dataStart} = readLen();
      const dict: Record<string, unknown> = {};
      cache.set(objIdx, dict);
      const valTableStart = dataStart + len * objectRefSize;
      for (let i = 0; i < len; i++) {
        const keyRef = readBigEndianUInt(
          bytes,
          dataStart + i * objectRefSize,
          objectRefSize
        );
        const valRef = readBigEndianUInt(
          bytes,
          valTableStart + i * objectRefSize,
          objectRefSize
        );
        const keyVal = parseObject(keyRef, depth + 1);
        const valObj = parseObject(valRef, depth + 1);
        if (typeof keyVal === 'string') {
          dict[keyVal] = valObj;
        }
      }
      return dict;
    }

    cache.set(objIdx, result);
    return result;
  };

  return parseObject(topObject, 0);
}

function resolveNsKeyedArchiverRoot(plist: unknown): Record<string, unknown> | null {
  if (!plist || typeof plist !== 'object') return null;
  const top = plist as Record<string, unknown>;
  const objects = top['$objects'];
  if (!Array.isArray(objects)) return top;

  const topMap = top['$top'] as Record<string, unknown> | undefined;
  const rootRef = topMap?.['root'] as BplistUid | undefined;
  const rootIdx = rootRef?.__bplistUid ?? 1;
  const rawRoot = objects[rootIdx];
  if (!rawRoot || typeof rawRoot !== 'object') return null;

  const resolved: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawRoot as Record<string, unknown>)) {
    if (v && typeof v === 'object' && '__bplistUid' in v) {
      const uid = (v as BplistUid).__bplistUid;
      const target = objects[uid];
      resolved[k] = target === '$null' ? null : target;
    } else {
      resolved[k] = v;
    }
  }
  return resolved;
}

function numOrUndef(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

async function parseProcreateArchive(
  buffer: ArrayBuffer,
  fileName: string
): Promise<ParsedBrushImportResult> {
  const entries = parseZipDirectory(buffer);
  const byLowerName = new Map<string, ZipEntryRecord>();
  for (const e of entries) {
    byLowerName.set(e.name.toLowerCase(), e);
  }

  // Group into folders (single .brush uses root '', .brushset uses '<uuid>/...')
  const folderPrefixes = new Set<string>();
  for (const e of entries) {
    const clean = e.name.replace(/^\.\//, '');
    const lower = clean.toLowerCase();
    if (
      lower.endsWith('brush.archive') ||
      lower.endsWith('shape.png') ||
      lower.endsWith('grain.png')
    ) {
      const slash = clean.lastIndexOf('/');
      folderPrefixes.add(slash >= 0 ? clean.slice(0, slash + 1) : '');
    }
  }

  // Respect brushset.plist ordering & set name if present
  let orderedFolders = Array.from(folderPrefixes);
  let brushsetName: string | null = null;
  const brushsetPlistEntry = byLowerName.get('brushset.plist');
  if (brushsetPlistEntry) {
    try {
      const plistBytes = await extractZipEntryBytes(buffer, brushsetPlistEntry);
      const parsed = parseBinaryPlist(plistBytes) as Record<string, unknown> | null;
      if (
        parsed &&
        typeof parsed['name'] === 'string' &&
        parsed['name'].trim().length > 0
      ) {
        brushsetName = parsed['name'].trim().slice(0, 32);
      }
      if (parsed && Array.isArray(parsed['brushes'])) {
        const orderIds = parsed['brushes'].filter(
          (v): v is string => typeof v === 'string'
        );
        const orderMap = new Map<string, number>();
        orderIds.forEach((id, idx) => orderMap.set(`${id}/`, idx));
        orderedFolders.sort((a, b) => {
          const ia = orderMap.get(a) ?? 99999;
          const ib = orderMap.get(b) ?? 99999;
          return ia - ib;
        });
      }
    } catch {
      // Fallback to directory order
    }
  }

  const baseName = stripExtension(fileName);
  const candidates: ParsedBrushImportCandidate[] = [];

  for (let i = 0; i < orderedFolders.length && candidates.length < MAX_CANDIDATES_PER_FILE; i++) {
    const prefix = orderedFolders[i];
    const archiveEntry = byLowerName.get(`${prefix}brush.archive`.toLowerCase());
    const shapeEntry = byLowerName.get(`${prefix}shape.png`.toLowerCase());
    const grainEntry = byLowerName.get(`${prefix}grain.png`.toLowerCase());

    let props: Record<string, unknown> = {};
    if (archiveEntry) {
      try {
        const rawArchive = await extractZipEntryBytes(buffer, archiveEntry);
        const plist = parseBinaryPlist(rawArchive);
        props = resolveNsKeyedArchiverRoot(plist) ?? {};
      } catch {
        props = {};
      }
    }

    let tipCanvas: HTMLCanvasElement | null = null;
    let tipResLabel: string | null = null;
    if (shapeEntry) {
      try {
        const pngBytes = await extractZipEntryBytes(buffer, shapeEntry);
        const rawCanvas = await decodeBlobToCanvas(
          new Blob([new Uint8Array(pngBytes)], {type: 'image/png'})
        );
        // Procreate Shape.png is white-on-black grayscale (invert flag optional)
        const invertedShape = Boolean(props['shapeInverted']);
        tipCanvas = normalizeImageToBrushMaskCanvas(rawCanvas, {
          forceOpaqueLuminance: true,
          invert: invertedShape,
        });
        tipResLabel = `${tipCanvas.width}×${tipCanvas.height}`;
      } catch {
        tipCanvas = null;
      }
    }

    let grainCanvas: HTMLCanvasElement | null = null;
    if (grainEntry) {
      try {
        const pngBytes = await extractZipEntryBytes(buffer, grainEntry);
        const rawCanvas = await decodeBlobToCanvas(
          new Blob([new Uint8Array(pngBytes)], {type: 'image/png'})
        );
        const invertedGrain = Boolean(props['grainInverted']);
        grainCanvas = normalizeImageToBrushMaskCanvas(rawCanvas, {
          forceOpaqueLuminance: true,
          invert: invertedGrain,
        });
      } catch {
        grainCanvas = null;
      }
    }

    if (!tipCanvas && !archiveEntry) continue;

    const rawName =
      typeof props['name'] === 'string' && props['name'].trim().length > 0
        ? props['name'].trim()
        : orderedFolders.length === 1
          ? baseName
          : `${baseName} #${candidates.length + 1}`;

    const plotSpacing = numOrUndef(props['plotSpacing']);
    const plotJitter = numOrUndef(props['plotJitter']);
    const shapeScatter = numOrUndef(props['shapeScatter']);
    const shapeRotation = numOrUndef(props['shapeRotation']);
    const shapeRandomise = Boolean(props['shapeRandomise']);
    const shapeAzimuth = Boolean(props['shapeAzimuth']);
    const shapeCount = numOrUndef(props['shapeCount']);
    const paintSize = numOrUndef(props['paintSize']);
    const paintOpacity = numOrUndef(props['paintOpacity']);
    const jitterSize = numOrUndef(props['dynamicsJitterSize']);
    const jitterOpacity = numOrUndef(props['dynamicsJitterOpacity']);
    const streamline = numOrUndef(props['plotSmoothing']) ?? numOrUndef(props['streamline']);
    const grainScale = numOrUndef(props['texturedGrainScale']);
    const pressureSize = numOrUndef(props['dynamicsPressureSize']);
    const pressureOpacity = numOrUndef(props['dynamicsPressureOpacity']);

    const stamp = createDefaultStampSettings({
      tipKind: tipCanvas ? 'image' : 'round',
      spacing: clamp(
        plotSpacing !== undefined ? Math.max(0.04, plotSpacing) : 0.14,
        0.03,
        3
      ),
      scatter: clamp(
        plotJitter !== undefined ? plotJitter * 1.4 : 0,
        0,
        3
      ),
      scatterCount: clamp(Math.round(shapeCount ?? 1), 1, 8),
      angleMode: shapeAzimuth
        ? 'tilt'
        : shapeRotation !== undefined && Math.abs(shapeRotation) > 0.05
          ? 'follow'
          : 'fixed',
      angleJitter: clamp(
        shapeRandomise ? 1 : (shapeScatter ?? 0),
        0,
        1
      ),
      sizeJitter: clamp(jitterSize ?? 0, 0, 1),
      opacityJitter: clamp(jitterOpacity ?? 0, 0, 1),
      flipXRandom: Boolean(props['shapeFlipX']),
      flipYRandom: Boolean(props['shapeFlipY']),
      grainKind: grainCanvas ? 'image' : 'none',
      grainStrength: grainCanvas ? 0.55 : 0,
      grainScale: clamp(grainScale !== undefined ? 0.5 + grainScale * 2 : 1, 0.25, 4),
      grainWorldLocked: true,
    });

    const brush = createNewCustomBrush({
      name: rawName.slice(0, 48),
      engineKind: 'stamp',
      sourceFormat: 'procreate',
      size: clamp(
        Math.round(paintSize !== undefined ? 6 + paintSize * 78 : 26),
        2,
        160
      ),
      opacity: clamp(paintOpacity ?? 1, 0.05, 1),
      smoothing: clamp(Math.round((streamline ?? 0.22) * 85), 0, 100),
      pressureEnabled: true,
      pressureSizeEnabled: pressureSize === undefined ? true : Math.abs(pressureSize) > 0.05,
      pressureOpacityEnabled:
        pressureOpacity === undefined ? false : Math.abs(pressureOpacity) > 0.05,
      stamp,
    });

    const notes: string[] = [];
    if (grainCanvas) notes.push('紙目テクスチャ付き');

    candidates.push({
      tempId: makeTempId('procreate', candidates.length),
      brush,
      tipCanvas,
      grainCanvas,
      tipPreviewUrl: tipCanvas ? renderTipMaskPreviewDataUrl(tipCanvas) : null,
      sourceLabel: 'Procreate',
      resolutionLabel: tipResLabel ?? '丸型プロシージャル',
      notes,
      selected: true,
    });
  }

  if (candidates.length === 0) {
    throw new Error(
      'Procreate ブラシファイル内に読み込めるブラシが見つかりませんでした'
    );
  }

  return {
    candidates,
    suggestedFolderName: brushsetName ?? baseName.slice(0, 32),
  };
}

// ============================================================================
// 3) Native .shirobrush Lossless Codec (Export & Import, v1 + v2 with folders)
// ============================================================================

interface SerializedShirobrushItem {
  brush: Omit<CustomBrushRecord, 'tipBlob' | 'grainBlob'>;
  tipDataUrl?: string;
  grainDataUrl?: string;
}

interface ShirobrushPackage {
  magic: 'SHIROBRUSH';
  formatVersion: 1 | 2;
  exportedAt: number;
  folderName?: string;
  folders?: CustomBrushFolder[];
  items: SerializedShirobrushItem[];
}

function blobToBase64DataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('画像エンコードに失敗しました'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl
  );
  if (!match) {
    throw new Error('ブラシ画像データが不正です');
  }
  const mime = match[1];
  const bin = atob(match[2]);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    arr[i] = bin.charCodeAt(i);
  }
  return new Blob([arr], {type: mime});
}

export async function exportCustomBrushesToShirobrushBlob(
  brushes: readonly CustomBrushRecord[],
  options?: {
    folderName?: string;
    folders?: readonly CustomBrushFolder[];
  }
): Promise<Blob> {
  const items: SerializedShirobrushItem[] = [];
  for (const raw of brushes) {
    const clean = sanitizeCustomBrushRecord(raw);
    const {tipBlob, grainBlob, ...meta} = clean;
    const tipDataUrl =
      tipBlob && tipBlob.size > 0
        ? await blobToBase64DataUrl(tipBlob)
        : undefined;
    const grainDataUrl =
      grainBlob && grainBlob.size > 0
        ? await blobToBase64DataUrl(grainBlob)
        : undefined;
    items.push({
      brush: meta,
      ...(tipDataUrl ? {tipDataUrl} : {}),
      ...(grainDataUrl ? {grainDataUrl} : {}),
    });
  }

  const cleanFolderName = options?.folderName?.trim().slice(0, 32);
  const cleanFolders =
    options?.folders && options.folders.length > 0
      ? options.folders
          .slice(0, MAX_CUSTOM_BRUSH_FOLDERS)
          .map((f, idx) => sanitizeCustomBrushFolder(f, idx))
      : undefined;

  const pkg: ShirobrushPackage = {
    magic: 'SHIROBRUSH',
    formatVersion: 2,
    exportedAt: Date.now(),
    ...(cleanFolderName ? {folderName: cleanFolderName} : {}),
    ...(cleanFolders ? {folders: cleanFolders} : {}),
    items,
  };

  return new Blob([JSON.stringify(pkg)], {type: 'application/json'});
}

export function buildShirobrushFilename(
  brushes: readonly CustomBrushRecord[],
  folderName?: string
): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  if (folderName && folderName.trim().length > 0) {
    const safeFolder =
      folderName
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim()
        .slice(0, 28) || 'brush-folder';
    return `${safeFolder}.shirobrush`;
  }
  if (brushes.length === 1) {
    const safe =
      brushes[0].name
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim()
        .slice(0, 28) || 'custom-brush';
    return `${safe}.shirobrush`;
  }
  return `shiroboard-brushes-${brushes.length}-${ymd}.shirobrush`;
}

async function parseShirobrushFile(
  buffer: ArrayBuffer,
  fileName: string
): Promise<ParsedBrushImportResult> {
  const text = new TextDecoder('utf-8', {fatal: true}).decode(buffer);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('.shirobrush ファイルの JSON 構造が破損しています');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as Record<string, unknown>).magic !== 'SHIROBRUSH' ||
    !Array.isArray((parsed as Record<string, unknown>).items)
  ) {
    throw new Error('有効な ShiroBoard ブラシファイル（.shirobrush）ではありません');
  }

  const pkg = parsed as ShirobrushPackage;
  const importedFolders: CustomBrushFolder[] = Array.isArray(pkg.folders)
    ? pkg.folders
        .slice(0, MAX_CUSTOM_BRUSH_FOLDERS)
        .map((f, idx) => sanitizeCustomBrushFolder(f, idx))
    : [];
  const validImportedFolderIds = new Set(importedFolders.map((f) => f.id));

  const items = pkg.items.slice(0, MAX_CANDIDATES_PER_FILE);
  const candidates: ParsedBrushImportCandidate[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;

    let tipCanvas: HTMLCanvasElement | null = null;
    let tipBlob: Blob | undefined;
    if (typeof item.tipDataUrl === 'string') {
      try {
        tipBlob = dataUrlToBlob(item.tipDataUrl);
        tipCanvas = await decodeBlobToCanvas(tipBlob);
      } catch {
        tipCanvas = null;
        tipBlob = undefined;
      }
    }

    let grainCanvas: HTMLCanvasElement | null = null;
    let grainBlob: Blob | undefined;
    if (typeof item.grainDataUrl === 'string') {
      try {
        grainBlob = dataUrlToBlob(item.grainDataUrl);
        grainCanvas = await decodeBlobToCanvas(grainBlob);
      } catch {
        grainCanvas = null;
        grainBlob = undefined;
      }
    }

    const rawFolderId =
      typeof item.brush?.folderId === 'string' &&
      validImportedFolderIds.has(item.brush.folderId)
        ? item.brush.folderId
        : null;

    const sanitized = sanitizeCustomBrushRecord(
      {
        ...item.brush,
        id: generateCustomBrushId(),
        folderId: rawFolderId,
        ...(tipBlob ? {tipBlob} : {}),
        ...(grainBlob ? {grainBlob} : {}),
      },
      i
    );

    const folderLabel = rawFolderId
      ? importedFolders.find((f) => f.id === rawFolderId)?.name
      : undefined;
    const notes: string[] = [];
    if (folderLabel) notes.push(`元フォルダ: ${folderLabel}`);
    if (grainCanvas) notes.push('紙目テクスチャ付き');

    candidates.push({
      tempId: makeTempId('shiro', i),
      brush: sanitized,
      tipCanvas,
      grainCanvas,
      tipPreviewUrl: tipCanvas ? renderTipMaskPreviewDataUrl(tipCanvas) : null,
      sourceLabel: 'ShiroBoard',
      resolutionLabel: tipCanvas
        ? `${tipCanvas.width}×${tipCanvas.height}`
        : 'プロシージャル',
      notes,
      selected: true,
    });
  }

  if (candidates.length === 0) {
    throw new Error('.shirobrush 内に読み込めるブラシが含まれていません');
  }

  const pkgFolderName =
    typeof pkg.folderName === 'string' && pkg.folderName.trim().length > 0
      ? pkg.folderName.trim().slice(0, 32)
      : null;

  return {
    candidates,
    suggestedFolderName: pkgFolderName ?? stripExtension(fileName).slice(0, 32),
    ...(importedFolders.length > 0 ? {importedFolders} : {}),
  };
}

// ============================================================================
// 4) Unified Multi-Format Entry Point
// ============================================================================

export async function parseExternalBrushFile(
  file: File
): Promise<ParsedBrushImportResult> {
  if (!file || file.size === 0) {
    throw new Error('空のファイルは読み込めません');
  }
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error('ファイルサイズが大きすぎます（上限 120MB）');
  }

  const lower = file.name.toLowerCase();
  const fileStem = stripExtension(file.name).slice(0, 32);

  // Explicit friendly guidance when user drops a Clip Studio Paint .sut file
  if (lower.endsWith('.sut')) {
    throw new Error(
      'Clip Studio Paint（.sut）形式は独自圧縮仕様のため非対応です。先端画像を PNG で書き出して読み込むとカスタムブラシとして登録できます。'
    );
  }

  // Image tip file (PNG / WebP / JPEG)
  if (
    file.type.startsWith('image/') ||
    /\.(png|webp|jpe?g)$/.test(lower)
  ) {
    const rawCanvas = await decodeBlobToCanvas(file);
    const tipCanvas = normalizeImageToBrushMaskCanvas(rawCanvas);
    const brush = createNewCustomBrush({
      name: stripExtension(file.name).slice(0, 48),
      engineKind: 'stamp',
      sourceFormat: 'image',
      size: 28,
      stamp: {
        tipKind: 'image',
        spacing: 0.16,
        angleMode: 'follow',
      },
    });
    return {
      candidates: [
        {
          tempId: makeTempId('img', 0),
          brush,
          tipCanvas,
          grainCanvas: null,
          tipPreviewUrl: renderTipMaskPreviewDataUrl(tipCanvas),
          sourceLabel: '画像先端',
          resolutionLabel: `${tipCanvas.width}×${tipCanvas.height}`,
          notes: ['白黒反転や紙目切替は編集画面からも変更できます'],
          selected: true,
        },
      ],
      suggestedFolderName: fileStem,
    };
  }

  const buffer = await file.arrayBuffer();
  const head = new Uint8Array(buffer, 0, Math.min(20, buffer.byteLength));
  const headAscii = readAscii(head, 0, head.length);

  if (headAscii.startsWith('SQLite format 3')) {
    throw new Error(
      'Clip Studio Paint（.sut）形式は独自圧縮仕様のため非対応です。先端画像を PNG で書き出して読み込むとカスタムブラシとして登録できます。'
    );
  }

  // Native .shirobrush (JSON)
  if (lower.endsWith('.shirobrush') || headAscii.trimStart().startsWith('{')) {
    return parseShirobrushFile(buffer, file.name);
  }

  // ZIP-based Procreate .brush / .brushset
  if (
    lower.endsWith('.brush') ||
    lower.endsWith('.brushset') ||
    (head.length >= 4 &&
      head[0] === 0x50 &&
      head[1] === 0x4b &&
      head[2] === 0x03 &&
      head[3] === 0x04)
  ) {
    return parseProcreateArchive(buffer, file.name);
  }

  // Photoshop .abr
  if (lower.endsWith('.abr')) {
    const candidates = await parseAbrFile(buffer, file.name);
    return {
      candidates,
      suggestedFolderName: fileStem,
    };
  }

  // Last-chance detection for ABR without extension
  if (buffer.byteLength >= 12) {
    const view = new DataView(buffer);
    const maj = view.getUint16(0, false);
    if (maj === 6 && readAscii(head, 4, 4) === '8BIM') {
      const candidates = await parseAbrFile(buffer, file.name);
      return {
        candidates,
        suggestedFolderName: fileStem,
      };
    }
  }

  throw new Error(
    '非対応のファイル形式です。.abr / .brush / .brushset / .shirobrush / PNG・WebP 画像を選択してください。'
  );
}

/**
 * Materializes a checked ParsedBrushImportCandidate into a persistence-ready
 * CustomBrushRecord with PNG tipBlob / grainBlob encoded.
 */
export async function finalizeImportCandidate(
  candidate: ParsedBrushImportCandidate,
  sortOrder: number,
  folderId?: string | null
): Promise<{
  record: CustomBrushRecord;
  tipCanvas: HTMLCanvasElement | null;
  grainCanvas: HTMLCanvasElement | null;
}> {
  const tipBlob = candidate.tipCanvas
    ? await canvasToPngBlob(candidate.tipCanvas)
    : candidate.brush.tipBlob;
  const grainBlob = candidate.grainCanvas
    ? await canvasToPngBlob(candidate.grainCanvas)
    : candidate.brush.grainBlob;

  const now = Date.now();
  const record = sanitizeCustomBrushRecord({
    ...candidate.brush,
    id: generateCustomBrushId(),
    folderId: folderId !== undefined ? folderId : candidate.brush.folderId ?? null,
    createdAt: now,
    updatedAt: now,
    sortOrder,
    ...(tipBlob ? {tipBlob} : {}),
    ...(grainBlob ? {grainBlob} : {}),
  });

  return {
    record,
    tipCanvas: candidate.tipCanvas,
    grainCanvas: candidate.grainCanvas,
  };
}
