import type { LostItem } from "../core/types.ts";
import { isHousekeeping } from "../model/index.ts";
import { count, plural, visible } from "../wall/text.ts";
import { el } from "./dom.ts";
import type { Sheet } from "./panel.ts";
import type { Names } from "./scope.ts";
import type { Stop } from "./timeline.ts";
import { dayOf, time } from "./words.ts";

/** Says what went after a stop. The topmost thing that went is what the person deleted; its contents went with it. */
export function namesOfLosses(items: readonly LostItem[], names: Names) {
  const gone = new Map<number, string[]>();
  for (const item of items) {
    const parent = item.parent === null ? null : items[item.parent]!;
    if (parent?.died === item.died || (!item.home && item.name === null) || isHousekeeping(item, items)) continue;
    const place = item.home ?? parent?.name;
    const known = item.name ?? names.typed.get(item.id) ?? names.guessed.get(item.id)?.name;
    const what = known ? visible(known) : `a ${item.kind === "directory" ? "folder" : "file"} without a name`;
    const list = gone.get(item.died) ?? [];
    list.push(place ? `${what}${known && item.kind === "directory" ? "/" : ""} in ${visible(place)}` : what);
    gone.set(item.died, list);
  }
  return ({ at }: Stop) => {
    const list = gone.get(at + 1) ?? [];
    return list.length > 2 ? `${list[0]} and ${plural(list.length - 1, "other")}` : list.join(", ");
  };
}

/** Every loss on record, largest first, including the ones too small for the strip. */
export function lossesSheet(losses: readonly Stop[], placeOf: (stop: Stop) => string, go: (stop: Stop) => void): Sheet {
  const rows = losses
    .toSorted((a, b) => b.loses - a.loses)
    .map((stop) =>
      el(
        "li",
        {},
        el(
          "button",
          { type: "button", className: "row loss", onclick: () => go(stop) },
          el("span", { className: "n", textContent: `${dayOf(stop.lostAtMs!)}, ${time(stop.lostAtMs!)}` }),
          el("span", { className: "s", textContent: count(stop.loses) }),
          el("small", { textContent: placeOf(stop) }),
        ),
      ),
    );
  return {
    kind: "losses",
    above: "Everything that was deleted",
    title: plural(losses.length, "deletion"),
    body: [
      el("p", { textContent: "Choose one to see the disk just before it." }),
      el("ul", { className: "rows" }, ...rows),
    ],
  };
}
