// A selection holds the topmost chosen nodes. Choosing a folder with 99,900 files costs as much as choosing one.
import type { Node } from "../model/index.ts";
import type { Selection as SaveRoot } from "../save/index.ts";

export type Selection = Set<Node>;

export function isChosen(selection: Selection, node: Node): boolean {
  for (let up: Node | null = node; up; up = up.parent) if (selection.has(up)) return true;
  return false;
}
const holds = (folder: Node, node: Node) => {
  for (let up: Node | null = node.parent; up; up = up.parent) if (up === folder) return true;
  return false;
};
/** Every folder that has something chosen somewhere inside it. */
export function foldersAround(selection: Selection): ReadonlySet<Node> {
  const around = new Set<Node>();
  for (const node of selection) for (let up = node.parent; up && !around.has(up); up = up.parent) around.add(up);
  return around;
}

export function toggle(selection: Selection, node: Node) {
  if (!isChosen(selection, node)) {
    for (const other of selection) if (holds(node, other)) selection.delete(other);
    selection.add(node);
    return;
  }
  // Everything beside the path from the chosen folder down to this node stays chosen.
  let up: Node = node;
  while (!selection.has(up)) {
    for (const sibling of up.parent!.children) if (sibling !== up) selection.add(sibling);
    up = up.parent!;
  }
  selection.delete(up);
}

export const filesOf = (selection: Selection) => [...selection].reduce((sum, n) => sum + n.files, 0);

/** Copies only the branches that lead to something chosen, so the archive keeps the original folders. */
export function chosenRoots(roots: readonly Node[], selection: Selection | null): SaveRoot[] {
  if (!selection) return roots.map((node) => ({ node, name: node.name! }));
  const needed = foldersAround(selection);
  const prune = (node: Node): Node | null => {
    if (selection.has(node)) return node;
    if (!needed.has(node)) return null;
    return { ...node, children: node.children.map(prune).filter((c) => c !== null) };
  };
  return roots.map(prune).flatMap((node) => (node ? [{ node, name: node.name! }] : []));
}
