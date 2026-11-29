import cvModule from "@techstark/opencv-js";

export interface CanvasPixels {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface ShapeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneShape extends ShapeBox {
  mask: Uint8Array;
}

type OpenCv = typeof cvModule;

let openCvPromise: Promise<OpenCv> | null = null;

export function getOpenCv(): Promise<OpenCv> {
  openCvPromise ??= Promise.resolve(cvModule);
  return openCvPromise;
}

function maskMat(cv: OpenCv, mask: Uint8Array, width: number, height: number): InstanceType<typeof cv.Mat> {
  return cv.matFromArray(height, width, cv.CV_8UC1, mask);
}

function makeWhiteMask(cv: OpenCv, image: CanvasPixels, minValue = 235, maxSaturation = 70,
  backgroundMask?: Uint8Array): Uint8Array {
  const rgba = cv.matFromArray(image.height, image.width, cv.CV_8UC4, image.data);
  const rgb = new cv.Mat(), hsv = new cv.Mat(), output = new cv.Mat();
  const lower = new cv.Mat(image.height, image.width, cv.CV_8UC3, new cv.Scalar(0, 0, minValue));
  const upper = new cv.Mat(image.height, image.width, cv.CV_8UC3, new cv.Scalar(179, maxSaturation, 255));
  try {
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    cv.inRange(hsv, lower, upper, output);
    return Uint8Array.from(output.data, (value, pixel) => backgroundMask && !backgroundMask[pixel] ? 0 : value);
  } finally {
    rgba.delete(); rgb.delete(); hsv.delete(); output.delete(); lower.delete(); upper.delete();
  }
}

interface ComponentBox extends ShapeBox { area: number }

function mergeBoxes(boxes: ComponentBox[], distance = 10): ComponentBox[] {
  const parents = boxes.map((_, index) => index);
  const root = (index: number): number => {
    while (parents[index] !== index) index = parents[index];
    return index;
  };
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlaps = a.x - distance <= b.x + b.width + distance &&
        b.x - distance <= a.x + a.width + distance &&
        a.y - distance <= b.y + b.height + distance &&
        b.y - distance <= a.y + a.height + distance;
      if (overlaps && Math.hypot(a.x + a.width / 2 - b.x - b.width / 2,
        a.y + a.height / 2 - b.y - b.height / 2) <= 35) parents[root(j)] = root(i);
    }
  }
  const groups = new Map<number, ComponentBox>();
  boxes.forEach((box, index) => {
    const group = groups.get(root(index));
    if (!group) groups.set(root(index), { ...box });
    else {
      const right = Math.max(group.x + group.width, box.x + box.width);
      const bottom = Math.max(group.y + group.height, box.y + box.height);
      group.x = Math.min(group.x, box.x);
      group.y = Math.min(group.y, box.y);
      group.width = right - group.x;
      group.height = bottom - group.y;
      group.area += box.area;
    }
  });
  return [...groups.values()];
}

function validBox(box: ShapeBox, imageWidth: number, imageHeight: number, area: number): boolean {
  const ratio = box.width / Math.max(1, box.height);
  const touchesEdge = box.x <= 1 || box.y <= 1
    || box.x + box.width >= imageWidth - 1
    || box.y + box.height >= imageHeight - 1;
  return area >= 35 && area <= 3000
    && box.width >= 6 && box.width <= 120
    && box.height >= 6 && box.height <= 120
    && ratio >= 0.2 && ratio <= 5
    && !touchesEdge;
}

function removeSmallComponents(cv: OpenCv, mask: Uint8Array, width: number, height: number,
  minimumArea: number): Uint8Array {
  const source = maskMat(cv, mask, width, height);
  const labels = new cv.Mat();
  const stats = new cv.Mat();
  const centroids = new cv.Mat();
  try {
    cv.connectedComponentsWithStats(source, labels, stats, centroids, 8, cv.CV_32S);
    const cleaned = new Uint8Array(mask.length);
    for (let pixel = 0; pixel < mask.length; pixel += 1) {
      const label = labels.data32S[pixel];
      if (label && stats.data32S[label * stats.cols + 4] >= minimumArea) cleaned[pixel] = 255;
    }
    return cleaned;
  } finally {
    source.delete(); labels.delete(); stats.delete(); centroids.delete();
  }
}

