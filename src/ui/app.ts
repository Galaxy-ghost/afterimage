// Holds the one current moment and keeps the wall, the strip, the list and saving on it.
import { OpenError, type Progress } from "../core/types.ts";
import type { Node } from "../model/index.ts";
import type { DiskInput, Session } from "../session/index.ts";
import { enter, type Join, join, rest } from "../wall/join.ts";
import { EMPTY, type Scene } from "../wall/layout.ts";
import { clamp, mix } from "../wall/math.ts";
import type { WallName } from "../wall/plan.ts";
import type { Mark } from "../wall/renderer.ts";
import { plural, visible } from "../wall/text.ts";
import { loadAlphabets } from "../wall/type.ts";
import { Browse } from "./browse.ts";
import { diskSheet } from "./disk.ts";
import { block, calm, get, link, phone, touch } from "./dom.ts";
import { showFace, showNote } from "./faces.ts";
import { Ink } from "./ink.ts";
import { Look } from "./look.ts";
import { lossesSheet, namesOfLosses } from "./losses.ts";
import { Panel } from "./panel.ts";
import { showNothingFound, showProblem } from "./problems.ts";
import { Reading } from "./reading.ts";
import { confirmSheet, failedSheet, type Job, planOne, planSave, run, type SaveEvents, savedSheet } from "./save.ts";
import { filesIn, isFolder, type Names, pathOf, rename, type Scope, sameFolder } from "./scope.ts";
import { chosenRoots, type Selection } from "./selection.ts";
import { type Pace, Stage } from "./stage.ts";
import { Strip } from "./strip.ts";
import { buildTimeline, type Stop, type Timeline } from "./timeline.ts";
import { Walls } from "./walls.ts";
import { dayOf, gap, size, spansDays, type Trust, time, trustOf } from "./words.ts";

type Open = (input: DiskInput, onProgress: (p: Progress) => void, signal: AbortSignal) => Promise<Session>;

/** Everything that belongs to one opened disk. */
interface Disk {
  readonly session: Session;
  readonly names: Names;
  readonly walls: Walls;
  readonly selection: Selection;
  timeline: Timeline;
  pinned: number | null;
  /** The current moment, as a position in `timeline.stops`. Only ever a whole one. */
  stop: number;
  inside: Node | null;
  /** The walls passed on the way in, outermost first. */
  readonly passed: Node[];
  checking: boolean;
  readonly ink: Ink;
}
/** Something that plays by itself: a rewind, a panel opening, a folder being entered. */
interface Play {
  readonly join: Join;
  readonly from: number;
  readonly to: number;
  readonly ms: number;
  readonly ease: (k: number) => number;
  /** Where the handle of the strip is meanwhile. */
  readonly handle: ((f: number) => number) | null;
  readonly done: () => void;
  start: number;
}

const smooth = (k: number) => k * k * (3 - 2 * k);
const settle = (k: number) => 1 - (1 - k) ** 3;
const REWIND_MS = 4200;

export class App {
  private readonly open: Open;
  private readonly look = new Look();
  private readonly reading = new Reading();
  private readonly panel = new Panel(() => this.reflow());
  private readonly strip: Strip;
  private readonly browse: Browse;
  private readonly stage: Stage | null;
  private disk: Disk | null = null;
  private opening: AbortController | null = null;
  /** The demo disk, opened while someone is still looking at the poster. */
  private demoReady: Promise<Session> | null = null;
  private play: Play | null = null;
  /** Position of the strip while it is held or settling. Whole when at rest. */
  private t = 0;
  private goal = 0;
  private held = false;
  private grabbedAt = 0;
  private cameFrom = 0;
  private wheelTimer: ReturnType<typeof setTimeout> | undefined;
  private lit: ((name: WallName) => boolean) | null = null;
  private saving: { readonly stop: AbortController; written: boolean } | null = null;
  private roomy = true;

  constructor(open: Open) {
    this.open = open;
    this.strip = new Strip({
      grab: () => this.grab(),
      move: (t) => this.scrubTo(t),
      release: () => this.release(),
    });
    this.browse = new Browse({
      close: () => this.panel.close(),
      opened: (node) => this.showOnWall(node),
      found: (hits) => this.highlight(hits),
      chosen: () => this.readout(),
      named: (node, name) => this.rename(node, name),
      save: () => this.askToSave(),
      saveOne: (node) => this.save(planOne(node)),
      enter: (folder) => this.enter(folder),
    });
    this.stage = this.makeStage();
    document.body.classList.toggle("flat", !this.stage);
    this.wire();
  }

