export class Bytes {
  readonly view: DataView;
  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }
  u16(at: number) {
    return this.view.getUint16(at, true);
  }
  u32(at: number) {
    return this.view.getUint32(at, true);
  }
  u64(at: number) {
    const n = Number(this.view.getBigUint64(at, true));
    if (!Number.isSafeInteger(n)) throw new RangeError("Offset exceeds safe integer range");
    return n;
  }
  bytes(at: number, length: number) {
    if (at < 0 || at + length > this.view.byteLength) throw new RangeError("Truncated structure");
    return new Uint8Array(this.view.buffer, this.view.byteOffset + at, length);
  }
  matches(at: number, text: string) {
    for (let i = 0; i < text.length; i++) if (this.view.getUint8(at + i) !== text.charCodeAt(i)) return false;
    return true;
  }
}

export function le32(value: number) {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, value, true);
  return data;
}
