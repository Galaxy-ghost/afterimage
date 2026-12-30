// The journal can hold thousands of commits. Only some are worth stopping at: the last one before each loss.
import type { Commit, LostItem } from "../core/types.ts";
import { isHousekeeping } from "../model/index.ts";
import { clamp } from "../wall/math.ts";

export interface Stop {
  /** Index into the session's commits. */
  readonly at: number;
  readonly timeMs: number;
  /** Files that the next commit takes away. */
  readonly loses: number;
  readonly lostAtMs: number | null;
}
export interface Timeline {
  readonly stops: readonly Stop[];
  /** The stop before the largest loss. */
  readonly suggested: number;
  /** All losses, including ones too small to have their own place on the strip. */
  readonly losses: readonly Stop[];
}

/** With this few commits, each one gets a place. */
const FEW = 12;

export function buildTimeline(
  commits: readonly Commit[],
  items: readonly LostItem[],
  suggested: number,
  most: number,
  pinned: number | null,
): Timeline {
  const gone = new Array<number>(commits.length + 1).fill(0);
  for (const item of items) {
    const stray = item.parent === null && item.name === null && item.home === null;
    const file = item.kind === "file" || item.kind === "symlink";
    if (file && !stray && item.died < gone.length && !isHousekeeping(item, items)) gone[item.died]!++;
  }
  const last = commits.length - 1;
  const stopAt = (at: number): Stop => ({
    at,
    timeMs: commits[at]!.timeMs,
    loses: at < last ? gone[at + 1]! : 0,
    lostAtMs: commits[at + 1]?.timeMs ?? null,
  });
  const losses = commits.map((_, i) => stopAt(i)).filter((s) => s.loses > 0);
  const chosen = new Set([suggested, last]);
  if (pinned !== null) chosen.add(pinned);
  if (commits.length <= FEW) for (let i = 0; i <= last; i++) chosen.add(i);
  for (const { at } of losses.toSorted((a, b) => b.loses - a.loses)) if (chosen.size < most) chosen.add(at);
  const stops = [...chosen].sort((a, b) => a - b).map(stopAt);
  return { stops, suggested: stops.findIndex((s) => s.at === suggested), losses };
}

/**
 * Edges of the boxes on the strip. Box 0 leads up to the first stop; box i spans from stop i-1 to stop i
 * and is as wide as what was lost on the way.
 */
export function boxEdges({ stops, suggested }: Timeline, width: number): number[] {
  const boxes = stops.length;
  const roomy = width > 720;
  const base = Math.min(roomy ? 74 : 20, (width * (boxes > 12 ? 0.3 : 0.45)) / boxes);
  const pull = stops.map((_, i) => (i ? stops[i - 1]!.loses ** 0.55 : 0));
  const main = suggested + 1;
  const others = pull.reduce((sum, p, i) => sum + (i === main ? 0 : p), 0);
  const free = width - base * boxes;
  const share = main < boxes ? clamp(pull[main]! / (others + pull[main]! || 1), 0.45, 0.94) : 0;
  const spread = others ? share : main < boxes ? 1 : 0;
  const edges = [0];
  for (const [i, p] of pull.entries()) {
    const extra =
      i === main ? free * spread : others ? (free * (1 - spread) * p) / others : main < boxes ? 0 : free / boxes;
    edges.push(edges.at(-1)! + base + extra);
  }
  return edges;
}
