import { deflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE: readonly number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i] ?? 0;
    const entry = CRC_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = entry ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBytes = Buffer.alloc(4);
  crcBytes.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lengthBytes, crcInput, crcBytes]);
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function insideRoundedBox(gx: number, gy: number, radius: number): boolean {
  const half = 8;
  const dx = Math.max(0, Math.abs(gx - half) - (half - radius));
  const dy = Math.max(0, Math.abs(gy - half) - (half - radius));
  return dx * dx + dy * dy <= radius * radius;
}

function insideLetterM(gx: number, gy: number, template: boolean): boolean {
  const left = template ? 2.5 : 3.2;
  const right = 16 - left;
  const top = template ? 2.6 : 3.4;
  const bottom = 16 - top;
  const stroke = template ? 1.05 : 0.95;

  if (gy < top - 0.1 || gy > bottom + 0.1) return false;
  if (Math.abs(gx - left) <= stroke || Math.abs(gx - right) <= stroke) return true;
  const midY = template ? 9.2 : 9.0;
  if (distanceToSegment(gx, gy, left, top + 0.4, 8, midY) <= stroke) return true;
  if (distanceToSegment(gx, gy, right, top + 0.4, 8, midY) <= stroke) return true;
  return false;
}

/**
 * Generates an encoded 32-bit RGBA PNG tray icon without relying on SVG decoding in Electron's nativeImage.
 * When `template` is true (macOS), produces a monochrome black-on-transparent glyph for system menu bar tinting.
 */
export function createTrayIconPng(options?: { readonly template?: boolean; readonly size?: number }): Buffer {
  const template = options?.template === true;
  const rawSize = options?.size ?? 16;
  const size = Number.isFinite(rawSize) ? Math.max(16, Math.min(128, Math.round(rawSize))) : 16;
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // PNG filter type 0 (None)
    const gy = ((y + 0.5) / size) * 16;
    for (let x = 0; x < size; x += 1) {
      const gx = ((x + 0.5) / size) * 16;
      const offset = rowStart + 1 + x * 4;
      const onGlyph = insideLetterM(gx, gy, template);
      if (template) {
        if (onGlyph) {
          raw[offset] = 0;
          raw[offset + 1] = 0;
          raw[offset + 2] = 0;
          raw[offset + 3] = 255;
        }
        continue;
      }
      if (!insideRoundedBox(gx, gy, 3.6)) continue;
      if (onGlyph) {
        raw[offset] = 255;
        raw[offset + 1] = 255;
        raw[offset + 2] = 255;
        raw[offset + 3] = 255;
      } else {
        raw[offset] = 79;
        raw[offset + 1] = 70;
        raw[offset + 2] = 229;
        raw[offset + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw);
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}
