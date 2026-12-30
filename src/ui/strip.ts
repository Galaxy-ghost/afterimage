// Time as type: every box is a stretch of time, as wide as what was lost at the start of it.

import { clamp, mix } from "../wall/math.ts";
import { count, plural } from "../wall/text.ts";
import { linePath } from "../wall/type.ts";
import { get, phone } from "./dom.ts";
import { boxEdges, type Timeline } from "./timeline.ts";
import { time } from "./words.ts";

export interface StripEvents {
  grab(): void;
  /** `t` counts stops; between two stops it is a fraction. */
  move(t: number): void;
  release(): void;
}
/** Below this a time cannot be read, so the box becomes a bar as tall as its loss. */
const READABLE = 40;

export class Strip {
  readonly root = get("#strip");
  private timeline: Timeline | null = null;
  private edges: number[] = [];

  constructor(events: StripEvents) {
    this.root.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return;
      this.root.setPointerCapture(e.pointerId);
      const x = this.local(e);
      const handle = this.xOf(this.t);
      const offset = Math.abs(x - handle) < 24 ? handle - x : 0;
      const move = (ev: PointerEvent) => events.move(this.tAt(this.local(ev) + offset));
      events.grab();
      move(e);
      this.root.onpointermove = move;
      this.root.onpointerup = this.root.onpointercancel = () => {
        this.root.onpointermove = this.root.onpointerup = this.root.onpointercancel = null;
        events.release();
      };
    });
  }
  private t = 0;
  private local(e: PointerEvent) {
    return e.clientX - this.root.getBoundingClientRect().left;
  }

  draw(timeline: Timeline) {
    this.timeline = timeline;
    const W = this.root.clientWidth || innerWidth;
    const H = this.root.clientHeight || 64;
    this.edges = boxEdges(timeline, W);
    const { stops } = timeline;
    const most = Math.max(1, ...stops.map((s) => s.loses));
    const shapes = stops.map((_, i) => {
      const x = this.edges[i]! + (i ? 2 : 0);
      const w = this.edges[i + 1]! - x - 2;
      const before = stops[i - 1];
      const loses = before?.loses ?? 0;
      if (w < READABLE) {
        const h = (0.2 + 0.7 * (Math.log1p(loses) / Math.log1p(most))) * (H - 10);
        return `M${x} ${H - h}h${Math.max(1, w)}v${h}h${-Math.max(1, w)}z`;
      }
      const at = time(before?.lostAtMs ?? stops[0]!.timeMs);
      const text =
        i === timeline.suggested + 1 && w > 180
          ? `${at} ${phone.matches ? `${count(loses)} gone` : `${plural(loses, "file")} gone`}`
          : at;
      return linePath(text, { x: x + 2, y: 10, w: w - 4, h: H - 14 }, w > 180 ? 0.9 : 0.55);
    });
    const d = shapes.join("");
    for (const path of this.root.querySelectorAll("path")) path.setAttribute("d", d);
    this.root.querySelector("#past rect")!.setAttribute("height", String(H));
    this.root.setAttribute("aria-valuemax", String(stops.length - 1));
    this.place(this.t);
  }

  place(t: number) {
    this.t = t;
    const x = this.xOf(t);
    get("#handle").style.transform = `translateX(${x}px)`;
    this.root.querySelector("#past rect")!.setAttribute("width", String(Math.max(0, x)));
  }
  say(index: number, text: string) {
    this.root.setAttribute("aria-valuenow", String(index));
    this.root.setAttribute("aria-valuetext", text);
  }

  xOf(t: number) {
    const last = (this.timeline?.stops.length ?? 1) - 1;
    const i = clamp(Math.floor(t), 0, Math.max(0, last - 1));
    return mix(this.edges[i + 1] ?? 0, this.edges[i + 2] ?? this.edges[i + 1] ?? 0, t - i);
  }
  tAt(x: number) {
    const last = (this.timeline?.stops.length ?? 1) - 1;
    for (let i = 0; i < last; i++) {
      const from = this.edges[i + 1]!;
      const to = this.edges[i + 2]!;
      if (x < to) return i + clamp((x - from) / (to - from), 0, 1);
    }
    return last;
  }
}
