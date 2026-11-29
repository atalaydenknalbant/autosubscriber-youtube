// Shared classical circular image matcher. Inputs contain pixels and geometry, never a reference answer.
export const METHODS = ["color_ssd", "local_gradient", "gradient_and_derivative"];

export function angularError(first, second) {
  const difference = ((first - second) % 360 + 360) % 360;
  return Math.min(difference, 360 - difference);
}

function validate(image, geometry) {
  const { width, height, data } = image;
  const { x, y, radius } = geometry;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      data.length !== width * height * 4) throw new Error("Expected an RGBA image");
  if (![x, y, radius].every(Number.isFinite) || radius < 16 ||
      x - radius - 10 < 0 || y - radius - 10 < 0 ||
      x + radius + 10 >= width || y + radius + 10 >= height) {
    throw new Error("Circle geometry does not fit the image");
  }
}

function derivative(values, count) {
  const result = new Float64Array(values.length);
  for (let index = 0; index < count; index += 1) {
    const before = (index + count - 2) % count;
    const after = (index + 2) % count;
    for (let channel = 0; channel < 3; channel += 1) {
      result[index * 3 + channel] = (values[after * 3 + channel] - values[before * 3 + channel]) / 4;
    }
  }
  return result;
}

function inverseCovariance(cv, first, second, floor) {
  const count = (first.length + second.length) / 3;
  const mean = [0, 0, 0];
  for (const values of [first, second]) {
    for (let offset = 0; offset < values.length; offset += 3) {
      for (let channel = 0; channel < 3; channel += 1) mean[channel] += values[offset + channel] / count;
    }
  }
  const covariance = new Float64Array(9);
  for (const values of [first, second]) {
    for (let offset = 0; offset < values.length; offset += 3) {
      for (let row = 0; row < 3; row += 1) {
        for (let column = 0; column < 3; column += 1) {
          covariance[row * 3 + column] += (values[offset + row] - mean[row]) *
            (values[offset + column] - mean[column]) / count;
        }
      }
    }
  }
  const regularizer = Math.max(floor, (covariance[0] + covariance[4] + covariance[8]) / 30);
  for (const index of [0, 4, 8]) covariance[index] += regularizer;
  const matrix = cv.matFromArray(3, 3, cv.CV_64F, covariance);
  const inverse = new cv.Mat();
  try {
    cv.invert(matrix, inverse, cv.DECOMP_SVD);
    return Float64Array.from(inverse.data64F);
  } finally { matrix.delete(); inverse.delete(); }
}

function quadratic(x, y, z, inverse) {
  return x * (inverse[0] * x + inverse[1] * y + inverse[2] * z) +
    y * (inverse[3] * x + inverse[4] * y + inverse[5] * z) +
    z * (inverse[6] * x + inverse[7] * y + inverse[8] * z);
}

function edgeVariance(values) {
  const count = values.length / 3;
  let variance = 0;
  for (let channel = 0; channel < 3; channel += 1) {
    let mean = 0;
    for (let index = 0; index < count; index += 1) mean += values[index * 3 + channel] / count;
    for (let index = 0; index < count; index += 1) variance += (values[index * 3 + channel] - mean) ** 2 / count;
  }
  return variance;
}

function summarize(scores, texture, samples) {
  let best = 0;
  for (let index = 1; index < samples; index += 1) if (scores[index] < scores[best]) best = index;
  let alternative = Infinity;
  for (let index = 0; index < samples; index += 1) {
    if (angularError(index * 360 / samples, best * 360 / samples) >= 10) {
      alternative = Math.min(alternative, scores[index]);
    }
  }
  const separation = Math.max(0, (alternative - scores[best]) / Math.max(1e-9, alternative));
  return {
    clockwiseCorrection: best * 360 / samples,
    bestScore: scores[best], alternativeScore: alternative, separation, texture,
    hasTexture: texture >= 4,
  };
}

