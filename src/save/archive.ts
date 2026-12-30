import { type LostItem, MiB } from "../core/types.ts";
import type { Node } from "../model/index.ts";
import { entry, pad, type Write } from "./tar.ts";

export interface Source {
  read(id: number): AsyncIterable<Uint8Array>;
}
export interface Selection {
  readonly node: Node;
  readonly name: string;
}
export interface SaveProgress {
  readonly files: number;
  readonly total: number;
  /** File content bytes, including any zero fill, excluding tar metadata. */
  readonly bytes: number;
}
export interface SaveResult {
  /** What each file was known to be while its bytes were written. Checking may still change the item itself. */
  readonly written: LostItem[];
  readonly nameOnly: number[];
  readonly skipped: number[];
}

export function checkName(name: string) {
  if (!name || name === "." || name === ".." || /[/\0]/.test(name)) throw new RangeError("Unsafe file name");
}

function unique(names: Map<string, number>, name: string) {
  checkName(name);
  let next = names.get(name);
  if (!next) {
    names.set(name, 2);
    return name;
  }
  let result: string;
  const dot = name.lastIndexOf(".");
  const split = dot > 0 ? dot : name.length;
  do {
    result = `${name.slice(0, split)} (${next++})${name.slice(split)}`;
  } while (names.has(result));
  names.set(name, next);
  names.set(result, 2);
  return result;
}

function skip(item: LostItem) {
  if (item.condition === "name-only") return "nameOnly";
  if (item.kind === "other") return "skipped";
  // Links keep targets outside the archive: package managers rely on them, and no entry is ever written through one.
  if (item.kind === "symlink" && (!item.linkTarget || item.linkTarget.includes("\0"))) return "skipped";
  return null;
}

function count(node: Node): number {
  const item = node.item;
  if (item && item.kind !== "directory") return skip(item) ? 0 : 1;
  let files = 0;
  for (const child of node.children) files += count(child);
  return files;
}

type Remark = "damaged" | "lateSave" | "gitHistory" | "nameOnly" | "skipped";
const headings: Record<Remark, string> = {
  damaged: "Damaged files. Missing data was filled with zeros.",
  lateSave: "The last save may not have reached the disk.",
  gitHistory: "Recovered from Git history. Later edits may be missing.",
  nameOnly: "Only the name survived. These entries were not saved.",
  skipped: "Not saved: sockets, devices and links whose target is gone.",
};

async function contents(source: Source, item: LostItem, write: Write, signal: AbortSignal) {
  let remaining = item.size;
  const reader = source.read(item.id)[Symbol.asyncIterator]();
  try {
    while (remaining > 0) {
      signal.throwIfAborted();
      let part: IteratorResult<Uint8Array>;
      try {
        part = await reader.next();
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        break;
      }
      if (part.done || !part.value.length) break;
      const bytes = part.value.subarray(0, remaining);
      await write(bytes);
      remaining -= bytes.length;
    }
  } finally {
    await reader.return?.();
  }
  if (!remaining) return true;
  const zeros = new Uint8Array(Math.min(MiB, remaining));
  while (remaining > 0) {
    signal.throwIfAborted();
    await write(zeros.subarray(0, remaining));
    remaining -= Math.min(zeros.length, remaining);
  }
  return false;
}

export async function writeTar(
  source: Source,
  roots: readonly Selection[],
  write: Write,
  onProgress: (p: SaveProgress) => void,
  signal: AbortSignal,
): Promise<SaveResult> {
  signal.throwIfAborted();
  const result: SaveResult = { written: [], nameOnly: [], skipped: [] };
  const paths = new Map<Remark, string[]>();
  function note(kind: Remark, path: string) {
    if (!paths.has(kind)) paths.set(kind, []);
    paths.get(kind)!.push(path.replaceAll("\n", "\\n").replaceAll("\r", "\\r"));
  }
  const total = roots.reduce((sum, root) => sum + count(root.node), 0);
  let bytes = 0;
  const progress = () => onProgress({ files: result.written.length, total, bytes });
  progress();

  async function writeContent(chunk: Uint8Array) {
    signal.throwIfAborted();
    await write(chunk);
    bytes += chunk.length;
    if (chunk.length >= MiB) progress();
  }

  async function save(node: Node, path: string) {
    signal.throwIfAborted();
    // Verification can change the size and origin while the output stream is awaiting a write.
    const item = node.item && { ...node.item };
    const skipped = item && skip(item);
    if (item && skipped) {
      result[skipped].push(item.id);
      note(skipped, path);
    }
    if (!item || item.kind === "directory") {
      if (!skipped) await entry(write, path, item?.mode ?? 0o755, item?.modifiedMs ?? 0, 0, "5", "");
      const names = new Map<string, number>();
      for (const child of node.children) {
        const name = unique(names, child.name ?? `unnamed-${child.item!.id}`);
        await save(child, `${path}/${name}`);
      }
      return;
    }
    if (skipped) return;

    const link = item.kind === "symlink";
    const size = link ? 0 : item.size;
    await entry(write, path, item.mode, item.modifiedMs, size, link ? "2" : "0", item.linkTarget ?? "");
    const complete = link || (await contents(source, item, writeContent, signal));
    await pad(write, size);
    if (!complete) item.condition = "damaged";
    if (item.condition === "damaged") note("damaged", path);
    if (item.lateSave) note("lateSave", path);
    if (item.origin === "git-history") note("gitHistory", path);
    result.written.push(item);
    progress();
  }
  const names = new Map([["AFTERIMAGE.txt", 2]]);
  for (const { node, name } of roots) await save(node, unique(names, name));
  signal.throwIfAborted();
  const { length } = result.written;
  const lines = [`Afterimage saved ${length} ${length === 1 ? "file" : "files"}.`];
  for (const key of Object.keys(headings) as Remark[]) {
    const list = paths.get(key);
    if (list) {
      lines.push("", headings[key]);
      for (const path of list) lines.push(path);
    }
  }
  const report = new TextEncoder().encode(`${lines.join("\n")}\n`);
  await entry(write, "AFTERIMAGE.txt", 0o644, Math.floor(Date.now() / 1000) * 1000, report.length, "0", "");
  await write(report);
  await pad(write, report.length);
  await write(new Uint8Array(1024));
  signal.throwIfAborted();
  return result;
}
