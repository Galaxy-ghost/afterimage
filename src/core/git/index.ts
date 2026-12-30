import { Bytes } from "../binary.ts";

export function hex(data: Uint8Array) {
  let result = "";
  for (const byte of data) result += byte.toString(16).padStart(2, "0");
  return result;
}
async function hash(data: Uint8Array) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-1", new Uint8Array(data))));
}
export async function blobHash(data: Uint8Array) {
  const header = new TextEncoder().encode(`blob ${data.length}\0`);
  const bytes = new Uint8Array(header.length + data.length);
  bytes.set(header);
  bytes.set(data, header.length);
  return hash(bytes);
}

export interface Entry {
  path: string;
  inode: number;
  size: number;
  modifiedMs: number;
  oid: string;
  mode: number;
}

export function distance(data: DataView, start: number) {
  let p = start;
  let b = data.getUint8(p++);
  let value = b & 127;
  while (b & 128) {
    b = data.getUint8(p++);
    value = (value + 1) * 128 + (b & 127);
    if (!Number.isSafeInteger(value)) throw new RangeError("Invalid Git offset");
  }
  return { value, p };
}

export async function parseIndex(bytes: Uint8Array) {
  const data = new Bytes(bytes);
  const d = data.view;
  if (bytes.length < 32 || !data.matches(0, "DIRC")) return [];
  const version = d.getUint32(4);
  const count = d.getUint32(8);
  if (version < 2 || version > 4 || count > (bytes.length - 32) / 63) return [];
  if ((await hash(bytes.subarray(0, -20))) !== hex(bytes.subarray(-20))) return [];
  const entries: Entry[] = [];
  const decoder = new TextDecoder();
  let prev: Uint8Array = new Uint8Array();
  let p = 12;
  for (let i = 0; i < count; i++) {
    if (p + 62 > bytes.length - 20) return [];
    const start = p;
    const flags = d.getUint16(p + 60);
    p += 62 + (flags & 0x4000 ? 2 : 0);
    let prefix = 0;
    if (version === 4) {
      const strip = distance(d, p);
      prefix = prev.length - strip.value;
      if (prefix < 0) return [];
      p = strip.p;
    }
    const end = bytes.indexOf(0, p);
    if (end < 0 || end >= bytes.length - 20 || end - p + prefix > 4096) return [];
    const name = new Uint8Array(prefix + end - p);
    name.set(prev.subarray(0, prefix));
    name.set(bytes.subarray(p, end), prefix);
    prev = name;
    p = version === 4 ? end + 1 : start + Math.ceil((end + 1 - start) / 8) * 8;
    if (flags & 0x3000) continue;
    const path = decoder.decode(name);
    const mode = d.getUint32(start + 24);
    if (![8, 10].includes(mode >>> 12) || path.split("/").some((x) => !x || x === "." || x === ".." || x === ".git"))
      continue;
    entries.push({
      path,
      mode,
      modifiedMs: d.getUint32(start + 8) * 1000 + Math.floor(d.getUint32(start + 12) / 1e6),
      inode: d.getUint32(start + 20),
      size: d.getUint32(start + 36),
      oid: hex(data.bytes(start + 40, 20)),
    });
  }
  return entries;
}
