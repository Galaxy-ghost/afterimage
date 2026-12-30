// Scopes and walls for every moment, made once and kept while there is room.
import type { Node } from "../model/index.ts";
import type { Session } from "../session/index.ts";
import { EMPTY, layoutWall, type Scene } from "../wall/layout.ts";
import { INKS, planWall } from "../wall/plan.ts";
import { type Names, type Scope, sameFolder, scopeAt } from "./scope.ts";

/** About 100 MB of folders at most. */
const MOST_ITEMS = 500_000;
const MOST_SCENES = 24;

/** More names than this per area and they stop being words. */
const budgetFor = (W: number, H: number) =>
  Math.round(Math.min(1200, Math.max(W < 720 ? 260 : 420, (W * H) / (W < 720 ? 800 : 900))));

function keep<K, V>(cache: Map<K, V>, key: K, make: () => V, most: number): V {
  const known = cache.get(key);
  const value = known ?? timed(String(key), make);
  cache.delete(key);
  cache.set(key, value);
  for (const old of cache.keys()) {
    if (cache.size <= most) break;
    cache.delete(old);
  }
  return value;
}

/** Shows up in the browser's performance panel. */
function timed<V>(name: string, make: () => V): V {
  const start = performance.now();
  const value = make();
  performance.measure(`wall ${name}`, { start });
  return value;
}

export class Walls {
  private readonly scopes = new Map<number, Scope>();
  private readonly scenes = new Map<string, Scene>();
  /** Colours given so far, so a folder keeps its ink at every moment. */
  private readonly inks = new Map<string, Map<string, number>>();
  private readonly session: Session;
  private readonly names: Names;

  constructor(session: Session, names: Names) {
    this.session = session;
    this.names = names;
  }

  scope(at: number): Scope {
    const most = Math.max(2, Math.floor(MOST_ITEMS / Math.max(1, this.session.items.length)));
    return keep(this.scopes, at, () => scopeAt(this.session.items, at, this.names), Math.min(60, most));
  }

  /** `inside` is a folder from any moment; a moment without it has an empty wall. */
  scene(at: number, inside: Node | null, W: number, H: number): Scene {
    const scope = this.scope(at);
    const folder = inside && sameFolder(scope.roots, inside);
    if (inside && !folder) return { ...EMPTY, W, H };
    const place = folder ? pathKey(folder) : "";
    const inks = this.inks.get(place) ?? new Map<string, number>();
    this.inks.set(place, inks);
    const inkOf = ({ name }: Node) => {
      if (!inks.has(name!)) inks.set(name!, inks.size % INKS);
      return inks.get(name!)!;
    };
    const key = [at, W, H, place].join("|");
    return keep(
      this.scenes,
      key,
      () => layoutWall(planWall({ roots: scope.roots, inside: folder, inkOf, budget: budgetFor(W, H) }), W, H),
      MOST_SCENES,
    );
  }

  /** A name changed in the folders of one moment. The other moments are read again with the new name. */
  renamedAt(at: number) {
    this.scenes.clear();
    for (const other of this.scopes.keys()) if (other !== at) this.scopes.delete(other);
  }
  dropAll() {
    this.scopes.clear();
    this.scenes.clear();
  }
}
const pathKey = (node: Node): string => `${node.parent ? pathKey(node.parent) : ""}/${node.name}`;