function findWhiteSceneShapes(cv: OpenCv, mask: Uint8Array, width: number, height: number): SceneShape[] {
  const source = maskMat(cv, mask, width, height);
  const labels = new cv.Mat();
  const stats = new cv.Mat();
  const centroids = new cv.Mat();
  const mergedMask = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.connectedComponentsWithStats(source, labels, stats, centroids, 8, cv.CV_32S);
    const boxes: ComponentBox[] = [];
    for (let label = 1; label < stats.rows; label += 1) {
      const [x, y, w, h, area] = stats.data32S.subarray(label * stats.cols, (label + 1) * stats.cols);
      const ratio = w / h;
      if (area >= 35 && area <= 2600 && w >= 6 && w <= 105 && h >= 6 && h <= 105 &&
        ratio >= 0.2 && ratio <= 5 && area / (w * h) >= 0.05 &&
        x > 1 && y > 1 && x + w < width - 1 && y + h < height - 1) {
        boxes.push({ x, y, width: w, height: h, area });
      }
    }
    cv.morphologyEx(source, mergedMask, cv.MORPH_CLOSE, kernel, new cv.Point(-1, -1), 2);
    cv.findContours(mergedMask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      try {
        const rect = cv.boundingRect(contour);
        const box = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        let area = 0;
        for (let y = box.y; y < box.y + box.height; y += 1) {
          for (let x = box.x; x < box.x + box.width; x += 1) if (mask[y * width + x]) area += 1;
        }
        if (validBox(box, width, height, area) && area >= 45 && box.width >= 10 &&
          box.height >= 10 && area / (box.width * box.height) >= 0.04) boxes.push({ ...box, area });
      } finally {
        contour.delete();
      }
    }
    const seen = new Set<string>();
    const shapeBoxes = mergeBoxes(boxes).sort((a, b) => b.area - a.area).filter((box) => {
      const key = [box.x, box.y, box.width, box.height].map(value => Math.floor(value / 4)).join(":");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).filter((box) => {
      if (box.width < 10 || box.width > 115 || box.height < 10 || box.height > 115) return false;
      const crop = cropMask(mask, width, box, 0);
      const area = crop.data.reduce((sum, value) => sum + Number(value > 0), 0);
      if (area < 120 || area / (box.width * box.height) < 0.08) return false;
      const mat = maskMat(cv, crop.data, crop.width, crop.height);
      const parts = new cv.MatVector();
      const tree = new cv.Mat();
      try {
        cv.findContours(mat, parts, tree, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
        let count = 0;
        for (let i = 0; i < parts.size(); i += 1) {
          const part = parts.get(i);
          if (cv.contourArea(part) >= 4) count += 1;
          part.delete();
        }
        return count <= 20;
      } finally { mat.delete(); parts.delete(); tree.delete(); }
    }).slice(0, 10);
    const filtered = new Uint8Array(mask.length);
    for (const box of shapeBoxes) {
      for (let y = box.y; y < box.y + box.height; y += 1) {
        for (let x = box.x; x < box.x + box.width; x += 1) filtered[y * width + x] = mask[y * width + x];
      }
    }
    const cleaned = removeSmallComponents(cv, filtered, width, height, 36);
    return shapeBoxes.map(({ area, ...box }) => ({ ...box, mask: cleaned }));
  } finally {
    source.delete(); labels.delete(); stats.delete(); centroids.delete();
    mergedMask.delete(); kernel.delete(); contours.delete(); hierarchy.delete();
  }
}

export async function detectSceneShapes(image: CanvasPixels, backgrounds: CanvasPixels[] = []): Promise<{
  mask: Uint8Array;
  strictMask: Uint8Array;
  shapes: SceneShape[];
}> {
  const cv = await getOpenCv();
  let backgroundMask: Uint8Array | undefined;
  let bestDifference = Infinity;
  for (const background of backgrounds) {
    if (background.width !== image.width || background.height !== image.height) continue;
    const difference = new Uint8Array(image.width * image.height);
    let total = 0;
    for (let pixel = 0; pixel < difference.length; pixel += 1) {
      let largest = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        const delta = Math.abs(image.data[pixel * 4 + channel] - background.data[pixel * 4 + channel]);
        total += delta;
        largest = Math.max(largest, delta);
      }
      if (largest >= 20) difference[pixel] = 255;
    }
    if (total < bestDifference) { bestDifference = total; backgroundMask = difference; }
  }
  let result: { mask: Uint8Array; strictMask: Uint8Array; shapes: SceneShape[] } | null = null;
  const thresholds = backgroundMask ? [[200, 115], [220, 100], [180, 130]] : [];
  for (const [minValue, saturation] of thresholds) {
    const mask = removeSmallComponents(cv, makeWhiteMask(cv, image, minValue, saturation, backgroundMask), image.width, image.height, 24);
    const strictMask = removeSmallComponents(cv, makeWhiteMask(cv, image, Math.max(225, minValue), 65, backgroundMask), image.width, image.height, 18);
    const shapes = findWhiteSceneShapes(cv, mask, image.width, image.height);
    if (shapes.length > (result?.shapes.length ?? 0)) result = { mask, strictMask, shapes };
    if (shapes.length >= 3) break;
  }
  if (result) return result;
  const mask = removeSmallComponents(cv, makeWhiteMask(cv, image, 235, 70), image.width, image.height, 24);
  const strictMask = removeSmallComponents(cv, makeWhiteMask(cv, image, 235, 55), image.width, image.height, 18);
  return { mask, strictMask, shapes: findWhiteSceneShapes(cv, mask, image.width, image.height) };
}

