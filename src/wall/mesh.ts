// Flattened glyph outlines. Every vertex keeps its place in all four masters; the GPU does the interpolation.
import { EM, type Glyph, glyph } from "./type.ts";

interface Range {
  readonly offset: number;
  readonly count: number;
}

function flatten([signature, ...masters]: readonly (string | readonly number[])[], steps: number): number[] {
  const outlines = (masters as number[][]).map((flat) => {
    const points: number[] = [];
    let i = 0;
    let x = 0;
    let y = 0;
    for (const op of signature as string) {
      if (op !== "Q") {
        x = flat[i++]!;
        y = flat[i++]!;
        points.push(x, y);
        continue;
      }
      const [cx, cy, ex, ey] = [flat[i]!, flat[i + 1]!, flat[i + 2]!, flat[i + 3]!];
      i += 4;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const s = 1 - t;
        points.push(s * s * x + 2 * s * t * cx + t * t * ex, s * s * y + 2 * s * t * cy + t * t * ey);
      }
      x = ex;
      y = ey;
    }
    return points;
  });
  const vertices: number[] = [];
  for (let p = 0; p < outlines[0]!.length; p += 2) for (const o of outlines) vertices.push(o[p]! / EM, o[p + 1]! / EM);
  return vertices;
}

/** Only ever grows, so moving between walls does not rebuild outlines. */
export class GlyphMeshes {
  readonly vertices: number[] = [];
  readonly indices: number[] = [];
  private readonly ranges = new Map<string, Range>();

  range(char: string, steps: number): Range {
    const key = `${steps}${char}`;
    const known = this.ranges.get(key);
    if (known) return known;
    const start = this.indices.length;
    for (const contour of (glyph(char) as Glyph).c) {
      const base = this.vertices.length / 8;
      const flat = flatten(contour, steps);
      for (const v of flat) this.vertices.push(v);
      for (let i = 1; i < flat.length / 8 - 1; i++) this.indices.push(base, base + i, base + i + 1);
    }
    const range = { offset: start * 4, count: this.indices.length - start };
    this.ranges.set(key, range);
    return range;
  }
}
