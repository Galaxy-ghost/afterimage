import type { LostItem } from "../core/types.ts";
import type { Session } from "../session/index.ts";
import { el, p } from "./dom.ts";

const TEXT_BYTES = 48_000;
const LARGEST_PICTURE = 24_000_000;
const PICTURES: readonly [string, string][] = [
  ["\x89PNG", "image/png"],
  ["\xff\xd8\xff", "image/jpeg"],
  ["GIF8", "image/gif"],
  ["RIFF", "image/webp"],
];

/** What can be shown of a file without saving it. Contents are untrusted, so they are only ever text or a picture. */
export async function preview(
  session: Session,
  item: LostItem,
  name: string,
  signal: AbortSignal,
): Promise<HTMLElement> {
  if (item.kind === "symlink") return p(`This is a link to ${item.linkTarget || "a place that is gone"}.`);
  if (item.condition === "name-only") return p("There is nothing to show.");
  if (item.size === 0) return p("This file is empty.");
  const head = await session.head(item.id, TEXT_BYTES);
  const magic = String.fromCharCode(...head.subarray(0, 4));
  const type = PICTURES.find(([start]) => magic.startsWith(start))?.[1];
  if (type && item.size <= LARGEST_PICTURE) {
    const parts: BlobPart[] = [];
    for await (const chunk of session.read(item.id)) {
      if (signal.aborted) break;
      parts.push(chunk as Uint8Array<ArrayBuffer>);
    }
    const url = URL.createObjectURL(new Blob(parts, { type }));
    signal.addEventListener("abort", () => URL.revokeObjectURL(url));
    const picture = el("img", { className: "picture", src: url, alt: `Picture: ${name}` });
    picture.onerror = () => picture.replaceWith(p("This picture is too damaged to show."));
    return picture;
  }
  const text = asText(head, item.condition === "damaged");
  if (text === null) return p("There is no preview for this kind of file. Save it to open it.");
  const pre = el("pre", { className: /\.(md|txt)$/i.test(name) ? "text letter" : "text", textContent: text });
  return head.length < item.size ? el("div", {}, pre, p("Only the beginning is shown here.", "soft")) : pre;
}

function asText(bytes: Uint8Array, damaged: boolean): string | null {
  if (bytes.includes(0) && !damaged) return null;
  const text = new TextDecoder().decode(bytes, { stream: true }).replace(/\0+/g, "\n[part of this file is gone]\n");
  const broken = text.split("\ufffd").length - 1;
  return broken > text.length * 0.02 ? null : text;
}
