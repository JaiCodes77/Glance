const zlib = require('zlib');
const { Tray, Menu, nativeImage } = require('electron');
const { IS_MAC } = require('./platform');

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

function buildTrayIconPng(size = 32) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const px = rowStart + 1 + x * 4;

      let r = 0, g = 0, b = 0, a = 0;

      if (dist <= 14.5) {
        const edgeAlpha = Math.max(0, Math.min(1, 14.5 - dist));
        r = 7;
        g = 11;
        b = 9;
        a = Math.round(248 * edgeAlpha);

        const ringDist = Math.abs(dist - 9.2);
        if (ringDist < 2.6) {
          const t = Math.max(0, 1 - ringDist / 2.6);
          const grad = (x + y) / (2 * size);
          // Light mint (#86efac) to vivid emerald (#34d399)
          const rr = 134 + (52 - 134) * grad;
          const gg = 239 + (211 - 239) * grad;
          const bb = 172 + (153 - 172) * grad;
          r = Math.round(r * (1 - t) + rr * t);
          g = Math.round(g * (1 - t) + gg * t);
          b = Math.round(b * (1 - t) + bb * t);
        }

        if (dist < 3.4) {
          const t = Math.max(0, 1 - dist / 3.4);
          r = Math.round(r * (1 - t) + 220 * t);
          g = Math.round(g * (1 - t) + 252 * t);
          b = Math.round(b * (1 - t) + 231 * t);
        }
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw);

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createTray({
  onAsk,
  onExplain,
  onStealth,
  onOpenSettings,
  onToggleOverlay,
  onToggleAutoStart,
  getAutoStartEnabled,
  onQuit,
  hotkeys,
}) {
  const iconBuffer = buildTrayIconPng(32);
  const icon = IS_MAC
    ? nativeImage.createFromBuffer(iconBuffer, { scaleFactor: 2 }) // 16pt, sharp on Retina
    : nativeImage.createFromBuffer(iconBuffer).resize({ width: 16, height: 16 });
  const tray = new Tray(icon);

  function refreshMenu(currentHotkeys) {
    const askLabel = currentHotkeys.hotkeyAsk || 'Alt+Space';
    const explainLabel = currentHotkeys.hotkeyExplain || 'Alt+E';
    const stealthLabel = currentHotkeys.hotkeyStealth || 'Alt+Z';
    const autoStartChecked = getAutoStartEnabled ? Boolean(getAutoStartEnabled()) : false;

    tray.setToolTip(`Glance — Ask (${askLabel}) · Explain Highlight (${explainLabel})`);

    const template = [
      { label: `Ask Screen (${askLabel})`, click: onAsk },
      { label: `Explain Highlight / Cursor (${explainLabel})`, click: onExplain },
      { label: `Stealth Answer (${stealthLabel})`, click: onStealth },
      { type: 'separator' },
      { label: 'Show / Hide Modal', click: onToggleOverlay },
      { label: 'Settings & API Key', click: onOpenSettings },
    ];

    if (onToggleAutoStart) {
      template.push({
        label: IS_MAC ? 'Start at Login' : 'Start with Windows',
        type: 'checkbox',
        checked: autoStartChecked,
        click: (menuItem) => {
          onToggleAutoStart(menuItem.checked);
          refreshMenu(currentHotkeys);
        },
      });
    }

    template.push({ type: 'separator' }, { label: 'Quit Glance', click: onQuit });

    const contextMenu = Menu.buildFromTemplate(template);
    tray.setContextMenu(contextMenu);
  }

  refreshMenu(hotkeys);
  // On macOS a click opens the menu, so toggling here as well would do both at once
  if (!IS_MAC) tray.on('click', onToggleOverlay);

  return { tray, refreshMenu };
}

module.exports = { createTray, buildTrayIconPng };
