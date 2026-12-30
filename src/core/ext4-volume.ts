import { Bytes, le32 } from "./binary.ts";
import { updateCrc32c } from "./crc32c.ts";
import { type ByteSource, MiB } from "./types.ts";

interface Partition {
  offset: number;
  length: number;
}

async function* partitions(source: ByteSource, sector: number): AsyncGenerator<Partition> {
  const mbr = new Bytes(await source.read(0, 512));
  if (mbr.u16(510) !== 0xaa55 || source.size < sector * 2) return;
  const gpt = new Bytes(await source.read(sector, sector));
  if (gpt.matches(0, "EFI PART")) {
    const start = gpt.u64(72) * sector,
      count = gpt.u32(80),
      stride = gpt.u32(84);
    if (stride < 128 || stride > 4096 || count > 4096 || start > source.size - count * stride) return;
    const table = new Bytes(await source.read(start, count * stride));
    for (let p = 0; p < count * stride; p += stride) {
      if (!table.bytes(p, 16).some(Boolean)) continue;
      const offset = table.u64(p + 32) * sector,
        end = (table.u64(p + 40) + 1) * sector;
      if (offset > 0 && end <= source.size && end > offset) yield { offset, length: end - offset };
    }
    return;
  }
  for (let p = 446; p < 510; p += 16) {
    const offset = mbr.u32(p + 8) * sector,
      length = mbr.u32(p + 12) * sector;
    if (mbr.view.getUint8(p + 4) && offset && length && offset + length <= source.size) yield { offset, length };
  }
}

function geometry(sb: Bytes, partition: Partition, location: number) {
  if (sb.u16(56) !== 0xef53 || sb.u32(24) > 6) return null;
  const blockSize = 1024 * 2 ** sb.u32(24);
  const compat = sb.u32(92),
    incompat = sb.u32(96),
    ro = sb.u32(100);
  const metadataCsum = !!(ro & 0x400);
  if (metadataCsum && updateCrc32c(0xffffffff, sb.bytes(0, 1020)) !== sb.u32(1020)) return null;
  const wide = !!(incompat & 128);
  const blocks = sb.u32(4) + (wide ? sb.u32(336) * 2 ** 32 : 0);
  const first = sb.u32(20),
    perGroup = sb.u32(32),
    inodes = sb.u32(0),
    inodesPerGroup = sb.u32(40);
  const groups = Math.ceil((blocks - first) / perGroup);
  const descSize = wide ? sb.u16(254) : 32;
  const inodeSize = sb.u32(76) ? sb.u16(88) : 128;
  if (
    ro & 0x200 ||
    incompat & (1 | 8 | 0x10000) ||
    !perGroup ||
    perGroup > blockSize * 8 ||
    perGroup % 8 ||
    first > 1 ||
    blocks * blockSize > partition.length ||
    groups < 1 ||
    groups > 131072 ||
    !inodesPerGroup ||
    inodesPerGroup > blockSize * 8 ||
    !inodes ||
    inodes > groups * inodesPerGroup ||
    inodeSize < 128 ||
    inodeSize > blockSize ||
    blockSize % inodeSize ||
    descSize < (wide ? 64 : 32) ||
    descSize > blockSize ||
    blockSize % descSize ||
    descSize * groups > 16 * MiB
  )
    return null;
  const backup = sb.u16(90);
  if (backup >= groups || location !== (backup ? (first + backup * perGroup) * blockSize : 1024)) return null;
  const seed = incompat & 0x2000 ? sb.u32(624) : updateCrc32c(0xffffffff, sb.bytes(104, 16));
  const perPage = blockSize / descSize;
  const firstMeta = incompat & 16 ? sb.u32(260) : Infinity;
  function hasSuper(group: number) {
    if (!group) return true;
    if (compat & 0x200) return group === sb.u32(588) || group === sb.u32(592);
    if (!(ro & 1) || group === 1) return true;
    return [3, 5, 7].some((base) => {
      let n = group;
      while (n % base === 0) n /= base;
      return n === 1;
    });
  }
  return {
    journalInode: compat & 4 ? sb.u32(224) : 0,
    externalJournal: !!sb.u32(228),
    offset: partition.offset,
    blockSize,
    blocks,
    first,
    perGroup,
    groups,
    inodes,
    inodesPerGroup,
    inodeSize,
    descSize,
    perPage,
    firstMeta,
    hasSuper,
    metadataCsum,
    seed,
    wide,
    backup,
    reserved: compat & 16 ? sb.u16(206) : 0,
    legacyChecksum: !!(ro & 16),
    uuid: sb.bytes(104, 16),
    needsRecovery: !!(incompat & 4) || (!(sb.u16(58) & 1) && !backup),
  };
}