  private makeStage(): Stage | null {
    try {
      return new Stage(get("#wall"), get<HTMLCanvasElement>("#wall canvas"), {
        tick: (now, dt) => this.tick(now, dt),
        live: () => document.body.dataset.mode === "wall" && !this.play && !this.held,
        mark: (name) => this.markOf(name),
        hover: (name, event) => this.label(name, event),
        pick: (name) => this.pick(name),
        grab: () => this.grab(),
        scrub: (dx) => this.scrubTo(this.strip.tAt(this.strip.xOf(this.grabbedAt) + dx)),
        release: () => this.release(),
        wheel: (delta) => {
          clearTimeout(this.wheelTimer);
          if (!this.held) this.grab();
          this.scrubTo(this.strip.tAt(this.strip.xOf(this.goal) + delta));
          this.wheelTimer = setTimeout(() => this.release(), 220);
        },
      });
    } catch {
      return null;
    }
  }

  /* ---------- opening ---------- */

  start() {
    this.look.draw();
    this.look.show();
  }

  async openDisk(input: DiskInput, name: string, bytes: number | null) {
    this.look.leave();
    this.panel.close();
    this.closeDisk();
    const opening = new AbortController();
    this.opening = opening;
    // The demo is usually ready already. Its letters then turn into the wall without anything in between.
    const showReading = () => this.opening === opening && this.reading.start(name, bytes, () => this.home());
    // Asking for the demo twice waits for the same session, so only the last one asking may use it.
    const shared = input.kind === "demo" ? this.demoReady : null;
    const patience = shared ? setTimeout(showReading, 700) : void showReading();
    const load = () => this.open(input, (p) => this.opening === opening && this.reading.progress(p), opening.signal);
    let session: Session | null = null;
    try {
      session = await (shared ?? load());
      const names: Names = { typed: new Map(), guessed: new Map() };
      await this.guessNames(session, names);
      await loadAlphabets(session.items.map((i) => i.name ?? ""));
      clearTimeout(patience);
      if (this.opening !== opening) return shared ? undefined : session.close();
      this.demoReady = null;
      if (session.suggested === null || !session.items.length) return this.nothing(session);
      this.begin(session, names);
    } catch (error) {
      clearTimeout(patience);
      if (this.opening !== opening) return;
      session?.close();
      this.demoReady = null;
      this.opening = null;
      this.problem(error);
    }
  }

  private async guessNames(session: Session, names: Names) {
    const nameless = session.items.filter((i) => i.parent === null && i.name === null && i.kind === "directory");
    await Promise.all(
      nameless.map(async ({ id }) => {
        const guess = await session.guessName(id).catch(() => null);
        if (guess) names.guessed.set(id, guess);
      }),
    );
  }

  private home() {
    this.closeDisk();
    this.panel.close();
    this.start();
  }
  private closeDisk() {
    this.opening?.abort();
    this.saving?.stop.abort();
    this.lockWhileSaving(false);
    this.disk?.session.close();
    this.opening = this.saving = this.disk = this.play = null;
    this.lit = null;
    get("#leave").hidden = true;
    delete document.body.dataset.disk;
  }

  private problem(error: unknown) {
    const code = error instanceof OpenError ? error.code : "cannot-read";
    showProblem(code);
    showNote(
      "Nothing on it has changed.",
      "Afterimage only reads. You can try another file, or look at the demo disk first.",
      ...this.exits(),
    );
  }
  private nothing(session: Session) {
    const { commits } = session;
    const from = commits[0]?.timeMs;
    const reach =
      from === undefined
        ? "On this disk it is empty."
        : `On this disk it reaches back ${gap(commits.at(-1)!.timeMs - from)}, to ${dayOf(from)}, ${time(from)}.`;
    showNothingFound(reach);
    showNote(
      "Keep that disk unused for now.",
      "Whatever is still on it stays there as long as nothing writes over it.",
      ...this.exits(),
    );
    session.close();
    this.opening = null;
  }
  private exits() {
    return [
      block("Rewind a demo disk", "", () => this.demo()),
      block("Choose another file", "main", () => this.showDiskSheet()),
    ];
  }

