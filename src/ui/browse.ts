// The list: the same files as the wall, as plain rows that can be searched, chosen, read and saved.
import type { NameGuess } from "../core/types.ts";
import type { Node } from "../model/index.ts";
import type { Session } from "../session/index.ts";
import { count, plural, visible } from "../wall/text.ts";
import { block, el, field, get, link, p } from "./dom.ts";
import { setTitle } from "./panel.ts";
import { preview } from "./preview.ts";
import { isFolder, pathOf, type Scope } from "./scope.ts";
import { filesOf, foldersAround, isChosen, type Selection, toggle } from "./selection.ts";
import { guessSentence, saved, size, TRUST_SHORT, trustOf, trustSentence } from "./words.ts";

export interface BrowseEvents {
  close(): void;
  /** A folder or file is open in the list. Null is the outermost level. */
  opened(node: Node | null): void;
  found(hits: ReadonlySet<Node> | null): void;
  chosen(): void;
  named(node: Node, name: string): void;
  save(): void;
  saveOne(node: Node): void;
  /** Shows a folder as a wall of its own. */
  enter(folder: Node): void;
}
interface Source {
  readonly session: Session;
  readonly scope: Scope;
  readonly selection: Selection;
  readonly names: ReadonlyMap<number, NameGuess>;
}

const PAGE = 200;

export class Browse {
  private source: Source | null = null;
  private at: Node | null = null;
  private query = "";
  private shown = PAGE;
  private closing = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What the open file was shown as. Checking can replace its contents, size or origin. */
  private seen = "";
  private readonly boxes = new Map<Node, HTMLInputElement>();
  private readonly root = get("#browse");
  private readonly events: BrowseEvents;
  private readonly crumbs = el("nav", { className: "crumbs", ariaLabel: "Folder path" });
  private readonly title = el("h2", { tabIndex: -1 });
  private readonly naming = el("div", { className: "naming" });
  private readonly find = field({ type: "search", ariaLabel: "Find a name" });
  private readonly status = el("p", { className: "soft", role: "status" });
  private readonly body = el("div", { className: "body" });
  private readonly foot = el("div", { className: "pair foot" });

