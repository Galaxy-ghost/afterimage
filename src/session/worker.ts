import { openRewind } from "../core/rewind.ts";
import { demoSource, fileSource, httpSource } from "../core/source.ts";
import { type LostItem, OpenError, type Rewind } from "../core/types.ts";
import type { Command, Reply, Request, Result } from "./protocol.ts";

const streams = new Map<number, AsyncIterator<Uint8Array>>();
let rewind: Rewind;

function send(reply: Reply) {
  const bytes = reply.kind === "result" && reply.value instanceof Uint8Array ? reply.value : null;
  self.postMessage(reply, { transfer: bytes ? [bytes.buffer] : [] });
}

async function verify() {
  const batch: LostItem[] = [];
  function flush() {
    if (batch.length) send({ kind: "changed", items: batch });
    batch.length = 0;
  }
  const timer = setInterval(flush, 50);
  let last = performance.now();
  try {
    for await (const item of rewind.verify(new AbortController().signal)) {
      batch.push(item);
      if (batch.length === 256) flush();
      // On an in-memory disk even digest() can resolve without servicing a queued preview.
      if (performance.now() - last >= 4) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        last = performance.now();
      }
    }
  } finally {
    clearInterval(timer);
    flush();
  }
}

async function run(command: Command): Promise<Result> {
  switch (command.kind) {
    case "open": {
      const { input, demoUrl } = command;
      const source =
        input.kind === "file"
          ? fileSource(input.file)
          : input.kind === "url"
            ? await httpSource(input.url)
            : await demoSource(demoUrl);
      rewind = await openRewind(source, (progress) => send({ kind: "progress", progress }));
      const { disk, commits, items, suggested } = rewind;
      for (let i = 0; i < items.length; i += 1024) send({ kind: "items", items: items.slice(i, i + 1024) });
      return { disk, commits, suggested };
    }
    case "guess":
      return rewind.guessName(command.id);
    case "verify":
      await verify();
      return;
    case "stop": {
      const iterator = streams.get(command.stream);
      streams.delete(command.stream);
      await iterator?.return?.();
      return;
    }
    case "pull": {
      const { stream, id, limit } = command;
      const iterator = streams.get(stream) ?? rewind.read(id, limit)[Symbol.asyncIterator]();
      streams.delete(stream);
      const chunk = await iterator.next();
      if (chunk.done) return null;
      streams.set(stream, iterator);
      const bytes = chunk.value;
      return bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    }
  }
}

self.onmessage = async ({ data: { key, command } }: MessageEvent<Request>) => {
  try {
    send({ kind: "result", key, value: await run(command) });
  } catch (error) {
    send({
      kind: "error",
      key,
      code: error instanceof OpenError ? error.code : "cannot-read",
      message: error instanceof Error ? error.message : "Disk read failed",
    });
  }
};
