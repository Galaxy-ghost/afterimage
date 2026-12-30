import { bitSet, ownership } from "./allocation.ts";
import type { Volume } from "./ext4-volume.ts";
import { payloadAddress } from "./guest.ts";
import type { History, Item, Life } from "./history.ts";
import { type Run, runs } from "./inode.ts";
import type { Journal } from "./journal.ts";
import { checkRange } from "./source.ts";
import { BlockState, type ByteSource, MiB, type VhdxImage } from "./types.ts";

interface Layout {
  life: Life;
  runs: Run[];
  missing: Map<number, Uint8Array>;
  lost: number;
  invalid: boolean;
  unmapped: boolean;
}

interface Span extends Run {
  layout: Layout;
  index: boolean;
}

function markMissing(layout: Layout, logical: number, take: number, perGroup: number) {
  layout.lost += take;
  const page = Math.floor(logical / perGroup);
  let mask = layout.missing.get(page);
  if (!mask) {
    mask = new Uint8Array(perGroup / 8);
    layout.missing.set(page, mask);
  }
  const bit = logical % perGroup;
  mask[bit >>> 3]! |= 1 << (bit & 7);
}

function missing(layout: Layout, logical: number, perGroup: number) {
  const mask = layout.missing.get(Math.floor(logical / perGroup));
  return mask && bitSet(mask, logical % perGroup);
}

function available(image: VhdxImage, layout: Layout, offset: number, length: number) {
  const end = Math.ceil((offset + length) / image.blockSize);
  for (let n = Math.floor(offset / image.blockSize); n < end; n++) {
    const state = image.bat.state[n];
    if (state !== BlockState.FullyPresent && state !== BlockState.Unmapped) return false;
    if (payloadAddress(image, n) === null) return false;
    if (state === BlockState.Unmapped) layout.unmapped = true;
  }
  return true;
}

/**
 * Zeros where an append that never left memory would have gone. Only text is judged: archives, databases and photos
 * may end in zeros of their own.
 */
function lostAppend(end: Uint8Array) {
  const last = end.findLastIndex((byte) => byte !== 0);
  const binary = end.subarray(0, last + 1).some((byte) => byte < 9);
  return last < 0 || binary ? 0 : end.length - 1 - last;
}

