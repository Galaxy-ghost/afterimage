#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { createServer } from "node:http";

const assets = new Map(/* EMBED_DIST */);
const token = () => randomBytes(32).toString("hex");

async function diskSize(file) {
  const stat = await file.stat({ bigint: true });
  if (stat.isFile()) return Number(stat.size);
  if (!stat.isBlockDevice()) throw new Error("Choose a regular file or a block device");
  // sysfs uses the opened device number, including for /dev/mapper aliases.
  const dev = stat.rdev;
  const major = ((dev >> 8n) & 4095n) | ((dev >> 32n) & 0xfffff000n);
  const minor = (dev & 255n) | ((dev >> 12n) & 0xffffff00n);
  return Number(await readFile(`/sys/dev/block/${major}:${minor}/size`, "utf8")) * 512;
}

async function serve(file, path, size) {
  let ticket = `/open/${token()}`;
  const disk = `/disk/${token()}`;
  let host;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; img-src 'self' data: blob:; worker-src 'self' blob:",
    );
    const reject = (code) => res.writeHead(code).end();
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`))
      return reject(403);
    if (req.method !== "GET" && req.method !== "HEAD") return reject(405);
    if (ticket && req.url === ticket && req.method === "GET") {
      ticket = null;
      return res.writeHead(303, { location: `/#disk=${disk}` }).end();
    }
    if (req.url !== disk) {
      const asset = assets.get(req.url);
      if (!asset) return reject(404);
      const [type, base64] = asset;
      return res.writeHead(200, { "Content-Type": type }).end(Buffer.from(base64, "base64"));
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Accept-Ranges", "bytes");
    if (req.method === "HEAD") return res.writeHead(200, { "Content-Length": size }).end();
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    const start = Number(match?.[1]),
      end = Number(match?.[2]);
    if (!match || end < start || end >= size || end - start >= 4 * 1048576)
      return res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    const bytes = Buffer.alloc(end - start + 1);
    try {
      for (let p = 0; p < bytes.length; ) {
        const { bytesRead } = await file.read(bytes, p, bytes.length - p, start + p);
        if (!bytesRead) return reject(500);
        p += bytesRead;
      }
      res
        .writeHead(206, { "Content-Length": bytes.length, "Content-Range": `bytes ${start}-${end}/${size}` })
        .end(bytes);
    } catch {
      reject(500);
    }
  });
  server.listen(0, "127.0.0.1", () => {
    host = `127.0.0.1:${server.address().port}`;
    console.log(`Afterimage opened ${path} read only.
Open this link in a browser on this computer. It works once:

  http://${host}${ticket}

Press Ctrl+C when you are done.`);
  });
  server.once("close", () => file.close());
  process.once("SIGINT", () => server.close());
  process.once("SIGTERM", () => server.close());
}

function dropPrivileges() {
  const { SUDO_UID, SUDO_GID } = process.env;
  if (process.getuid?.() !== 0 || (SUDO_UID === undefined && SUDO_GID === undefined)) return;
  if (!/^\d+$/.test(SUDO_UID ?? "") || !/^\d+$/.test(SUDO_GID ?? "")) throw new Error("Invalid sudo identity");
  process.setgroups([]);
  process.setgid(Number(SUDO_GID));
  process.setuid(Number(SUDO_UID));
}

async function main() {
  const path = process.argv[2];
  if (!path || process.argv.length > 3) throw new Error("Usage: node afterimage.mjs <disk image or partition>");
  const file = await open(path, "r");
  try {
    const size = await diskSize(file);
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid disk size");
    dropPrivileges();
    await serve(file, path, size);
  } catch (error) {
    await file.close();
    throw error;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
