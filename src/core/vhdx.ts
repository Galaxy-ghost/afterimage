import { Bytes } from "./binary.ts";
import { checksumValid, replay } from "./log.ts";
import { type BlockTable, type ByteSource, MiB, OpenError, type Region, type VhdxImage } from "./types.ts";

const K64 = 65536;
const batId = "2dc27766-f623-4200-9d64-115e9bfd4a08";
const metaId = "8b7ca206-4790-4b9a-b8fe-575f050f886e";
const parameters = "caa16737-fa36-4d43-b3b6-33f0aa44e76b";
const diskSize = "2fa54224-cd1b-4876-b211-5dbed83bf4b8";
const logical = "8141bf1d-a96f-4709-ba47-f233a8faab5f";
const physical = "cda348c7-445d-4471-9cc9-e9885251c556";
const diskId = "beca12ab-b2e6-4523-93ef-c309e000c746";
const parent = "a8d35f2d-b30b-454d-abf7-d3d84834ab0c";

function guid(data: Bytes, offset: number) {
  const b = data.bytes(offset, 16);
  return [3, 2, 1, 0, -1, 5, 4, -1, 7, 6, -1, 8, 9, -1, 10, 11, 12, 13, 14, 15]
    .map((i) => (i < 0 ? "-" : b[i]!.toString(16).padStart(2, "0")))
    .join("");
}
function invalid(why: string): never {
  throw new OpenError("tables-destroyed", why);
}
function overlaps(a: Region, b: Region) {
  return a.offset < b.offset + b.length && b.offset < a.offset + a.length;
}

function regions(bytes: Uint8Array, size: number, log: Region) {
  const data = new Bytes(bytes);
  if (!data.matches(0, "regi") || !checksumValid(bytes) || data.u32(8) > 2047) return null;
  const map = new Map<string, Region>();
  for (let i = 0; i < data.u32(8); i++) {
    const p = 16 + i * 32;
    const id = guid(data, p);
    if (id !== batId && id !== metaId && data.u32(p + 28) & 1) invalid("Unsupported required region");
    const region = { offset: Number(data.view.getBigUint64(p + 16, true)), length: data.u32(p + 24) };
    const { offset, length } = region;
    if (
      !length ||
      offset < MiB ||
      length % MiB ||
      offset % MiB ||
      offset > size - length ||
      map.has(id) ||
      overlaps(region, log)
    )
      return null;
    map.set(id, region);
  }
  const sorted = [...map.values()].sort((a, b) => a.offset - b.offset);
  if (sorted.some((r, i) => i > 0 && overlaps(sorted[i - 1]!, r))) return null;
  return map.has(batId) && map.has(metaId) ? map : null;
}

async function metadata(source: ByteSource, region: Region) {
  const data = new Bytes(await source.read(region.offset, K64));
  if (!data.matches(0, "metadata") || data.u16(10) > 2047) invalid("Invalid metadata table");
  const items = new Map<string, Region>();
  for (let i = 0; i < data.u16(10); i++) {
    const p = 32 + i * 32;
    const id = guid(data, p),
      offset = data.u32(p + 16),
      length = data.u32(p + 20);
    if (items.has(id) || (length && offset < K64) || offset + length > region.length) invalid("Invalid metadata item");
    if (data.u32(p + 24) & 4 && ![parameters, diskSize, logical, physical, diskId, parent].includes(id))
      invalid("Unsupported required metadata");
    items.set(id, { offset, length });
  }
  async function field(id: string, size: number) {
    const item = items.get(id);
    if (item?.length !== size) invalid("Missing disk parameters");
    return new Bytes(await source.read(region.offset + item.offset, size));
  }
  const params = await field(parameters, 8);
  if (params.u32(4) & 2 || items.has(parent)) throw new OpenError("differencing-disk", "A parent disk is required");
  const blockSize = params.u32(0),
    virtualSize = (await field(diskSize, 8)).u64(0),
    logicalSectorSize = (await field(logical, 4)).u32(0);
  const sector = (await field(physical, 4)).u32(0);
  await field(diskId, 16);
  if (
    blockSize < MiB ||
    blockSize > 256 * MiB ||
    blockSize & (blockSize - 1) ||
    ![512, 4096].includes(logicalSectorSize) ||
    ![512, 4096].includes(sector) ||
    !virtualSize ||
    virtualSize > 2 ** 46 ||
    virtualSize % logicalSectorSize
  )
    invalid("Invalid disk geometry");
  return { blockSize, virtualSize, logicalSectorSize };
}

