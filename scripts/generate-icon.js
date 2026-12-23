const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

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

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderGlancePng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = (size - 1) / 2;
  const maxR = size * 0.46;
  const ringR = size * 0.29;
  const ringThick = Math.max(1.8, size * 0.075);
  const dotR = size * 0.095;
  const cornerR = size * 0.24;

  // Rounded-square dark obsidian badge + luminous light-mint-green lens ring + core spark
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const dy = y - half;
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Signed distance to rounded square (half-extent = maxR)
      const qx = Math.abs(dx) - (maxR - cornerR);
      const qy = Math.abs(dy) - (maxR - cornerR);
      const sd =
        Math.sqrt(Math.max(qx, 0) ** 2 + Math.max(qy, 0) ** 2) +
        Math.min(Math.max(qx, qy), 0) -
        cornerR;

      const px = rowStart + 1 + x * 4;
      if (sd > 1.2) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = Math.max(0, Math.min(1, 0.8 - sd));
      // Subtle top emerald ambient glow over jet black
      const topGlow = Math.max(0, 1 - dist / (size * 0.55)) * 0.16;
      let r = 7 + 22 * topGlow;
      let g = 11 + 65 * topGlow;
      let b = 9 + 42 * topGlow;

      // Crisp subtle mint border around badge edge
      if (sd > -Math.max(1.4, size * 0.025) && sd <= 0.6) {
        const bt = 0.45;
        r = r * (1 - bt) + 134 * bt;
        g = g * (1 - bt) + 239 * bt;
        b = b * (1 - bt) + 172 * bt;
      }

      // Soft outer halo around lens ring
      const ringDist = Math.abs(dist - ringR);
      if (ringDist < ringThick * 2.2) {
        const glow = Math.max(0, 1 - ringDist / (ringThick * 2.2)) ** 2 * 0.35;
        r = r * (1 - glow) + 74 * glow;
        g = g * (1 - glow) + 222 * glow;
        b = b * (1 - glow) + 128 * glow;
      }

      // Crisp main mint-to-emerald lens ring
      if (ringDist < ringThick) {
        const t = Math.max(0, Math.min(1, 1 - Math.max(0, ringDist - ringThick * 0.45) / (ringThick * 0.55)));
        const grad = (x + y) / (2 * size);
        const rr = 167 + (52 - 167) * grad;
        const gg = 243 + (211 - 243) * grad;
        const bb = 208 + (153 - 208) * grad;
        r = r * (1 - t) + rr * t;
        g = g * (1 - t) + gg * t;
        b = b * (1 - t) + bb * t;
      }

      // Center bright mint focus dot
      if (dist < dotR * 1.4) {
        const t = Math.max(0, Math.min(1, 1 - Math.max(0, dist - dotR * 0.55) / (dotR * 0.85)));
        r = r * (1 - t) + 220 * t;
        g = g * (1 - t) + 252 * t;
        b = b * (1 - t) + 231 * t;
      }

      raw[px] = Math.round(Math.min(255, r));
      raw[px + 1] = Math.round(Math.min(255, g));
      raw[px + 2] = Math.round(Math.min(255, b));
      raw[px + 3] = Math.round(255 * alpha);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(sizes = [16, 32, 48, 64, 128, 256]) {
  const pngs = sizes.map((s) => ({ size: s, buf: renderGlancePng(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(pngs.length, 4);

  const dirEntries = [];
  let offset = 6 + pngs.length * 16;

  for (const { size, buf } of pngs) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buf.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngs.map((p) => p.buf)]);
}

const outDir = path.resolve(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
const icoPath = path.join(outDir, 'icon.ico');
const pngPath = path.join(outDir, 'icon.png');
fs.writeFileSync(icoPath, buildIco());
fs.writeFileSync(pngPath, renderGlancePng(256));
fs.writeFileSync(path.join(outDir, 'icon-mac.png'), renderGlancePng(1024)); // macOS packaging needs 512px or more
console.log(`Generated ${icoPath} and ${pngPath}`);
