// Every sentence that depends on what the disk can prove. Nothing here may claim more than the data knows.
import type { Commit, LostItem, NameGuess } from "../core/types.ts";
import { count, plural } from "../wall/text.ts";

const UNITS = ["bytes", "KB", "MB", "GB", "TB"];
export function size(bytes: number): string {
  if (bytes < 1000) return plural(bytes, "byte");
  const power = Math.min(UNITS.length - 1, Math.floor(Math.log10(bytes) / 3));
  const value = bytes / 1000 ** power;
  return `${value.toFixed(value < 9.95 ? 1 : 0)} ${UNITS[power]}`;
}

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const time = (ms: number) => clock.format(ms);
export const dayOf = (ms: number) => day.format(ms).replace(",", "");
export const spansDays = (commits: readonly Commit[]) =>
  day.format(commits[0]!.timeMs) !== day.format(commits.at(-1)!.timeMs);
export const saved = (ms: number) => `${date.format(ms)}, ${clock.format(ms).slice(0, 5)}`;

export function gap(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 1) return "less than a second";
  if (seconds < 120) return plural(seconds, "second");
  if (seconds < 7200) return plural(Math.round(seconds / 60), "minute");
  if (seconds < 172_800) return plural(Math.round(seconds / 3600), "hour");
  return plural(Math.round(seconds / 86_400), "day");
}

export type Trust = "verified" | "intact" | "late" | "git" | "damaged" | "name";
export function trustOf({ condition, origin, lateSave }: LostItem): Trust {
  if (condition === "name-only") return "name";
  if (condition === "damaged") return "damaged";
  if (origin === "git-history") return "git";
  if (lateSave) return "late";
  return condition === "verified" ? "verified" : "intact";
}
/** Two or three words, for a row in a list. */
export const TRUST_SHORT: Record<Trust, string> = {
  verified: "matches Git",
  intact: "looks whole",
  late: "check the end",
  git: "from Git history",
  damaged: "damaged",
  name: "name only",
};
/** On the wall and in the summary, in the order a worried person needs them. */
export const TRUST_GROUP: Record<Trust, string> = {
  verified: "match Git's checksums. They are byte for byte what Git recorded.",
  intact: "look whole. Nothing on the disk shows their space being used again, but no checksum can confirm it.",
  late: "were saved seconds before they were deleted. The last edit may be missing.",
  git: "are the version last staged or committed in Git. Edits after that may be missing.",
  damaged: "are damaged. The missing parts are filled with zeros.",
  name: "have only a name left. There is nothing to save in them.",
};
export const TRUST_ONE: Record<Trust, string> = {
  verified: "matches Git's checksum. It is byte for byte what Git recorded.",
  intact: "looks whole. Nothing on the disk shows its space being used again, but no checksum can confirm it.",
  late: "was saved seconds before it was deleted. The last edit may be missing.",
  git: "is the version last staged or committed in Git. Edits after that may be missing.",
  damaged: "is damaged. The missing part is filled with zeros.",
  name: "has only its name left. There is nothing to save in it.",
};

export function trustSentence(item: LostItem, commits: readonly Commit[]): string {
  const died = commits[item.died]?.timeMs;
  const parts: string[] = [];
  if (item.condition === "name-only") return "Only the name is left. Its contents have been written over or trimmed.";
  if (item.condition === "damaged")
    parts.push(
      item.unreadableBytes >= item.size
        ? "None of its contents can be read any more."
        : `${count(item.unreadableBytes)} of its ${plural(item.size, "byte")} cannot be read. Saving fills them with zeros.`,
    );
  if (item.lateSave) {
    const before = died === undefined ? "shortly" : gap(died - item.modifiedMs);
    parts.push(
      item.size === 0
        ? `Saved ${before} before it was deleted. The disk had recorded the file but not its contents yet.`
        : `Saved ${before} before it was deleted. Linux may not have written the last edit to the disk, so check the end of it.`,
    );
  }
  if (item.origin === "git-history")
    parts.push("This is the version last staged or committed in Git. Edits after that may be missing.");
  else if (item.condition === "verified") parts.push("Matches Git's checksum, byte for byte.");
  if (!parts.length)
    parts.push(
      "Looks whole. Nothing on the disk shows its space being used again, but there is no checksum to confirm it.",
    );
  return parts.join(" ");
}

export const guessSentence = ({ name, from }: NameGuess) =>
  from === "git-remote" ? `Its Git remote is called ${name}.` : `Its package.json says ${name}.`;

/** Quoted for a POSIX shell, whatever the person typed. */
export const unpackCommand = (file: string) => `tar -xpf '${file.replaceAll("'", "'\\''")}'`;