export function promptBoxes(shapes: ShapeBox[], width: number, height: number, padding = 8): number[][] {
  return shapes.slice(0, 10).map((shape) => [
    Math.max(0, shape.x - padding),
    Math.max(0, shape.y - padding),
    Math.min(width, shape.x + shape.width + padding),
    Math.min(height, shape.y + shape.height + padding),
  ]);
}

export async function buildSamPromptBoxes(mask: Uint8Array, width: number, height: number,
  original: ShapeBox[]): Promise<number[][]> {
  const cv = await getOpenCv();
  const source = maskMat(cv, mask, width, height);
  const labels = new cv.Mat(), stats = new cv.Mat(), centroids = new cv.Mat();
  try {
    cv.connectedComponentsWithStats(source, labels, stats, centroids, 8, cv.CV_32S);
    const components: ComponentBox[] = [];
    for (let label = 1; label < stats.rows; label += 1) {
      const [x, y, w, h, area] = stats.data32S.subarray(label * stats.cols, (label + 1) * stats.cols);
      if (area >= 80 && w >= 8 && w <= 120 && h >= 8 && h <= 120 &&
          w / h >= 0.2 && w / h <= 5 && area / (w * h) >= 0.04) {
        components.push({ x, y, width: w, height: h, area });
      }
    }
    const candidates = (components.length >= 3 ? components : original).map(box => {
      const crop = cropMask(mask, width, box, 0);
      return { ...box, area: crop.data.reduce((sum, value) => sum + Number(value > 0), 0) };
    }).filter(box => box.area >= 35).sort((a, b) => b.area - a.area);
    const boxes: number[][] = [];
    for (const box of candidates) {
      if (box.width < 8 || box.width > 120 || box.height < 8 || box.height > 120) continue;
      const padded = promptBoxes([box], width, height)[0];
      if (boxes.some(existing => Math.hypot((existing[0] + existing[2] - padded[0] - padded[2]) / 2,
        (existing[1] + existing[3] - padded[1] - padded[3]) / 2) < 8)) continue;
      boxes.push(padded);
      if (boxes.length >= 10) break;
    }
    return boxes;
  } finally {
    source.delete(); labels.delete(); stats.delete(); centroids.delete();
  }
}

