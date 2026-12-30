// Everything that exists at one moment. The wall, the list, search, selection, saving and the summary all read this.
import type { LostItem, NameGuess } from "../core/types.ts";
import { type Node, treeAt } from "../model/index.ts";

type Open<T> = { -readonly [K in keyof T]: T[K] };

export interface Scope {
  readonly at: number;
  readonly roots: readonly Node[];
  readonly files: number;
  readonly bytes: number;
  /** Folders and files whose own name is gone. They carry a stand-in name here. */
  readonly unnamed: ReadonlySet<Node>;
}
export interface Names {
  /** Typed by the person, by item id. */
  readonly typed: Map<number, string>;
  readonly guessed: Map<number, NameGuess>;
}

export const isFolder = (node: Node) => !node.item || node.item.kind === "directory";
const nameFor = (id: number, names: Names) => names.typed.get(id) ?? names.guessed.get(id)?.name ?? `unnamed-${id}`;

export function scopeAt(items: readonly LostItem[], at: number, names: Names): Scope {
  const everything = treeAt(items, at);
  // Empty folders that were deleted elsewhere hold nothing to bring back, and their places would lengthen every path.
  const full = everything.filter((node) => node.files > 0);
  const found = full.length ? full : everything;
  const unnamed = new Set<Node>();
  const stack: Open<Node>[] = [...found];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.name === null) {
      node.name = nameFor(node.item!.id, names);
      unnamed.add(node);
    }
    for (const child of node.children) stack.push(child);
  }
  const roots = underHomes(found);
  const sum = (key: "files" | "bytes") => found.reduce((n, node) => n + node[key], 0);
  return { at, roots, files: sum("files"), bytes: sum("bytes"), unnamed };
}

/** Changes the name everywhere at once, because everything reads the same tree. */
export function rename(node: Node, name: string, names: Names) {
  names.typed.set(node.item!.id, name);
  (node as Open<Node>).name = name;
}

/** With losses in several places, the folders they were in become part of the tree and of the archive. */
function underHomes(roots: readonly Node[]): readonly Node[] {
  if (new Set(roots.map((r) => r.item?.home).filter(Boolean)).size < 2) return roots;
  const top: Node[] = [];
  const places = new Map<string, Node>();
  const place = (path: string): Node | null => {
    const parts = path.split("/").filter(Boolean);
    if (!parts.length) return null;
    const key = parts.join("/");
    const known = places.get(key);
    if (known) return known;
    const parent = place(parts.slice(0, -1).join("/"));
    const node = { item: null, name: parts.at(-1)!, parent, children: [], files: 0, bytes: 0, generated: false };
    places.set(key, node);
    ((parent?.children as Node[]) ?? top).push(node);
    return node;
  };
  for (const root of roots) {
    const parent = root.item?.home ? place(root.item.home) : null;
    (root as Open<Node>).parent = parent;
    ((parent?.children as Node[]) ?? top).push(root);
    for (let up = parent as Open<Node> | null; up; up = up.parent as Open<Node> | null) {
      up.files += root.files;
      up.bytes += root.bytes;
    }
  }
  for (const node of places.values()) (node as Open<Node>).generated = node.children.every((c) => c.generated);
  return top;
}

export function pathOf(node: Node): string {
  const parts = [node.name!];
  let top = node;
  while (top.parent) {
    top = top.parent;
    parts.unshift(top.name!);
  }
  const home = top.item?.home ?? (top.item ? "" : "/");
  return `${home}${home && !home.endsWith("/") ? "/" : ""}${parts.join("/")}`;
}

/** The same folder at another moment. */
export function sameFolder(roots: readonly Node[], folder: Node): Node | null {
  const trail: string[] = [];
  for (let up: Node | null = folder; up; up = up.parent) trail.unshift(up.name!);
  let level = roots;
  let found: Node | null = null;
  for (const name of trail) {
    found = level.find((n) => n.name === name && isFolder(n)) ?? null;
    if (!found) return null;
    level = found.children;
  }
  return found;
}

export function* filesIn(nodes: readonly Node[]): Generator<Node> {
  const stack = nodes.toReversed();
  while (stack.length) {
    const node = stack.pop()!;
    if (!isFolder(node)) yield node;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
}
