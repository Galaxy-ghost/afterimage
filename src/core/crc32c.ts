const table = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0x82f63b78 : 0);
  return value;
});

// ext4 stores the running CRC, VHDX stores its complement.
export function updateCrc32c(seed: number, data: Uint8Array): number {
  let crc = seed;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]!) & 255]! ^ (crc >>> 8);
  return crc >>> 0;
}

export function crc32c(data: Uint8Array): number {
  return ~updateCrc32c(0xffffffff, data) >>> 0;
}
