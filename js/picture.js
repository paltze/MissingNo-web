// Game Boy frames and thumbnails. The core yields one shade (0..3) per pixel;
// thumbnails stored in IndexedDB pack four 2-bit shades into each byte.

export const WIDTH = 160;
export const HEIGHT = 144;
export const PIXELS = WIDTH * HEIGHT;
export const PICTURE_BYTES = PIXELS / 4;

const colors = new Uint32Array(4);

const source = document.createElement('canvas');
source.width = WIDTH;
source.height = HEIGHT;
const sourceContext = source.getContext('2d');
const image = sourceContext.createImageData(WIDTH, HEIGHT);
const pixels = new Uint32Array(image.data.buffer);

export function setColors(palette) {
  const bytes = new Uint8Array(colors.buffer);
  palette.forEach((hex, i) => {
    const rgb = parseInt(hex.slice(1), 16);
    bytes.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i * 4);
  });
}

function blit(canvas) {
  if (canvas.width === WIDTH && canvas.height === HEIGHT) {
    canvas.getContext('2d').putImageData(image, 0, 0);
    return;
  }
  const context = canvas.getContext('2d');
  context.imageSmoothingEnabled = false;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
}

/** Draw a raw framebuffer of 160x144 shade bytes (0..3). */
export function drawShades(canvas, shades) {
  for (let i = 0; i < PIXELS; i++) pixels[i] = colors[shades[i] & 3];
  sourceContext.putImageData(image, 0, 0);
  blit(canvas);
}

/** Draw a packed 2bpp picture, four pixels per byte, first pixel low bits. */
export function drawPacked(canvas, packed) {
  if (!packed || packed.length !== PICTURE_BYTES) {
    pixels.fill(colors[2]);
  } else {
    for (let i = 0; i < PIXELS; i++) {
      pixels[i] = colors[(packed[i >> 2] >> ((i & 3) * 2)) & 3];
    }
  }
  sourceContext.putImageData(image, 0, 0);
  blit(canvas);
}

export function packPicture(shades) {
  const out = new Uint8Array(PICTURE_BYTES);
  for (let i = 0; i < PICTURE_BYTES; i++) {
    const base = i * 4;
    out[i] =
      (shades[base] & 3) |
      ((shades[base + 1] & 3) << 2) |
      ((shades[base + 2] & 3) << 4) |
      ((shades[base + 3] & 3) << 6);
  }
  return out;
}

export function newCanvas(packed) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  drawPacked(canvas, packed);
  return canvas;
}
