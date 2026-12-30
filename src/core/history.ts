import { Bytes } from "./binary.ts";
import { updateCrc32c } from "./crc32c.ts";
import type { Volume } from "./ext4-volume.ts";
import { type Inode, inodeSeed, parseInode } from "./inode.ts";
import type { Journal } from "./journal.ts";
import type { LostItem } from "./types.ts";

export type Item = { -readonly [K in keyof LostItem]: LostItem[K] };
export interface Life {
  node: Inode;
  born: number;
  died: number;
  item: Item | null;
  links: Item[];
  changed: number;
}

function firstInode(v: Volume) {
  const tables = v.descriptors
    .flatMap((d, i) => (d.valid ? [{ start: d.table, id: i * v.inodesPerGroup + 1 }] : []))
    .sort((a, b) => a.start - b.start);
  return (block: number) => {
    let l = 0,
      h = tables.length;
    while (l < h) {
      const m = (l + h) >>> 1;
      if (tables[m]!.start > block) h = m;
      else l = m + 1;
    }
    if (!l) return null;
    const t = tables[l - 1]!;
    const index = (block - t.start) * (v.blockSize / v.inodeSize);
    return index < v.inodesPerGroup ? t.id + index : null;
  };
}

function valid(v: Volume, id: number, bytes: Uint8Array) {
  if (!v.metadataCsum) return true;
  const data = new Bytes(bytes);
  const high = bytes.length >= 132 && data.u16(128) >= 4;
  const expected = data.u16(124) + (high ? data.u16(130) * 65536 : 0);
  data.view.setUint16(124, 0);
  if (high) data.view.setUint16(130, 0);
  const crc = updateCrc32c(inodeSeed(v, id, data.u32(100)), bytes);
  return (high ? crc : crc & 65535) === expected;
}

function birth(j: Journal, bytes: Bytes, at: number, previous: number) {
  if (bytes.view.byteLength < 152 || bytes.u16(128) < 24) return at;
  const ms = bytes.u32(144) * 1000 + Math.floor((bytes.u32(148) >>> 2) / 1e6);
  if (!ms) return at;
  let low = previous,
    high = at;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (j.commits[mid]!.timeMs < ms) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Linux may hold a change in memory for 30 s, wake 5 s late to write it, and commit a deletion 5 s after it happened.
const writebackMs = 40_000;

export async function history(v: Volume, j: Journal) {
  const first = firstInode(v);
  const lives = new Map<number, Life[]>();
  const items: Item[] = [];
  const now = j.commits.length;
  for (const [block, versions] of j.history) {
    const base = first(block);
    if (!base) continue;
    const current = await v.read(block, 1);
    for (const version of [...versions, null]) {
      if (version?.address === null) continue;
      const at = version?.at ?? now;
      const page = version ? await j.read(version) : current;
      for (let p = 0; p < v.blockSize; p += v.inodeSize) {
        const id = base + p / v.inodeSize;
        if ((id < 11 && id !== 2) || id > v.inodes) continue;
        const list = lives.get(id);
        const prev = list?.at(-1);
        const raw = new Bytes(page.subarray(p, p + v.inodeSize));
        const active = raw.u16(0) && raw.u16(26) && !raw.u32(20);
        if (!active && !prev) continue;
        const bytes = new Uint8Array(raw.bytes(0, v.inodeSize));
        if (raw.u16(0) && !valid(v, id, bytes)) continue;
        const same = active && prev?.node.generation === raw.u32(100);
        if (prev && prev.died > at && !same) prev.died = at;
        if (!active || (!version && !same)) continue;
        let node: Inode;
        try {
          node = parseInode(v, id, bytes);
        } catch (error) {
          if (error instanceof RangeError) continue;
          throw error;
        }
        if (prev && same && prev.died > at) {
          if (
            prev.node.size !== node.size ||
            prev.node.modifiedMs !== node.modifiedMs ||
            !prev.node.root.bytes(0, 60).every((byte, i) => node.root.view.getUint8(i) === byte)
          )
            prev.changed = at;
          if (version) prev.node = node;
        } else if (version) {
          const born = birth(j, raw, at, prev?.died ?? 0);
          const life = { node, born, died: now + 1, item: null, links: [], changed: born };
          if (list) list.push(life);
          else lives.set(id, [life]);
        }
      }
    }
  }
  const lost: Life[] = [];
  function link(life: Life, died: number) {
    const { node, born } = life;
    const { id, kind, size, mode, modifiedMs } = node;
    const gone = j.commits[died] ?? j.commits.at(-1)!;
    const item: Item = {
      id: items.length,
      parent: null,
      home: null,
      name: null,
      kind,
      inode: id,
      size,
      mode,
      modifiedMs,
      linkTarget: null,
      born,
      died,
      condition: "intact",
      origin: "disk",
      unreadableBytes: 0,
      lateSave: kind === "file" && modifiedMs > gone.timeMs - writebackMs,
    };
    items.push(item);
    if (!life.links.length) lost.push(life);
    life.links.push(item);
    return item;
  }
  const directories: Life[] = [];
  for (const list of lives.values())
    for (const life of list) {
      const { node, born, died } = life;
      if (node.kind === "directory") directories.push(life);
      if (died > now || born >= died || node.id === 2) continue;
      life.item = link(life, died);
    }
  function at(id: number, time: number) {
    return lives.get(id)?.findLast((x) => x.born <= time && time < x.died);
  }
  return { items, lost, directories, at, link };
}
export type History = Awaited<ReturnType<typeof history>>;
