// File names are untrusted text. These functions only make them readable; the interface still sets them as text nodes.

// Direction overrides can make evil.exe read as something else, so they are shown instead of obeyed.
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to reveal
const hidden = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const known: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

export function visible(name: string): string {
  return name
    .normalize("NFC")
    .replace(hidden, (c) => known[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replace(/^ +| +$/g, (spaces) => "\u2423".repeat(spaces.length));
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** On the wall a very long name keeps its beginning and its end. */
export function short(name: string, longest: number): string {
  if (name.length <= longest) return name;
  const parts = Array.from(graphemes.segment(name), (s) => s.segment);
  const tail = Math.round(longest * 0.3);
  return parts.length <= longest
    ? name
    : `${parts.slice(0, longest - tail - 1).join("")}…${parts.slice(-tail).join("")}`;
}

export const count = (n: number) => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
