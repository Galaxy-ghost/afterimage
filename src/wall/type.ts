// Names are set with outlines interpolated between four masters of Roboto Flex (width 25 or 151, weight 200 or 1000).
// Anything those outlines do not cover is measured with the system font and painted as a picture instead.
import basic from "./alphabets/basic.json";
import { clamp, mix } from "./math.ts";

export interface Glyph {
  /** Advance in each master. */
  readonly a: readonly number[];
  /** Contours: a signature of M, L and Q, then the points in each master. */
  readonly c: readonly (readonly (string | readonly number[])[])[];
}
export interface Fit {
  readonly width: number;
  readonly weight: number;
  readonly stretch: number;
}
/** Width of a text in each master, in ems. Painted text has the same width in all four. */
export interface Measure {
  readonly corners: readonly [number, number, number, number];
  readonly painted: boolean;
}

export const EM = 2048;
export const TOP = 1340 / EM;
const BOTTOM = -215 / EM;
export const LINE = TOP - BOTTOM;
/** Size of the painted system font, relative to the line it has to fill. */
export const PAINTED_SIZE = LINE * 0.92;
export const PAINTED_FONT = 'Wall, system-ui, "Noto Sans", "Noto Sans CJK SC", "Noto Color Emoji", sans-serif';

const glyphs = new Map<string, Glyph>(Object.entries(basic as unknown as Record<string, Glyph>));
const space: Glyph = { a: [360, 400, 560, 600], c: [] };
glyphs.set(" ", space);

const alphabets = [
  { covers: /[\u00a1-\u017f\u2013-\u201d\u20ac]/, load: () => import("./alphabets/latin.json") },
  { covers: /[\u0370-\u03ff]/, load: () => import("./alphabets/greek.json") },
  { covers: /[\u0400-\u052f]/, load: () => import("./alphabets/cyrillic.json") },
];
const loaded = new Set<number>();

/** Fetches the outlines these names need. Call it before measuring them. */
export async function loadAlphabets(names: Iterable<string>) {
  const wanted = new Set<number>();
  for (const name of names)
    for (const [i, alphabet] of alphabets.entries()) if (!loaded.has(i) && alphabet.covers.test(name)) wanted.add(i);
  await Promise.all(
    [...wanted].map(async (i) => {
      const file = await alphabets[i]!.load();
      for (const [char, glyph] of Object.entries(file.default as unknown as Record<string, Glyph>))
        glyphs.set(char, glyph);
      loaded.add(i);
    }),
  );
  // Painted names borrow the wall's own letters for the parts it has, and their widths are measured.
  await document.fonts.load("800 100px Wall");
  if (wanted.size) measures.clear();
}

export const glyph = (char: string) => glyphs.get(char)!;

const measures = new Map<string, Measure>();
let pen: CanvasRenderingContext2D | null = null;

export function measure(text: string): Measure {
  const known = measures.get(text);
  if (known) return known;
  const corners: [number, number, number, number] = [0, 0, 0, 0];
  let painted = false;
  for (const char of text) {
    const glyph = glyphs.get(char);
    if (!glyph) {
      painted = true;
      break;
    }
    for (let i = 0; i < 4; i++) corners[i]! += glyph.a[i]! / EM;
  }
  if (painted) {
    pen ??= document.createElement("canvas").getContext("2d")!;
    pen.font = `800 100px ${PAINTED_FONT}`;
    corners.fill(Math.max(0.2, (pen.measureText(text).width / 100) * PAINTED_SIZE));
  }
  const result = { corners, painted };
  measures.set(text, result);
  return result;
}

export function advance({ a }: Glyph, width: number, weight: number) {
  return mix(mix(a[0]!, a[1]!, weight), mix(a[2]!, a[3]!, weight), width) / EM;
}
export function widthOf({ corners: c }: Measure, width: number, weight: number) {
  return mix(mix(c[0], c[1], weight), mix(c[2], c[3], weight), width);
}

const LIGHTEST = 0.3;
/** A single name may be pulled wide. Several in a line are not, or the gaps between them would seem to close. */
const WIDEST_STRETCH = { alone: 2.2, together: 1.25 };

/** The width axis first, then a lighter weight, then a plain stretch, until the line is `target` ems long. */
export function fitLine(line: readonly Measure[], target: number, weight: number, gap: number): Fit {
  const room = target - gap * (line.length - 1);
  const total = (width: number, weight: number) => line.reduce((sum, m) => sum + widthOf(m, width, weight), 0);
  const narrow = total(0, weight);
  const wide = total(1, weight);
  if (room >= wide)
    return {
      width: 1,
      weight,
      stretch: Math.min(line.length > 1 ? WIDEST_STRETCH.together : WIDEST_STRETCH.alone, room / wide),
    };
  if (room >= narrow) return { width: (room - narrow) / (wide - narrow), weight, stretch: 1 };
  const light = total(0, LIGHTEST);
  const lighter =
    narrow > light ? clamp(mix(LIGHTEST, weight, (room - light) / (narrow - light)), LIGHTEST, weight) : weight;
  return { width: 0, weight: lighter, stretch: room / total(0, lighter) };
}

/** Small names are lighter, as in metal type, so their counters stay open. */
export const weightFor = (size: number) => clamp(0.5 + (size - 8) / 45, 0.5, 1);

/** SVG path of a text in its place, for type that is not on the canvas. */
export function outline(
  text: string,
  { x, baseline, size, width, weight, stretch }: Fit & { x: number; baseline: number; size: number },
): string {
  let d = "";
  for (const char of text) {
    const g = glyph(char);
    for (const [ops, ...masters] of g.c as [string, ...number[][]][]) {
      const at = (i: number) =>
        mix(mix(masters[0]![i]!, masters[1]![i]!, weight), mix(masters[2]![i]!, masters[3]![i]!, weight), width) / EM;
      const point = (i: number) =>
        `${(x + at(i) * size * stretch).toFixed(1)} ${(baseline - at(i + 1) * size).toFixed(1)}`;
      let i = 0;
      for (const op of ops) {
        d += op + point(i);
        i += 2;
        if (op !== "Q") continue;
        d += ` ${point(i)}`;
        i += 2;
      }
      d += "z";
    }
    x += advance(g, width, weight) * size * stretch;
  }
  return d;
}

/** One line of outlined text, set to the full width of a box. */
export function linePath(text: string, box: { x: number; y: number; w: number; h: number }, weight: number): string {
  const m = measure(text);
  const size = Math.min((box.h * 0.98) / LINE, box.w / widthOf(m, 0, 0.45));
  const fit = fitLine([m], box.w / size, weight, 0);
  return outline(text, { ...fit, x: box.x, baseline: box.y + box.h + (size * BOTTOM) / 5, size });
}
