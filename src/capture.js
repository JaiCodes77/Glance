const { desktopCapturer, screen } = require('electron');

const MAX_CAPTURE_WIDTH = 1600;
const JPEG_QUALITY = 84;

function computeTargetSize(width, height, maxWidth = MAX_CAPTURE_WIDTH) {
  if (!width || !height) {
    return { width: 1600, height: 900 };
  }
  if (width <= maxWidth) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxWidth / width;
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

async function captureActiveScreen() {
  const startedAt = Date.now();
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);

  const physicalWidth = Math.round(display.size.width * (display.scaleFactor || 1));
  const physicalHeight = Math.round(display.size.height * (display.scaleFactor || 1));
  const thumbnailSize = computeTargetSize(physicalWidth, physicalHeight);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize,
  });

  if (!sources || sources.length === 0) {
    throw new Error('Could not capture screen. Check Windows screen capture permissions.');
  }

  const displayIdStr = String(display.id);
  const matched =
    sources.find((s) => s.display_id === displayIdStr) ||
    sources[0];

  const jpegBuffer = matched.thumbnail.toJPEG(JPEG_QUALITY);
  const thumbSize = matched.thumbnail.getSize();

  const relX = (cursor.x - display.bounds.x) / Math.max(1, display.bounds.width);
  const relY = (cursor.y - display.bounds.y) / Math.max(1, display.bounds.height);

  return {
    base64Jpeg: jpegBuffer.toString('base64'),
    width: thumbSize.width,
    height: thumbSize.height,
    cursor: {
      screenX: cursor.x,
      screenY: cursor.y,
      relX: Math.min(1, Math.max(0, relX)),
      relY: Math.min(1, Math.max(0, relY)),
    },
    display: {
      id: display.id,
      bounds: display.bounds,
      workArea: display.workArea,
      scaleFactor: display.scaleFactor || 1,
    },
    captureMs: Date.now() - startedAt,
  };
}

module.exports = { captureActiveScreen, computeTargetSize };
