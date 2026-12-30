import { type LostItem, type NameGuess, OpenError, type Progress } from "../core/types.ts";
import type { Command, DiskInput, Reply, Result, Results, Summary } from "./protocol.ts";

export type { DiskInput };

export interface Session extends Summary {
  /** Verification updates the same objects in place before calling onChange. */
  readonly items: readonly LostItem[];
  guessName(id: number): Promise<NameGuess | null>;
  head(id: number, bytes: number): Promise<Uint8Array>;
  read(id: number): AsyncIterable<Uint8Array>;
  verify(onChange: (changed: readonly LostItem[]) => void): Promise<void>;
  close(): void;
}

export async function openSession(
  input: DiskInput,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
): Promise<Session> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const items: LostItem[] = [];
  const pending = new Map<number, PromiseWithResolvers<Result>>();
  let next = 0;
  let closed: Error | undefined;
  let onChange: ((changed: readonly LostItem[]) => void) | undefined;

  function close(error: Error) {
    if (closed) return;
    closed = error;
    worker.terminate();
    signal.removeEventListener("abort", abort);
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }
  function abort() {
    close(new DOMException("Session closed", "AbortError"));
  }
  signal.addEventListener("abort", abort);
  worker.onerror = (event) => {
    event.preventDefault();
    close(new OpenError("cannot-read", event.message || "Disk worker failed"));
  };
  worker.onmessageerror = () => close(new OpenError("cannot-read", "Invalid worker message"));
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    switch (data.kind) {
      case "progress":
        return onProgress(data.progress);
      case "items":
        items.push(...data.items);
        return;
      case "changed": {
        const changed = data.items.map((item) => Object.assign(items[item.id]!, item));
        return onChange?.(changed);
      }
      case "error":
        pending.get(data.key)?.reject(new OpenError(data.code, data.message));
        break;
      case "result":
        pending.get(data.key)?.resolve(data.value);
        break;
    }
    pending.delete(data.key);
  };

  function call<T extends Command>(command: T): Promise<Results[T["kind"]]> {
    if (closed) return Promise.reject(closed);
    const key = next++;
    const reply = Promise.withResolvers<Result>();
    pending.set(key, reply);
    worker.postMessage({ key, command });
    return reply.promise as Promise<Results[T["kind"]]>;
  }

  async function* chunks(id: number, limit: number) {
    const stream = next++;
    let active = false;
    try {
      for (;;) {
        const chunk = await call({ kind: "pull", stream, id, limit });
        active = chunk !== null;
        if (!chunk) return;
        yield chunk;
      }
    } finally {
      if (active && !closed) worker.postMessage({ key: next++, command: { kind: "stop", stream } });
    }
  }

  try {
    if (input.kind === "url") input = { kind: "url", url: new URL(input.url, document.baseURI).href };
    const demoUrl = new URL("demo.bin", document.baseURI).href;
    const summary = await call({ kind: "open", input, demoUrl });
    return {
      ...summary,
      items,
      guessName: (id) => call({ kind: "guess", id }),
      read: (id) => chunks(id, Number.MAX_SAFE_INTEGER),
      async head(id, bytes) {
        if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError("Invalid preview size");
        const size = Math.min(bytes, items[id]?.size ?? 0);
        const head = new Uint8Array(size);
        let pos = 0;
        for await (const chunk of chunks(id, size)) {
          head.set(chunk, pos);
          pos += chunk.length;
          if (pos === size) break;
        }
        return head.subarray(0, pos);
      },
      async verify(callback) {
        if (onChange) throw new Error("Verification already running");
        onChange = callback;
        try {
          await call({ kind: "verify" });
        } finally {
          onChange = undefined;
        }
      },
      close: abort,
    };
  } catch (error) {
    abort();
    throw error;
  }
}
