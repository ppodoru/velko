import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const r = size * 0.22; // rounded corner radius
  const stroke = size * 0.085;

  // 'A' geometry in normalized [0..1]
  const top = [0.5, 0.2];
  const left = [0.24, 0.78];
  const right = [0.76, 0.78];
  const barL = [0.36, 0.58];
  const barR = [0.64, 0.58];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;

      // Signed distance to rounded rect
      const cx = x + 0.5;
      const cy = y + 0.5;
      const hw = size / 2 - r;
      const hh = size / 2 - r;
      const qx = Math.abs(cx - size / 2) - hw;
      const qy = Math.abs(cy - size / 2) - hh;
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;

      if (outside > 0.75) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      const bgAlpha = Math.max(0, Math.min(1, 0.75 - outside));

      // Indigo gradient background (#6366f1 -> #4338ca)
      const t = (x + y) / (2 * size);
      let cr = Math.round(99 * (1 - t) + 67 * t);
      let cg = Math.round(102 * (1 - t) + 56 * t);
      let cb = Math.round(241 * (1 - t) + 202 * t);

      // Draw crisp white 'A'
      const d1 = distToSegment(cx, cy, top[0] * size, top[1] * size, left[0] * size, left[1] * size);
      const d2 = distToSegment(cx, cy, top[0] * size, top[1] * size, right[0] * size, right[1] * size);
      const d3 = distToSegment(cx, cy, barL[0] * size, barL[1] * size, barR[0] * size, barR[1] * size);
      const dMin = Math.min(d1, d2, d3);

      const fgAlpha = Math.max(0, Math.min(1, (stroke - dMin) / 1.2 + 0.5));
      if (fgAlpha > 0) {
        cr = Math.round(cr * (1 - fgAlpha) + 255 * fgAlpha);
        cg = Math.round(cg * (1 - fgAlpha) + 255 * fgAlpha);
        cb = Math.round(cb * (1 - fgAlpha) + 255 * fgAlpha);
      }

      buf[idx] = cr;
      buf[idx + 1] = cg;
      buf[idx + 2] = cb;
      buf[idx + 3] = Math.round(bgAlpha * 255);
    }
  }
  return encodePng(size, size, buf);
}

const assetsDir = path.resolve('assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'icon.png'), drawIcon(256));
fs.writeFileSync(path.join(assetsDir, 'tray-icon.png'), drawIcon(32));
console.log('Generated assets/icon.png (256x256) and assets/tray-icon.png (32x32)');
