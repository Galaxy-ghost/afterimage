// Decides which names a wall shows and how they are grouped, from the newest work outwards. No pixels here.
import { lastSaved, type Node } from "../model/index.ts";
import { count, plural, short, visible } from "./text.ts";
import { LINE, measure } from "./type.ts";

export interface WallName {
  /** The same thing has the same key on every wall, so it can glide from one to another. */
  readonly key: string;
  readonly text: string;
  /** The type size it asks for, before the wall is scaled to fit. */
  readonly wish: number;
  readonly ink: number;
  readonly kind: "file" | "folder" | "closed" | "more" | "container";
  /** What a click opens. */
  readonly node: Node;
}
export interface Plan {
  /** The file saved last, with its folder above it. Set as large type in the middle. */
  readonly hero: { readonly file: WallName; readonly folder: WallName | null } | null;
  /** Newest first. Each one becomes a band around the ones before it. */
  readonly strips: readonly (readonly WallName[])[];
  readonly total: number;
}
export interface PlanInput {
  readonly roots: readonly Node[];
  /** Set when the wall shows the inside of one folder. */
  readonly inside: Node | null;
  /** Which of the three inks belongs to something at the top of this wall. */
  readonly inkOf: (entry: Node) => number;
  /** How many names stay readable at this size. */
  readonly budget: number;
}

export const INKS = 3;
/** The way to the wall is not something that was lost, so it has no ink of its own. */
const OUTER_INK = 3;
const WISH = [46, 26, 20, 17, 15];
const GENERATED_WISH = 13;
const LONGEST = 46;
/** Nobody reads a hash to its end. */
const LONGEST_GENERATED = 18;
/** Machine-made folders above this many files are shown as one name. */
const GENERATED_LIMIT = 24;
/** Among many sibling folders, opening a few would look like a mistake. */
const CROWD = 40;

/** Paths, not item ids: a file that was saved again is still the same name on the wall. */
export function keyOf(node: Node): string {
  return `${node.parent ? keyOf(node.parent) : (node.item?.home ?? "")}/${node.name}`;
}
export const isFolder = (node: Node) => !node.item || node.item.kind === "directory";

function newest(roots: readonly Node[]) {
  const times = new Map<Node, number>();
  const order = roots.slice();
  for (const node of order) for (const child of node.children) order.push(child);
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]!;
    let time = isFolder(node) ? 0 : node.item!.modifiedMs;
    for (const child of node.children) if (!child.generated || node.generated) time = Math.max(time, times.get(child)!);
    times.set(node, time);
  }
  return times;
}

/** Stands for the names beside each other that found no room and have no folder in common. */
const crowd = (children: readonly Node[]): Node => ({
  item: null,
  name: "",
  parent: null,
  children,
  files: children.reduce((sum, n) => sum + n.files, 0),
  bytes: children.reduce((sum, n) => sum + n.bytes, 0),
  generated: false,
});

/** A lone outer folder is not worth its own block: its contents are the wall. Strays without a place join them. */
function unwrap(entries: readonly Node[]) {
  const outer: Node[] = [];
  for (;;) {
    const [folder, ...others] = entries.toSorted((a, b) => b.children.length - a.children.length);
    if (!folder?.children.length || others.some((n) => n.parent || n.children.length || n.item?.home)) break;
    outer.push(folder);
    entries = [...folder.children, ...others];
    if (others.length) break;
  }
  return { outer, entries };
}

