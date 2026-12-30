// Reading a disk: four giant lines that fill with ink as each part is done.
import type { Progress } from "../core/types.ts";
import { linePath } from "../wall/type.ts";
import { block, get } from "./dom.ts";
import { showNote } from "./faces.ts";
import { size } from "./words.ts";

const STAGES: readonly { stage: Progress["stage"]; text: string; doing: string }[] = [
  { stage: "container", text: "Disk file", doing: "Opening the disk file" },
  { stage: "journal", text: "Journal", doing: "Reading the journal" },
  { stage: "folders", text: "Folders", doing: "Putting folders back together" },
  { stage: "git", text: "Git", doing: "Looking for Git history" },
];

export class Reading {
  private readonly svg = get<SVGSVGElement>("#reading");
  private shares = [0, 0, 0, 0];

  start(name: string, bytes: number | null, cancel: () => void) {
    this.shares = [0, 0, 0, 0];
    document.body.dataset.mode = "reading";
    this.draw();
    const detail = `${bytes ? `${size(bytes)}. ` : ""}Afterimage only reads. Nothing is written to this disk and nothing leaves this computer.`;
    showNote(`Reading ${name}`, detail, block("Cancel", "", cancel));
  }

  progress({ stage, done, total }: Progress) {
    const index = STAGES.findIndex((s) => s.stage === stage);
    for (let i = 0; i < index; i++) this.shares[i] = 1;
    this.shares[index] = total ? Math.min(1, done / total) : 0;
    get("#readingStatus").textContent = STAGES[index]!.doing;
    this.fill();
  }

  draw() {
    const { clientWidth: W, clientHeight: H } = get("#wall");
    const inset = W > 720 ? 16 : 10;
    const h = (H - inset * 2) / STAGES.length;
    this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    for (const [i, group] of [...this.svg.querySelectorAll("g")].entries()) {
      const d = linePath(
        STAGES[i]!.text,
        { x: inset, y: inset + i * h + h * 0.03, w: W - inset * 2, h: h * 0.94 },
        0.85,
      );
      for (const path of group.querySelectorAll("path")) path.setAttribute("d", d);
      const rect = this.svg.querySelectorAll("clipPath rect")[i]!;
      rect.setAttribute("height", String(H));
    }
    this.fill();
  }
  private fill() {
    const W = get("#wall").clientWidth;
    for (const [i, rect] of [...this.svg.querySelectorAll("clipPath rect")].entries())
      rect.setAttribute("width", String(W * this.shares[i]!));
  }
}
