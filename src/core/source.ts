import { type ByteSource, MiB } from "./types.ts";

export function checkRange(size: number, offset: number, length: number) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset > size - length
  ) {
    throw new RangeError("Read outside the disk");
  }
}

export function fileSource(file: Blob): ByteSource {
  return {
    size: file.size,
    async read(offset, length) {
      checkRange(file.size, offset, length);
      const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      if (bytes.length !== length) throw new RangeError("Short file read");
      return bytes;
    },
  };
}

export interface SparseRecipe {
  readonly size: number;
  readonly segments: readonly { offset: number; data: Uint8Array }[];
}

export function sparseSource({ size, segments }: SparseRecipe): ByteSource {
  checkRange(Number.MAX_SAFE_INTEGER, 0, size);
  const sorted = [...segments].sort((a, b) => a.offset - b.offset);
  let end = 0;
  for (const { offset, data } of sorted) {
    checkRange(size, offset, data.length);
    if (offset < end) throw new RangeError("Overlapping segments");
    end = offset + data.length;
  }
  return {
    size,
    async read(offset, length) {
      checkRange(size, offset, length);
      let lo = 0,
        hi = sorted.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const part = sorted[mid]!;
        if (part.offset + part.data.length <= offset) lo = mid + 1;
        else hi = mid;
      }
      const out = new Uint8Array(length);
      for (let i = lo; i < sorted.length; i++) {
        const part = sorted[i]!;
        if (part.offset >= offset + length) break;
        out.set(
          part.data.subarray(Math.max(0, offset - part.offset), offset + length - part.offset),
          Math.max(0, part.offset - offset),
        );
      }
      return out;
    },
  };
}

export async function httpSource(url: string): Promise<ByteSource> {
  const head = await fetch(url, { method: "HEAD", cache: "no-store" });
  const size = Number(head.headers.get("content-length"));
  if (!head.ok || !Number.isSafeInteger(size) || size <= 0) throw new Error("Cannot determine disk size");
  return {
    size,
    async read(offset, length) {
      checkRange(size, offset, length);
      const bytes = new Uint8Array(length);
      for (let p = 0; p < length; ) {
        const count = Math.min(4 * MiB, length - p);
        const span = `${offset + p}-${offset + p + count - 1}`;
        const response = await fetch(url, { headers: { Range: `bytes=${span}` }, cache: "no-store" });
        if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${span}/${size}`)
          throw new Error("Invalid disk range response");
        const chunk = new Uint8Array(await response.arrayBuffer());
        if (chunk.length !== count) throw new Error("Short disk read");
        bytes.set(chunk, p);
        p += count;
      }
      return bytes;
    },
  };
}

export async function demoSource(url = "/demo.bin"): Promise<ByteSource> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error("Cannot read demo disk");
  const bytes = new Uint8Array(
    await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(),
  );
  const view = new DataView(bytes.buffer);
  const size = Number(view.getBigUint64(0, true));
  const segments = [];
  // Logical size, then repeated pairs of a little-endian byte offset and a nonzero 4 KiB block.
  for (let p = 8; p < bytes.length; p += 4104) {
    if (p + 4104 > bytes.length) throw new RangeError("Truncated demo disk");
    segments.push({ offset: Number(view.getBigUint64(p, true)), data: bytes.subarray(p + 8, p + 4104) });
  }
  return sparseSource({ size, segments });
}
