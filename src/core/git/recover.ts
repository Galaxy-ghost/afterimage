import type { Files } from "../files.ts";
import type { History, Item } from "../history.ts";
import { MiB, type NameGuess, type Progress } from "../types.ts";
import { blobHash, type Entry, parseIndex } from "./index.ts";
import { objects } from "./objects.ts";

function tree(h: History) {
  const children = new Map<number | string, Map<string, Item[]>>();
  function add(item: Item) {
    const parent = item.parent ?? item.home;
    if (!item.name || parent === null) return;
    let names = children.get(parent);
    if (!names) {
      names = new Map();
      children.set(parent, names);
    }
    const list = names.get(item.name);
    if (list) list.push(item);
    else names.set(item.name, [item]);
  }
  for (const item of h.items) add(item);
  function child(parent: Item | string, name: string, time: number) {
    return children
      .get(typeof parent === "string" ? parent : parent.id)
      ?.get(name)
      ?.findLast((x) => x.born <= time && time < x.died);
  }
  function locate(root: Item | string, entry: Entry, time: number) {
    const parts = entry.path.split("/");
    const name = parts.pop()!;
    if (typeof root === "string") {
      let parent: Item | string = root;
      for (const part of parts) {
        const next = child(parent, part, time);
        if (next) parent = next;
        else if (typeof parent === "string") parent = parent === "/" ? parent + part : `${parent}/${part}`;
        else return;
      }
      return child(parent, name, time);
    }
    let dir: Item | undefined = root;
    for (const part of parts) {
      dir = child(dir, part, time);
      if (!dir) break;
    }
    const named = dir && child(dir, name, time);
    if (named) return named;
    const candidate = h.at(entry.inode, time)?.item;
    if (
      candidate?.kind !== "file" ||
      candidate.size !== entry.size ||
      candidate.modifiedMs !== entry.modifiedMs ||
      (candidate.name && candidate.name !== name) ||
      candidate.died !== root.died
    )
      return;
    const ancestors = new Map<number, Item>();
    let ancestor = candidate.parent;
    for (let i = parts.length - 1; i >= 0 && ancestor !== null; i--) {
      const d = h.items[ancestor]!;
      if (d === root || d.kind !== "directory" || (d.name && d.name !== parts[i])) return;
      ancestors.set(i, d);
      ancestor = d.parent;
    }
    dir = root;
    for (const [i, part] of parts.entries()) {
      let next = child(dir, part, time);
      if (!next) {
        next = ancestors.get(i);
        if (!next) {
          next = {
            ...root,
            id: h.items.length,
            home: null,
            name: part,
            parent: dir.id,
            inode: 0,
            mode: 0,
            modifiedMs: 0,
            size: 0,
            condition: "name-only",
          };
          h.items.push(next);
        }
        next.parent = dir.id;
        next.name = part;
        add(next);
      }
      dir = next;
    }
    candidate.name = name;
    candidate.parent = dir.id;
    add(candidate);
    return candidate;
  }
  return { locate, child, add };
}

