// Pairs the names of two walls, so what is on both can glide and only the rest appears or disappears.
import type { Rect } from "./camera.ts";
import type { Placed, Scene, Setting } from "./layout.ts";

export const Fate = { stays: 0, leaves: 1, arrives: 2 } as const;
export interface Mover {
  readonly placed: Placed;
  readonly a: Setting;
  readonly b: Setting;
  readonly fate: 0 | 1 | 2;
  /** How far into the change it happens, from 0 to 1, and how long it takes. */
  readonly at: number;
  readonly lasts: number;
}
export interface Join {
  readonly movers: readonly Mover[];
  readonly a: Scene;
  readonly b: Scene;
  /** The second wall is empty or sits inside a name of the first, so the camera travels instead of the names. */
  readonly camera: "still" | "hero" | "into";
  readonly into: Rect | null;
}

/** Further than this and gliding would only be a streak across the wall. */
const FAR = 0.3;

export function rest(scene: Scene): Join {
  const movers = scene.names.map((placed) => ({ placed, a: placed, b: placed, fate: Fate.stays, at: 0, lasts: 1 }));
  return { movers, a: scene, b: scene, camera: "still", into: null };
}

export function join(a: Scene, b: Scene): Join {
  if (a === b) return rest(a);
  if (!b.names.length) {
    const movers = a.names.map((placed) => ({
      placed,
      a: placed,
      b: placed,
      fate: Fate.leaves,
      at: placed.at,
      lasts: 0.062,
    }));
    return { movers, a, b, camera: "hero", into: null };
  }
  const later = new Map(b.names.map((n) => [n.key, n]));
  const reach = Math.hypot(b.W, b.H) * FAR;
  const movers: Mover[] = [];
  const leaving: Placed[] = [];
  for (const name of a.names) {
    const same = later.get(name.key);
    if (same && same.text === name.text && Math.hypot(same.x - name.x, same.y - name.y) < reach) {
      movers.push({ placed: name, a: name, b: same, fate: Fate.stays, at: 0, lasts: 1 });
      later.delete(name.key);
    } else leaving.push(name);
  }
  movers.push(...inTurn(leaving, Fate.leaves), ...inTurn([...later.values()], Fate.arrives));
  return { movers, a, b, camera: "still", into: null };
}

/** Opens a folder's own wall inside its name on the wall it was on. */
export function enter(outside: Scene, door: Rect, inside: Scene): Join {
  const scale = Math.max(door.w / inside.W, door.h / inside.H);
  const into = {
    x: door.x + (door.w - inside.W * scale) / 2,
    y: door.y + (door.h - inside.H * scale) / 2,
    w: inside.W * scale,
    h: inside.H * scale,
  };
  const nested = inside.names.map((n) => {
    const place = {
      ...n,
      x: into.x + n.x * scale,
      y: into.y + n.y * scale,
      w: n.w * scale,
      h: n.h * scale,
      size: n.size * scale,
      baseline: into.y + n.baseline * scale,
    };
    return { placed: n, a: place, b: place, fate: Fate.arrives, at: 0.36 + n.at * 0.5, lasts: 0.12 };
  });
  // The names around the door only have to get out of the way.
  const around = outside.names.map((n) => ({ placed: n, a: n, b: n, fate: Fate.leaves, at: 0.6, lasts: 0.35 }));
  return { movers: [...around, ...nested], a: outside, b: inside, camera: "into", into };
}

function inTurn(names: readonly Placed[], fate: 1 | 2): Mover[] {
  const order = names.toSorted((a, b) => a.at - b.at);
  return order.map((n, i) => ({ placed: n, a: n, b: n, fate, at: 0.42 + (i / order.length) * 0.46, lasts: 0.12 }));
}