export async function files(v: Volume, j: Journal, h: History, source: ByteSource, image: VhdxImage | null) {
  const { blockSize, offset, perGroup } = v;
  const byGroup = new Map<number, Span[]>();
  const layouts = new Map<Item, Layout>();
  const restored = new Map<Item, () => Promise<Uint8Array>>();
  function track(span: Span) {
    const group = Math.floor((span.physical - v.first) / perGroup);
    const spans = byGroup.get(group);
    if (spans) spans.push(span);
    else byGroup.set(group, [span]);
  }
  for (const life of h.lost) {
    const { node, died } = life;
    if (node.kind !== "file" && node.kind !== "symlink") continue;
    const live = died > j.commits.length;
    const layout: Layout = { life, runs: [], missing: new Map(), lost: 0, invalid: false, unmapped: false };
    async function index(block: number) {
      const bytes = live ? await v.read(block, 1) : await j.at(block, died - 1);
      if (live || !j.history.has(block)) track({ layout, logical: 0, physical: block, length: 1, index: true });
      return bytes;
    }
    let end = 0;
    try {
      for await (const run of runs(v, node, index)) {
        if (run.logical < end || run.physical < v.first || run.physical + run.length > v.blocks)
          throw new RangeError("Invalid run");
        end = run.logical + run.length;
        const length = Math.min(run.length, Math.ceil(node.size / blockSize) - run.logical);
        if (length > 0) layout.runs.push({ ...run, length });
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      for (const item of life.links) {
        item.condition = "damaged";
        item.unreadableBytes = item.size;
      }
      continue;
    }
    for (const item of life.links) layouts.set(item, layout);
    for (const run of layout.runs) {
      for (let i = 0; i < run.length; ) {
        const physical = run.physical + i;
        const length = Math.min(run.length - i, perGroup - ((physical - v.first) % perGroup));
        track({ layout, physical, logical: run.logical + i, length, index: false });
        i += length;
      }
    }
  }
  for (const [group, spans] of byGroup) {
    const state = await ownership(v, j, group);
    const start = v.first + group * perGroup;
    // An allocation and a free in one transaction need not leave a set bit in a bitmap snapshot.
    if (state) {
      for (const { physical, length, layout } of spans) {
        for (let n = physical - start; n < physical - start + length; n++)
          state.last[n] = Math.max(state.last[n]!, layout.life.died);
      }
    }
    for (const { layout, logical, physical, length, index } of spans) {
      const { node, died } = layout.life;
      const live = died > j.commits.length;
      for (let i = 0; i < length; i++) {
        const block = physical + i;
        const n = block - start;
        const take = index ? blockSize : Math.min(blockSize, node.size - (logical + i) * blockSize);
        if (
          state &&
          bitSet(state.bits, n) === live &&
          state.last[n]! <= died &&
          !j.history.get(block)?.some((x) => x.at >= died && x.address !== null) &&
          (!image || available(image, layout, offset + block * blockSize, take))
        )
          continue;
        if (index) {
          layout.invalid = true;
          continue;
        }
        markMissing(layout, logical + i, take, perGroup);
      }
    }
  }
  for (const [item, layout] of layouts) {
    if (!layout.invalid && !layout.lost) continue;
    item.condition = "damaged";
    item.unreadableBytes = layout.invalid ? item.size : layout.lost;
    if (layout.invalid) layouts.delete(item);
  }
  async function range(item: Item, start: number, length: number) {
    checkRange(item.size, start, length);
    const layout = layouts.get(item);
    if (!layout) throw new RangeError("No readable file layout");
    const inline = layout.life.node.inline;
    if (inline) return inline.slice(start, start + length);
    const bytes = new Uint8Array(length);
    for (const run of layout.runs) {
      const at = run.logical * blockSize;
      if (at >= start + length) break;
      const left = Math.max(start, at);
      const right = Math.min(start + length, at + run.length * blockSize);
      if (right <= left) continue;
      bytes.set(await source.read(offset + run.physical * blockSize + left - at, right - left), left - start);
    }
    return bytes;
  }
  async function zeroBlocks(item: Item, onlyBlank: boolean) {
    const layout = layouts.get(item);
    if (!layout) return 0;
    let total = layout.lost;
    for (const run of layout.runs) {
      const size = Math.min(run.length * blockSize, item.size - run.logical * blockSize);
      for (let p = 0; p < size; ) {
        const length = Math.min(onlyBlank && !total ? blockSize : MiB, size - p);
        const data = await source.read(offset + run.physical * blockSize + p, length);
        for (let q = 0; q < data.length; q += blockSize) {
          if (layout.missing.size && missing(layout, run.logical + (p + q) / blockSize, perGroup)) continue;
          const block = data.subarray(q, q + blockSize);
          if (block.every((byte) => byte === 0)) total += block.length;
          else if (onlyBlank) return 0;
        }
        p += length;
      }
    }
    return total;
  }
  async function zeroTail(item: Item) {
    const last = layouts.get(item)?.runs.at(-1);
    if (!last || (last.logical + last.length) * blockSize < item.size) return 0;
    const start = Math.max(0, Math.ceil(item.size / blockSize) - 2) * blockSize;
    return lostAppend(await range(item, start, item.size - start));
  }
  // Only Git gets the raw range. Preview and export must never leak the next owner's data.
  async function visible(item: Item, start: number, length: number) {
    const layout = layouts.get(item);
    if (!layout) return new Uint8Array(length);
    const data = await range(item, start, length);
    if (item.condition === "verified" || !layout.missing.size) return data;
    for (let p = 0; p < length; p += blockSize) {
      const block = (start + p) / blockSize;
      if (missing(layout, block, perGroup)) data.fill(0, p, p + blockSize);
    }
    return data;
  }
  async function* read(id: number, limit = Number.MAX_SAFE_INTEGER) {
    const item = h.items[id];
    if (!item || item.condition === "name-only" || !["file", "symlink"].includes(item.kind))
      throw new RangeError("Not a file");
    const size = Math.min(item.size, limit);
    checkRange(item.size, 0, size);
    if (!size) return;
    const restore = restored.get(item);
    if (restore) {
      yield (await restore()).subarray(0, size);
      return;
    }
    for (let p = 0; p < size; p += MiB) yield await visible(item, p, Math.min(MiB, size - p));
  }
  for (const item of h.items) {
    if (item.kind === "symlink" && item.size <= 65536 && layouts.has(item))
      item.linkTarget = new TextDecoder().decode(await visible(item, 0, item.size));
  }
  return {
    range,
    zeroBlocks,
    zeroTail,
    read,
    restored,
    unmapped: (item: Item) => layouts.get(item)?.unmapped,
    readable: (item: Item) => layouts.has(item),
  };
}
export type Files = Awaited<ReturnType<typeof files>>;
