import { useEffect, useMemo, useState } from "react";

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

/**
 * Every project badge, a code or a logo, is a solid pill in the project colour
 * this tall and at least `minWidth` wide, so list rows and rim labels line up.
 * A logo is drawn in the badge's ink, as a code is (see `--project-ink`): a
 * one-colour mark on the pill, never a light panel.
 */
export const PROJECT_BADGE = {
  height: 18,
  minWidth: 26,
  maxWidth: 48,
  /** With `logoPad`, the room between the pill's edge and its logo. */
  inset: 2,
  /** The logo: at most this tall, with this much more room each side. */
  logoHeight: 12,
  logoPad: 2,
} as const;

/** The box a logo is fitted in inside its pill. */
export const LOGO_BADGE = {
  height: PROJECT_BADGE.logoHeight,
  maxWidth:
    PROJECT_BADGE.maxWidth - 2 * (PROJECT_BADGE.inset + PROJECT_BADGE.logoPad),
} as const;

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
 * The drawn size of a logo in its pill: the image fitted (object-fit:
 * contain) in a box 12 px tall and at most 40 px wide, so a square logo is
 * 12 × 12 and a wide wordmark 40 px wide. An unknown size fills the box.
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

/**
 * A project badge's width in CSS pixels, the same rule for code and logo: at
 * least `PROJECT_BADGE.minWidth`, so the slot is equal for a short code and a
 * narrow logo, growing for a long code or a wide logo up to 48 px.
 */
export function projectBadgeWidth(code: string, logo?: string | null) {
  const { minWidth, maxWidth, inset, logoPad } = PROJECT_BADGE;
  const width = logo
    ? projectLogoBadgeSize(logo).width + 2 * (inset + logoPad)
    : code.length * 6.6 + 10;
  return Math.min(maxWidth, Math.max(minWidth, width));
}

/**
 * The box of a logo's visible pixels (alpha above a faint threshold) in an
 * RGBA buffer, or null when nothing is visible.
 */
export function opaqueBounds(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
) {
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] <= 8) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  return right < 0
    ? null
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/**
 * A logo with its transparent margins cut away, so a badge drawn at the
 * image's aspect has no empty space before the project's name. Returns the
 * logo unchanged when it has no such margin or cannot be decoded here.
 */
export async function trimLogo(logo: string): Promise<string> {
  if (typeof document === "undefined" || typeof Image === "undefined")
    return logo;
  const image = new Image();
  image.src = logo;
  try {
    await image.decode();
  } catch {
    return logo;
  }
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!(width > 0 && height > 0)) return logo;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let context: CanvasRenderingContext2D | null;
  try {
    context = canvas.getContext("2d");
  } catch {
    return logo;
  }
  if (!context) return logo;
  context.drawImage(image, 0, 0);
  const bounds = opaqueBounds(
    context.getImageData(0, 0, width, height).data,
    width,
    height,
  );
  // Leave a logo alone unless a margin of at least ~4% (or 2 px) goes.
  if (
    !bounds ||
    (width - bounds.width < Math.max(2, width * 0.04) &&
      height - bounds.height < Math.max(2, height * 0.04))
  )
    return logo;
  const cut = document.createElement("canvas");
  cut.width = bounds.width;
  cut.height = bounds.height;
  const target = cut.getContext("2d");
  if (!target) return logo;
  target.drawImage(
    canvas,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    0,
    0,
    bounds.width,
    bounds.height,
  );
  return cut.toDataURL("image/png");
}

const trimmed = new Map<string, string>();
const trimming = new Set<string>();
const trimListeners = new Set<() => void>();

/**
 * Each project's logo with its transparent margins trimmed (see `trimLogo`).
 * A logo shows as stored until its trimmed copy is ready, then the returned
 * map changes once. Logos stored before uploads were trimmed are fixed here
 * without a write.
 */
export function useTrimmedLogos<P extends { logo?: string | null }>(
  projects: ReadonlyMap<string, P>,
): ReadonlyMap<string, P> {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const listener = () => setVersion((value) => value + 1);
    trimListeners.add(listener);
    return () => {
      trimListeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    for (const { logo } of projects.values()) {
      if (!logo || trimmed.has(logo) || trimming.has(logo)) continue;
      trimming.add(logo);
      void trimLogo(logo).then((result) => {
        trimming.delete(logo);
        if (trimmed.size > 200) trimmed.clear();
        trimmed.set(logo, result);
        if (result !== logo) for (const listener of trimListeners) listener();
      });
    }
  }, [projects]);
  return useMemo(() => {
    void version;
    let changed = false;
    const next = new Map<string, P>();
    for (const [id, project] of projects) {
      const logo = project.logo && trimmed.get(project.logo);
      if (logo && logo !== project.logo) {
        changed = true;
        next.set(id, { ...project, logo });
      } else next.set(id, project);
    }
    return changed ? next : projects;
  }, [projects, version]);
}
