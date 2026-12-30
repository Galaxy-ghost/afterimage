import { Bytes } from "./binary.ts";
import { findVolume } from "./ext4-volume.ts";
import { files } from "./files.ts";
import { folders } from "./folders.ts";
import { recover } from "./git/recover.ts";
import { guestSource } from "./guest.ts";
import { history } from "./history.ts";
import { journal } from "./journal.ts";
import { type ByteSource, OpenError, type Progress, type Rewind } from "./types.ts";
import { openVhdx } from "./vhdx.ts";

export async function openRewind(source: ByteSource, onProgress: (p: Progress) => void): Promise<Rewind> {
  try {
    onProgress({ stage: "container", done: 0, total: 1 });
    if (source.size < 2048) throw new OpenError("not-a-disk", "Disk too small");
    const image = new Bytes(await source.read(0, 8)).matches(0, "vhdxfile") ? await openVhdx(source) : null;
    const guest = image ? guestSource(image, false) : source;
    const v =
      (await findVolume(guest, image?.logicalSectorSize ?? 512)) ?? (!image ? await findVolume(guest, 4096) : null);
    if (!v) throw new OpenError("not-ext4", "No ext4 volume found");
    onProgress({ stage: "container", done: 1, total: 1 });
    const j = await journal(v, onProgress);
    onProgress({ stage: "folders", done: 0, total: 3 });
    const h = await history(v, j);
    onProgress({ stage: "folders", done: 1, total: 3 });
    await folders(v, j, h);
    onProgress({ stage: "folders", done: 2, total: 3 });
    const data = image ? guestSource(image, true) : source;
    const f = await files(v, j, h, data, image);
    onProgress({ stage: "folders", done: 3, total: 3 });
    const git = await recover(h, f, onProgress);
    const loss = new Uint32Array(j.commits.length + 1);
    for (const item of h.items) if (item.kind === "file") loss[item.died]!++;
    let peak = 0;
    for (let i = 1; i < loss.length; i++) if (loss[i]! > loss[peak]!) peak = i;
    return {
      disk: { container: image ? "vhdx" : "raw", size: guest.size, journalBytes: j.bytes, mounted: v.needsRecovery },
      items: h.items,
      commits: j.commits,
      suggested: peak ? peak - 1 : null,
      read: f.read,
      ...git,
    };
  } catch (error) {
    if (error instanceof OpenError) throw error;
    throw new OpenError("cannot-read", error instanceof Error ? error.message : "Disk read failed");
  }
}
