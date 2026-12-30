import { clamp } from "../wall/math.ts";
import { measure, widthOf } from "../wall/type.ts";

// Small helpers. Text always goes in as text nodes, so a file name can never become markup.
export function get<T extends Element = HTMLElement>(selector: string): T {
  return document.querySelector<T>(selector)!;
}

type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
) {
  const node: HTMLElement = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return node as HTMLElementTagNameMap[K];
}
export const p = (text: string, className = "") => el("p", { textContent: text, className });
export const h3 = (text: string) => el("h3", { textContent: text });
export const block = (text: string, look: "" | "main" | "neg", onclick: (e: MouseEvent) => void) =>
  el("button", { type: "button", className: `block ${look}`, textContent: text, onclick });
export const link = (text: string, onclick: (e: MouseEvent) => void) =>
  el("button", { type: "button", className: "link", textContent: text, onclick });
/** A text field that never sends names to a spell checker or remembers them. */
export function field(props: Partial<HTMLInputElement>): HTMLInputElement {
  const input = document.createElement("input");
  Object.assign(input, { className: "find", spellcheck: false }, props);
  input.setAttribute("autocomplete", "off");
  return input;
}
export const row = (...blocks: Child[]) => el("div", { className: "pair" }, ...blocks);

/** Keeps a command's words together in running text. */
export function whole(text: string) {
  return el("span", { className: "whole", textContent: text });
}

export function command(text: string) {
  const copy = el("button", { type: "button", textContent: "Copy", ariaLabel: `Copy ${text}` });
  const code = el("code", { textContent: text });
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = "Copied";
    } catch {
      getSelection()?.selectAllChildren(code);
      copy.textContent = "Selected";
    }
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  };
  return el("div", { className: "cmd" }, code, copy);
}

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const touch = matchMedia("(pointer: coarse)");
export const phone = matchMedia("(max-width: 720px)");

/** Sets one line of the wall's typeface as wide as its box. */
export function setToFit(node: HTMLElement, text: string, width: number, tallest: number) {
  const m = measure(text || " ");
  const narrow = widthOf(m, 0, FIT_WEIGHT);
  const wide = widthOf(m, 1, FIT_WEIGHT);
  const px = Math.min(tallest, (width / narrow) * 0.985);
  const stretch = wide > narrow ? clamp(((width * 0.985) / px - narrow) / (wide - narrow), 0, 1) : 0.4;
  node.style.fontSize = `${px}px`;
  node.style.fontStretch = `${25 + stretch * 126}%`;
}
const FIT_WEIGHT = 0.875; // wght 900
