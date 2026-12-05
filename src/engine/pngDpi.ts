/**
 * Injects or replaces a PNG `pHYs` chunk with the target DPI (pixels per meter)
 * so exported PNGs retain accurate physical print dimensions in external apps.
 */

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildPhysChunk(dpi: number): Uint8Array {
  const safeDpi = Math.max(72, Math.min(1200, Math.round(dpi)));
  const ppm = Math.round(safeDpi / 0.0254);
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  const view = new DataView(chunk.buffer);

  // Length = 9
  view.setUint32(0, 9, false);
  // Chunk type = 'pHYs'
  chunk[4] = 0x70;
  chunk[5] = 0x48;
  chunk[6] = 0x59;
  chunk[7] = 0x73;
  // Data: pixels per unit X, pixels per unit Y, unit = 1 (meter)
  view.setUint32(8, ppm, false);
  view.setUint32(12, ppm, false);
  chunk[16] = 1;

  // CRC over type + data (13 bytes)
  const crc = crc32(chunk.subarray(4, 17));
  view.setUint32(17, crc, false);
  return chunk;
}

export async function injectPngDpi(blob: Blob, dpi: number): Promise<Blob> {
  if (blob.type !== 'image/png' || !Number.isFinite(dpi) || dpi <= 0) {
    return blob;
  }
  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 33) return blob;
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) return blob;
    }

    const view = new DataView(buffer);
    const parts: Uint8Array[] = [bytes.subarray(0, 8)];
    const physChunk = buildPhysChunk(dpi);
    let insertedPhys = false;
    let offset = 8;

    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset, false);
      const totalChunkLen = 12 + length;
      if (offset + totalChunkLen > bytes.length) {
        return blob;
      }
      const type = String.fromCharCode(
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7]
      );

      if (type !== 'pHYs') {
        parts.push(bytes.subarray(offset, offset + totalChunkLen));
        if (type === 'IHDR' && !insertedPhys) {
          parts.push(physChunk);
          insertedPhys = true;
        }
      }

      offset += totalChunkLen;
      if (type === 'IEND') break;
    }

    if (!insertedPhys) return blob;
    return new Blob(parts as BlobPart[], {type: 'image/png'});
  } catch {
    return blob;
  }
}
