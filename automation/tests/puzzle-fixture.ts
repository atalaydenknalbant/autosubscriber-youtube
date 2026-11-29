import type { CanvasPixels } from "../opencv.js";

export function puzzleFixture(): { targets: CanvasPixels; scene: CanvasPixels } {
  const targets = { width: 130, height: 40, data: new Uint8Array(130 * 40 * 4).fill(255) };
  const scene = { width: 180, height: 90, data: new Uint8Array(180 * 90 * 4) };
  for (let i = 0; i < 180 * 90; i += 1) scene.data[i * 4 + 3] = 255;
  const rectangle = Array.from({ length: 16 * 10 }, (_, i) => [i % 16, Math.floor(i / 16)]);
  const square = Array.from({ length: 18 * 18 }, (_, i) => [i % 18, Math.floor(i / 18)]);
  const plus = square.filter(([x, y]) => (x >= 6 && x <= 11) || (y >= 6 && y <= 11));
  const ell = square.filter(([x, y]) => x <= 5 || y >= 12);
  const paint = (image: CanvasPixels, left: number, top: number, points: number[][], value: number) => {
    for (const [x, y] of points) {
      const offset = ((top + y) * image.width + left + x) * 4;
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = value;
    }
  };
  paint(targets, 17, 14, rectangle, 0);
  paint(targets, 56, 10, plus, 0);
  paint(targets, 96, 10, ell, 0);
  paint(scene, 20, 30, plus, 255);
  paint(scene, 75, 30, ell, 255);
  paint(scene, 130, 34, rectangle, 255);
  return { targets, scene };
}
