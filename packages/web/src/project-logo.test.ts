import { describe, expect, it } from "vitest";
import { sizedSvg } from "./project-logo";

describe("sizedSvg", () => {
  it("sizes an SVG that only has a viewBox", () => {
    expect(
      sizedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 80"/>',
      ),
    ).toBe(
      '<svg width="300" height="80" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 80"/>',
    );
  });

  it("leaves an SVG with its own width alone", () => {
    const svg = '<svg width="40" viewBox="0 0 300 80"></svg>';
    expect(sizedSvg(svg)).toBe(svg);
  });

  it("leaves an SVG without a usable viewBox alone", () => {
    expect(sizedSvg("<svg></svg>")).toBe("<svg></svg>");
    expect(sizedSvg('<svg viewBox="0 0 0 10"></svg>')).toBe(
      '<svg viewBox="0 0 0 10"></svg>',
    );
  });
});
