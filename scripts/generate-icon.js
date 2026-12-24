const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const buildDir = path.join(root, 'build');
const iconsetDir = path.join(buildDir, 'icon.iconset');
const iconPath = path.join(buildDir, 'icon.icns');
const icons = [
  ['icon_16x16.png', 16, 'icp4'],
  ['icon_16x16@2x.png', 32, 'icp5'],
  ['icon_32x32.png', 32, 'icp5'],
  ['icon_32x32@2x.png', 64, 'icp6'],
  ['icon_128x128.png', 128, 'ic07'],
  ['icon_128x128@2x.png', 256, 'ic08'],
  ['icon_256x256.png', 256, 'ic08'],
  ['icon_256x256@2x.png', 512, 'ic09'],
  ['icon_512x512.png', 512, 'ic09'],
  ['icon_512x512@2x.png', 1024, 'ic10']
];

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) {
      c = (c >>> 1) ^ (c & 1 ? 0xEDB88320 : 0);
    }
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

function createPng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  }

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function blend(from, to, amount) {
  return from.map((value, index) => Math.round(value + (to[index] - value) * amount));
}

function drawIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const center = size / 2;
  const outerRadius = size * 0.42;
  const innerRadius = size * 0.24;
  const shadowRadius = size * 0.45;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = x - center;
      const dy = y - center;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const angle = Math.atan2(dy, dx);

      if (dist <= shadowRadius) {
        const alpha = Math.max(0, 0.22 * (1 - dist / shadowRadius));
        px[i] = 0;
        px[i + 1] = 0;
        px[i + 2] = 0;
        px[i + 3] = Math.round(255 * alpha);
      }

      if (dist <= outerRadius) {
        const gradient = Math.max(0, Math.min(1, (x + y) / (size * 2)));
        const color = blend([36, 211, 116], [74, 144, 245], gradient);
        const edge = Math.min(1, outerRadius - dist);
        px[i] = color[0];
        px[i + 1] = color[1];
        px[i + 2] = color[2];
        px[i + 3] = Math.round(255 * edge);
      }

      const isNeedle = Math.abs(angle + Math.PI / 4) < 0.22 && dist > innerRadius * 0.55 && dist < outerRadius * 0.82;
      if (dist <= innerRadius || isNeedle) {
        px[i] = 255;
        px[i + 1] = 255;
        px[i + 2] = 255;
        px[i + 3] = 245;
      }

      if (dist <= innerRadius * 0.62) {
        px[i] = 14;
        px[i + 1] = 20;
        px[i + 2] = 31;
        px[i + 3] = 255;
      }
    }
  }

  return createPng(size, size, px);
}

fs.mkdirSync(iconsetDir, { recursive: true });

const chunks = [];
for (const entry of icons) {
  const filePath = path.join(iconsetDir, entry[0]);
  fs.writeFileSync(filePath, drawIcon(entry[1]));
  chunks.push(createIcnsChunk(entry[2], fs.readFileSync(filePath)));
}

fs.writeFileSync(iconPath, createIcns(chunks));
console.log(`Wrote ${path.relative(root, iconPath)}`);

function createIcns(chunks) {
  const length = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(length, 4);
  return Buffer.concat([header, ...chunks], length);
}

function createIcnsChunk(type, data) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 4, 'ascii');
  header.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([header, data]);
}
