// A QR-looking grayscale PNG for the fake login programs: not a real code, nothing can scan it.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const MODULES = 25;
const SCALE = 8;

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function finder(x, y) {
  for (const [ox, oy] of [[0, 0], [MODULES - 7, 0], [0, MODULES - 7]]) {
    const dx = x - ox;
    const dy = y - oy;
    if (dx >= 0 && dx < 7 && dy >= 0 && dy < 7) {
      const ring = Math.min(dx, dy, 6 - dx, 6 - dy);
      return ring !== 1;
    }
  }
  return undefined;
}

/** A PNG of a fixed pattern; `seed` changes the pattern, as a refreshed code would. */
export function fakeQrPng(seed = 1) {
  const size = (MODULES + 2) * SCALE;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(size + 1);
    for (let px = 0; px < size; px++) {
      const x = Math.floor(px / SCALE) - 1;
      const y = Math.floor(py / SCALE) - 1;
      const inside = x >= 0 && y >= 0 && x < MODULES && y < MODULES;
      const dark = inside && (finder(x, y) ?? ((x * 31 + y * 17 + seed * 7 + x * y) % 3 === 0));
      row[px + 1] = dark ? 0 : 255;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function writeFakeQr(file, seed) {
  writeFileSync(file, fakeQrPng(seed));
}
