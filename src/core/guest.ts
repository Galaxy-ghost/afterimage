import { checkRange } from "./source.ts";
import { BlockState, type ByteSource, MiB, type VhdxImage } from "./types.ts";

const payloads = new WeakMap<VhdxImage, Float64Array>();

function shared(image: VhdxImage, block: number) {
  let slots = payloads.get(image);
  if (!slots) {
    slots = image.bat.fileMiB.slice().sort();
    payloads.set(image, slots);
  }
  const address = image.bat.fileMiB[block]!;
  let low = 0,
    high = slots.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (slots[mid]! < address) low = mid + 1;
    else high = mid;
  }
  const width = image.blockSize / MiB;
  return (
    (low > 0 && slots[low - 1]! > 0 && address - slots[low - 1]! < width) ||
    (low + 1 < slots.length && slots[low + 1]! - address < width)
  );
}

export function payloadAddress(image: VhdxImage, block: number) {
  const physical = image.bat.fileMiB[block]! * MiB;
  if (
    physical < MiB ||
    physical + image.blockSize > image.source.size ||
    (image.bat.state[block] === BlockState.Unmapped && shared(image, block)) ||
    image.structures.some((r) => physical < r.offset + r.length && physical + image.blockSize > r.offset)
  )
    return null;
  return physical;
}

/** Only recovery reads the residual bytes at unique UNMAPPED addresses. */
export function guestSource(image: VhdxImage, readUnmapped: boolean): ByteSource {
  const { bat, blockSize, source, virtualSize } = image;
  return {
    size: virtualSize,
    async read(offset, length) {
      checkRange(virtualSize, offset, length);
      const result = new Uint8Array(length);
      for (let copied = 0; copied < length; ) {
        const pos = offset + copied;
        const block = Math.floor(pos / blockSize),
          within = pos % blockSize;
        const take = Math.min(length - copied, blockSize - within);
        const state = bat.state[block];
        const live = state === BlockState.FullyPresent;
        const residual = readUnmapped && state === BlockState.Unmapped;
        if (live || residual) {
          const physical = payloadAddress(image, block);
          if (physical !== null) result.set(await source.read(physical + within, take), copied);
        }
        copied += take;
      }
      return result;
    },
  };
}
