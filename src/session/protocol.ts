import type { LostItem, NameGuess, OpenFailure, Progress, Rewind } from "../core/types.ts";

export type DiskInput = { kind: "file"; file: File } | { kind: "url"; url: string } | { kind: "demo" };
export type Summary = Pick<Rewind, "disk" | "commits" | "suggested">;

export type Command =
  | { kind: "open"; input: DiskInput; demoUrl: string }
  | { kind: "guess"; id: number }
  | { kind: "pull"; stream: number; id: number; limit: number }
  | { kind: "stop"; stream: number }
  | { kind: "verify" };

export type Request = { key: number; command: Command };
export interface Results {
  open: Summary;
  guess: NameGuess | null;
  pull: Uint8Array | null;
  stop: undefined;
  verify: undefined;
}

export type Result = Results[Command["kind"]];
export type Reply =
  | { kind: "progress"; progress: Progress }
  | { kind: "items" | "changed"; items: readonly LostItem[] }
  | { kind: "result"; key: number; value: Result }
  | { kind: "error"; key: number; code: OpenFailure; message: string };
