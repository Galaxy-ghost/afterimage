// The canvas: which walls are showing, where the camera is, and what the pointer is on.
import { between, frameAt, type Rect } from "../wall/camera.ts";
import { type Join, type Mover, rest } from "../wall/join.ts";
import { EMPTY } from "../wall/layout.ts";
import { clamp, mix } from "../wall/math.ts";
import type { WallName } from "../wall/plan.ts";
import { type Mark, Renderer } from "../wall/renderer.ts";
import { calm } from "./dom.ts";

/**
 * "moving": every frame is a new picture. "waiting": files are being saved, so pictures are drawn only when a name
 * changes and only while the machine has time for them.
 */
export type Pace = "still" | "moving" | "waiting";
export interface StageEvents {
  /** Runs before every frame and may call `show`. */
  tick(now: number, dt: number): Pace;
  /** Whether names can be pointed at right now. */
  live(): boolean;
  mark(name: WallName): Mark;
  hover(name: WallName | null, event: PointerEvent | null): void;
  pick(name: WallName | null): void;
  /** Horizontal drags and the wheel move through time. */
  grab(): void;
  scrub(dx: number): void;
  release(): void;
  wheel(delta: number): void;
}
interface Point {
  readonly clientX: number;
  readonly clientY: number;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const CLOSEST = 14;
const SLOW_PICTURE_MS = 60;
/** How long the machine is left alone after a slow picture, in times that picture took. */
const REST = 3;
const LONGEST_REST_MS = 2000;

export class Stage {
  private join: Join = rest(EMPTY);
  private f = 0;
  private focus: { rect: Rect; byHand: boolean } | null = null;
  private lastFocus: Rect | null = null;
  private focusMix = 0;
  private dim = 0;
  private dimGoal = 0;
  private hovered = -1;
  private queued = false;
  private last = 0;
  private slow = 0;
  private due = true;
  /** When the picture that is still being drawn was begun, or 0. */
  private begun = 0;
  private restUntil = 0;
  private stale = true;
  private marksStale = true;
  private sharpness = Math.max(2, devicePixelRatio || 1);
  private readonly pointers = new Map<number, PointerEvent>();
  private readonly renderer: Renderer;
  private readonly host: HTMLElement;
  private readonly events: StageEvents;

