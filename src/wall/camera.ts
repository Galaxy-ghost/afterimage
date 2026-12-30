import { mix } from "./math.ts";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** The frame while pulling back: the last saved file alone at 0, the whole wall at 1, growing at a constant ratio. */
export function frameAt(u: number, hero: Rect, W: number, H: number): Rect {
  const smallest = hero.w / W;
  if (smallest >= 1) return { x: 0, y: 0, w: W, h: H };
  const s = smallest ** (1 - u);
  const k = (s - smallest) / (1 - smallest);
  return { x: hero.x * (1 - k), y: hero.y * (1 - k), w: W * s, h: H * s };
}

export function between(a: Rect, b: Rect, t: number): Rect {
  const w = a.w * (b.w / a.w) ** t;
  const k = Math.abs(b.w - a.w) < 1e-6 ? t : (w - a.w) / (b.w - a.w);
  return { x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), w, h: a.h * (b.h / a.h) ** t };
}