export function planWall({ roots, inside, inkOf, budget }: PlanInput): Plan {
  const { outer, entries: all } = unwrap(inside ? inside.children : roots);
  const times = newest(all);
  const machine = (node: Node) => node.generated && !inside?.generated;
  const byAge = (a: Node, b: Node) => Number(machine(a)) - Number(machine(b)) || times.get(b)! - times.get(a)!;

  const entries = all.length > budget ? all.toSorted(byAge).slice(0, Math.floor(budget * 0.7)) : all;
  const inks = new Map<Node, number>();
  for (const node of entries.toSorted(byAge)) inks.set(node, inkOf(node));

  // Open folders, newest first, while there is room for what is directly inside them.
  const open = new Set<Node>();
  const shown = new Map<Node, Node[]>();
  let room = budget - entries.length;
  const waiting = entries.filter(isFolder);
  while (waiting.length) {
    waiting.sort(byAge);
    const folder = waiting.shift()!;
    if (machine(folder) && folder.files > GENERATED_LIMIT) continue;
    const siblings = (folder.parent?.children ?? roots).filter(isFolder);
    if (siblings.length > CROWD && siblings.reduce((sum, s) => sum + s.children.length, 0) > room) continue;
    let children = folder.children.toSorted(byAge);
    if (children.length > room) {
      if (room < 60 || machine(folder)) continue;
      children = children.slice(0, Math.floor(room * 0.6));
    }
    room -= children.length;
    open.add(folder);
    shown.set(folder, children);
    waiting.push(...children.filter(isFolder));
  }

  const make = (node: Node, kind: WallName["kind"], text: string, wish: number, ink: number): WallName => ({
    key: kind === "more" ? `${keyOf(node)}+` : keyOf(node),
    text,
    wish,
    ink,
    kind,
    node,
  });
  const title = (node: Node) => short(visible(node.name!), machine(node) ? LONGEST_GENERATED : LONGEST);

  interface Block {
    time: number;
    machine: boolean;
    names: WallName[];
  }
  const blocks: Block[] = [];
  const closed: WallName[] = [];
  const crowded = entries.length > 6 ? Math.sqrt(6 / entries.length) : 1;

  function block(folder: Node | null, children: readonly Node[], ink: number | null, depth: number, prefix: string) {
    const shut = children.filter((c) => !open.has(c) && isFolder(c) && machine(c));
    const direct = children.filter((c) => !open.has(c) && !shut.includes(c));
    const isMachine = folder ? machine(folder) : false;
    const damp = Math.min(1.12, Math.max(0.55, (24 / Math.max(1, direct.length)) ** 0.22));
    const wish = isMachine ? GENERATED_WISH : (WISH[depth] ?? WISH.at(-1)!) * damp;
    const colour = (node: Node) => ink ?? inks.get(node)!;
    const names = direct.map((node) => {
      if (!isFolder(node)) return make(node, "file", title(node), wish, colour(node));
      const files = direct.length > CROWD ? count(node.files) : plural(node.files, "file");
      return make(node, "closed", `${title(node)}/ ${files}`, wish * 1.2, colour(node));
    });
    // Machine-made folders that are too large to open stand at the very edge, whoever they belong to.
    for (const node of shut)
      closed.push(
        make(
          node,
          "closed",
          `${title(node)}/ ${plural(node.files, "file")}`,
          44 + 14 * Math.log10(node.files + 1),
          colour(node),
        ),
      );
    const rest = (folder ? folder.children : all).length - children.length;
    const whole = folder ?? outer.at(-1) ?? inside ?? crowd(all);
    if (rest) names.push(make(whole, "more", plural(rest, "more file"), wish * 1.4, ink ?? inks.get(children[0]!)!));
    if (folder && names.length === 1 && depth > 0 && direct[0] && !isFolder(direct[0]))
      names[0] = { ...names[0]!, text: isMachine ? names[0]!.text : short(`${prefix}${names[0]!.text}`, LONGEST) };
    else if (folder && names.length) {
      const label = depth === 0 ? 128 * crowded : wish * 1.15;
      names.unshift(make(folder, "folder", prefix, isMachine ? wish : label, ink!));
    }
    if (names.length)
      blocks.push({ time: Math.max(0, ...direct.map((n) => times.get(n)!)), machine: isMachine, names });
    for (const child of children)
      if (open.has(child))
        block(
          child,
          shown.get(child)!,
          colour(child),
          folder ? depth + 1 : 0,
          `${folder && !names.length ? prefix : ""}${title(child)}/`,
        );
  }
  block(null, entries, null, 0, "");
  blocks.sort((a, b) => Number(a.machine) - Number(b.machine) || b.time - a.time);

  const files = blocks.flatMap((b) => b.names.filter((n) => n.kind === "file"));
  // Inside a machine-made folder nothing counts as a person's work, so the newest file has to do.
  const middle = lastSaved(entries) ?? files.toSorted((a, b) => times.get(b.node)! - times.get(a.node)!)[0]?.node;
  let hero: Plan["hero"] = null;
  if (middle) {
    const home = blocks.find((b) => b.names.some((n) => n.node === middle && n.kind === "file"));
    const parent = middle.parent && !outer.includes(middle.parent) ? middle.parent : null;
    const ink = home?.names[0]?.ink ?? 0;
    const folder =
      home?.names.find((n) => n.kind === "folder") ??
      (parent && make(parent, "folder", `${title(parent)}/`, WISH[0]!, ink));
    if (home) home.names = home.names.filter((n) => n.node !== middle && n.key !== folder?.key);
    hero = { file: make(middle, "file", title(middle), WISH[0]!, ink), folder };
  }
  const edge = closed.toSorted((a, b) => b.wish - a.wish);
  if (outer.length) {
    const home = outer[0]!.item?.home ?? "";
    const path = `${home}${home.endsWith("/") ? "" : "/"}${outer.map(title).join("/")}/`;
    edge.push(make(outer.at(-1)!, "container", short(path, 80), 44, OUTER_INK));
  }
  const strips = bands(blocks.map((b) => b.names).filter((n) => n.length));
  if (edge.length) strips.push(edge);
  return { hero, strips, total: strips.reduce((n, s) => n + s.length, 0) + (hero ? 1 : 0) };
}

export const areaOf = (n: WallName) =>
  ((measure(n.text).corners[0] * 0.7 + measure(n.text).corners[2] * 0.3) / LINE + 0.4) * n.wish ** 2;

// Thin bands make unreadable columns and thick ones hide the order, so neighbours share and giants split.
function bands(blocks: WallName[][]) {
  const weigh = (names: readonly WallName[]) => names.reduce((sum, n) => sum + areaOf(n), 0);
  const total = blocks.reduce((sum, b) => sum + weigh(b), 0);
  const merged: WallName[][] = [];
  let thin = false;
  for (const names of blocks) {
    if (thin) merged.at(-1)!.push(...names);
    else merged.push([...names]);
    thin = weigh(merged.at(-1)!) < total * 0.06;
  }
  if (thin && merged.length > 1) merged.at(-2)!.push(...merged.pop()!);
  return merged.flatMap((names) => {
    const parts = Math.min(names.length, Math.ceil(weigh(names) / total / 0.2));
    const cut = (i: number) => Math.round((names.length * i) / parts);
    return Array.from({ length: parts }, (_, i) => names.slice(cut(i), cut(i + 1)));
  });
}