  constructor(host: HTMLElement, canvas: HTMLCanvasElement, events: StageEvents) {
    this.renderer = new Renderer(canvas);
    this.host = host;
    this.events = events;
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      this.renderer.prepare();
      this.reload();
    });
    this.listen();
  }

  private get W() {
    return this.host.clientWidth;
  }
  private get H() {
    return this.host.clientHeight;
  }

  redraw = () => {
    this.due = true;
    this.nextFrame();
  };
  private nextFrame() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(this.frame);
  }

  /** Size, sharpness or context changed. Takes effect right before the next picture, never after one. */
  reload() {
    this.stale = true;
    this.redraw();
  }

  show(join: Join, f: number) {
    this.f = f;
    if (join === this.join) return;
    this.join = join;
    this.hovered = -1;
    this.stale = true;
  }

  remark() {
    this.marksStale = true;
    this.redraw();
  }

  /** Greys out everything that is not lit. */
  setDim(on: boolean) {
    this.dimGoal = on ? 1 : 0;
    this.remark();
  }

  hoverOn(test: ((name: WallName) => boolean) | null) {
    this.hovered = test ? this.join.movers.findIndex((m) => test(m.placed.name)) : -1;
    this.redraw();
  }

  /** Brings a group of names closer. */
  focusOn(test: ((name: WallName) => boolean) | null) {
    const { b, movers } = this.join;
    const boxes = test ? movers.filter((m) => m.fate !== 1 && test(m.placed.name)).map((m) => m.b) : [];
    this.focus = null;
    this.redraw();
    if (!boxes.length || !b.names.length) return;
    const x0 = Math.min(...boxes.map((n) => n.x));
    const y0 = Math.min(...boxes.map((n) => n.y));
    const x1 = Math.max(...boxes.map((n) => n.x + n.w));
    const y1 = Math.max(...boxes.map((n) => n.y + n.h));
    const w = clamp(Math.max((x1 - x0) * 1.04, ((y1 - y0) * 1.04 * b.W) / b.H), b.W * 0.22, b.W);
    const h = (w * b.H) / b.W;
    if (w > b.W * 0.92) return;
    this.aim({ x: clamp((x0 + x1 - w) / 2, 0, b.W - w), y: clamp((y0 + y1 - h) / 2, 0, b.H - h), w, h }, false);
  }
  private aim(rect: Rect, byHand: boolean) {
    this.focus = { rect, byHand };
    this.lastFocus = rect;
    if (byHand) this.focusMix = 1;
    this.redraw();
  }
  get zoomed() {
    return this.focus !== null;
  }
  get zoomedByHand() {
    return this.focus?.byHand ?? false;
  }
  zoomOut() {
    this.focus = null;
    this.redraw();
  }

  private openWidth() {
    const { a, b, camera } = this.join;
    return camera === "still" ? mix(a.W, b.W, smooth(this.f)) : a.W;
  }
  /** The part of the wall in view, not counting what lies under the panel. */
  private seen(): Rect {
    const { a, camera, into } = this.join;
    const all = { x: 0, y: 0, w: this.openWidth(), h: a.H };
    let rect: Rect = all;
    if (camera === "hero" && !calm.matches) rect = frameAt(1 - this.f, a.hero, a.W, a.H);
    if (camera === "into") rect = calm.matches ? (this.f < 0.5 ? all : into!) : between(all, into!, smooth(this.f));
    return this.lastFocus && this.focusMix > 0 ? between(rect, this.lastFocus, this.focusMix) : rect;
  }
  private camera(): Rect {
    const seen = this.seen();
    return { ...seen, w: (seen.w * this.W) / this.openWidth() };
  }

  private frame = (now: number) => {
    this.queued = false;
    const dt = Math.min(50, now - this.last || 16);
    const pace = this.events.tick(now, dt);
    const settle = (value: number, goal: number, ms: number) => {
      const next = calm.matches ? goal : goal + (value - goal) * Math.exp(-dt / ms);
      return Math.abs(next - goal) < 0.0005 ? goal : next;
    };
    this.focusMix = settle(this.focusMix, this.focus ? 1 : 0, 90);
    this.dim = settle(this.dim, this.dimGoal, 70);
    const moving = pace === "moving" || this.focusMix !== (this.focus ? 1 : 0) || this.dim !== this.dimGoal;
    if (moving) this.redraw();
    if (pace === "waiting") {
      this.nextFrame();
      const ready = this.hasTime(now);
      if (!this.due || !ready) return;
    }
    // Sharpness changes clear the canvas, so they happen here, before the picture is drawn.
    if (this.last && this.tooSlow(now - this.last)) this.stale = true;
    if (this.stale) {
      this.renderer.resize(this.W * this.sharpness, this.H * this.sharpness);
      this.renderer.load(this.join, this.sharpness);
      this.stale = false;
      this.marksStale = true;
    }
    if (this.marksStale) this.renderer.mark((m: Mover) => this.events.mark(m.placed.name));
    this.marksStale = false;
    this.due = moving;
    this.begun = pace === "waiting" ? performance.now() : 0;
    this.renderer.draw({ camera: this.camera(), f: this.f, dim: this.dim, hover: this.hovered, calm: calm.matches });
    this.last = moving && pace !== "waiting" ? now : 0;
  };
  /** Without a graphics card a picture can keep every core busy for half a second, and saving needs them too. */
  private hasTime(now: number) {
    if (this.begun) {
      if (!this.renderer.finished()) return false;
      const cost = performance.now() - this.begun;
      this.begun = 0;
      if (cost > SLOW_PICTURE_MS) {
        this.restUntil = now + Math.min(REST * cost, LONGEST_REST_MS);
        if (this.tooSlow(cost)) this.stale = true;
      }
    }
    return now >= this.restUntil;
  }
  /** Trades sharpness for frame rate, only on machines that cannot keep up. */
  private tooSlow(cost: number) {
    this.slow = cost > 24 ? this.slow + Math.min(4, cost / 24) : Math.max(0, this.slow - 1);
    if (this.slow < 14 || this.sharpness <= 1) return false;
    this.sharpness = Math.max(1, this.sharpness * 0.7);
    this.slow = 0;
    return true;
  }

  private worldAt(e: Point) {
    const box = this.host.getBoundingClientRect();
    const camera = this.camera();
    return {
      x: camera.x + ((e.clientX - box.left) / box.width) * camera.w,
      y: camera.y + ((e.clientY - box.top) / box.height) * camera.h,
    };
  }
  private moverAt(e: Point) {
    const { x, y } = this.worldAt(e);
    const { movers } = this.join;
    const hit = movers.find(({ b, fate }) => fate !== 1 && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    return hit ? movers.findIndex((m) => m.placed.name === hit.placed.name) : -1;
  }

  private listen() {
    const { host, events, pointers } = this;
    let drag: { x: number; y: number; moved: boolean } | null = null;
    let pinch: ReturnType<typeof pinchOf> | null = null;
    const outside = (e: Event) => e.target !== host && !(e.target instanceof HTMLCanvasElement);
    const hover = (e: PointerEvent | null) => {
      const id = e && events.live() ? this.moverAt(e) : -1;
      if (id !== this.hovered) this.redraw();
      this.hovered = id;
      host.classList.toggle("pointing", id >= 0);
      events.hover(this.join.movers[id]?.placed.name ?? null, e);
    };
    host.addEventListener("pointerdown", (e) => {
      if (outside(e) || e.button > 0) return;
      pointers.set(e.pointerId, e);
      host.setPointerCapture(e.pointerId);
      const two = pointers.size === 2;
      if (two && drag?.moved && !this.zoomedByHand) events.release();
      drag = two ? null : { x: e.clientX, y: e.clientY, moved: false };
      pinch = two ? pinchOf(pointers) : null;
    });
    host.addEventListener("pointermove", (e) => {
      if (!pointers.has(e.pointerId)) {
        if (e.pointerType === "mouse") hover(outside(e) ? null : e);
        return;
      }
      pointers.set(e.pointerId, e);
      if (pinch && pointers.size === 2) {
        const next = pinchOf(pointers);
        this.zoom(pinch.distance / next.distance, next, pinch);
        pinch = next;
        return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved) {
        if (Math.hypot(dx, e.clientY - drag.y) < 6) return;
        drag.moved = true;
        hover(null);
        if (!this.zoomedByHand) events.grab();
      }
      if (!this.zoomedByHand) return events.scrub(dx);
      this.pan(dx, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY, moved: true };
    });
    const lift = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId) || pointers.size) return;
      const ended = drag;
      drag = pinch = null;
      if (ended?.moved && !this.zoomedByHand) events.release();
      if (!ended || ended.moved || e.type === "pointercancel" || !events.live()) return;
      const name = this.join.movers[this.moverAt(e)]?.placed.name ?? null;
      if (!name && this.zoomed) this.zoomOut();
      events.pick(name);
    };
    host.addEventListener("pointerup", lift);
    host.addEventListener("pointercancel", lift);
    host.addEventListener("pointerleave", () => hover(null));
    host.addEventListener(
      "wheel",
      (e) => {
        if (outside(e)) return;
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) return this.zoom(Math.exp(e.deltaY * 0.008), e, e);
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
        events.wheel(delta * (e.deltaMode ? 24 : 0.8));
      },
      { passive: false },
    );
  }

  private zoom(ratio: number, at: Point, was: Point) {
    if (!this.events.live()) return;
    const seen = this.seen();
    const point = this.worldAt(was);
    const box = this.host.getBoundingClientRect();
    const W = this.openWidth();
    const w = clamp(seen.w * ratio, W / CLOSEST, W);
    if (w >= W * 0.995) return this.zoomOut();
    const h = (w * this.join.b.H) / W;
    const x = point.x - ((at.clientX - box.left) / W) * w;
    const y = point.y - ((at.clientY - box.top) / box.height) * h;
    this.aim(this.inside({ x, y, w, h }), true);
  }
  private pan(dx: number, dy: number) {
    const { rect } = this.focus!;
    this.aim(
      this.inside({ ...rect, x: rect.x - (dx / this.openWidth()) * rect.w, y: rect.y - (dy / this.H) * rect.h }),
      true,
    );
  }
  private inside(rect: Rect): Rect {
    return { ...rect, x: clamp(rect.x, 0, this.openWidth() - rect.w), y: clamp(rect.y, 0, this.join.b.H - rect.h) };
  }
}

function pinchOf(pointers: ReadonlyMap<number, PointerEvent>) {
  const [a, b] = [...pointers.values()] as [PointerEvent, PointerEvent];
  return {
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    clientX: (a.clientX + b.clientX) / 2,
    clientY: (a.clientY + b.clientY) / 2,
  };
}