  constructor(events: BrowseEvents) {
    this.events = events;
    const bar = el(
      "div",
      { className: "bar" },
      this.crumbs,
      link("Close", () => events.close()),
    );
    this.root.append(
      el("div", { className: "top" }, bar, this.title, this.naming, this.find, this.status),
      this.body,
      this.foot,
    );
    this.find.oninput = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.query = this.find.value.trim().toLowerCase();
        this.shown = PAGE;
        this.list();
      }, 100);
    };
  }

  /** A new moment, with nothing chosen and nothing searched for. */
  show(source: Source, at: Node | null) {
    this.source = source;
    this.query = this.find.value = "";
    this.go(at, false);
  }
  open(node: Node | null) {
    this.query = this.find.value = "";
    this.go(node, true);
  }
  get current() {
    return this.at;
  }

  private go(node: Node | null, focus: boolean) {
    const { scope } = this.source!;
    this.closing.abort();
    this.closing = new AbortController();
    const only = scope.roots.length === 1 && isFolder(scope.roots[0]!) ? scope.roots[0]! : null;
    this.at = node ?? only;
    this.shown = PAGE;
    this.head();
    if (this.at && !isFolder(this.at)) this.file(this.at);
    else this.list();
    this.body.scrollTop = 0;
    if (focus) this.title.focus({ preventScroll: true });
    this.events.opened(this.at);
  }

  /** Verification or saving changed what is known, not what is here. */
  refresh() {
    if (!this.source) return;
    if (this.at && !isFolder(this.at)) {
      if (this.seen !== contentsOf(this.at)) return this.file(this.at);
      const trust = this.body.querySelector(".trust");
      if (trust) trust.textContent = trustSentence(this.at.item!, this.source.session.commits);
      return;
    }
    for (const small of this.body.querySelectorAll<HTMLElement>("small[data-id]"))
      small.textContent = TRUST_SHORT[trustOf(this.source.session.items[Number(small.dataset.id)]!)];
  }

  private head() {
    const { scope, names } = this.source!;
    const node = this.at;
    const trail: Node[] = [];
    for (let up = node; up; up = up.parent) trail.unshift(up);
    const home = trail[0]?.item?.home;
    this.crumbs.replaceChildren();
    if (scope.roots.length > 1) {
      const all = el("button", { type: "button", textContent: "Everything", onclick: () => this.open(null) });
      if (!node) all.setAttribute("aria-current", "page");
      this.crumbs.append(all, node ? " / " : "");
    } else if (home) this.crumbs.append(`${home}/ `);
    for (const [i, step] of trail.entries()) {
      const button = el("button", { type: "button", textContent: visible(step.name!), onclick: () => this.open(step) });
      if (i === trail.length - 1) button.setAttribute("aria-current", "page");
      this.crumbs.append(button, i < trail.length - 1 ? " / " : "");
    }
    setTitle(this.title, node ? `${visible(node.name!)}${isFolder(node) ? "/" : ""}` : plural(scope.files, "file"));
    this.naming.replaceChildren();
    if (node && isFolder(node) && scope.unnamed.has(node)) this.name(node, names.get(node.item!.id));
  }

  private name(node: Node, guess: NameGuess | undefined) {
    const input = field({ value: node.name!, ariaLabel: "Name of this folder", maxLength: 200 });
    const place = node.item!.home ? `It was in ${node.item!.home}.` : "Nothing on the disk says where it was.";
    const hint = el("p", { className: "soft" });
    const say = () => {
      const typed = input.value.trim();
      const bad = !typed || typed === "." || typed === ".." || typed.includes("/");
      hint.textContent = bad
        ? "A folder name cannot be empty or contain a slash."
        : guess
          ? guessSentence(guess)
          : "The name changes nothing inside the files.";
      return bad ? null : typed;
    };
    input.oninput = () => say();
    input.onchange = () => {
      const typed = say();
      if (!typed || typed === node.name) return;
      this.events.named(node, typed);
      this.crumbs.querySelector("[aria-current]")!.textContent = visible(typed);
      setTitle(this.title, `${visible(typed)}/`);
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") input.blur();
    };
    say();
    this.naming.append(p(`This folder lost its own name. ${place} You can name it here.`), input, hint);
  }

  private list() {
    const { scope } = this.source!;
    const folder = this.at;
    this.find.hidden = scope.files === 0;
    this.find.placeholder = `Find a name in ${plural(scope.files, "file")}`;
    const hits = this.query ? search(scope.roots, this.query) : null;
    const rows = hits ? [...hits] : (folder?.children ?? scope.roots);
    this.events.found(hits);
    this.status.textContent = hits ? (hits.size ? `${plural(hits.size, "name")} found` : "No name contains that.") : "";
    this.status.hidden = !hits;
    this.boxes.clear();
    if (!rows.length) {
      const words = scope.files
        ? "This folder was empty at this moment."
        : "None of the deleted files were here at this moment. Move the time strip to another one.";
      this.body.replaceChildren(...(hits ? [] : [p(words)]));
      this.footer();
      return;
    }
    const list = el("ul", { className: "rows" }, ...rows.slice(0, this.shown).map((n) => this.row(n, hits !== null)));
    this.body.replaceChildren(list);
    this.tick();
    if (rows.length > this.shown) {
      const more = link(`Show ${count(Math.min(PAGE, rows.length - this.shown))} more of ${count(rows.length)}`, () => {
        const from = this.shown;
        this.shown += PAGE;
        this.list();
        this.body.querySelectorAll<HTMLElement>(".row")[from]?.focus({ preventScroll: true });
      });
      this.body.append(more);
    }
    this.footer();
  }

  private row(node: Node, full: boolean) {
    const { selection } = this.source!;
    const name = visible(full ? this.within(node) : node.name!) + (isFolder(node) ? "/" : "");
    const box = el("input", { type: "checkbox", ariaLabel: `Choose ${name}` });
    this.boxes.set(node, box);
    box.onchange = () => {
      toggle(selection, node);
      this.tick();
      this.footer();
      this.events.chosen();
    };
    const note = el("small", {
      textContent: node.item && !isFolder(node) ? TRUST_SHORT[trustOf(node.item)] : plural(node.files, "file"),
    });
    if (node.item && !isFolder(node)) note.dataset.id = String(node.item.id);
    const open = el(
      "button",
      { type: "button", className: isFolder(node) ? "row folder" : "row", onclick: () => this.open(node) },
      el("bdi", { className: "n", textContent: name }),
      el("span", { className: "s", textContent: size(node.bytes) }),
      note,
    );
    return el("li", {}, el("label", { className: "tick" }, box), open);
  }

  /** A search can show a folder and its own files, so one choice may change every box on screen. */
  private tick() {
    const { selection } = this.source!;
    const around = foldersAround(selection);
    for (const [node, box] of this.boxes) {
      box.checked = isChosen(selection, node);
      box.indeterminate = !box.checked && around.has(node);
    }
  }

  /** Where a found name is, seen from the outer folder. */
  private within(node: Node) {
    const { roots } = this.source!.scope;
    const path = [node.name!];
    for (let up = node.parent; up && !(roots.length === 1 && up === roots[0]); up = up.parent) path.unshift(up.name!);
    return path.join("/");
  }

  private footer() {
    const { selection, scope } = this.source!;
    const folder = this.at;
    const chosen = filesOf(selection);
    const buttons = [];
    if (selection.size)
      buttons.push(
        block("Clear", "", () => {
          selection.clear();
          this.list();
          this.events.chosen();
        }),
      );
    else if (folder?.children.length && scope.roots[0] !== folder)
      buttons.push(block("Show it as a wall", "", () => this.events.enter(folder)));
    if (scope.files)
      buttons.push(
        block(
          selection.size ? `Save ${plural(chosen, "chosen file")}` : `Save all ${count(scope.files)} files`,
          "main",
          () => this.events.save(),
        ),
      );
    this.foot.replaceChildren(...buttons);
  }

  private file(node: Node) {
    const { session } = this.source!;
    const item = node.item!;
    this.seen = contentsOf(node);
    this.closing.abort();
    this.closing = new AbortController();
    this.find.hidden = this.status.hidden = true;
    this.events.found(null);
    const content = el("div", { className: "content" }, p("Reading it from the disk.", "soft"));
    this.body.replaceChildren(
      p(trustSentence(item, session.commits), "trust"),
      p(`${size(item.size)}. Last saved ${saved(item.modifiedMs)}.`),
      content,
    );
    const { signal } = this.closing;
    preview(session, item, node.name!, signal).then(
      (shown) => signal.aborted || content.replaceChildren(shown),
      () => signal.aborted || content.replaceChildren(p("Its contents could not be read just now.")),
    );
    const { parent } = node;
    const back = block(parent ? `Back to ${visible(parent.name!)}/` : "Back to the list", "", () => this.open(parent));
    const canSave = item.kind === "file" && item.condition !== "name-only";
    this.foot.replaceChildren(
      back,
      ...(canSave ? [block("Save this file", "main", () => this.events.saveOne(node))] : []),
    );
  }
}

const contentsOf = ({ item }: Node) => [item!.size, item!.origin, item!.condition === "damaged"].join();

function search(roots: readonly Node[], query: string): Set<Node> {
  const inPath = query.includes("/");
  const hits = new Set<Node>();
  const stack = roots.toReversed();
  while (stack.length) {
    const node = stack.pop()!;
    if ((inPath ? pathOf(node) : node.name!).toLowerCase().includes(query)) hits.add(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return hits;
}
