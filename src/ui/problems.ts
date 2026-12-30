// When a disk cannot be opened, or holds nothing: what happened, in one sentence, and what to do next.
import type { OpenFailure } from "../core/types.ts";
import { command, el, get, p } from "./dom.ts";

interface Problem {
  readonly headline: string;
  readonly why: string;
  readonly next: readonly (string | { readonly command: string })[];
}

const FIND_IT =
  "WSL keeps its disk in a file called ext4.vhdx. Docker Desktop calls it docker_data.vhdx. Open my disk shows where they are.";
const NOT_OURS = "The drives of Macs (APFS) and of Windows itself (NTFS) are not supported.";
const COPY_FIRST = "Work on a copy of the file, on a different disk, so nothing can make it worse.";
const PHOTOREC =
  "PhotoRec can still find some files by their contents, without their names. Save what it finds to a different disk.";

const PROBLEMS: Record<OpenFailure, Problem> = {
  "not-a-disk": {
    headline: "This is not a disk.",
    why: "The file does not start the way a .vhdx or a disk image does.",
    next: [FIND_IT, NOT_OURS],
  },
  "not-ext4": {
    headline: "There is no Linux file system in here.",
    why: "Afterimage reads ext4, the format that Linux, WSL and Docker Desktop use. This disk holds something else.",
    next: [FIND_IT, "If this is an image of a whole drive, make one of the ext4 partition alone.", NOT_OURS],
  },
  "no-journal": {
    headline: "This disk keeps no journal.",
    why: "Afterimage finds deleted names in the ext4 journal. This file system was made without one, so there is no record to go back through.",
    next: [PHOTOREC],
  },
  "cannot-read": {
    headline: "The browser cannot read this file.",
    why: "Something else probably has it open. Most often WSL or Docker Desktop is still running.",
    next: ["Quit Docker Desktop, shut WSL down, then choose the file again.", { command: "wsl --shutdown" }],
  },
  "headers-destroyed": {
    headline: "The start of this .vhdx is gone.",
    why: "Both copies of its header are unreadable, so there is no map of where the disk begins inside the file.",
    next: [COPY_FIRST, "If you have an older copy of the same .vhdx, try that one.", PHOTOREC],
  },
  "tables-destroyed": {
    headline: "This .vhdx lost its table of contents.",
    why: "The tables that say which part of the disk is stored where cannot be read.",
    next: [COPY_FIRST, "If you have an older copy of the same .vhdx, try that one.", PHOTOREC],
  },
  "differencing-disk": {
    headline: "This is only half of a disk.",
    why: "The file holds the changes since a snapshot. The rest is in its parent disk.",
    next: ["Merge the two with Hyper-V Manager, on copies of both files, then open the merged .vhdx."],
  },
  "unreadable-log": {
    headline: "This .vhdx was not closed cleanly.",
    why: "It has changes waiting in its log, and the log cannot be read. Opening it anyway could show you a wrong disk.",
    next: [
      "Copy the file to a different disk. Let Windows mount the copy once and detach it again, which finishes the log. Then open the copy.",
    ],
  },
};

function page({ headline, why, next }: Problem, heading: string) {
  const steps = next.map((step) => (typeof step === "string" ? p(step) : command(step.command)));
  const root = get("#page");
  root.replaceChildren(
    el("h1", { textContent: headline, tabIndex: -1 }),
    el(
      "div",
      { className: "cols" },
      el("div", {}, el("h2", { textContent: "What happened" }), p(why)),
      el("div", {}, el("h2", { textContent: heading }), ...steps),
    ),
  );
  root.scrollTop = 0;
  document.body.dataset.mode = "problem";
  root.querySelector("h1")!.focus({ preventScroll: true });
}

export const showProblem = (code: OpenFailure) => page(PROBLEMS[code], "What to do next");

/** `reach` says how far back the journal goes, from its own first and last commit. */
export function showNothingFound(reach: string) {
  page({ headline: "No deleted names on this disk.", why: "", next: [] }, "What is still worth trying");
  const [left, right] = get("#page").querySelectorAll(".cols > div");
  const point = (strong: string, text: string) => el("p", {}, el("strong", { textContent: `${strong} ` }), text);
  left!.replaceChildren(
    el("h2", { textContent: "Three possible reasons" }),
    point("It was too long ago.", `The journal is a loop that writes over its oldest part. ${reach}`),
    point(
      "The folder had been quiet.",
      "The journal only holds folders that changed recently. A deletion elsewhere can leave no names in it.",
    ),
    point(
      "The disk was trimmed.",
      "TRIM tells a disk to forget deleted blocks. What it has forgotten cannot come back.",
    ),
  );
  right!.append(
    p(
      "Your editor. VS Code keeps earlier versions of files you edited, under .config/Code/User/History in your home folder.",
    ),
    p("Other copies. A second clone, a build cache, a container image or a colleague may have the same files."),
    p(PHOTOREC),
  );
}
