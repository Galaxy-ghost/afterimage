import type { LostItem } from "../core/types.ts";
import { checkName, type SaveProgress, type SaveResult, type Selection, type Source, writeTar } from "./archive.ts";
import type { Write } from "./tar.ts";

export { type SaveProgress, type SaveResult, type Selection, type Source, writeTar };

export interface Saved extends SaveResult {
  /** False when the browser took the file over and does not say whether it reached the disk. */
  readonly confirmed: boolean;
}

async function download(
  name: string,
  signal: AbortSignal,
  produce: (write: Write) => Promise<SaveResult>,
): Promise<Saved> {
  checkName(name);
  signal.throwIfAborted();
  const browser = window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
  };
  if (browser.showSaveFilePicker) {
    const handle = await browser.showSaveFilePicker({ suggestedName: name });
    signal.throwIfAborted();
    const stream = await handle.createWritable();
    try {
      const result = await produce((chunk) => stream.write(chunk as Uint8Array<ArrayBuffer>));
      signal.throwIfAborted();
      await stream.close();
      return { ...result, confirmed: true };
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  }

  const chunks: BlobPart[] = [];
  const result = await produce(async (chunk) => {
    chunks.push(chunk as Uint8Array<ArrayBuffer>);
  });
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob(chunks, { type: "application/octet-stream" }));
  const download = document.createElement("a");
  download.download = name;
  download.href = url;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { ...result, confirmed: false };
}

export function saveTar(
  source: Source,
  roots: readonly Selection[],
  name: string,
  onProgress: (p: SaveProgress) => void,
  signal: AbortSignal,
): Promise<Saved> {
  return download(name, signal, (write) => writeTar(source, roots, write, onProgress, signal));
}

export async function saveFile(
  source: Source,
  item: LostItem,
  name: string,
  onProgress: (p: SaveProgress) => void,
  signal: AbortSignal,
): Promise<Saved> {
  if (item.kind !== "file" || item.condition === "name-only") throw new RangeError("Not a readable file");
  return download(name, signal, async (write) => {
    const written = { ...item };
    let bytes = 0;
    for await (const chunk of source.read(item.id)) {
      signal.throwIfAborted();
      await write(chunk);
      bytes += chunk.length;
      onProgress({ bytes, files: 0, total: 1 });
      signal.throwIfAborted();
    }
    if (bytes !== written.size) throw new RangeError("Incomplete file");
    onProgress({ bytes, files: 1, total: 1 });
    return { written: [written], nameOnly: [], skipped: [] };
  });
}