function safe(name: string) {
  return !!name && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

export async function recover(h: History, f: Files, progress: (p: Progress) => void) {
  const { locate, child, add } = tree(h);
  const candidates = new Map<Item, Entry>();
  const indices = h.items.filter((x) => x.name === "index" && x.parent !== null && x.size <= 64 * MiB && f.readable(x));
  const total = indices.length;
  progress({ stage: "git", done: 0, total });
  for (const [i, index] of indices.entries()) {
    const git = h.items[index.parent!]!;
    if ((git.name && git.name !== ".git") || git.died !== index.died) continue;
    const root = git.parent === null ? git.home : h.items[git.parent]!;
    if (root === null) continue;
    const bytes = await f.range(index, 0, index.size);
    let entries: Entry[];
    try {
      entries = await parseIndex(bytes);
    } catch (error) {
      if (error instanceof RangeError) continue;
      throw error;
    }
    if (!entries.length) continue;
    if (!git.name) {
      git.name = ".git";
      add(git);
    }
    for (const entry of entries) {
      const item = locate(root, entry, index.died - 1);
      if (!item || (item.kind !== "file" && item.kind !== "symlink")) continue;
      if (item.condition === "name-only") {
        item.size = entry.size;
        item.mode = entry.mode;
        item.modifiedMs = entry.modifiedMs;
        item.unreadableBytes = entry.size;
      }
      candidates.set(item, entry);
    }
    progress({ stage: "git", done: i + 1, total });
  }
  progress({ stage: "git", done: total, total });
  const get = objects(h.items, f);
  async function* verify(signal: AbortSignal) {
    const whole = h.items.filter((x) => x.kind === "file" && x.condition === "intact");
    let trimmed = false;
    for (const item of whole) {
      const blank = await f.zeroBlocks(item, true);
      const lost = blank || (item.lateSave ? await f.zeroTail(item) : 0);
      if (signal.aborted) return;
      trimmed ||= blank > 0;
      if (!lost) continue;
      item.condition = "damaged";
      item.unreadableBytes = lost;
      yield item;
    }
    // A trimmed SSD returns zeros for freed blocks while every allocation record still looks clean.
    // A host can discard just part of an UNMAPPED payload without trimming the rest of the disk.
    for (const item of h.items) {
      if (item.kind !== "file" || item.condition === "verified") continue;
      if (!f.unmapped(item) && !(trimmed && item.condition === "intact")) continue;
      const lost = await f.zeroBlocks(item, false);
      if (signal.aborted) return;
      if (lost <= item.unreadableBytes) continue;
      item.condition = "damaged";
      item.unreadableBytes = lost;
      yield item;
    }
    for (const [item, entry] of candidates) {
      if (signal.aborted) return;
      if (item.condition === "verified" || item.size > 64 * MiB) continue;
      if (f.readable(item)) {
        const data = await f.range(item, 0, item.size);
        if (signal.aborted) return;
        if ((await blobHash(data)) === entry.oid) {
          if (signal.aborted) return;
          if (item.kind === "symlink") item.linkTarget = new TextDecoder().decode(data);
          item.condition = "verified";
          item.unreadableBytes = 0;
          // Git saw the last save, so there is no later edit to lose.
          if (item.modifiedMs === entry.modifiedMs) item.lateSave = false;
          yield item;
          continue;
        }
      }
      // Keep worktree edits even if the index points to a recoverable older blob.
      if (
        item.condition === "intact" ||
        (item.condition === "damaged" && (item.modifiedMs !== entry.modifiedMs || item.size !== entry.size))
      )
        continue;
      let bytes: Uint8Array | null;
      try {
        bytes = await get(entry.oid, signal);
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
      if (signal.aborted) return;
      if (!bytes) continue;
      item.size = bytes.length;
      item.condition = "verified";
      item.unreadableBytes = 0;
      item.origin = "git-history";
      if (item.kind === "symlink") item.linkTarget = new TextDecoder().decode(bytes);
      f.restored.set(item, async () => {
        const result = await get(entry.oid, new AbortController().signal);
        if (!result) throw new RangeError("Git object no longer readable");
        return result;
      });
      yield item;
    }
  }
  async function guessName(id: number): Promise<NameGuess | null> {
    const root = h.items[id];
    if (root?.kind !== "directory") return null;
    const t = root.died - 1;
    const git = child(root, ".git", t);
    const config = git && child(git, "config", t);
    const pkg = child(root, "package.json", t);
    for (const file of [config, pkg]) {
      if (!file || !f.readable(file) || file.size > MiB) continue;
      const text = new TextDecoder().decode(await f.range(file, 0, file.size));
      if (file === config) {
        const remote = /^\s*url\s*=\s*(\S+)/im.exec(text)?.[1];
        const name = remote
          ?.replace(/\/$/, "")
          .split(/[/:]/)
          .pop()
          ?.replace(/\.git$/, "");
        if (name && safe(name)) return { name, from: "git-remote" };
      } else {
        try {
          const value = JSON.parse(text)?.name;
          if (typeof value !== "string") continue;
          const name = value.split("/").pop()!;
          if (safe(name)) return { name, from: "package-manifest" };
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
    }
    return null;
  }
  return { verify, guessName };
}
