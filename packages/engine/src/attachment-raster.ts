import type { AttachmentMime } from "./attachment-storage.js";

export type RasterSize = { width: number; height: number };
export const RASTER_PREFIX_LIMIT = 32 * 1024;

function ascii(bytes: Uint8Array, from: number, tag: string) {
  return [...tag].every(
    (letter, i) => bytes[from + i] === letter.charCodeAt(0),
  );
}

function jpegSize(view: DataView): RasterSize | undefined {
  const b = (i: number) => view.getUint8(i);
  for (let i = 2; i + 4 <= view.byteLength;) {
    if (b(i++) !== 0xff) return;
    while (i < view.byteLength && b(i) === 0xff) i++;
    if (i + 2 >= view.byteLength) return;
    const marker = b(i++);
    if (marker === 0xda || marker === 0xd9) return;
    const length = view.getUint16(i);
    if (length < 2 || i + length > view.byteLength) return;
    if (
      [
        0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
        0xcf,
      ].includes(marker)
    ) {
      if (length < 8) return;
      return { width: view.getUint16(i + 5), height: view.getUint16(i + 3) };
    }
    i += length;
  }
}

function webpSize(bytes: Uint8Array, view: DataView) {
  if (bytes.length >= 30 && ascii(bytes, 12, "VP8X")) {
    const read24 = (i: number) =>
      1 + bytes[i] + bytes[i + 1] * 256 + bytes[i + 2] * 65536;
    return { width: read24(24), height: read24(27) };
  }
  if (bytes.length >= 25 && ascii(bytes, 12, "VP8L") && bytes[20] === 0x2f) {
    return {
      width: 1 + (view.getUint16(21, true) & 0x3fff),
      height: 1 + ((view.getUint32(21, true) >>> 14) & 0x3fff),
    };
  }
  if (
    bytes.length >= 30 &&
    ascii(bytes, 12, "VP8 ") &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  ) {
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    };
  }
}

/** Read dimensions from a bounded header, without decoding images in the Worker. */
export function rasterSize(
  bytes: Uint8Array,
  mime: AttachmentMime,
): RasterSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (mime) {
    case "image/png":
      if (bytes.length >= 24 && ascii(bytes, 12, "IHDR"))
        return { width: view.getUint32(16), height: view.getUint32(20) };
      return;
    case "image/gif":
      if (bytes.length >= 10)
        return {
          width: view.getUint16(6, true),
          height: view.getUint16(8, true),
        };
      return;
    case "image/jpeg":
      return jpegSize(view);
    case "image/webp":
      return webpSize(bytes, view);
  }
  return undefined;
}

export function acceptableRasterSize({ width, height }: RasterSize) {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= 16_384 &&
    height <= 16_384 &&
    width * height <= 64 * 1024 ** 2
  );
}
