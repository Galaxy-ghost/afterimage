const encoder = new TextEncoder();
const zero = new Uint8Array(512);
const maxOctal = 8 ** 11 - 1;

export type Write = (chunk: Uint8Array) => Promise<void>;

function octal(n: number, digits: number) {
  return n.toString(8).padStart(digits, "0");
}

function header(name: string, prefix: string, type: string, mode: number, time: number, size: number, link: string) {
  const block = new Uint8Array(512);
  function field(offset: number, text: string) {
    block.set(encoder.encode(text), offset);
  }
  field(0, name);
  field(100, octal(mode & 0o7777, 7));
  field(108, "0000000");
  field(116, "0000000");
  field(124, octal(size, 11));
  field(136, octal(time, 11));
  field(148, "        ");
  field(156, type);
  field(157, link);
  field(257, "ustar");
  field(263, "00");
  field(345, prefix);
  const sum = block.reduce((sum, byte) => sum + byte, 0);
  field(148, `${octal(sum, 6)}\0`);
  return block;
}

function record(key: string, value: string | number) {
  const body = ` ${key}=${value}\n`;
  const bytes = encoder.encode(body).length;
  let length = bytes + 1;
  while (length !== bytes + String(length).length) length = bytes + String(length).length;
  return length + body;
}

export async function pad(write: Write, size: number) {
  if (size % 512) await write(zero.subarray(size % 512));
}

export async function entry(
  write: Write,
  path: string,
  mode: number,
  modifiedMs: number,
  size: number,
  type: "0" | "2" | "5",
  link: string,
) {
  let pax = "";
  let name = path;
  let prefix = "";
  const ascii = /^[ -~]*$/;
  if (path.length > 100 && ascii.test(path)) {
    const split = path.lastIndexOf("/", 155);
    if (split > 0 && path.length - split <= 101) {
      name = path.slice(split + 1);
      prefix = path.slice(0, split);
    }
  }
  if (name.length > 100 || !ascii.test(name)) {
    pax += record("path", path);
    name = "PaxEntry";
  }
  if (link.length > 100 || !ascii.test(link)) {
    pax += record("linkpath", link);
    link = "PaxLink";
  }
  if (size > maxOctal) {
    pax += record("size", size);
    size = 0;
  }
  let time = modifiedMs / 1000;
  if (!Number.isInteger(time) || time < 0 || time > maxOctal) {
    pax += record("mtime", time);
    time = 0;
  }
  if (pax) {
    const bytes = encoder.encode(pax);
    await write(header("PaxHeader", "", "x", 0o644, 0, bytes.length, ""));
    await write(bytes);
    await pad(write, bytes.length);
  }
  await write(header(name, prefix, type, mode, time, size, link));
}
