/**
 * An SVG with only a viewBox renders at the browser's 300 × 150 default,
 * padding a wide logo with empty space. Give it the viewBox's size instead.
 */
export function sizedSvg(svg: string) {
  const root = /<svg\b[^>]*>/i.exec(svg);
  if (!root || /\swidth\s*=/i.test(root[0])) return svg;
  const box =
    /\sviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(
      root[0],
    );
  if (!box || !(Number(box[1]) > 0) || !(Number(box[2]) > 0)) return svg;
  return svg.replace(
    root[0],
    root[0].replace(/^<svg/i, `<svg width="${box[1]}" height="${box[2]}"`),
  );
}

/** Logos stand where a code badge would: this tall, at most this wide. */
export const LOGO_BADGE = { height: 18, maxWidth: 48 } as const;

type Size = { width: number; height: number };

function bytesOf(base64: string) {
  try {
    const binary = atob(base64.slice(0, 64).replace(/[^A-Za-z0-9+/]/g, ""));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * The pixel size of a logo data URL, read from its header without decoding
 * it: PNG, WebP (lossy, lossless and extended) and SVG with a width and
 * height. Null for anything else.
 */
export function logoNaturalSize(logo: string): Size | null {
  const comma = logo.indexOf(",");
  if (!logo.startsWith("data:") || comma < 0) return null;
  const meta = logo.slice(5, comma);
  const data = logo.slice(comma + 1);
  if (meta.startsWith("image/svg+xml")) {
    let svg: string;
    try {
      svg = meta.endsWith(";base64") ? atob(data) : decodeURIComponent(data);
    } catch {
      return null;
    }
    const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
    const width = Number(/\swidth\s*=\s*["']?([\d.]+)/i.exec(root)?.[1]);
    const height = Number(/\sheight\s*=\s*["']?([\d.]+)/i.exec(root)?.[1]);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (!meta.endsWith(";base64")) return null;
  const b = bytesOf(data);
  if (!b || b.length < 30) return null;
  const text = (from: number, to: number) =>
    String.fromCharCode(...b.subarray(from, to));
  const be32 = (at: number) =>
    ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  let size: Size | null = null;
  if (text(1, 4) === "PNG" && text(12, 16) === "IHDR") {
    size = { width: be32(16), height: be32(20) };
  } else if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") {
    const chunk = text(12, 16);
    if (chunk === "VP8X")
      size = {
        width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)),
        height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)),
      };
    else if (chunk === "VP8 ")
      size = {
        width: (b[26] | (b[27] << 8)) & 0x3fff,
        height: (b[28] | (b[29] << 8)) & 0x3fff,
      };
    else if (chunk === "VP8L" && b[20] === 0x2f)
      size = {
        width: 1 + (b[21] | ((b[22] & 0x3f) << 8)),
        height: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)),
      };
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/**
 * The drawn size of a logo badge: the image fitted (object-fit: contain) in a
 * box 18 px tall and at most 48 px wide, so a square logo is 18 × 18 and a
 * wide wordmark 48 px wide. An unknown size fills the whole box.
 */
export function logoBadgeSize(natural: Size | null): Size {
  const { height, maxWidth } = LOGO_BADGE;
  if (!natural || !(natural.width > 0) || !(natural.height > 0))
    return { width: maxWidth, height };
  const aspect = natural.width / natural.height;
  return height * aspect <= maxWidth
    ? { width: height * aspect, height }
    : { width: maxWidth, height: maxWidth / aspect };
}

const badgeSizes = new Map<string, Size>();

/** `logoBadgeSize` for a stored logo data URL, cached per logo. */
export function projectLogoBadgeSize(logo: string): Size {
  let size = badgeSizes.get(logo);
  if (!size) {
    size = logoBadgeSize(logoNaturalSize(logo));
    if (badgeSizes.size > 200) badgeSizes.clear();
    badgeSizes.set(logo, size);
  }
  return size;
}
