// The first look: a poster you can stare at until your own eye keeps it. Plain SVG, so it works without WebGL too.
import { setHero } from "../wall/layout.ts";
import type { WallName } from "../wall/plan.ts";
import { outline } from "../wall/type.ts";
import { get } from "./dom.ts";
import { showFace } from "./faces.ts";

/** What the demo disk's last saved file looks like, so its wall can begin exactly where the poster ends. */
const POSTER = { folder: "letters/", file: "to-dad.md" };
const STARE_MS = 12_000;

export class Look {
  private timers: ReturnType<typeof setTimeout>[] = [];

  private later(ms: number, run: () => void) {
    this.timers.push(setTimeout(run, ms));
  }
  private mode(mode: "poster" | "stare" | "blank" | "grey") {
    document.body.dataset.mode = mode;
  }
  private say(text: string) {
    get("#say").classList.toggle("on", Boolean(text));
    if (text) get("#say").textContent = text;
  }

  get playing() {
    return ["stare", "blank", "grey"].includes(document.body.dataset.mode ?? "");
  }

  draw() {
    const { clientWidth: W, clientHeight: H } = get("#wall");
    const name = (text: string): WallName => ({
      key: text,
      text,
      wish: 1,
      ink: 0,
      kind: "file",
      node: { item: null, name: text, parent: null, children: [], files: 0, bytes: 0, generated: false },
    });
    const { names, dot } = setHero(
      { file: name(POSTER.file), folder: name(POSTER.folder) },
      { x: 0, y: 0, w: W, h: H },
    );
    const svg = get<SVGSVGElement>("#poster");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.querySelector("path")!.setAttribute("d", names.map((n) => outline(n.text, n)).join(""));
    const mark = get<SVGSVGElement>("#dot");
    mark.style.left = `${dot.x}px`;
    mark.style.top = `${dot.y}px`;
    get("#say").style.top = `${dot.y + 20}px`;
  }

  leave() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.say("");
  }

  show() {
    this.leave();
    this.mode("poster");
    showFace("intro");
  }

  stare() {
    this.leave();
    this.mode("stare");
    showFace("hush");
    get("#skip").focus({ preventScroll: true });
    this.later(STARE_MS, () => this.erase());
  }
  /** One cut, no flash. The grey then rises slowly to white, which keeps an afterimage alive a little longer. */
  private erase() {
    this.mode("blank");
    this.later(2600, () => this.say("The screen is empty. Blink."));
    this.later(8200, () => this.say(""));
    this.later(8900, () => this.grey());
  }
  private grey() {
    this.mode("grey");
    this.later(1500, () => this.say("These letters are plain grey. If you see a colour, it is in your eye."));
    this.later(7600, () => {
      this.say("");
      showFace("bridge");
      get("#go").focus({ preventScroll: true });
    });
  }
}