function boundingBox(mask: Uint8Array, width: number, height: number): ShapeBox | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let index = 0; index < mask.length; index += 1) {
    if (!mask[index]) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

export function shapesFromMasks(masks: Uint8Array[], width: number, height: number,
  hintMask?: Uint8Array, strictMask?: Uint8Array): SceneShape[] {
  const shapes: SceneShape[] = [];
  for (const prediction of masks) {
    const mask = Uint8Array.from(prediction, (value, index) => value && (!hintMask || hintMask[index]) ? 255 : 0);
    const looseArea = mask.reduce((sum, value) => sum + Number(value > 0), 0);
    if (strictMask) {
      let strictArea = 0;
      for (let index = 0; index < mask.length; index += 1) if (mask[index] && strictMask[index]) strictArea += 1;
      if (strictArea < 35 || strictArea / Math.max(1, looseArea) < 0.18) continue;
      for (let index = 0; index < mask.length; index += 1) if (!strictMask[index]) mask[index] = 0;
    }
    const box = boundingBox(mask, width, height);
    const area = mask.reduce((sum, value) => sum + Number(value > 0), 0);
    if (!box || area < 35 || box.width < 8 || box.height < 8 || box.width > 120 || box.height > 120 ||
      box.width / box.height < 0.2 || box.width / box.height > 5 ||
      area / (box.width * box.height) < 0.035 || box.x <= 1 || box.y <= 1 ||
      box.x + box.width >= width - 1 || box.y + box.height >= height - 1) continue;
    shapes.push({ ...box, mask });
  }
  const deduped: SceneShape[] = [];
  for (const shape of shapes.sort((a, b) => b.mask.reduce((sum, x) => sum + Number(x > 0), 0) - a.mask.reduce((sum, x) => sum + Number(x > 0), 0))) {
    const area = shape.mask.reduce((sum, x) => sum + Number(x > 0), 0);
    if (deduped.some((existing) => {
      const distance = Math.hypot(shape.x + shape.width / 2 - existing.x - existing.width / 2,
        shape.y + shape.height / 2 - existing.y - existing.height / 2);
      const intersection = Math.max(0, Math.min(shape.x + shape.width, existing.x + existing.width) - Math.max(shape.x, existing.x)) *
        Math.max(0, Math.min(shape.y + shape.height, existing.y + existing.height) - Math.max(shape.y, existing.y));
      return distance < 8 || intersection / Math.min(shape.width * shape.height, existing.width * existing.height) >= 0.45 ||
        (area <= 150 && distance < 20);
    })) continue;
    deduped.push(shape);
  }
  // Python crops every selected box from the union of all retained SAM masks.
  const combined = new Uint8Array(width * height);
  for (const shape of deduped) {
    for (let pixel = 0; pixel < combined.length; pixel += 1) combined[pixel] |= shape.mask[pixel];
  }
  return deduped.slice(0, 10).map(shape => ({ ...shape, mask: combined }));
}

export function selectSceneShapes(original: SceneShape[], segmented: SceneShape[]): SceneShape[] {
  return segmented.length >= original.length ? segmented : original;
}

export function cropMask(mask: Uint8Array, sourceWidth: number, box: ShapeBox, padding = 8): {
  data: Uint8Array;
  width: number;
  height: number;
} {
  const x1 = Math.max(0, box.x - padding);
  const y1 = Math.max(0, box.y - padding);
  const x2 = Math.min(sourceWidth, box.x + box.width + padding);
  const sourceHeight = Math.floor(mask.length / sourceWidth);
  const y2 = Math.min(sourceHeight, box.y + box.height + padding);
  const width = x2 - x1;
  const height = y2 - y1;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    data.set(mask.subarray((y1 + y) * sourceWidth + x1, (y1 + y) * sourceWidth + x2), y * width);
  }
  return { data, width, height };
}

