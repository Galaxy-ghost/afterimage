// Turns a plan into places. The file saved last sits in the middle and older work wraps around it as a spiral,
// so pulling the camera back walks back through what was saved.
import { frameAt, type Rect } from "./camera.ts";
import { clamp } from "./math.ts";
import { areaOf, type Plan, type WallName } from "./plan.ts";
import { type Fit, fitLine, LINE, measure, TOP, weightFor, widthOf } from "./type.ts";

/** Where one name stands and how its letters are drawn to fill that place. */
export interface Setting extends Rect, Fit {
  readonly size: number;
  readonly baseline: number;
  /** The hairline it develops from, filling the same place. */
  readonly thin: Fit;
}
export interface Placed extends Setting {
  readonly name: WallName;
  readonly key: string;
  readonly text: string;
  /** How far the camera has pulled back when this name appears, from 0 to 1. */
  at: number;
}
export interface Scene {
  readonly names: readonly Placed[];
  readonly hero: Rect;
  readonly W: number;
  readonly H: number;
}
type Piece = Pick<Placed, "name" | "key" | "text">;
type Side = "top" | "bottom" | "left" | "right";

export const EMPTY: Scene = { names: [], hero: { x: 0, y: 0, w: 1, h: 1 }, W: 1, H: 1 };
const GAP = 0.2;
const HERO_WEIGHT = 0.74;
/** Up to this many names there is no zoom: everything is large at once. */
const FEW = 12;

const piece = (name: WallName): Piece => ({ name, key: name.key, text: name.text });

function setLine(pieces: readonly Piece[], box: Rect, weight: number): Placed[] {
  const size = (box.h * 0.95) / LINE;
  const measures = pieces.map((p) => measure(p.text));
  const fit = fitLine(measures, box.w / size, weight, GAP);
  const widths = measures.map((m) => widthOf(m, fit.width, fit.weight) * size * fit.stretch);
  const slack = box.w - widths.reduce((a, b) => a + b, 0);
  const gap = pieces.length > 1 ? slack / (pieces.length - 1) : 0;
  let x = box.x;
  return pieces.map((p, i) => {
    const w = widths[i]!;
    const thin = fitLine([measures[i]!], w / size, 0, 0);
    const placed = {
      ...p,
      x,
      y: box.y,
      w,
      h: box.h,
      size,
      baseline: box.y + size * TOP + box.h * 0.025,
      ...fit,
      thin,
      at: 0,
    };
    x += w + gap;
    return placed;
  });
}

interface Line {
  readonly pieces: Piece[];
  height: number;
}

/** Breaks names into justified lines that fill a box. Lines with little text stand taller, crowded ones shorter. */
function setBlock(names: readonly WallName[], box: Rect, scaleOfType: number): Placed[] {
  const lengths = new Map(names.map((n) => [n, widthOf(measure(n.text), 0.3, 0.6) / LINE + GAP]));
  const runs: WallName[][] = [];
  for (const name of names) {
    const run = runs.at(-1);
    if (run && Math.abs(run[0]!.wish - name.wish) < 0.35 * run[0]!.wish) run.push(name);
    else runs.push([name]);
  }
  const breakAt = (scale: number): Line[] =>
    runs.flatMap((run) => {
      const height = run[0]!.wish * scale;
      const total = run.reduce((sum, n) => sum + lengths.get(n)!, 0) * height;
      const count = clamp(Math.round(total / box.w + 0.2), 1, run.length);
      const lines = Array.from({ length: count }, () => ({ pieces: [] as Piece[], used: 0 }));
      let passed = 0;
      for (const name of run) {
        const width = lengths.get(name)! * height;
        const line = lines[Math.min(count - 1, Math.floor(((passed + width / 2) / total) * count))]!;
        line.pieces.push(piece(name));
        line.used += width;
        passed += width;
      }
      return lines
        .filter((l) => l.pieces.length)
        .map(({ pieces, used }) => ({
          pieces,
          height: height * clamp((box.w / used) ** 0.75, pieces.length > 1 ? 0.72 : 0.2, 1.9),
        }));
    });
  const tall = (lines: readonly Line[]) => lines.reduce((sum, l) => sum + l.height, 0);

  // Height grows with scale apart from small jumps where a line breaks, so close in first and then look around.
  let low = 0.05;
  let high = 12;
  for (let i = 0; i < 14; i++) {
    const middle = Math.sqrt(low * high);
    if (tall(breakAt(middle)) > box.h) high = middle;
    else low = middle;
  }
  let best: { lines: Line[]; miss: number } | null = null;
  for (let scale = low * 0.9; scale < low * 1.12; scale *= 1.012) {
    const lines = breakAt(scale);
    const miss = Math.abs(Math.log(box.h / tall(lines)));
    if (!best || miss < best.miss) best = { lines, miss };
  }
  const fix = box.h / tall(best!.lines);
  let y = box.y;
  return best!.lines.flatMap(({ pieces, height }) => {
    const h = height * fix;
    const placed = setLine(pieces, { x: box.x, y, w: box.w, h }, weightFor(h * scaleOfType));
    y += h;
    return placed;
  });
}