type Geometry = NonNullable<ReturnType<typeof geometry>>;
interface Group {
  bitmap: number;
  inodeBitmap: number;
  table: number;
  uninitialized: boolean;
  checksum: number;
  valid: boolean;
}

function crc16(buffers: Uint8Array[]) {
  let crc = 0xffff;
  for (const b of buffers)
    for (const value of b) {
      crc ^= value;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
    }
  return crc;
}

function descriptor(g: Geometry, index: number, bytes: Uint8Array): Group {
  const d = new Bytes(bytes),
    expected = d.u16(30);
  const high = (p: number) => (g.wide ? d.u32(p) * 2 ** 32 : 0);
  const bitmap = d.u32(0) + high(32),
    inodeBitmap = d.u32(4) + high(36),
    table = d.u32(8) + high(40);
  let valid =
    bitmap > 0 &&
    bitmap < g.blocks &&
    inodeBitmap > 0 &&
    inodeBitmap < g.blocks &&
    table > 0 &&
    table + Math.ceil((g.inodeSize * g.inodesPerGroup) / g.blockSize) <= g.blocks;
  if (g.metadataCsum) {
    d.view.setUint16(30, 0, true);
    valid &&= (updateCrc32c(updateCrc32c(g.seed, le32(index)), bytes) & 65535) === expected;
    d.view.setUint16(30, expected, true);
  } else if (g.legacyChecksum) {
    valid &&= crc16([g.uuid, le32(index), bytes.subarray(0, 30), bytes.subarray(32)]) === expected;
  }
  return {
    bitmap,
    inodeBitmap,
    table,
    valid,
    uninitialized: (g.metadataCsum || g.legacyChecksum) && !!(d.u16(18) & 2),
    checksum: d.u16(24) + (g.wide ? d.u16(56) * 65536 : 0),
  };
}

async function load(source: ByteSource, g: Geometry) {
  async function read(block: number, count: number) {
    if (block < 0 || block + count > g.blocks || count * g.blockSize > 16 * MiB)
      throw new RangeError("Invalid ext4 block range");
    return source.read(g.offset + block * g.blockSize, count * g.blockSize);
  }
  const descriptors: Group[] = [];
  for (let page = 0; page * g.perPage < g.groups; page++) {
    const group = page * g.perPage;
    const address = page < g.firstMeta ? g.first + 1 + page : g.first + group * g.perGroup + Number(g.hasSuper(group));
    const data = await read(address, 1);
    for (let i = 0; i < g.perPage && group + i < g.groups; i++) {
      let desc = descriptor(g, group + i, data.subarray(i * g.descSize, (i + 1) * g.descSize));
      if (!desc.valid && g.backup && page < g.firstMeta) {
        const copy = await read(g.first + g.backup * g.perGroup + 1 + page, 1);
        desc = descriptor(g, group + i, copy.subarray(i * g.descSize, (i + 1) * g.descSize));
      }
      descriptors.push(desc);
    }
  }
  return { ...g, descriptors, read, source };
}

export type Volume = Awaited<ReturnType<typeof load>>;

async function probe(source: ByteSource, partition: Partition) {
  const candidates = new Set([1024]);
  for (let shift = 0; shift <= 6; shift++) {
    const size = 1024 * 2 ** shift;
    for (const group of [1, 3, 5, 7]) candidates.add((group * size * 8 + Number(!shift)) * size);
  }
  for (const pos of candidates) {
    if (pos + 1024 > partition.length) continue;
    const sb = new Bytes(await source.read(partition.offset + pos, 1024));
    const geometryAt = geometry(sb, partition, pos);
    if (geometryAt) return load(source, geometryAt);
    if (pos === 1024 && sb.u32(24) <= 6 && sb.u32(32))
      candidates.add((sb.u32(20) + sb.u32(32)) * 1024 * 2 ** sb.u32(24));
  }
  return null;
}

export async function findVolume(source: ByteSource, sectorSize: number): Promise<Volume | null> {
  if (source.size < 2048) return null;
  const whole = await probe(source, { offset: 0, length: source.size });
  if (whole) return whole;
  for await (const partition of partitions(source, sectorSize)) {
    const volume = await probe(source, partition);
    if (volume) return volume;
  }
  return null;
}