export function analyzeRotation(cv, image, geometry, { samples = 720 } = {}) {
  validate(image, geometry);
  if (!Number.isInteger(samples) || samples < 36 || samples > 1440) throw new Error("Invalid angular resolution");
  const source = cv.matFromArray(image.height, image.width, cv.CV_8UC4, image.data);
  const rgb = new cv.Mat();
  const lab = new cv.Mat();
  const mapX = new cv.Mat(samples, 8, cv.CV_32FC1);
  const mapY = new cv.Mat(samples, 8, cv.CV_32FC1);
  const strips = new cv.Mat();
  try {
    cv.cvtColor(source, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    // Sample away from a possible border stroke. The pieces need not contain overlapping pixels.
    const radii = [-6.5, -5, -3.5, -2, 2, 3.5, 5, 6.5];
    for (let angle = 0; angle < samples; angle += 1) {
      const radians = angle * 2 * Math.PI / samples;
      for (let column = 0; column < radii.length; column += 1) {
        const radius = geometry.radius + radii[column];
        mapX.data32F[angle * 8 + column] = geometry.x + radius * Math.cos(radians);
        mapY.data32F[angle * 8 + column] = geometry.y + radius * Math.sin(radians);
      }
    }
    cv.remap(lab, strips, mapX, mapY, cv.INTER_LINEAR, cv.BORDER_REFLECT_101);
    const edges = [new Float64Array(samples * 3), new Float64Array(samples * 3)];
    const gradients = [new Float64Array(samples * 3), new Float64Array(samples * 3)];
    const pixel = (angle, column, channel) => {
      const before = (angle + samples - 1) % samples;
      const after = (angle + 1) % samples;
      return (strips.data[(before * 8 + column) * 3 + channel] +
        2 * strips.data[(angle * 8 + column) * 3 + channel] +
        strips.data[(after * 8 + column) * 3 + channel]) / 4;
    };
    for (let angle = 0; angle < samples; angle += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        const offset = angle * 3 + channel;
        edges[0][offset] = pixel(angle, 3, channel);
        edges[1][offset] = pixel(angle, 4, channel);
        gradients[0][offset] = (pixel(angle, 3, channel) - pixel(angle, 1, channel)) / 3;
        gradients[1][offset] = (pixel(angle, 6, channel) - pixel(angle, 4, channel)) / 3;
      }
    }
    const edgeDerivatives = edges.map(values => derivative(values, samples));
    const gradientDerivatives = gradients.map(values => derivative(values, samples));
    const inverse = inverseCovariance(cv, gradients[0], gradients[1], 1);
    const derivativeInverse = inverseCovariance(cv, gradientDerivatives[0], gradientDerivatives[1], 0.05);
    const scores = METHODS.map(() => new Float64Array(samples));
    for (let shift = 0; shift < samples; shift += 1) {
      let color = 0;
      let gradient = 0;
      let tangent = 0;
      for (let angle = 0; angle < samples; angle += 1) {
        const inner = ((angle + samples - shift) % samples) * 3;
        const outer = angle * 3;
        const residual = [0, 0, 0];
        const derivativeResidual = [0, 0, 0];
        for (let channel = 0; channel < 3; channel += 1) {
          const difference = edges[1][outer + channel] - edges[0][inner + channel];
          color += difference * difference;
          // Adapt Son et al.'s local gradient prediction to the 4 pixel radial gap.
          residual[channel] = difference - 2 * (gradients[0][inner + channel] + gradients[1][outer + channel]);
          derivativeResidual[channel] = edgeDerivatives[1][outer + channel] - edgeDerivatives[0][inner + channel] -
            2 * (gradientDerivatives[0][inner + channel] + gradientDerivatives[1][outer + channel]);
        }
        gradient += quadratic(...residual, inverse);
        tangent += quadratic(...derivativeResidual, derivativeInverse);
      }
      scores[0][shift] = color / samples;
      scores[1][shift] = gradient / samples;
      scores[2][shift] = (gradient + tangent) / samples;
    }
    const texture = Math.min(...edges.map(edgeVariance));
    return Object.fromEntries(METHODS.map((method, index) => [method, summarize(scores[index], texture, samples)]));
  } finally {
    source.delete(); rgb.delete(); lab.delete(); mapX.delete(); mapY.delete(); strips.delete();
  }
}

export function rotateInnerDisc(cv, image, geometry, clockwiseAngle, { outerRadius, gapWidth = 0 } = {}) {
  validate(image, geometry);
  if (!Number.isFinite(clockwiseAngle)) throw new Error("Invalid rotation");
  const source = cv.matFromArray(image.height, image.width, cv.CV_8UC4, image.data);
  const rotated = new cv.Mat();
  const transform = cv.getRotationMatrix2D(new cv.Point(geometry.x, geometry.y), -clockwiseAngle, 1);
  try {
    cv.warpAffine(source, rotated, transform, new cv.Size(image.width, image.height),
      cv.INTER_LINEAR, cv.BORDER_REFLECT_101);
    const data = Uint8Array.from(image.data);
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const radius = Math.hypot(x - geometry.x, y - geometry.y);
        const offset = (y * image.width + x) * 4;
        if (radius <= geometry.radius) data.set(rotated.data.subarray(offset, offset + 4), offset);
        if (outerRadius && radius > outerRadius) data.set([25, 27, 31, 255], offset);
        if (gapWidth > 0 && Math.abs(radius - geometry.radius) < gapWidth / 2) data.set([180, 180, 180, 255], offset);
      }
    }
    return { width: image.width, height: image.height, data };
  } finally { source.delete(); rotated.delete(); transform.delete(); }
}
