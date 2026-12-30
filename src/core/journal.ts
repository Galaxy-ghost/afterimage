import { bitSet, ownership } from "./allocation.ts";
import { updateCrc32c } from "./crc32c.ts";
import type { Volume } from "./ext4-volume.ts";
import { inode, runs } from "./inode.ts";
import { type Commit, MiB, OpenError, type Progress } from "./types.ts";

const magic = 0xc03b3998;
const zero = new Uint8Array(4);
function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
}
function valid(bytes: Uint8Array, seed: number, offset: number) {
  const crc = updateCrc32c(updateCrc32c(seed, bytes.subarray(0, offset)), zero);
  return updateCrc32c(crc, bytes.subarray(offset + 4)) === view(bytes).getUint32(offset);
}

function invalid(): never {
  throw new OpenError("no-journal", "Missing or unsupported internal ext4 journal");
}

async function ring(v: Volume) {
  if (!v.journalInode || v.externalJournal) invalid();
  const node = await inode(v, v.journalInode);
  const size = node.size / v.blockSize;
  if (!Number.isInteger(size) || size < 2 || size > 4 * MiB || size > v.blocks) invalid();
  const blocks = new Float64Array(size);
  let next = 0;
  for await (const run of runs(v, node)) {
    if (run.logical !== next || next + run.length > size) invalid();
    for (let i = 0; i < run.length; i++) blocks[next++] = run.physical + i;
  }
  if (next !== size) invalid();
  const bytes = (await v.read(blocks[0]!, 1)).subarray(0, 1024);
  const sb = view(bytes);
  const flags = sb.getUint32(40);
  const v3 = !!(flags & 16);
  const checksummed = !!(flags & 24);
  const first = sb.getUint32(20);
  const end = sb.getUint32(16) - (flags & 32 ? sb.getUint32(84) || 256 : 0);
  if (
    sb.getUint32(0) !== magic ||
    ![3, 4].includes(sb.getUint32(4)) ||
    sb.getUint32(12) !== v.blockSize ||
    !first ||
    first >= end ||
    end > size ||
    flags & ~63 ||
    (checksummed && !valid(bytes, 0xffffffff, 252))
  )
    invalid();
  const seed = updateCrc32c(0xffffffff, bytes.subarray(48, 64));
  const wrap = (pos: number) => first + ((pos - first) % (end - first));
  let page: Uint8Array = new Uint8Array();
  let base = -1;
  async function read(pos: number) {
    const p = wrap(pos);
    if (p < base || (p - base) * v.blockSize >= page.length) {
      base = p;
      let count = 1;
      while (count * v.blockSize < 4 * MiB && p + count < end && blocks[p + count] === blocks[p]! + count) count++;
      page = await v.read(blocks[p]!, count);
    }
    return page.subarray((p - base) * v.blockSize, (p - base + 1) * v.blockSize);
  }
  return { first, end, seed, wide: !!(flags & 2), v3, checksummed, wrap, read, blocks, bytes: node.size };
}

interface Tag {
  block: number;
  position: number;
  escape: boolean;
  checksum: number;
}

type Ring = Awaited<ReturnType<typeof ring>>;
function tags(r: Ring, h: DataView, pos: number) {
  const width = r.v3 ? 16 : 8 + Number(r.wide) * 4 + Number(r.checksummed) * 2;
  const end = h.byteLength - (r.checksummed ? 4 : 0);
  const result: Tag[] = [];
  for (let p = 12; p + width <= end; ) {
    const flags = r.v3 ? h.getUint32(p + 4) : h.getUint16(p + 6);
    const block = h.getUint32(p) + (r.wide ? h.getUint32(p + 8) * 2 ** 32 : 0);
    const checksum = r.v3 ? h.getUint32(p + 12) : h.getUint16(p + 4);
    p += width + (flags & 2 ? 0 : 16);
    if (p > end || flags & ~15) break;
    result.push({ block, position: r.wrap(pos + result.length + 1), escape: !!(flags & 1), checksum });
    if (flags & 8) return result;
  }
  return null;
}

interface Transaction {
  start: number;
  slots: number;
  firstSlot: number;
  wrapped: boolean;
  next: number;
  tags: Tag[];
  revoked: Set<number>;
  commit?: Commit;
}

