import { Bytes, le32 } from "./binary.ts";
import { updateCrc32c } from "./crc32c.ts";
import type { Volume } from "./ext4-volume.ts";
import { type EntryKind, MiB } from "./types.ts";

const kinds = new Map<number, EntryKind>([
  [4, "directory"],
  [8, "file"],
  [10, "symlink"],
]);

export function inodeSeed(v: Volume, id: number, generation: number) {
  return updateCrc32c(updateCrc32c(v.seed, le32(id)), le32(generation));
}

function inline(data: Bytes, size: number) {
  const result = new Uint8Array(Math.min(size, data.view.byteLength));
  result.set(data.bytes(40, Math.min(60, result.length)));
  if (size <= 60) return result;
  const start = 132 + data.u16(128);
  if (start > data.view.byteLength || data.u32(start - 4) !== 0xea020000)
    throw new RangeError("Missing inline attributes");
  for (let p = start; p + 16 <= data.view.byteLength && data.u32(p); ) {
    const length = data.view.getUint8(p);
    if (data.view.getUint8(p + 1) === 7 && length === 4 && data.matches(p + 16, "data")) {
      if (data.u32(p + 4) || size > result.length || data.u32(p + 8) < size - 60)
        throw new RangeError("Invalid inline data");
      result.set(data.bytes(start + data.u16(p + 2), size - 60), 60);
      return result;
    }
    p += (19 + length) & ~3;
  }
  throw new RangeError("Missing inline data");
}

export async function inode(v: Volume, id: number) {
  if (!Number.isInteger(id) || id < 1 || id > v.inodes) throw new RangeError("Invalid inode number");
  const group = v.descriptors[Math.floor((id - 1) / v.inodesPerGroup)]!;
  if (!group.valid) throw new RangeError("Damaged inode group");
  const pos = group.table * v.blockSize + ((id - 1) % v.inodesPerGroup) * v.inodeSize;
  return parseInode(v, id, await v.source.read(v.offset + pos, v.inodeSize));
}

export function parseInode(v: Volume, id: number, bytes: Uint8Array) {
  const data = new Bytes(bytes);
  const mode = data.u16(0),
    kind = kinds.get(mode >>> 12) ?? "other";
  const size = data.u32(4) + data.u32(108) * 2 ** 32;
  if (!Number.isSafeInteger(size) || size > 2 ** 32 * v.blockSize) throw new RangeError("Invalid file length");
  const extra = v.inodeSize >= 140 && data.u16(128) >= 12 ? data.u32(136) : 0;
  const modifiedMs = (data.view.getInt32(16, true) + (extra & 3) * 2 ** 32) * 1000 + Math.floor((extra >>> 2) / 1e6);
  const flags = data.u32(32);
  const embedded = flags & 0x10000000 || (kind === "symlink" && size <= 60 && !(flags & 0x80000));
  return {
    id,
    generation: data.u32(100),
    mode,
    kind,
    size,
    modifiedMs,
    extents: !!(flags & 0x80000),
    root: new Bytes(data.bytes(40, 60)),
    inline: embedded ? inline(data, size) : null,
    seed: inodeSeed(v, id, data.u32(100)),
  };
}
export type Inode = Awaited<ReturnType<typeof inode>>;

export interface Run {
  logical: number;
  physical: number;
  length: number;
}
export async function* runs(
  v: Volume,
  node: Inode,
  readIndex?: (block: number) => Promise<Uint8Array>,
): AsyncGenerator<Run> {
  const visited = new Set<number>();
  async function indexBlock(block: number) {
    if (!block || block >= v.blocks || visited.size >= 65536 || visited.has(block))
      throw new RangeError("Invalid or repeated index block");
    visited.add(block);
    return readIndex ? readIndex(block) : v.read(block, 1);
  }
  async function* tree(data: Bytes, depth: number): AsyncGenerator<Run> {
    const count = data.u16(2);
    if (
      depth > 5 ||
      data.u16(6) !== depth ||
      data.u16(0) !== 0xf30a ||
      count > data.u16(4) ||
      12 + count * 12 > data.view.byteLength
    )
      throw new RangeError("Invalid extent header");
    for (let i = 0; i < count; i++) {
      const pos = 12 + i * 12;
      const logical = data.u32(pos);
      if (depth) {
        const block = data.u32(pos + 4) + data.u16(pos + 8) * 2 ** 32;
        const bytes = await indexBlock(block);
        const index = new Bytes(bytes);
        if (!index.u16(2)) throw new RangeError("Empty extent index");
        const tail = 12 + 12 * index.u16(4);
        if (
          v.metadataCsum &&
          (tail + 4 > bytes.length || updateCrc32c(node.seed, bytes.subarray(0, tail)) !== index.u32(tail))
        )
          throw new RangeError("Damaged extent index");
        yield* tree(index, depth - 1);
        continue;
      }
      const length = data.u16(pos + 4);
      if (length > 32768) continue;
      const physical = data.u32(pos + 8) + data.u16(pos + 6) * 2 ** 32;
      if (!length || !physical || physical + length > v.blocks) throw new RangeError("Invalid extent");
      yield { logical, physical, length };
    }
  }
  const total = Math.ceil(node.size / v.blockSize);
  const fanout = v.blockSize / 4;
  async function* indirect(block: number, depth: number, logical: number): AsyncGenerator<Run> {
    if (!block || logical >= total) return;
    if (!depth) {
      yield { logical, physical: block, length: 1 };
      return;
    }
    const bytes = await indexBlock(block);
    if (!bytes.some(Boolean)) throw new RangeError("Empty indirect block");
    const data = new Bytes(bytes);
    for (let i = 0; i < fanout && logical < total; i++) {
      yield* indirect(data.u32(i * 4), depth - 1, logical);
      logical += fanout ** (depth - 1);
    }
  }
  async function* walk() {
    if (node.inline) return;
    if (node.extents) {
      yield* tree(node.root, node.root.u16(6));
      return;
    }
    let logical = 0;
    for (let i = 0; i < 15; i++) {
      const depth = Math.max(0, i - 11);
      yield* indirect(node.root.u32(i * 4), depth, logical);
      logical += fanout ** depth;
    }
  }
  let previous: Run | undefined;
  let count = 0;
  for await (const run of walk()) {
    if (
      previous &&
      previous.logical + previous.length === run.logical &&
      previous.physical + previous.length === run.physical
    ) {
      previous.length += run.length;
      continue;
    }
    if (++count > 65536) throw new RangeError("File run limit exceeded");
    if (previous) yield previous;
    previous = run;
  }
  if (previous) yield previous;
}

export async function* contents(v: Volume, node: Inode, limit: number) {
  const size = Math.min(node.size, limit);
  if (node.inline) {
    yield node.inline.subarray(0, size);
    return;
  }
  let position = 0;
  function* hole(end: number) {
    while (position < end) {
      const length = Math.min(MiB, end - position);
      position += length;
      yield new Uint8Array(length);
    }
  }
  for await (const run of runs(v, node)) {
    const start = run.logical * v.blockSize;
    if (start < position) throw new RangeError("Overlapping extents");
    yield* hole(Math.min(start, size));
    if (position >= size) return;
    for (let i = 0; i < run.length && position < size; ) {
      const count = Math.min(MiB / v.blockSize, run.length - i, Math.ceil((size - position) / v.blockSize));
      const data = await v.read(run.physical + i, count);
      yield data.subarray(0, size - position);
      i += count;
      position += Math.min(data.length, size - position);
    }
    if (position >= size) return;
  }
  yield* hole(size);
}