function targetMask(image: CanvasPixels, x1: number, x2: number): { data: Uint8Array; width: number; height: number } {
  const width = Math.max(1, Math.min(image.width, x2) - Math.max(0, x1));
  const height = image.height;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (y * image.width + x + x1) * 4;
      const gray = (image.data[source] * 0.299) + (image.data[source + 1] * 0.587) + (image.data[source + 2] * 0.114);
      if (255 - gray > 25 && image.data[source + 3] > 20) data[y * width + x] = 255;
    }
  }
  return { data, width, height };
}

export function largestContour(cv: OpenCv, data: Uint8Array, width: number, height: number): InstanceType<typeof cv.Mat> | null {
  const source = maskMat(cv, data, width, height);
  const closed = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3));
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.morphologyEx(source, closed, cv.MORPH_CLOSE, kernel, new cv.Point(-1, -1), 1);
    cv.findContours(closed, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let result: InstanceType<typeof cv.Mat> | null = null;
    let largestArea = 8;
    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      const area = cv.contourArea(contour);
      if (area >= 8 && (!result || area > largestArea)) {
        result?.delete();
        result = contour.clone();
        largestArea = area;
      }
      contour.delete();
    }
    return result;
  } finally {
    source.delete();
    closed.delete(); kernel.delete();
    contours.delete();
    hierarchy.delete();
  }
}

export interface PuzzleAssignment {
  indices: number[];
  scores: number[];
  minimumScore: number;
}

export function bestDistinctAssignment(scores: number[][]): PuzzleAssignment | null {
  if (scores.length !== 3 || scores.some((row) => row.length < 3)) return null;
  let best: PuzzleAssignment | null = null;
  for (let first = 0; first < scores[0].length; first += 1) {
    for (let second = 0; second < scores[1].length; second += 1) {
      if (second === first) continue;
      for (let third = 0; third < scores[2].length; third += 1) {
        if (third === first || third === second) continue;
        const values = [scores[0][first], scores[1][second], scores[2][third]];
        const candidate = { indices: [first, second, third], scores: values, minimumScore: Math.min(...values) };
        const candidateTotal = values.reduce((sum, value) => sum + value, 0);
        const bestTotal = best?.scores.reduce((sum, value) => sum + value, 0) ?? Number.NEGATIVE_INFINITY;
        if (candidateTotal > bestTotal || (candidateTotal === bestTotal && candidate.minimumScore > (best?.minimumScore ?? 0))) best = candidate;
      }
    }
  }
  return best;
}

export async function matchTargets(targets: CanvasPixels, sceneWidth: number, shapes: SceneShape[]): Promise<PuzzleAssignment | null> {
  const cv = await getOpenCv();
  const targetRanges = [[10, 40], [50, 80], [90, 120]];
  const targetContours = targetRanges.map(([x1, x2]) => {
    const mask = targetMask(targets, x1, x2);
    return largestContour(cv, mask.data, mask.width, mask.height);
  });
  const sceneContours = shapes.map((shape) => {
    const crop = cropMask(shape.mask, sceneWidth, shape);
    return largestContour(cv, crop.data, crop.width, crop.height);
  });
  try {
    const scores = targetContours.map((target) => sceneContours.map((scene) => {
      if (!target || !scene) return 0;
      const distance = cv.matchShapes(target, scene, cv.CONTOURS_MATCH_I3, 0);
      return 1 / (1 + Math.max(0, distance));
    }));
    return bestDistinctAssignment(scores);
  } finally {
    for (const contour of targetContours) contour?.delete();
    for (const contour of sceneContours) contour?.delete();
  }
}
