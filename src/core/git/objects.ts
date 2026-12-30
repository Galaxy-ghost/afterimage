import { Bytes } from "../binary.ts";
import type { Files } from "../files.ts";
import type { Item } from "../history.ts";
import { MiB } from "../types.ts";
import { blobHash, distance, hex } from "./index.ts";

const limit = 64 * MiB;
function invalid(): never {
  throw new RangeError("Damaged Git object");
}

async function inflate(bytes: Uint8Array, max: number) {
  if (max > limit) invalid();
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.length;
    if (size > max) {
      await reader.cancel();
      invalid();
    }
    chunks.push(next.value);
  }
  const out = new Uint8Array(size);
  let p = 0;
  for (const bytes of chunks) {
    out.set(bytes, p);
    p += bytes.length;
  }
  return out;
}

function delta(base: Uint8Array, bytes: Uint8Array) {
  const d = new Bytes(bytes).view;
  let p = 0;
  function byte() {
    return d.getUint8(p++);
  }
  function size() {
    let n = 0;
    for (let factor = 1; factor <= limit; factor *= 128) {
      const b = byte();
      n += (b & 127) * factor;
      if (!(b & 128) && n <= limit) return n;
    }
    return invalid();
  }
  if (size() !== base.length) invalid();
  const out = new Uint8Array(size());
  let written = 0;
  while (p < bytes.length) {
    const op = byte();
    if (!op) invalid();
    if (op < 128) {
      if (p + op > bytes.length) invalid();
      out.set(bytes.subarray(p, p + op), written);
      written += op;
      p += op;
      continue;
    }
    let offset = 0,
      length = 0;
    for (let i = 0; i < 4; i++) if (op & (1 << i)) offset += byte() * 256 ** i;
    for (let i = 0; i < 3; i++) if (op & (16 << i)) length += byte() * 256 ** i;
    if (!length) length = 65536;
    if (offset + length > base.length) invalid();
    out.set(base.subarray(offset, offset + length), written);
    written += length;
  }
  if (written !== out.length) invalid();
  return out;
}

interface Packed {
  file: Item;
  offsets: Map<string, number>;
  ends: Map<number, number>;
}

function packIndex(bytes: Uint8Array, file: Item): Packed {
  const data = new Bytes(bytes),
    d = data.view;
  if (d.getUint32(0) !== 0xff744f63 || d.getUint32(4) !== 2) invalid();
  const count = d.getUint32(1028);
  if (1032 + count * 28 + 40 > bytes.length) invalid();
  const offsets = new Map<string, number>();
  const positions = [];
  for (let i = 0; i < count; i++) {
    const oid = hex(data.bytes(1032 + i * 20, 20));
    let off = d.getUint32(1032 + count * 24 + i * 4);
    if (off >= 2 ** 31) off = Number(d.getBigUint64(1032 + count * 28 + 8 * (off & 0x7fffffff)));
    if (off < 12 || off >= file.size - 20) continue;
    offsets.set(oid, off);
    positions.push(off);
  }
  positions.sort((a, b) => a - b);
  positions.push(file.size - 20);
  const ends = new Map<number, number>();
  for (let i = 1; i < positions.length; i++) ends.set(positions[i - 1]!, positions[i]!);
  return { file, offsets, ends };
}

function objectHeader(bytes: Uint8Array, pack: Packed, offset: number) {
  const d = new Bytes(bytes).view;
  let p = 0;
  let b = d.getUint8(p++);
  const type = (b >>> 4) & 7;
  let size = b & 15;
  for (let factor = 16; b & 128; factor *= 128) {
    b = d.getUint8(p++);
    size += (b & 127) * factor;
    if (factor > limit || size > limit) invalid();
  }
  let base: number | undefined;
  if (type === 6) {
    const dist = distance(d, p);
    p = dist.p;
    base = offset - dist.value;
  } else if (type === 7) {
    base = pack.offsets.get(hex(bytes.subarray(p, p + 20)));
    p += 20;
  } else if (type !== 3) invalid();
  if (type !== 3 && !base) invalid();
  return { base, size, start: p };
}

async function unpack(f: Files, pack: Packed, offset: number, signal: AbortSignal) {
  const seen = new Set<number>();
  const deltas: Uint8Array[] = [];
  let remaining = limit;
  for (;;) {
    signal.throwIfAborted();
    const end = pack.ends.get(offset);
    if (!end || end <= offset || end - offset > limit || seen.size > 64) invalid();
    seen.add(offset);
    const bytes = await f.range(pack.file, offset, end - offset);
    const { base, size, start } = objectHeader(bytes, pack, offset);
    if (base) {
      if (seen.has(base) || size > remaining) invalid();
      remaining -= size;
    }
    let body = await inflate(bytes.subarray(start), size);
    if (body.length !== size) invalid();
    if (!base) {
      while (deltas.length) {
        signal.throwIfAborted();
        body = delta(body, deltas.pop()!);
      }
      return body;
    }
    deltas.push(body);
    offset = base;
  }
}

export function objects(items: Item[], f: Files) {
  const loose = new Map<string, Item>();
  const indices: Item[] = [],
    packs: Item[] = [];
  for (const item of items) {
    if (item.kind !== "file" || !f.readable(item)) continue;
    const parent = item.parent === null ? null : items[item.parent]!;
    if (parent?.name?.length === 2 && item.name?.length === 38) loose.set(parent.name + item.name, item);
    if (item.name?.endsWith(".idx")) indices.push(item);
    if (item.name?.endsWith(".pack")) packs.push(item);
  }
  let loaded: Packed[] | undefined;
  async function load(signal: AbortSignal) {
    const available = new Map<string, Item>();
    const found: Packed[] = [];
    // A surviving pack trailer also pairs an unnamed pack with its index.
    for (const item of items) {
      signal.throwIfAborted();
      if (item.name !== null || item.kind !== "file" || item.size < 1072 || !f.readable(item)) continue;
      const id = new Bytes(await f.range(item, 0, 4)).view.getUint32(0);
      if (id === 0xff744f63) indices.push(item);
      if (id === 0x5041434b) packs.push(item);
    }
    for (const file of packs) if (file.size >= 32) available.set(hex(await f.range(file, file.size - 20, 20)), file);
    for (const index of indices) {
      signal.throwIfAborted();
      if (index.size < 1072 || index.size > limit) continue;
      const data = await f.range(index, 0, index.size);
      const file = available.get(hex(data.subarray(-40, -20)));
      if (!file) continue;
      try {
        found.push(packIndex(data, file));
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
    }
    return found;
  }
  async function get(oid: string, signal: AbortSignal) {
    const file = loose.get(oid);
    if (file && file.size <= limit) {
      const data = await f.range(file, 0, file.size);
      try {
        const obj = await inflate(data, limit);
        const body = obj.subarray(obj.indexOf(0) + 1);
        if ((await blobHash(body)) === oid) return body;
      } catch (error) {
        if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      }
    }
    loaded ??= await load(signal);
    for (const pack of loaded) {
      const offset = pack.offsets.get(oid);
      if (offset === undefined) continue;
      try {
        const body = await unpack(f, pack, offset, signal);
        if ((await blobHash(body)) === oid) return body;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      }
    }
    return null;
  }
  return get;
}
