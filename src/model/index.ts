import type { LostItem } from "../core/types.ts";

export interface Node {
  /** Null for a folder inferred from a Git path. */
  readonly item: LostItem | null;
  readonly name: string | null;
  readonly parent: Node | null;
  readonly children: readonly Node[];
  /** Regular files and symbolic links, including entries known only by name. */
  readonly files: number;
  readonly bytes: number;
  readonly generated: boolean;
}

interface Branch extends Node {
  parent: Branch | null;
  children: Branch[];
  files: number;
  bytes: number;
  generated: boolean;
}

const generated = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".next",
  ".cache",
  "target",
  "dist",
  ".pytest_cache",
  ".mypy_cache",
  ".turbo",
  ".nuxt",
  "coverage",
  "build",
]);

// Sorting digit runs by length, then by value, avoids parsing both names on every comparison.
function numberKey(digits: string) {
  const value = digits[0] === "0" ? digits.replace(/^0+/, "") : digits;
  return `0${String.fromCharCode(value.length)}${value}`;
}

// A numbered series needs just one numeric key per entry, even in very wide folders.
function series(nodes: Branch[]) {
  const first = nodes[0]!;
  const pattern = first.name?.match(/^(\D*)\d+(\D*)$/);
  if (!pattern) return;
  const prefix = pattern[1]!,
    suffix = pattern[2]!;
  const numbered = [];
  for (const node of nodes) {
    const name = node.name;
    if (!name || node.item?.kind !== first.item?.kind || !name.startsWith(prefix) || !name.endsWith(suffix)) return;
    const digits = name.slice(prefix.length, name.length - suffix.length);
    if (!/^\d{1,15}$/.test(digits)) return;
    numbered.push({ node, value: Number(digits) });
  }
  return numbered.sort((a, b) => a.value - b.value);
}

function sort(nodes: Branch[]) {
  if (nodes.length < 2) return;
  const numbered = series(nodes);
  if (numbered) {
    for (let i = 0; i < nodes.length; i++) nodes[i] = numbered[i]!.node;
    return;
  }
  const keyed = nodes.map((node) => ({
    node,
    folder: !node.item || node.item.kind === "directory",
    key: node.name?.toLowerCase().replace(/\d+/g, numberKey) ?? "\uffff",
  }));
  keyed.sort((a, b) => {
    if (a.folder !== b.folder) return a.folder ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  for (let i = 0; i < nodes.length; i++) nodes[i] = keyed[i]!.node;
}

/** Something a tool swapped out inside a folder it looks after, such as .git/index. Nobody deleted it. */
export function isHousekeeping(item: LostItem, items: readonly LostItem[]): boolean {
  let folder = item.parent === null ? undefined : items[item.parent];
  if (!folder || folder.died <= item.died) return false;
  for (let depth = 0; folder && depth < 64; depth++) {
    if (folder.name !== null && generated.has(folder.name)) return true;
    folder = folder.parent === null ? undefined : items[folder.parent];
  }
  return false;
}

export function treeAt(items: readonly LostItem[], at: number): Node[] {
  const nodes = new Array<Branch | undefined>(items.length);
  const roots: Branch[] = [];
  const empty: Branch[] = [];
  for (const item of items) {
    if (item.born > at || at >= item.died) continue;
    const file = item.kind === "file" || item.kind === "symlink";
    nodes[item.id] = {
      item: item.inode === 0 && item.kind === "directory" ? null : item,
      name: item.name,
      parent: null,
      children: item.kind === "directory" ? [] : empty,
      files: Number(file),
      bytes: file ? item.size : 0,
      generated: item.name !== null && generated.has(item.name),
    };
  }

  for (const item of items) {
    const node = nodes[item.id];
    if (!node) continue;
    const parent = item.parent === null ? null : nodes[item.parent];
    if (!parent || parent === node || (parent.item && parent.item.kind !== "directory")) {
      if (item.home) node.generated ||= item.home.split("/").some((name) => generated.has(name));
      roots.push(node);
      continue;
    }
    // A corrupt directory can point back into its own subtree.
    if (node.children.length) {
      let ancestor: Branch | null = parent;
      while (ancestor && ancestor !== node) ancestor = ancestor.parent;
      if (ancestor) {
        roots.push(node);
        continue;
      }
    }
    node.parent = parent;
    parent.children.push(node);
  }

  sort(roots);
  if (roots.every((node) => !node.children.length)) return roots;
  const queue = roots.slice();
  for (const node of queue) {
    if (!node.children.length) continue;
    sort(node.children);
    for (const child of node.children) {
      child.generated ||= node.generated;
      queue.push(child);
    }
  }
  for (let i = queue.length - 1; i >= 0; i--) {
    const node = queue[i]!;
    if (!node.parent) continue;
    node.parent.files += node.files;
    node.parent.bytes += node.bytes;
  }
  return roots;
}

export function pathOf(node: Node, unnamed: (node: Node) => string): string {
  const parts = [];
  for (;;) {
    parts.push(node.name ?? unnamed(node));
    if (!node.parent) break;
    node = node.parent;
  }
  const home = node.item?.home;
  return (home ? (home === "/" ? "/" : `${home}/`) : "") + parts.reverse().join("/");
}

export function lastSaved(roots: readonly Node[]): Node | null {
  let latest: Node | null = null;
  const stack = roots.slice();
  while (stack.length) {
    const node = stack.pop()!;
    if (node.generated) continue;
    for (const child of node.children) stack.push(child);
    const item = node.item;
    if (item?.kind !== "file" || item.condition === "name-only" || (item.size && item.unreadableBytes >= item.size))
      continue;
    if (!latest || item.modifiedMs > latest.item!.modifiedMs) latest = node;
  }
  return latest;
}
