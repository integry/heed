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