  private begin(session: Session, names: Names) {
    const timeline = this.timelineOf(session, null);
    this.disk = {
      session,
      names,
      walls: new Walls(session, names),
      selection: new Set(),
      timeline,
      pinned: null,
      stop: timeline.suggested,
      inside: null,
      passed: [],
      checking: true,
      ink: new Ink(),
    };
    document.body.dataset.mode = "wall";
    document.body.dataset.disk = "open";
    showFace("rewind");
    this.strip.draw(timeline);
    this.t = this.goal = timeline.suggested;
    this.cameFrom = timeline.suggested + 1;
    const scene = this.sceneAt(timeline.suggested);
    this.arrive();
    this.strip.root.focus({ preventScroll: true });
    if (!this.stage) this.panel.showList();
    // However the disk looks today, the first thing shown is these names coming back.
    this.run(join(scene, { ...EMPTY, W: scene.W, H: scene.H }), 1, 0, REWIND_MS, (k) => mix(k, smooth(k), 0.75), {
      handle: (f) => Math.min(timeline.suggested + f, timeline.stops.length - 1),
      done: () => this.arrive(),
    });
    this.verify(this.disk);
  }

  private async verify(disk: Disk) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      timer = undefined;
      if (this.disk !== disk) return;
      this.browse.refresh();
      this.stage?.remark();
    };
    try {
      await disk.session.verify(() => {
        timer ??= setTimeout(refresh, 250);
      });
    } catch {
      // Closing the disk ends the check. Files keep the more cautious wording they had.
    }
    disk.checking = false;
    if (this.disk !== disk) return;
    clearTimeout(timer);
    refresh();
    // The check can correct sizes, which are summed in the tree.
    const scope = this.scope;
    let bytes = 0;
    for (const { item } of filesIn(scope.roots)) bytes += item!.size;
    if (bytes === scope.bytes || disk.selection.size || this.saving || this.play || this.held) return;
    disk.walls.dropAll();
    this.arrive();
  }

  /* ---------- the current moment ---------- */

  private get scope(): Scope {
    const { walls, timeline, stop } = this.disk!;
    return walls.scope(timeline.stops[stop]!.at);
  }
  private timelineOf({ commits, items, suggested }: Session, pinned: number | null) {
    const width = this.strip.root.clientWidth || innerWidth;
    return buildTimeline(commits, items, suggested!, Math.floor(width / (width > 720 ? 14 : 7)), pinned);
  }
  private sceneAt(stop: number, inside = this.disk!.inside): Scene {
    const { walls, timeline } = this.disk!;
    const { clientWidth: W, clientHeight: H } = get("#wall");
    return walls.scene(
      timeline.stops[stop]!.at,
      inside,
      Math.round(W - (this.panel.takesRoom ? this.panel.width : 0)),
      H,
    );
  }

  /** Lands on a stop. Everything chosen or found before belonged to another moment and is dropped. */
  private arrive() {
    const disk = this.disk!;
    const { scope } = this;
    disk.selection.clear();
    this.lit = null;
    if (disk.inside) {
      disk.inside = sameFolder(scope.roots, disk.inside);
      if (!disk.inside) disk.passed.length = 0;
      this.showLeave();
    }
    this.disk!.ink.count(this.scope.roots);
    const was = this.browse.current;
    this.browse.show(
      { session: disk.session, scope, selection: disk.selection, names: disk.names.guessed },
      was && sameFolder(scope.roots, was),
    );
    if (!this.play) {
      this.rest();
      this.prepare();
    }
    this.readout();
    const { timeline, stop } = disk;
    this.strip.place(this.t);
    this.strip.say(
      stop,
      `${this.when(timeline.stops[stop]!)}. ${plural(scope.files, "file")}. ${this.after(timeline.stops[stop]!)}`,
    );
  }
  /** Sets the neighbouring moments while nobody is waiting, so the first drag has nothing to build. */
  private prepare() {
    const { disk, stage } = this;
    if (!stage || !disk) return;
    const later = globalThis.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 200));
    for (const stop of [disk.stop - 1, disk.stop + 1])
      later(() => {
        if (this.disk === disk && disk.timeline.stops[stop]) this.sceneAt(stop);
      });
  }
  private rest() {
    this.stage?.setDim(this.lit !== null);
    this.stage?.redraw();
  }

  private goTo(stop: number, ms: number) {
    const disk = this.disk!;
    const to = clamp(stop, 0, disk.timeline.stops.length - 1);
    this.finishPlay();
    if (to === disk.stop && this.t === to) return;
    this.dropQuestion();
    this.stage?.focusOn(null);
    this.stage?.setDim(false);
    const from = this.t;
    this.cameFrom = from;
    disk.stop = to;
    if (!this.stage || calm.matches || Math.abs(from - to) > 1.01) {
      this.t = this.goal = to;
      // A jump over several moments is one change, not a tour of everything between.
      if (this.stage && !calm.matches && Number.isInteger(from))
        this.run(
          join(this.sceneAt(Math.min(from, to)), this.sceneAt(Math.max(from, to))),
          from < to ? 0 : 1,
          from < to ? 1 : 0,
          ms,
          settle,
          {
            handle: (f) => mix(Math.min(from, to), Math.max(from, to), f),
            done: () => {},
          },
        );
      this.arrive();
      return;
    }
    const left = Math.min(Math.floor(Math.min(from, to)), disk.timeline.stops.length - 2);
    this.run(join(this.sceneAt(left), this.sceneAt(left + 1)), from - left, to - left, ms, settle, {
      handle: (f) => left + f,
      done: () => this.arrive(),
    });
    this.t = this.goal = to;
    this.readout();
  }

  /** What a sheet was about to save belongs to the moment it was opened at. */
  private dropQuestion() {
    if (this.panel.sheet !== "save" && this.panel.sheet !== "failed") return;
    this.panel.close();
    this.finishPlay();
  }

  private grab() {
    if (!this.disk || this.saving || this.disk.timeline.stops.length < 2) return;
    this.dropQuestion();
    this.interrupt();
    this.held = true;
    this.grabbedAt = this.goal;
    this.stage?.focusOn(null);
    this.stage?.setDim(false);
    this.label(null, null);
  }
  private scrubTo(t: number) {
    if (!this.disk || !this.held) return;
    this.goal = t;
    if (!this.stage || calm.matches) this.t = t;
    this.strip.place(this.t);
    this.readout();
    this.stage?.redraw();
  }
  /** The disk only has whole moments, so letting go always ends on one. */
  private release() {
    if (!this.held || !this.disk) return;
    clearTimeout(this.wheelTimer);
    this.held = false;
    const to = Math.round(this.goal);
    const distance = Math.abs(this.t - to);
    if (distance < 0.002) {
      this.disk.stop = to;
      this.t = this.goal = to;
      this.arrive();
    } else this.goTo(to, 180 + 500 * distance);
  }

  /* ---------- playing ---------- */

  private run(
    what: Join,
    from: number,
    to: number,
    ms: number,
    ease: Play["ease"],
    { handle, done }: Pick<Play, "handle" | "done">,
  ) {
    this.play = { join: what, from, to, ms: calm.matches || !this.stage ? 0 : ms, ease, handle, done, start: 0 };
    if (this.stage) this.stage.redraw();
    else this.finishPlay();
    this.readout();
  }
  private finishPlay() {
    const { play } = this;
    if (!play) return;
    this.play = null;
    play.done();
    this.readout();
  }
  /** Taking over a rewind continues from where it is. */
  private interrupt() {
    const { play } = this;
    this.play = null;
    if (play?.handle && play.start) {
      const k = clamp((performance.now() - play.start) / Math.max(1, play.ms), 0, 1);
      this.t = this.goal = play.handle(mix(play.from, play.to, play.ease(k)));
    } else play?.done();
  }

  private tick(now: number, dt: number): Pace {
    const { play, disk, stage } = this;
    if (!stage || !disk) return "still";
    if (this.saving && disk.ink.spread(now)) stage.remark();
    if (play) {
      play.start ||= now;
      const k = play.ms ? clamp((now - play.start) / play.ms, 0, 1) : 1;
      const f = mix(play.from, play.to, play.ease(k));
      stage.show(play.join, f);
      if (play.handle) this.strip.place(play.handle(f));
      if (k < 1) return "moving";
      this.finishPlay();
      return "moving";
    }
    const next = this.goal + (this.t - this.goal) * Math.exp(-dt / 55);
    this.t = Math.abs(next - this.goal) < 0.0006 ? this.goal : next;
    this.strip.place(this.t);
    const left = Math.floor(this.t);
    if (left === this.t && !this.held) stage.show(this.still(this.sceneAt(left)), 0);
    else {
      const from = Math.min(left, disk.timeline.stops.length - 2);
      stage.show(this.pair(this.sceneAt(from), this.sceneAt(from + 1)), this.t - from);
    }
    if (this.t !== this.goal) return "moving";
    return this.saving ? "waiting" : "still";
  }
  // The stage reloads whenever it gets a new join, so the same walls must give the same one.
  private kept: Join = rest(EMPTY);
  private still(scene: Scene): Join {
    if (this.kept.a !== scene || this.kept.b !== scene) this.kept = rest(scene);
    return this.kept;
  }
  private pair(a: Scene, b: Scene): Join {
    if (this.kept.a !== a || this.kept.b !== b) this.kept = join(a, b);
    return this.kept;
  }

  /** The panel opened or closed, so the same names are set in a different width. */
  private reflow() {
    const { disk } = this;
    const roomy = !this.panel.takesRoom;
    const changed = this.roomy !== roomy;
    this.roomy = roomy;
    if (!this.panel.isOpen) {
      this.highlight(null);
      this.stage?.focusOn(null);
      this.stage?.hoverOn(null);
    }
    if (!disk || !changed || !this.stage || this.play || this.held || document.body.dataset.mode !== "wall") return;
    const now = this.kept.b;
    this.run(join(now, this.sceneAt(disk.stop)), 0, 1, 320, settle, { handle: null, done: () => {} });
  }

  private resize() {
    this.look.draw();
    this.reading.draw();
    if (!this.disk) return;
    const { session, pinned, timeline, stop } = this.disk;
    const at = timeline.stops[stop]!.at;
    this.finishPlay();
    this.disk.timeline = this.timelineOf(session, pinned);
    const found = this.disk.timeline.stops.findIndex((s) => s.at === at);
    this.t = this.goal = this.disk.stop = found < 0 ? this.disk.timeline.suggested : found;
    this.strip.draw(this.disk.timeline);
    this.stage?.reload();
    if (found < 0) this.arrive();
    else this.readout();
  }

  /* ---------- words beside the time ---------- */

  private when(stop: Stop) {
    return spansDays(this.disk!.session.commits) ? `${dayOf(stop.timeMs)}, ${time(stop.timeMs)}` : time(stop.timeMs);
  }
  private after({ loses, timeMs, lostAtMs }: Stop) {
    if (loses)
      return `${capital(gap(lostAtMs! - timeMs))} later, ${plural(loses, "file")} ${loses === 1 ? "was" : "were"} gone.`;
    return lostAtMs === null ? "The last moment this disk recorded." : "Nothing was deleted right after this.";
  }

  private readout() {
    const { disk } = this;
    if (!disk) return;
    const { stops } = disk.timeline;
    const moving = this.held || Boolean(this.play?.handle);
    const near = this.held ? clamp(Math.round(this.goal), 0, stops.length - 1) : disk.stop;
    const stop = stops[near]!;
    get("#time").textContent = time(stop.timeMs);
    get("#day").textContent = spansDays(disk.session.commits) ? dayOf(stop.timeMs) : "";
    const save = get<HTMLButtonElement>("#save");
    const browse = get<HTMLButtonElement>("#browseAll");
    const line = get("#count");
    save.disabled = browse.disabled = moving || this.saving !== null;
    if (moving) {
      const from = this.held ? this.grabbedAt : this.cameFrom;
      get("#what").textContent = (this.held ? this.goal : disk.stop) > from ? "Going forward" : "Going back";
      save.textContent = "Save the files";
      line.textContent = "Let go to stop at a moment the disk recorded.";
      if (!this.held) line.textContent = "";
      return;
    }
    if (this.saving) return;
    const { files, bytes } = this.scope;
    get("#what").textContent = this.after(stop);
    const chosen = disk.selection.size;
    save.className = files ? "block main" : "block";
    save.disabled = !files;
    browse.disabled = false;
    save.textContent =
      files === 0
        ? "Nothing to save here"
        : chosen
          ? "Save what you chose"
          : files === 1
            ? "Save this file"
            : `Save all ${files.toLocaleString("en-US")} files`;
    const verb = touch.matches ? "Tap" : "Click";
    line.textContent = files
      ? `${plural(files, "file")} here, ${size(bytes)}. ${this.stage ? `${verb} a name to read it.` : ""} `
      : `None of the deleted files were here at this moment. Move the strip${touch.matches ? "" : ", or press an arrow key"}. `;
    if (disk.timeline.losses.length > 1)
      line.append(link(`All ${disk.timeline.losses.length} deletions`, () => this.showLosses()));
  }

  private label(name: WallName | null, event: PointerEvent | null) {
    const label = get("#label");
    label.hidden = !name || !event;
    if (!name || !event) return;
    const { node, kind } = name;
    const path = visible(pathOf(node));
    label.textContent = {
      file: `${path}, ${size(node.bytes)}`,
      folder: `${path}/`,
      container: this.scope.unnamed.has(node) ? `${path}/ lost its own name. Click to name it.` : `${path}/`,
      closed: `Open ${path}/, ${size(node.bytes)}`,
      more: node.name ? `Show everything in ${path}/` : "Show everything",
    }[kind];
    const x = Math.min(event.clientX + 16, innerWidth - label.offsetWidth - 8);
    const below = event.clientY + 20;
    const y = below + label.offsetHeight > get("#wall").clientHeight ? event.clientY - label.offsetHeight - 12 : below;
    label.style.transform = `translate(${x}px, ${y}px)`;
  }

  /* ---------- wall and list ---------- */

  private pick(name: WallName | null) {
    if (!name || this.saving) return;
    this.label(null, null);
    if (name.kind === "more" && !name.node.name) {
      this.panel.showList();
      return this.browse.open(null);
    }
    if (name.kind === "closed") return this.enter(name.node);
    this.panel.showList();
    this.browse.open(name.node);
  }

  /** The wall follows the list: the open folder comes closer and the open file is marked. */
  private showOnWall(node: Node | null) {
    const { stage, disk } = this;
    if (!stage || !disk || !this.panel.isOpen || phone.matches) return;
    const { roots } = this.scope;
    const folder = node && !isFolder(node) ? node.parent : node;
    const outermost = !folder || (roots.length === 1 && roots[0] === folder);
    requestAnimationFrame(() => {
      if (this.play?.handle) return;
      stage.focusOn(
        outermost ? null : (name) => name.node.parent === folder || (name.node === folder && name.kind !== "container"),
      );
      stage.hoverOn(node && node !== folder ? (name) => name.node === node : null);
    });
  }

  private highlight(hits: ReadonlySet<Node> | null) {
    if (!hits) this.lit = null;
    else {
      const around = new Set<Node>();
      for (const hit of hits) for (let up: Node | null = hit; up && !around.has(up); up = up.parent) around.add(up);
      this.lit = ({ node, kind }) => (kind === "closed" || kind === "more" ? around.has(node) : hits.has(node));
    }
    this.stage?.setDim(this.lit !== null);
  }

  private markOf(name: WallName): Mark {
    const { item } = name.node;
    const { disk } = this;
    const lit = this.lit ? this.lit(name) : true;
    if (!disk) return { lit, saved: 0, lost: 0, look: "whole" };
    if (name.kind !== "file" || !item) return { lit, saved: disk.ink.shareOf(name.node), lost: 0, look: "whole" };
    const trust = trustOf(item);
    return {
      lit,
      saved: disk.ink.has(item.id) ? 1 : 0,
      lost: trust === "damaged" ? clamp(item.unreadableBytes / Math.max(1, item.size), 0.04, 1) : 0,
      look: trust === "name" ? "hair" : trust === "late" || trust === "git" ? "tail" : "whole",
    };
  }

  private enter(folder: Node) {
    const disk = this.disk!;
    if (!this.stage) return this.browse.open(folder);
    this.finishPlay();
    this.panel.close();
    this.finishPlay();
    const outside = this.sceneAt(disk.stop);
    const door = outside.names.find((n) => n.name.node === folder);
    if (disk.inside) disk.passed.push(disk.inside);
    disk.inside = folder;
    this.showLeave();
    this.stage.focusOn(null);
    const inside = this.sceneAt(disk.stop);
    const whole = { x: outside.W * 0.4, y: outside.H * 0.4, w: outside.W * 0.2, h: outside.H * 0.2 };
    this.run(enter(outside, door ?? whole, inside), 0, 1, 900, smooth, {
      handle: null,
      done: () => this.browse.show(this.listSource(), folder),
    });
  }
  private showLeave() {
    const { inside } = this.disk!;
    get("#leave").hidden = !inside;
    if (inside) get("#leave").textContent = `Leave ${visible(inside.name!)}/`;
  }
  private leave() {
    const disk = this.disk!;
    const folder = disk.inside;
    if (!folder) return;
    this.finishPlay();
    const inside = this.sceneAt(disk.stop);
    disk.inside = disk.passed.pop() ?? null;
    this.showLeave();
    this.stage?.focusOn(null);
    const outside = this.sceneAt(disk.stop);
    const door = outside.names.find((n) => n.name.node === folder);
    const whole = { x: outside.W * 0.4, y: outside.H * 0.4, w: outside.W * 0.2, h: outside.H * 0.2 };
    this.run(enter(outside, door ?? whole, inside), 1, 0, 700, smooth, { handle: null, done: () => {} });
    this.strip.root.focus({ preventScroll: true });
  }
  private listSource() {
    const { session, selection, names } = this.disk!;
    return { session, scope: this.scope, selection, names: names.guessed };
  }

  private async rename(node: Node, name: string) {
    const disk = this.disk!;
    const before = this.kept.b;
    rename(node, name, disk.names);
    await loadAlphabets([name]);
    disk.walls.renamedAt(this.scope.at);
    if (this.stage)
      this.run(join(before, this.sceneAt(disk.stop)), 0, 1, 320, settle, { handle: null, done: () => {} });
  }

  private showLosses() {
    const { session, timeline, names } = this.disk!;
    this.panel.showSheet(
      lossesSheet(timeline.losses, namesOfLosses(session.items, names), (stop) => this.jumpTo(stop.at)),
    );
  }
  private jumpTo(at: number) {
    const disk = this.disk!;
    this.panel.close();
    this.finishPlay();
    if (!disk.timeline.stops.some((s) => s.at === at)) {
      const here = disk.timeline.stops[disk.stop]!.at;
      disk.pinned = at;
      disk.timeline = this.timelineOf(disk.session, at);
      const same = disk.timeline.stops.findIndex((s) => s.at === here);
      this.t = this.goal = disk.stop = same < 0 ? disk.timeline.suggested : same;
      this.strip.draw(disk.timeline);
    }
    this.goTo(
      disk.timeline.stops.findIndex((s) => s.at === at),
      700,
    );
  }

  /* ---------- saving ---------- */

  private readonly saveEvents = (): SaveEvents => ({
    start: (job) => this.save(job),
    close: () => this.panel.close(),
    openDisk: () => this.showDiskSheet(),
    show: this.stage && ((trust) => this.showTrust(trust)),
  });
  private showTrust(trust: Trust) {
    if (phone.matches) this.panel.close();
    this.lit = ({ node, kind }) => kind === "file" && node.item !== null && trustOf(node.item) === trust;
    this.stage?.setDim(true);
  }

  private askToSave() {
    const disk = this.disk!;
    const { scope } = this;
    const { selection } = disk;
    const chosen = selection.size ? chosenRoots(scope.roots, selection) : chosenRoots(scope.roots, null);
    const job = planSave(chosen);
    const only = job.files.length === 1 ? job.files[0]! : null;
    if (selection.size && only && isReadable(only)) return this.save(planOne(only));
    const unnamed = scope.roots.find((r) => scope.unnamed.has(r) && isFolder(r)) ?? null;
    this.panel.showSheet(
      confirmSheet(job, !selection.size, unnamed, disk.checking, this.saveEvents(), (node) => {
        this.panel.showList();
        this.browse.open(node);
        get("#browse .naming input").focus();
      }),
    );
  }

  private async save(job: Job) {
    const disk = this.disk!;
    if (this.saving) return;
    const saving = { stop: new AbortController(), written: false };
    this.saving = saving;
    disk.ink.begin(job.files);
    this.panel.close();
    this.finishPlay();
    get("#what").textContent = job.archive
      ? `Saving ${visible(job.archive)}`
      : `Saving ${visible(job.files[0]!.name!)}`;
    get("#count").replaceChildren(
      job.archive ? "A name turns black when its file is in the archive. " : "",
      link("Cancel", () => this.cancelSaving()),
    );
    this.lockWhileSaving(true);
    this.stage?.redraw();
    try {
      const result = await run(job, disk.session, (done) => disk.ink.wrote(done), saving.stop.signal);
      // The file exists from here on, so there is nothing left to cancel.
      saving.written = true;
      disk.ink.wrote(job.files.length);
      if (this.disk !== disk) return;
      get("#count").textContent = job.archive ? "The archive is complete." : "The file is complete.";
      await this.letItDry(disk.ink, saving.stop.signal);
      if (this.disk !== disk) return;
      disk.ink.lift([...result.nameOnly, ...result.skipped]);
      this.endSaving();
      this.panel.showSheet(savedSheet({ job, result }, this.saveEvents()));
    } catch (error) {
      if (this.disk !== disk) return;
      disk.ink.undo();
      this.endSaving();
      if (!(error instanceof DOMException && error.name === "AbortError"))
        this.panel.showSheet(
          failedSheet(
            error,
            () => this.save(job),
            () => this.panel.close(),
          ),
        );
    }
  }
  private cancelSaving() {
    if (this.saving && !this.saving.written) this.saving.stop.abort();
  }
  private endSaving() {
    this.saving = null;
    this.lockWhileSaving(false);
    this.disk!.ink.count(this.scope.roots);
    this.stage?.remark();
    this.readout();
  }
  private lockWhileSaving(on: boolean) {
    for (const button of [get<HTMLButtonElement>("#save"), get<HTMLButtonElement>("#browseAll")]) button.disabled = on;
    this.strip.root.toggleAttribute("inert", on);
    get("#leave").toggleAttribute("inert", on);
  }
  private letItDry(ink: Ink, signal: AbortSignal) {
    if (!this.stage || calm.matches) return void ink.spreadAtOnce();
    return new Promise<void>((resolve, reject) => {
      const look = () => {
        if (signal.aborted) return reject(new DOMException("Cancelled", "AbortError"));
        if (!ink.dry) return requestAnimationFrame(look);
        resolve();
      };
      look();
    });
  }

  /* ---------- buttons, keys, files ---------- */

  private fetchDemo() {
    this.demoReady ??= this.open({ kind: "demo" }, () => {}, new AbortController().signal);
    // Whoever asks for it handles the failure; until then nobody has to know.
    this.demoReady.catch(() => {});
  }
  demo() {
    this.fetchDemo();
    this.openDisk({ kind: "demo" }, "the demo disk", null);
  }
  private showDiskSheet() {
    this.look.leave();
    if (["stare", "blank", "grey"].includes(document.body.dataset.mode ?? "")) this.look.show();
    this.panel.showSheet(diskSheet(() => get("#file").click()));
  }
  private openFile(file: File | null | undefined) {
    if (file) this.openDisk({ kind: "file", file }, file.name, file.size);
  }

  private wire() {
    const click = (selector: string, run: () => void) => {
      for (const button of document.querySelectorAll<HTMLElement>(selector)) button.onclick = run;
    };
    click("#look, #again", () => {
      this.fetchDemo();
      this.look.stare();
    });
    click("#demo, #skip, #go", () => this.demo());
    click("[data-open=disk]", () => this.showDiskSheet());
    click("#browseAll", () => {
      this.panel.showList();
      this.browse.open(this.disk!.inside);
    });
    click("#save", () => this.askToSave());
    click("#leave", () => this.leave());
    const chosen = get<HTMLInputElement>("#file");
    chosen.onchange = () => {
      this.openFile(chosen.files?.[0]);
      chosen.value = "";
    };
    addEventListener("keydown", (e) => this.key(e));

    let depth = 0;
    const drop = get("#drop");
    const done = () => {
      depth = 0;
      drop.hidden = true;
    };
    addEventListener("dragenter", (e) => {
      e.preventDefault();
      depth++;
      drop.hidden = false;
    });
    addEventListener("dragleave", () => --depth <= 0 && done());
    addEventListener("dragover", (e) => e.preventDefault());
    addEventListener("drop", (e) => {
      e.preventDefault();
      done();
      this.openFile(e.dataTransfer?.files[0]);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let known = `${innerWidth}x${innerHeight}`;
    addEventListener("resize", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = `${innerWidth}x${innerHeight}`;
        if (now !== known) this.resize();
        known = now;
      }, 120);
    });
  }

  private key(e: KeyboardEvent) {
    if (e.key === "Escape") return this.escape();
    const typing = e.target instanceof HTMLInputElement && e.target.type !== "checkbox";
    if (
      typing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      !this.disk ||
      this.saving ||
      document.body.dataset.mode !== "wall"
    )
      return;
    const last = this.disk.timeline.stops.length - 1;
    const { stop } = this.disk;
    const to = { ArrowLeft: stop - 1, ArrowRight: stop + 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const big = Math.max(this.disk.timeline.stops[Math.min(stop, clamp(to, 0, last))]!.loses, 1);
    this.goTo(to, clamp(260 + 120 * Math.log10(big) ** 2, 260, 1400));
  }
  private escape() {
    if (this.look.playing) return this.look.show();
    if (this.saving) return this.cancelSaving();
    if (this.panel.isOpen && this.stage) return this.panel.close();
    if (this.panel.sheet) return this.disk ? this.panel.showList() : this.panel.close();
    if (this.play) return this.finishPlay();
    if (this.stage?.zoomed) return this.stage.zoomOut();
    if (this.disk?.inside) return this.leave();
  }
}
const isReadable = ({ item }: Node) => item?.kind === "file" && item.condition !== "name-only";
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);
