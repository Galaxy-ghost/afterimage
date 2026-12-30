// The dock under the wall shows one face at a time.
import { type block, get } from "./dom.ts";

export type Face = "intro" | "hush" | "bridge" | "rewind" | "note";

export function showFace(face: Face) {
  document.body.dataset.face = face;
  for (const node of document.querySelectorAll<HTMLElement>(".face")) node.hidden = node.id !== face;
}

type Block = ReturnType<typeof block>;
export function showNote(headline: string, detail: string, ...blocks: Block[]) {
  get("#noteHeadline").textContent = headline;
  get("#noteDetail").textContent = detail;
  get("#noteBlocks").replaceChildren(...blocks);
  showFace("note");
}
