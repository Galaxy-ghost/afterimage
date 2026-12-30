// Saving: what will be saved, the saving itself, and an honest account afterwards.
import type { LostItem } from "../core/types.ts";
import type { Node } from "../model/index.ts";
import { type Saved, type Selection as SaveRoot, type Source, saveFile, saveTar } from "../save/index.ts";
import { count, plural, visible } from "../wall/text.ts";
import { block, command, el, h3, link, p, row } from "./dom.ts";
import type { Sheet } from "./panel.ts";
import { filesIn, isFolder } from "./scope.ts";
import { size, TRUST_GROUP, TRUST_ONE, type Trust, trustOf, unpackCommand } from "./words.ts";

export interface Job {
  readonly roots: readonly SaveRoot[];
  /** In the order they are written. */
  readonly files: readonly Node[];
  /** Null for one plain file, which needs no archive. */
  readonly archive: string | null;
}
export interface Outcome {
  readonly job: Job;
  readonly result: Saved;
}

export function planSave(roots: readonly SaveRoot[]): Job {
  const files = [...filesIn(roots.map((r) => r.node))];
  const only = roots.length === 1 ? visible(roots[0]!.name) : null;
  const name = only && isFolder(roots[0]!.node) ? only : "afterimage";
  return { roots, files, archive: `${name}.tar` };
}
export const planOne = (node: Node): Job => ({ roots: [{ node, name: node.name! }], files: [node], archive: null });

/** Calls `onFile` with how many files are done, counting in the order of `job.files`. */
export function run(job: Job, source: Source, onFile: (done: number) => void, signal: AbortSignal): Promise<Saved> {
  const order = new Map(job.files.map((n, i) => [n.item!.id, i]));
  const watched: Source = {
    read(id) {
      onFile(order.get(id) ?? 0);
      return source.read(id);
    },
  };
  const { node, name } = job.roots[0]!;
  return job.archive === null
    ? saveFile(watched, node.item!, name, () => {}, signal)
    : saveTar(watched, job.roots, job.archive, () => {}, signal);
}

const tally = (items: readonly LostItem[]) => {
  const groups = new Map<Trust, number>();
  for (const item of items) groups.set(trustOf(item), (groups.get(trustOf(item)) ?? 0) + 1);
  return groups;
};
const ORDER: readonly Trust[] = ["verified", "intact", "late", "git", "damaged", "name"];

function account(items: readonly LostItem[], show: ((trust: Trust) => void) | null) {
  const groups = tally(items);
  return el(
    "ul",
    { className: "account" },
    ...ORDER.filter((t) => groups.has(t)).map((trust) => {
      const n = groups.get(trust)!;
      const words = (n === 1 ? TRUST_ONE : TRUST_GROUP)[trust];
      return el(
        "li",
        {},
        el("strong", { textContent: count(n) }),
        el("span", {}, `${words} `, show && link("Show on the wall", () => show(trust))),
      );
    }),
  );
}

export interface SaveEvents {
  start(job: Job): void;
  close(): void;
  /** Null when there is no wall to show them on. */
  readonly show: ((trust: Trust) => void) | null;
  openDisk(): void;
}

export function confirmSheet(
  job: Job,
  whole: boolean,
  unnamed: Node | null,
  checking: boolean,
  events: SaveEvents,
  name: (node: Node) => void,
): Sheet {
  const { files } = job;
  const bytes = files.reduce((sum, n) => sum + n.item!.size, 0);
  return {
    kind: "save",
    above: whole ? "Save everything from this moment" : "Save what you chose",
    title: plural(files.length, "file"),
    body: [
      p(`${size(bytes)}, in one archive called ${job.archive}. Folders, dates and permissions stay as they were.`),
      el(
        "p",
        { className: "strong" },
        "Save it to a different disk. Anything written to the disk you are rescuing can land on files you have not saved yet.",
      ),
      unnamed &&
        el(
          "p",
          {},
          `The outer folder is called ${visible(unnamed.name!)} here, because its own name is gone. `,
          link("Name it", () => name(unnamed)),
        ),
      h3("What you will get"),
      checking && p("Still checking files against Git. These numbers can improve.", "soft"),
      account(
        files.map((n) => n.item!),
        null,
      ),
    ],
    foot: row(
      block("Not yet", "", events.close),
      block("Save the archive", "main", () => events.start(job)),
    ),
  };
}

export function savedSheet({ job, result }: Outcome, events: SaveEvents): Sheet {
  const { length } = result.written;
  const left = new Set(result.nameOnly);
  const items = [...result.written, ...job.files.map((n) => n.item!).filter((i) => left.has(i.id))];
  const file = visible(job.archive ?? job.files[0]!.name!);
  return {
    kind: "saved",
    above: result.confirmed ? "Saved" : "With your browser",
    title: result.confirmed
      ? `${plural(length, "file")} ${length === 1 ? "is" : "are"} saved.`
      : "Check your downloads.",
    body: [
      !result.confirmed &&
        p(
          `Your browser is saving ${file}${job.archive ? ` with ${plural(length, "file")} in it` : ""}. It does not tell this page when it is done, so look at your downloads before you use the old disk again.`,
          "strong",
        ),
      account(items, items.length > 1 ? events.show : null),
      result.skipped.length > 0 &&
        p(
          `${plural(result.skipped.length, "entry", "entries")} could not be saved: sockets, devices or links whose target is gone.`,
        ),
      job.archive !== null && h3("Unpack it, on a different disk"),
      job.archive !== null && command(unpackCommand(job.archive)),
      job.archive !== null && p("AFTERIMAGE.txt in the archive lists every file that needs a second look.", "soft"),
      job.archive === null && result.confirmed && p(`${file} is where you chose to put it.`),
      h3("Then"),
      p("Open the files that matter most before you use the old disk again."),
    ],
    foot: row(
      block("Open another disk", "", events.openDisk),
      block(events.show ? "Back to the wall" : "Back to the files", "main", events.close),
    ),
  };
}

export function failedSheet(error: unknown, again: () => void, close: () => void): Sheet {
  const full = error instanceof DOMException && error.name === "QuotaExceededError";
  return {
    kind: "failed",
    above: "Not saved",
    title: full ? "There is no room left there." : "The archive could not be written.",
    body: [
      p(
        full
          ? "Choose a disk with more free space. Nothing on the old disk has changed."
          : "The place you chose stopped accepting data, or the disk file could not be read. Nothing on the old disk has changed.",
      ),
      error instanceof Error && p(error.message, "soft"),
    ],
    foot: row(block("Close", "", close), block("Try again", "main", again)),
  };
}
