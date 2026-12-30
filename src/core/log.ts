import { Bytes } from "./binary.ts";
import { crc32c } from "./crc32c.ts";
import { checkRange } from "./source.ts";
import { type ByteSource, MiB, OpenError, type Region } from "./types.ts";

const sector = 4096;
interface Update extends Region {
  data: Uint8Array | null;
}
interface Entry {
  tail: number;
  next: number;
  sequence: bigint;
  flushed: number;
  last: number;
  updates: Update[];
}

export function checksumValid(bytes: Uint8Array) {
  const view = new Bytes(bytes);
  const expected = view.u32(4);
  view.view.setUint32(4, 0, true);
  const actual = crc32c(bytes);
  view.view.setUint32(4, expected, true);
  return expected === actual;
}

function parse(bytes: Uint8Array, at: number, log: Region): Entry | null {
  const data = new Bytes(bytes);
  const sequence = data.view.getBigUint64(16, true);
  const tail = data.u32(12);
  const count = data.u32(24);
  let payload = Math.ceil((64 + 32 * count) / sector) * sector;
  if (sequence === 0n || tail % sector || tail >= log.length || payload > bytes.length || !checksumValid(bytes))
    return null;
  const updates: Update[] = [];
  for (let i = 0; i < count; i++) {
    const p = 64 + i * 32;
    if (data.view.getBigUint64(p + 24, true) !== sequence) return null;
    const offset = data.u64(p + 16);
    const zero = data.matches(p, "zero");
    const length = zero ? data.u64(p + 8) : sector;
    if (!length || length % sector || offset % sector || offset < MiB || !Number.isSafeInteger(offset + length))
      return null;
    if (offset < log.offset + log.length && offset + length > log.offset) return null;
    if (zero) {
      updates.push({ offset, length, data: null });
      continue;
    }
    if (payload >= bytes.length || !data.matches(p, "desc") || !data.matches(payload, "data")) return null;
    if (data.u32(payload + 4) !== data.u32(20) || data.u32(payload + sector - 4) !== data.u32(16)) return null;
    const block = data.bytes(payload, sector);
    block.set(data.bytes(p + 8, 8));
    block.set(data.bytes(p + 4, 4), sector - 4);
    updates.push({ offset, length, data: block });
    payload += sector;
  }
  if (payload !== bytes.length) return null;
  return { tail, next: (at + bytes.length) % log.length, sequence, flushed: data.u64(48), last: data.u64(56), updates };
}

function activeSequence(ring: Uint8Array, log: Region, guid: Uint8Array) {
  const entries = new Map<number, Entry>();
  const view = new Bytes(ring);
  let budget = ring.length * 2;
  for (let at = 0; at < ring.length; at += sector) {
    if (!view.matches(at, "loge") || !guid.every((b, i) => ring[at + 32 + i] === b)) continue;
    const size = view.u32(at + 8);
    if (!size || size % sector || size > ring.length) continue;
    budget -= size;
    if (budget < 0) throw new RangeError("Too many overlapping log entries");
    const bytes = new Uint8Array(size);
    bytes.set(ring.subarray(at, at + size));
    if (at + size > ring.length) bytes.set(ring.subarray(0, at + size - ring.length), ring.length - at);
    const entry = parse(bytes, at, log);
    if (entry) entries.set(at, entry);
  }
  const newest = [...entries.values()].sort((a, b) => (a.sequence > b.sequence ? -1 : a.sequence < b.sequence ? 1 : 0));
  let steps = entries.size * 4;
  for (const head of newest) {
    let entry = entries.get(head.tail);
    const active: Entry[] = [];
    while (entry && entry.sequence <= head.sequence) {
      if (--steps < 0) throw new RangeError("Invalid sequence of log entries");
      active.push(entry);
      if (entry === head) return active;
      const next = entries.get(entry.next);
      if (next?.sequence !== entry.sequence + 1n) break;
      entry = next;
    }
  }
  throw new RangeError("Missing log sequence");
}

export async function replay(source: ByteSource, log: Region, guid: Uint8Array): Promise<ByteSource> {
  if (!log.length || log.length > 32 * MiB) throw new OpenError("unreadable-log", "Unsupported log length");
  const ring = await source.read(log.offset, log.length);
  let sequence: Entry[];
  try {
    sequence = activeSequence(ring, log, guid);
  } catch {
    throw new OpenError("unreadable-log", "No complete VHDX log sequence");
  }
  const head = sequence.at(-1)!;
  if (head.flushed > source.size) throw new OpenError("unreadable-log", "File truncated before the last flush");
  const updates = sequence.flatMap((entry) => entry.updates);
  let size = Math.max(source.size, head.last);
  for (const u of updates) size = Math.max(size, u.offset + u.length);
  return {
    size,
    async read(offset, length) {
      checkRange(size, offset, length);
      const out = new Uint8Array(length);
      if (offset < source.size) out.set(await source.read(offset, Math.min(length, source.size - offset)));
      for (const u of updates) {
        const start = Math.max(offset, u.offset),
          end = Math.min(offset + length, u.offset + u.length);
        if (start >= end) continue;
        if (u.data) out.set(u.data.subarray(start - u.offset, end - u.offset), start - offset);
        else out.fill(0, start - offset, end - offset);
      }
      return out;
    },
  };
}
