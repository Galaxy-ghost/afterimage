// Which files are already on the reader's disk, and how fast their names turn black.
import type { Node } from "../model/index.ts";
import { clamp } from "../wall/math.ts";
import { filesIn } from "./scope.ts";

const SHOW_MS = 2200;

export class Ink {
  private readonly saved = new Set<number>();
  /** Saved files under each folder of the current moment. */
  private readonly within = new Map<Node, number>();
  private before: readonly number[] = [];
  private order: readonly Node[] = [];
  private written = 0;
  private shown = 0;
  private start = 0;

  has(id: number) {
    return this.saved.has(id);
  }
  shareOf(folder: Node) {
    return folder.files ? (this.within.get(folder) ?? 0) / folder.files : 0;
  }
  /** Every moment has its own tree, so the folders are counted again on arrival. */
  count(roots: readonly Node[]) {
    this.within.clear();
    if (!this.saved.size) return;
    for (const node of filesIn(roots)) if (this.saved.has(node.item!.id)) this.countUp(node);
  }

  begin(files: readonly Node[]) {
    this.before = [...this.saved];
    this.order = files;
    this.written = this.shown = this.start = 0;
  }
  wrote(files: number) {
    this.written = files;
  }
  get dry() {
    return this.shown === this.order.length;
  }
  /** Small archives are written faster than an eye can follow, so the ink takes its time. True if a name changed. */
  spread(now: number) {
    this.start ||= now;
    const pace = clamp((now - this.start) / SHOW_MS, 0, 1);
    return this.showUpTo(Math.min(this.written, Math.ceil(pace * this.order.length)));
  }
  spreadAtOnce() {
    return this.showUpTo(this.written);
  }
  /** Files that could not be written after all. */
  lift(ids: readonly number[]) {
    for (const id of ids) this.saved.delete(id);
  }
  undo() {
    this.saved.clear();
    for (const id of this.before) this.saved.add(id);
  }

  private showUpTo(goal: number) {
    if (goal === this.shown) return false;
    for (const node of this.order.slice(this.shown, goal)) {
      if (this.saved.has(node.item!.id)) continue;
      this.saved.add(node.item!.id);
      this.countUp(node);
    }
    this.shown = goal;
    return true;
  }
  private countUp(file: Node) {
    for (let up: Node | null = file; up; up = up.parent) this.within.set(up, (this.within.get(up) ?? 0) + 1);
  }
}