async function scan(v: Volume, r: Ring, progress: (p: Progress) => void) {
  const transactions = new Map<number, Transaction>();
  const broken = new Set<number>();
  const total = r.end - r.first;
  let budget = total * 2;
  let reported = -Infinity;
  for (let p = r.first; p < r.end; p++) {
    if ((p - reported) * v.blockSize >= 4 * MiB) {
      progress({ stage: "journal", done: p - r.first, total });
      reported = p;
    }
    const bytes = await r.read(p);
    const h = view(bytes);
    if (h.getUint32(0) !== magic) continue;
    const type = h.getUint32(4),
      sequence = h.getUint32(8);
    if (![1, 2, 5].includes(type)) continue;
    if (r.checksummed && !valid(bytes, r.seed, type === 2 ? 16 : v.blockSize - 4)) {
      broken.add(sequence);
      continue;
    }
    let tx = transactions.get(sequence);
    if (!tx) {
      tx = { start: p, slots: 0, firstSlot: p, wrapped: false, next: p, tags: [], revoked: new Set() };
      transactions.set(sequence, tx);
    }
    // Physical order can start in the middle of the one transaction crossing the ring boundary.
    if (tx.commit && !tx.wrapped) {
      tx.wrapped = true;
      tx.firstSlot = p;
    } else if (tx.next !== p) broken.add(sequence);
    tx.slots++;
    tx.next = r.wrap(p + 1);
    if (type === 2) {
      const ns = h.getUint32(56);
      const timeMs = Number(h.getBigUint64(48)) * 1000 + Math.floor(ns / 1e6);
      if (tx.commit || ns >= 1e9 || timeMs > 8.64e15) broken.add(sequence);
      tx.commit = { sequence, timeMs };
      continue;
    }
    if (type === 5) {
      const limit = h.getUint32(12),
        stride = r.wide ? 8 : 4;
      if (limit > bytes.length || limit < 16 || (limit - 16) % stride) {
        broken.add(sequence);
        continue;
      }
      for (let i = 16; i < limit; i += stride) tx.revoked.add(r.wide ? Number(h.getBigUint64(i)) : h.getUint32(i));
      continue;
    }
    const list = tags(r, h, p);
    if (!list || list.length > budget) {
      broken.add(sequence);
      continue;
    }
    budget -= list.length;
    const seed = updateCrc32c(r.seed, bytes.subarray(8, 12));
    for (const tag of list) {
      if (tag.block >= v.blocks) broken.add(sequence);
      if (!r.checksummed) continue;
      const crc = updateCrc32c(seed, await r.read(tag.position));
      if ((r.v3 ? crc : crc & 65535) !== tag.checksum) broken.add(sequence);
    }
    tx.tags.push(...list);
    tx.slots += list.length;
    tx.next = r.wrap(p + list.length + 1);
    if (r.checksummed) p += list.length;
  }
  progress({ stage: "journal", done: total, total });
  const ordered = [...transactions].sort(([a], [b]) => (a - b) | 0);
  // A newer descriptor can sit inside the payload promised by an older, unchecked descriptor.
  const claimed = new Uint8Array(r.end);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const [seq, t] = ordered[i]!;
    if (broken.has(seq) || t.slots > total || (t.wrapped && t.next !== t.start)) {
      broken.add(seq);
      continue;
    }
    for (let k = 0; k < t.slots; k++) {
      const slot = r.wrap(t.firstSlot + k);
      if (claimed[slot]) broken.add(seq);
      claimed[slot] = 1;
    }
  }
  return ordered.filter(([seq, t]) => !broken.has(seq) && t.commit && t.tags.length);
}

export interface Version {
  at: number;
  address: number | null;
  escape: boolean;
}

export async function journal(v: Volume, progress: (p: Progress) => void) {
  const r = await ring(v);
  const commits: Commit[] = [];
  const history = new Map<number, Version[]>();
  function add(block: number, version: Version) {
    const list = history.get(block);
    if (list) list.push(version);
    else history.set(block, [version]);
  }
  for (const [, tx] of await scan(v, r, progress)) {
    const at = commits.push(tx.commit!) - 1;
    for (const t of tx.tags)
      if (!tx.revoked.has(t.block)) add(t.block, { at, address: r.blocks[t.position]!, escape: t.escape });
    for (const block of tx.revoked) add(block, { at, address: null, escape: false });
  }
  async function read(version: Version) {
    if (version.address === null) throw new RangeError("Revoked block");
    const bytes = await v.read(version.address, 1);
    if (!version.escape) return bytes;
    const copy = new Uint8Array(bytes);
    view(copy).setUint32(0, magic);
    return copy;
  }
  let cachedGroup = -1;
  let allocation: Awaited<ReturnType<typeof ownership>> = null;
  async function free(block: number, time: number) {
    if (block < v.first || block >= v.blocks) return false;
    const group = Math.floor((block - v.first) / v.perGroup);
    if (group !== cachedGroup) {
      allocation = await ownership(v, { history, read }, group);
      cachedGroup = group;
    }
    const n = (block - v.first) % v.perGroup;
    return allocation && !bitSet(allocation.bits, n) && allocation.last[n]! <= time + 1;
  }
  async function at(block: number, time: number) {
    const versions = history.get(block);
    const version = versions?.findLast((x) => x.at <= time);
    if (version) return read(version);
    if (versions || !(await free(block, time))) throw new RangeError("Uncertain historical block");
    return v.read(block, 1);
  }
  return { commits, history, read, at, free, bytes: r.bytes };
}
export type Journal = Awaited<ReturnType<typeof journal>>;