async function parseBat(
  source: ByteSource,
  region: Region,
  count: number,
  ratio: number,
  structures: Region[],
): Promise<BlockTable> {
  const index = (block: number) => block + Math.floor(block / ratio);
  const length = (index(count - 1) + 1) * 8;
  if (length > region.length || count > 8 * MiB) invalid("Truncated or oversized BAT");
  const data = new Bytes(await source.read(region.offset, length));
  const state = new Uint8Array(count),
    fileMiB = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const p = index(i) * 8;
    const low = data.u32(p);
    const s = low & 7;
    if (low & 0xffff8 || s === 4 || s === 5 || s === 7) invalid("Invalid standalone BAT entry");
    state[i] = s;
    fileMiB[i] = data.u32(p + 4) * 4096 + (low >>> 20);
    if ((s === 0 || s === 2) && fileMiB[i]) invalid("Reserved payload offset");
    if (!i || i % ratio) continue;
    const bitmap = data.view.getBigUint64(p - 8, true);
    if (!bitmap) continue;
    const offset = Number(bitmap >> 20n) * MiB;
    if ((bitmap & 0xfffffn) !== 6n || offset < MiB || offset > source.size - MiB) invalid("Invalid sector bitmap");
    structures.push({ offset, length: MiB });
  }
  return { state, fileMiB };
}

async function parse(input: ByteSource): Promise<VhdxImage> {
  if (input.size < 8 || !new Bytes(await input.read(0, 8)).matches(0, "vhdxfile"))
    throw new OpenError("not-a-disk", "Missing VHDX identifier");
  if (input.size < MiB) throw new OpenError("headers-destroyed", "Truncated header section");
  const copies = await Promise.all([K64, 2 * K64].map((offset) => input.read(offset, 4096)));
  const headers = copies.map((bytes) => {
    const data = new Bytes(bytes);
    return data.matches(0, "head") && checksumValid(bytes) ? { data, seq: data.view.getBigUint64(8, true) } : null;
  });
  const [first, second] = headers;
  const active = first && (!second || first.seq > second.seq) ? first : second;
  if (!active || first?.seq === second?.seq) throw new OpenError("headers-destroyed", "No unique active header");
  const h = active.data;
  const log = { offset: h.u64(72), length: h.u32(68) };
  if (
    h.u16(66) !== 1 ||
    log.offset % MiB ||
    log.length % MiB ||
    (log.length && (log.offset < MiB || log.offset > input.size - log.length))
  )
    throw new OpenError("headers-destroyed", "Invalid log or header version");
  const id = h.bytes(48, 16);
  const dirty = id.some(Boolean);
  if (dirty && h.u16(64)) throw new OpenError("unreadable-log", "Unsupported log version");
  const source = dirty ? await replay(input, log, id) : input;
  const [a, b] = await Promise.all(
    [3 * K64, 4 * K64].map(async (off) => regions(await source.read(off, K64), source.size, log)),
  );
  const table = a ?? b;
  if (!table) invalid("Neither region table is usable");
  if (
    a &&
    b &&
    (a.size !== b.size || [...a].some(([key, r]) => b.get(key)?.offset !== r.offset || b.get(key)?.length !== r.length))
  )
    invalid("Region tables disagree");
  const structures = [{ offset: 0, length: MiB }, log, ...table.values()].filter((r) => r.length);
  const geometry = await metadata(source, table.get(metaId)!);
  const count = Math.ceil(geometry.virtualSize / geometry.blockSize);
  const ratio = (2 ** 23 * geometry.logicalSectorSize) / geometry.blockSize;
  const bat = await parseBat(source, table.get(batId)!, count, ratio, structures);
  structures.sort((x, y) => x.offset - y.offset);
  if (structures.some((r, i) => i > 0 && overlaps(structures[i - 1]!, r))) invalid("Overlapping structures");
  return { source, ...geometry, structures, bat };
}

export async function openVhdx(source: ByteSource): Promise<VhdxImage> {
  try {
    return await parse(source);
  } catch (error) {
    if (error instanceof OpenError) throw error;
    throw new OpenError("cannot-read", error instanceof Error ? error.message : "Disk read failed");
  }
}