const breakable = /(?<=[-_. ])|(?=\.[^.]+$)|(?<=[a-z])(?=[A-Z])/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Splits a name into at most `count` lines of similar length, at natural places when there are enough of them. */
function breakName(name: string, count: number): string[] {
  let parts = name.split(breakable).filter(Boolean);
  if (parts.length < count || parts.some((p) => p.length > (name.length / count) * 1.6))
    parts = Array.from(graphemes.segment(name), (s) => s.segment);
  // best[k][i]: how to set the first i parts in k lines so that the longest line is as short as possible.
  let best = parts.map((_, i) => [parts.slice(0, i + 1).join("")]);
  // An extension on its own line reads better than a break inside the name.
  const longest = (lines: readonly string[]) =>
    Math.max(...lines.map(width)) * (lines.at(-1)!.startsWith(".") ? 0.8 : 1);
  for (let k = 1; k < count; k++)
    best = parts.map((_, i) => {
      let choice = best[i]!;
      for (let cut = 0; cut < i; cut++) {
        const lines = [...best[cut]!, parts.slice(cut + 1, i + 1).join("")];
        if (longest(lines) < longest(choice) * 0.98) choice = lines;
      }
      return choice;
    });
  return best.at(-1)!;
}
const width = (text: string) => widthOf(measure(text), 0.55, HERO_WEIGHT);

export interface HeroSetting {
  readonly names: Placed[];
  /** Between the folder and the file, where the eye rests. */
  readonly dot: { readonly x: number; readonly y: number };
}

/** The last saved file as a poster: its folder, then its name, as few lines as keep the letters in shape. */
export function setHero({ file, folder }: NonNullable<Plan["hero"]>, box: Rect): HeroSetting {
  const inset = box.w * 0.0065;
  const inner = { x: box.x + inset, y: box.y + inset, w: box.w - inset * 2, h: box.h - inset * 2 };
  const strain = (lines: readonly string[]) => {
    const size = (inner.h * 0.93) / lines.length / LINE;
    // The typeface takes stretching better than squeezing.
    return Math.max(...lines.map((l) => Math.log(inner.w / size / width(l))).map((s) => (s > 0 ? s * 0.6 : -s)));
  };
  const above = folder ? [folder.text] : [];
  const options = [1, 2, 3, 4, 5].map((count) => [...above, ...breakName(file.text, count)]);
  const lines = options.reduce((best, next) => (strain(next) < strain(best) - 0.3 ? next : best));
  const dotGap = folder ? inner.h * (inner.w < inner.h ? 0.07 : 0.1) : 0;
  const h = (inner.h - dotGap) / lines.length;
  const names = lines.flatMap((text, i) => {
    const isFolder = folder !== null && i === 0;
    const name = isFolder ? folder : file;
    const y = inner.y + i * h + (isFolder ? 0 : dotGap);
    return setLine(
      [{ name, key: isFolder ? name.key : `${name.key}#${i}`, text }],
      { x: inner.x, y, w: inner.w, h },
      HERO_WEIGHT,
    );
  });
  return { names, dot: { x: inner.x + inner.w / 2, y: inner.y + (folder ? h : 0) + dotGap / 2 } };
}

export function layoutWall(plan: Plan, W: number, H: number): Scene {
  if (!plan.total) return { ...EMPTY, W, H };
  return plan.total <= FEW || plan.strips.length < 2 || !plan.hero ? stack(plan, W, H) : spiral(plan, W, H);
}

/** A handful of names: the newest in the middle, the others above and below it, all of them huge. */
function stack({ hero, strips }: Plan, W: number, H: number): Scene {
  const inset = Math.min(W, H) * 0.012;
  const others = strips.flat();
  const label = others.filter((n) => n.kind === "container");
  const rest = others.filter((n) => n.kind !== "container").map((n, i) => ({ ...n, wish: 60 / (i + 2) ** 0.3 }));
  const above = [...label, ...rest.filter((_, i) => i % 2 === 1).reverse()];
  const below = rest.filter((_, i) => i % 2 === 0);
  const weigh = (names: readonly WallName[]) => names.reduce((sum, n) => sum + areaOf(n), 0);
  const heroShare = hero ? (others.length ? 1.25 / (others.length + 2) ** 0.6 : 1) : 0;
  const unit = ((1 - heroShare) * (H - inset * 2)) / (weigh(others.length ? [...above, ...below] : []) || 1);
  const top = { x: inset, y: inset, w: W - inset * 2, h: weigh(above) * unit };
  const middle = { x: 0, y: top.y + top.h, w: W, h: heroShare * (H - inset * 2) };
  const bottom = { ...top, y: middle.y + middle.h, h: weigh(below) * unit };
  const names = [
    ...(hero ? setHero(hero, middle).names : []),
    ...(below.length ? setBlock(below, bottom, scaleOfType(W, H)) : []),
    ...(above.length ? setBlock(above, top, scaleOfType(W, H)) : []),
  ];
  for (const [i, name] of names.entries()) name.at = (i / names.length) * 0.9;
  return { names, hero: { x: 0, y: 0, w: W, h: H }, W, H };
}

