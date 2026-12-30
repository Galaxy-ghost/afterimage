import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
};
const assets = [];
// The site serves this file for download, so it lands beside the assets it carries.
for (const file of await readdir("dist", { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const name = `${file.parentPath}/${file.name}`.replaceAll("\\", "/");
  const url = name === "dist/index.html" ? "/" : name.slice(4);
  const bytes = await readFile(name);
  assets.push([url, [types[extname(name)] ?? "application/octet-stream", bytes.toString("base64")]]);
}
if (!assets.some(([url]) => url === "/")) throw new Error("Missing dist/index.html");
const source = await readFile("cli/server.mjs", "utf8");
await writeFile(
  "dist/afterimage.mjs",
  source.replace("/* EMBED_DIST */", () => JSON.stringify(assets)),
  { mode: 0o755 },
);
