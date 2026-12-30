/** Random access to a disk file. Never writes. */
export interface ByteSource {
  readonly size: number;
  /** Resolves to exactly `length` bytes. Rejects with a RangeError past the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

export const MiB = 1_048_576;

/** Payload block states, numbered as in MS-VHDX 2.5.1.1. */
export const BlockState = {
  NotPresent: 0,
  Undefined: 1,
  Zero: 2,
  Unmapped: 3,
  FullyPresent: 6,
  PartiallyPresent: 7,
} as const;

export interface Region {
  readonly offset: number;
  readonly length: number;
}

/** The block allocation table, one row per payload block of the virtual disk. */
export interface BlockTable {
  readonly state: Uint8Array;
  /** Where the block lives in the file, in MiB. Zero means the entry holds no address. */
  readonly fileMiB: Float64Array;
}

export interface VhdxImage {
  /** Effective read-only view, including any replayed log entries. */
  readonly source: ByteSource;
  readonly virtualSize: number;
  readonly blockSize: number;
  readonly logicalSectorSize: number;
  /** Header, log, metadata and BAT areas. No payload block may live here. */
  readonly structures: readonly Region[];
  readonly bat: BlockTable;
}

export type EntryKind = "file" | "directory" | "symlink" | "other";

export type OpenFailure =
  | "not-a-disk"
  | "not-ext4"
  | "no-journal"
  | "cannot-read"
  | "headers-destroyed"
  | "tables-destroyed"
  | "differencing-disk"
  | "unreadable-log";

/** Thrown while opening. `code` picks the explanation shown to the person. */
export class OpenError extends Error {
  readonly code: OpenFailure;

  constructor(code: OpenFailure, message: string) {
    super(message);
    this.name = "OpenError";
    this.code = code;
  }
}

/** A moment the journal recorded. The disk can be rewound to any of them. */
export interface Commit {
  readonly sequence: number;
  readonly timeMs: number;
}

export type Condition =
  /** The bytes match the SHA-1 that Git stored for this path. */
  | "verified"
  /** No surviving allocation record indicates reuse. The bytes have no independent confirmation. */
  | "intact"
  /** Some blocks are missing, reused or uncertain. */
  | "damaged"
  /** Only the name survived. */
  | "name-only";

/** Where the bytes come from. */
export type Origin = "disk" | "git-history";

/** Something that existed at a recorded moment and does not exist now. */
export interface LostItem {
  /** Position in `Rewind.items`. */
  readonly id: number;
  readonly parent: number | null;
  /** For items without a lost parent: the path of the folder they hung from, when it is known. */
  readonly home: string | null;
  /** Null when no copy of the name survived. */
  readonly name: string | null;
  readonly kind: EntryKind;
  /** Zero for an intermediate folder known only from a Git path. */
  readonly inode: number;
  readonly size: number;
  readonly modifiedMs: number;
  readonly mode: number;
  readonly linkTarget: string | null;
  /** Commit indexes. It existed at every commit in `[born, died)`. */
  readonly born: number;
  readonly died: number;
  readonly condition: Condition;
  readonly origin: Origin;
  readonly unreadableBytes: number;
  /** Saved so shortly before it disappeared that Linux may never have written that save to the disk. */
  readonly lateSave: boolean;
}

export interface NameGuess {
  readonly name: string;
  readonly from: "git-remote" | "package-manifest";
}

export interface Rewind {
  readonly disk: {
    readonly container: "vhdx" | "raw";
    readonly size: number;
    readonly journalBytes: number;
    /** Inferred from the ext4 recovery and clean-unmount flags. */
    readonly mounted: boolean;
  };
  /** Oldest first. */
  readonly commits: readonly Commit[];
  readonly items: readonly LostItem[];
  /** The last commit before the largest loss, or null when nothing was lost. */
  readonly suggested: number | null;
  guessName(id: number): Promise<NameGuess | null>;
  read(id: number, limit?: number): AsyncIterable<Uint8Array>;
  /** Finds contents that read as zeros, then hashes everything Git can vouch for. Yields each item that changes. */
  verify(signal: AbortSignal): AsyncIterable<LostItem>;
}

export interface Progress {
  readonly stage: "container" | "journal" | "folders" | "git";
  readonly done: number;
  readonly total: number;
}