/** Type that is small on a phone is read from closer by. */
const scaleOfType = (W: number, H: number) => Math.sqrt(1.05e6 / (W * H));

function spiral({ hero, strips, total }: Plan, W: number, H: number): Scene {
  const portrait = W < H;
  const inset = portrait ? 5 : 8;
  const gap = portrait ? 1.5 : 2.5;
  const full = { x: inset, y: inset, w: W - inset * 2, h: H - inset * 2 };
  const heroShare = Math.min(0.42, (portrait ? 2.9 : 2) / Math.sqrt(total));
  const weights = strips.map((strip) => strip.reduce((sum, n) => sum + areaOf(n), 0));
  // The edge holds a few large names. Below this it would be a hairline.
  const outermost = weights.length - 1;
  weights[outermost] = Math.max(weights[outermost]!, weights.reduce((a, b) => a + b, 0) * 0.06);
  const unit = (full.w * full.h * (1 - heroShare)) / weights.reduce((a, b) => a + b, 0);

  // First decide which bands run across and which run down, then size them so the middle keeps the shape of the wall.
  const across: boolean[] = [];
  const thickness: number[] = [];
  let rest = { w: full.w, h: full.h };
  for (let i = strips.length - 1; i >= 0; i--) {
    const area = weights[i]! * unit;
    const lengths = strips[i]!.map((n) => (widthOf(measure(n.text), 0.2, 0.6) / LINE) * n.wish * Math.sqrt(unit)).sort(
      (a, b) => a - b,
    );
    const readable = lengths[Math.floor(lengths.length * 0.7)]!;
    const wide = rest.w / rest.h < W / H || area / rest.h < readable;
    across[i] = wide;
    thickness[i] = area / (wide ? rest.w : rest.h);
    rest = wide
      ? { w: rest.w, h: Math.max(1, rest.h - thickness[i]!) }
      : { w: Math.max(1, rest.w - thickness[i]!), h: rest.h };
  }
  if (!across.includes(true)) across[0] = true;
  if (!across.includes(false)) across[weights.indexOf(Math.max(...weights))] = false;
  const side = Math.sqrt(heroShare);
  const spread = (wide: boolean) => thickness.reduce((sum, t, i) => sum + (across[i] === wide ? t : 0), 0);
  const scaleAcross = (full.h * (1 - side)) / spread(true);
  const scaleDown = (full.w * (1 - side)) / spread(false);

  const boxes: (Rect & { side: Side })[] = [];
  let inner: Rect = full;
  let turnsAcross = 0;
  let turnsDown = 0;
  for (let i = strips.length - 1; i >= 0; i--) {
    const { x, y, w, h } = inner;
    if (across[i]) {
      const t = thickness[i]! * scaleAcross;
      const top = turnsAcross++ % 2 === 0;
      boxes[i] = { x, y: top ? y : y + h - t, w, h: t, side: top ? "top" : "bottom" };
      inner = { x, y: top ? y + t : y, w, h: h - t };
    } else {
      const t = thickness[i]! * scaleDown;
      const right = turnsDown++ % 2 === 0;
      boxes[i] = { x: right ? x + w - t : x, y, w: t, h, side: right ? "right" : "left" };
      inner = { x: right ? x : x + t, y, w: w - t, h };
    }
  }

  const names = setHero(hero!, inner).names;
  for (const [i, name] of names.entries()) name.at = i * 0.006;
  // The camera shows this frame first, so it must have exactly the shape of the wall.
  const s = Math.min(inner.w / W, inner.h / H);
  const frame = { x: inner.x + (inner.w - W * s) / 2, y: inner.y + (inner.h - H * s) / 2, w: W * s, h: H * s };
  for (const [i, strip] of strips.entries()) {
    const box = boxes[i]!;
    const placed = setBlock(
      strip,
      { x: box.x + gap, y: box.y + gap, w: box.w - gap * 2, h: box.h - gap * 2 },
      scaleOfType(W, H),
    );
    for (const name of placed) {
      name.at = reached(name, frame, W, H) * 0.86 + along(name, box.side, W, H) * 0.075;
      names.push(name);
    }
  }
  return { names, hero: frame, W, H };
}

/** A name appears once the camera has its middle in view. */
function reached(n: Rect, hero: Rect, W: number, H: number) {
  const cx = n.x + n.w / 2;
  const cy = n.y + n.h / 2;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 14; i++) {
    const u = (low + high) / 2;
    const f = frameAt(u, hero, W, H);
    if (f.x <= cx && f.y <= cy && f.x + f.w >= cx && f.y + f.h >= cy) high = u;
    else low = u;
  }
  return high;
}
function along(n: Rect, side: Side, W: number, H: number) {
  const x = (n.x + n.w / 2) / W;
  const y = (n.y + n.h / 2) / H;
  return { top: 1 - x, bottom: x, right: 1 - y, left: y }[side];
}
