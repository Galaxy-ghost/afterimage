import { Bytes } from "./binary.ts";
import { updateCrc32c } from "./crc32c.ts";
import type { Volume } from "./ext4-volume.ts";
import type { History, Item, Life } from "./history.ts";
import { type Inode, inode, runs } from "./inode.ts";
import type { Journal } from "./journal.ts";
import type { EntryKind } from "./types.ts";

const decoder = new TextDecoder();

function* records(bytes: Uint8Array) {
  const data = new Bytes(bytes);
  for (let p = 0; p + 8 <= bytes.length; ) {
    const id = data.u32(p);
    const length = data.u16(p + 4),
      nameLength = data.view.getUint8(p + 6);
    if (length < 8 || length % 4 || p + length > bytes.length || nameLength > length - 8) break;
    if (id && nameLength) {
      const name = decoder.decode(data.bytes(p + 8, nameLength));
      if (!name.includes("/") && !name.includes("\0")) yield { id, name, type: bytes[p + 7] };
    }
    p += length;
  }
}

function valid(v: Volume, node: Inode, bytes: Uint8Array) {
  if (!v.metadataCsum) return true;
  const b = new Bytes(bytes);
  const tail = bytes.length - 12;
  if (b.u32(tail + 4) === 0xde00000c) return updateCrc32c(node.seed, bytes.subarray(0, tail)) === b.u32(tail + 8);
  // An indexed directory stores the checksum after its dx_entry array.
  const offset = b.u16(4) === 12 ? 32 : 8;
  const limit = b.u16(offset),
    count = b.u16(offset + 2);
  if (!count || count > limit || offset + 8 * limit !== bytes.length - 8) return false;
  const crc = updateCrc32c(node.seed, bytes.subarray(0, offset + 8 * count));
  return updateCrc32c(crc, new Uint8Array(8)) === b.u32(bytes.length - 4);
}

async function* blocks(v: Volume, node: Inode, readIndex: (block: number) => Promise<Uint8Array>) {
  let left = 65536;
  for await (const run of runs(v, node, readIndex)) {
    for (let i = 0; i < run.length && (run.logical + i) * v.blockSize < node.size; i++) {
      if (--left < 0) throw new RangeError("Directory block limit exceeded");
      yield run.physical + i;
    }
  }
}

async function* current(v: Volume, node: Inode) {
  if (node.inline) {
    yield { name: "..", id: new Bytes(node.inline).u32(0) };
    yield* records(node.inline.subarray(4, 60));
    yield* records(node.inline.subarray(60));
    return;
  }
  for await (const block of blocks(v, node, (b) => v.read(b, 1))) {
    const bytes = await v.read(block, 1);
    if (valid(v, node, bytes)) yield* records(bytes);
  }
}

function paths(v: Volume) {
  const cache = new Map<number, string>([[2, "/"]]);
  async function path(id: number): Promise<string | null> {
    const chain = new Map<number, string>();
    while (!cache.has(id)) {
      if (chain.size >= 128 || chain.has(id)) return null;
      const dir = await inode(v, id);
      if (dir.kind !== "directory") return null;
      let parent = 0;
      for await (const row of current(v, dir))
        if (row.name === "..") {
          parent = row.id;
          break;
        }
      if (!parent) return null;
      for await (const row of current(v, await inode(v, parent))) {
        if (row.id === id) {
          chain.set(id, row.name);
          break;
        }
      }
      if (!chain.has(id)) return null;
      id = parent;
    }
    let result = cache.get(id)!;
    for (const [child, name] of [...chain].reverse()) {
      result = result === "/" ? result + name : `${result}/${name}`;
      cache.set(child, result);
    }
    return result;
  }
  return path;
}

const kinds = new Map<number, EntryKind>([
  [1, "file"],
  [2, "directory"],
  [7, "symlink"],
]);

export async function folders(v: Volume, j: Journal, h: History) {
  const home = paths(v);
  const parents = new Map<Item, number>();
  function nameOnly(id: number, kind: EntryKind, born: number, died: number) {
    const item: Item = {
      id: h.items.length,
      parent: null,
      home: null,
      name: null,
      kind,
      inode: id,
      size: 0,
      modifiedMs: 0,
      mode: 0,
      linkTarget: null,
      born,
      died,
      condition: "name-only",
      origin: "disk",
      unreadableBytes: 0,
      lateSave: false,
    };
    h.items.push(item);
    return item;
  }
  async function directory(dir: Life) {
    const { node, born, died } = dir;
    const present = new Map<string, number>();
    const matched = new Set<string>();
    function assign(bytes: Uint8Array, from: number, until: number) {
      for (const { id, name, type } of records(bytes)) {
        if (name === "." || id > v.inodes || id === node.id) continue;
        if (name === "..") {
          if (dir.item) parents.set(dir.item, id);
          continue;
        }
        const child = h.at(id, until - 1);
        const key = `${id}/${child?.born}/${name}`;
        if (matched.has(key)) continue;
        matched.add(key);
        if (!dir.item && !child?.item && present.get(name) === id) continue;
        const kind = kinds.get(type!) ?? "other";
        let item: Item;
        if (
          !child ||
          (type && kind !== child.node.kind) ||
          (child.node.kind !== "directory" && child.changed >= until)
        ) {
          item = nameOnly(id, kind, from, until);
        } else if (child.node.kind === "directory") {
          if (!child.item || child.item.name) continue;
          item = child.item;
        } else if (child.item && !child.item.name && child.died === until) {
          item = child.item;
        } else {
          item = h.link(child, until);
        }
        item.name = name;
        item.parent = dir.item?.id ?? null;
        if (!dir.item) parents.set(item, node.id);
      }
    }
    if (!dir.item) {
      for await (const row of current(v, await inode(v, node.id))) present.set(row.name, row.id);
    }
    if (node.inline) {
      if (dir.item) parents.set(dir.item, new Bytes(node.inline).u32(0));
      assign(node.inline.subarray(4, 60), born, Math.min(died, j.commits.length));
      assign(node.inline.subarray(60), born, Math.min(died, j.commits.length));
      return;
    }
    const index = (b: number) => (dir.item ? j.at(b, died - 1) : v.read(b, 1));
    for await (const block of blocks(v, node, index)) {
      let until = Math.min(died, j.commits.length);
      const versions = j.history.get(block) ?? [];
      for (let i = versions.length - 1; i >= 0; i--) {
        const version = versions[i]!;
        if (version.at >= died) continue;
        if (version.address === null) break;
        const bytes = await j.read(version);
        if (!valid(v, node, bytes)) break;
        assign(bytes, Math.max(born, version.at), until);
        until = version.at;
        if (until <= born) break;
      }
      if (!dir.item || until !== died) continue;
      // Linux revokes a directory when freeing it. Its checksum binds the residual page to this inode generation.
      const revoke = versions.length === 1 && versions[0]!.at === died && versions[0]!.address === null;
      if (versions.length && !(revoke && v.metadataCsum)) continue;
      if (!(await j.free(block, died - 1))) continue;
      const bytes = await v.read(block, 1);
      if (valid(v, node, bytes)) assign(bytes, born, died);
    }
  }
  for (const dir of h.directories) {
    try {
      await directory(dir);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  for (const [item, id] of parents) {
    if (item.parent !== null) continue;
    const parent = h.at(id, item.died - 1)?.item;
    if (parent && parent !== item) item.parent = parent.id;
    else {
      try {
        item.home = await home(id);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
    }
  }
}
