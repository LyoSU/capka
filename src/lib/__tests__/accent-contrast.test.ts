import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ACCENTS } from "../accent";

/**
 * Every accent preset, in both themes, keeps each pair it colours at WCAG AA
 * (4.5:1): the label on a primary button, the accent as link text on the page, on a
 * card and on Capka's reply bubble, and the person's own bubble text. Values are read out of globals.css,
 * so a colour edited there is checked here — not a copy of it.
 */
const css = readFileSync("src/app/globals.css", "utf8");

type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const channel = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: RGB) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a: RGB, b: RGB) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** `color-mix(in srgb, a p%, b)`. */
const mix = (a: RGB, b: RGB, p: number) => a.map((v, i) => v * p + b[i] * (1 - p)) as RGB;

/** The first `name: #hex` declared in the block opened by `selector {`. */
function token(selector: string, name: string): RGB {
  const block = css.slice(css.indexOf(`${selector} {`));
  const m = block.slice(0, block.indexOf("}")).match(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`));
  if (!m) throw new Error(`${selector} ${name} not found`);
  return hex(m[1]);
}
function percent(re: RegExp): number {
  const m = css.match(re);
  if (!m) throw new Error(`${re} not found`);
  return Number(m[1]) / 100;
}

const light = { page: token(":root", "--background"), card: token(":root", "--card"), reply: token(":root", "--reply"), fg: token(":root", "--foreground"), label: token(":root", "--primary-foreground") };
const dark = { page: token(".dark", "--background"), card: token(".dark", "--card"), reply: token(".dark", "--reply"), fg: token(".dark", "--foreground"), label: token(".dark", "--primary-foreground") };
const lightBubble = percent(/--bubble: color-mix\(in srgb, var\(--accent\) (\d+)%, #fff\)/);
const darkBubble = percent(/--bubble: color-mix\(in srgb, var\(--accent\) (\d+)%, var\(--card\)\)/);
const WHITE: RGB = [255, 255, 255];

describe("accent presets", () => {
  for (const id of ACCENTS) {
    const l = token(`[data-accent="${id}"]`, "--accent");
    const d = token(`.dark[data-accent="${id}"], .dark [data-accent="${id}"]`, "--accent");
    // Graphite keeps the blue bubble (and its own text colour) in both themes.
    const coloured = id !== "graphite";

    it(`${id} / light`, () => {
      expect(contrast(light.label, l)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(l, light.page)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(l, light.card)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(l, light.reply)).toBeGreaterThanOrEqual(4.5);
      const bubble = coloured ? contrast(light.fg, mix(l, WHITE, lightBubble)) : contrast(token(":root", "--bubble-foreground"), token(":root", "--bubble"));
      expect(bubble).toBeGreaterThanOrEqual(4.5);
    });

    it(`${id} / dark`, () => {
      expect(contrast(dark.label, d)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(d, dark.page)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(d, dark.card)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(d, dark.reply)).toBeGreaterThanOrEqual(4.5);
      const bubble = coloured ? contrast(WHITE, mix(d, dark.card, darkBubble)) : contrast(token(".dark", "--bubble-foreground"), token(".dark", "--bubble"));
      expect(bubble).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("the graphite default on <html> without an attribute is the graphite preset", () => {
    expect(token(":root", "--accent")).toEqual(token(`[data-accent="graphite"]`, "--accent"));
    expect(token(".dark", "--accent")).toEqual(token(`.dark[data-accent="graphite"], .dark [data-accent="graphite"]`, "--accent"));
  });
});
