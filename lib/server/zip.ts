import { readFile } from "node:fs/promises";

/** Minimal streaming ZIP writer (stored entries, no compression: JPEGs do not shrink anyway). */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; path: string; size: number };

/** Exact archive size, so the response can carry Content-Length and the browser can show progress. */
export function zipSize(entries: ZipEntry[]) {
  return entries.reduce((s, e) => s + 30 + Buffer.byteLength(e.name) + e.size + 46 + Buffer.byteLength(e.name), 22);
}

export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const central: Buffer[] = [];
  let offset = 0;
  let i = 0;
  const dosTime = 0, dosDate = (2026 - 1980) << 9 | 12 << 5 | 25;
  return new ReadableStream({
    async pull(controller) {
      if (i < entries.length) {
        const e = entries[i++];
        const data = await readFile(e.path);
        if (data.length !== e.size) throw new Error(`file changed while zipping: ${e.name}`);
        const name = Buffer.from(e.name);
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
        local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(0, 10);
        cd.writeUInt16LE(dosTime, 12); cd.writeUInt16LE(dosDate, 14); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24);
        cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
        central.push(cd, name);
        offset += 30 + name.length + data.length;
        controller.enqueue(new Uint8Array(Buffer.concat([local, name, data])));
        return;
      }
      const cdBuf = Buffer.concat(central);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
      end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
      controller.enqueue(new Uint8Array(Buffer.concat([cdBuf, end])));
      controller.close();
    }
  });
}
