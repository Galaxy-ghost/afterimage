import { updateCrc32c } from "./crc32c.ts";
import type { Volume } from "./ext4-volume.ts";
import type { Version } from "./journal.ts";

export function bitSet(bytes: Uint8Array, bit: number) {
  return !!(bytes[bit >>> 3]! & (1 << (bit & 7)));
}

export async function bitmap(v: Volume, group: number) {
  const d = v.descriptors[group]!;
  if (!d.valid || d.uninitialized) return null;
  const data = await v.read(d.bitmap, 1);
  if (v.metadataCsum) {
    const actual = updateCrc32c(v.seed, data.subarray(0, v.perGroup / 8));
    if ((v.wide ? actual : actual & 65535) !== d.checksum) return null;
  }
  return data;
}

export async function ownership(
  v: Volume,
  j: { history: Map<number, Version[]>; read(version: Version): Promise<Uint8Array> },
  group: number,
) {
  const d = v.descriptors[group]!;
  const bits = await bitmap(v, group);
  if (!bits) return null;
  const last = new Uint32Array(v.perGroup);
  const logs = j.history.get(d.bitmap) ?? [];
  for (let i = logs.length - 1; i >= 0; i--) {
    const version = logs[i]!;
    if (version.address === null) continue;
    const data = await j.read(version);
    for (let k = 0; k < v.perGroup / 8; k++) {
      let mask = data[k]! & ~bits[k]!;
      while (mask) {
        const bit = k * 8 + 31 - Math.clz32(mask & -mask);
        last[bit] = Math.max(last[bit]!, version.at + 1);
        mask &= mask - 1;
      }
    }
  }
  return { bits, last };
}
