// The panel beside the wall. The list of files always lives in it, on screen or not, so a screen reader
// has the same files as the wall. A sheet covers the list while something else needs an answer.
import { el, get, link, phone, setToFit } from "./dom.ts";

export interface Sheet {
  readonly kind: "save" | "saving" | "saved" | "disk" | "losses" | "failed";
  readonly above: string;
  readonly title: string;
  readonly body: readonly (Node | string | null | false)[];
  readonly foot?: Node;
}

export class Panel {
  private readonly root = get("#panel");
  private readonly list = get("#browse");
  private readonly cover = get("#sheet");
  private returnTo: HTMLElement | null = null;
  private readonly changed: () => void;

  constructor(changed: () => void) {
    this.changed = changed;
    this.root.addEventListener("focusin", () => this.open());
  }

  get isOpen() {
    return !this.root.classList.contains("shut");
  }
  /** The wall makes room for the panel, except on a phone, where the panel covers it. */
  get takesRoom() {
    return this.isOpen && !phone.matches;
  }
  get width() {
    return this.root.offsetWidth;
  }
  get sheet() {
    return this.cover.hidden ? null : (this.cover.dataset.kind as Sheet["kind"]);
  }

  private open() {
    if (this.isOpen) return;
    this.returnTo ??=
      document.activeElement instanceof HTMLElement && !this.root.contains(document.activeElement)
        ? document.activeElement
        : null;
    this.root.classList.remove("shut");
    this.mark();
    this.changed();
  }
  private mark() {
    if (this.isOpen) document.body.dataset.panel = this.sheet ?? "browse";
    else delete document.body.dataset.panel;
  }

  showList() {
    this.cover.hidden = true;
    this.cover.replaceChildren();
    this.list.hidden = false;
    this.open();
    this.mark();
  }

  showSheet({ kind, above, title, body, foot }: Sheet) {
    const heading = el("h2", { textContent: title, tabIndex: -1 });
    const top = el(
      "div",
      { className: "top" },
      el(
        "div",
        { className: "bar" },
        el("p", { textContent: above }),
        link("Close", () => this.close()),
      ),
      heading,
    );
    this.cover.dataset.kind = kind;
    this.cover.replaceChildren(
      top,
      el("div", { className: "body" }, ...body.filter((b) => b !== null && b !== false)),
      foot ?? "",
    );
    this.cover.hidden = false;
    this.list.hidden = true;
    this.open();
    this.mark();
    heading.focus({ preventScroll: true });
  }

  close() {
    if (!this.isOpen) return;
    const back = this.returnTo;
    this.returnTo = null;
    this.root.classList.add("shut");
    this.cover.hidden = true;
    this.cover.replaceChildren();
    this.list.hidden = false;
    this.mark();
    if (this.root.contains(document.activeElement)) {
      if (back?.isConnected && back.offsetParent) back.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement).blur();
    }
    this.changed();
  }
}

/** Long names wrap; short ones are set as wide as the panel. */
export function setTitle(heading: HTMLElement, text: string) {
  const fits = text.length <= 24;
  heading.textContent = text;
  heading.classList.toggle("fit", fits);
  heading.style.cssText = "";
  if (fits) setToFit(heading, text, heading.clientWidth, 88);
}
