// Names in scripts without outlines are painted with the system font, white on black, and inked by the GPU like the rest.
import { clamp } from "./math.ts";
import { LINE, PAINTED_FONT, PAINTED_SIZE, TOP } from "./type.ts";

export interface Painting {
  readonly text: string;
  /** Size on the wall in device pixels. */
  readonly w: number;
  readonly h: number;
}
export interface Atlas {
  readonly canvas: HTMLCanvasElement;
  /** u0, v0, u1, v1 for each painting. */
  readonly places: readonly (readonly [number, number, number, number])[];
}

const WIDTH = 2048;
const TALLEST = 4096;
const PAD = 4;

export function paint(paintings: readonly Painting[]): Atlas {
  const canvas = document.createElement("canvas");
  const pen = canvas.getContext("2d", { alpha: false })!;
  const cells = paintings.map(({ text, h }) => {
    pen.font = font(100);
    const em = (pen.measureText(text).width / 100) * (PAINTED_SIZE / LINE);
    const height = Math.min(clamp(2 ** Math.ceil(Math.log2(h)), 24, 384), (WIDTH - PAD * 2) / em);
    return { text, w: Math.ceil(em * height), h: Math.ceil(height), x: 0, y: 0 };
  });
  const bottom = pack(cells);
  const scale = Math.min(1, TALLEST / bottom);
  canvas.width = WIDTH;
  canvas.height = 2 ** Math.ceil(Math.log2(Math.max(4, bottom * scale)));
  pen.scale(scale, scale);
  pen.fillStyle = "#fff";
  pen.textBaseline = "alphabetic";
  for (const { text, x, y, w, h } of cells) {
    pen.font = font(h * (PAINTED_SIZE / LINE));
    const { actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = pen.measureText(text);
    // Scripts with deep descenders are pressed into the line, as the outlines were.
    const press = Math.min(1, h / (up + down));
    const baseline = clamp(h * (TOP / LINE), up * press, h - down * press);
    pen.setTransform(scale, 0, 0, scale * press, x * scale, (y + baseline) * scale);
    pen.fillText(text, 0, 0, w);
  }
  const places = cells.map(
    ({ x, y, w, h }) =>
      [
        (x * scale) / WIDTH,
        (y * scale) / canvas.height,
        ((x + w) * scale) / WIDTH,
        ((y + h) * scale) / canvas.height,
      ] as const,
  );
  return { canvas, places };
}

const font = (px: number) => `800 ${px}px ${PAINTED_FONT}`;

function pack(cells: { w: number; h: number; x: number; y: number }[]) {
  let x = PAD;
  let y = PAD;
  let shelf = 0;
  for (const cell of cells.toSorted((a, b) => b.h - a.h)) {
    if (x + cell.w + PAD > WIDTH) {
      x = PAD;
      y += shelf + PAD;
      shelf = 0;
    }
    cell.x = x;
    cell.y = y;
    x += cell.w + PAD;
    shelf = Math.max(shelf, cell.h);
  }
  return y + shelf + PAD;
}
