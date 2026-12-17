export class DepthProxyAdapter {
  constructor(width, height) {
    this.resize(width, height);
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    const size = width * height;
    this.gray = new Float32Array(size);
    this.depth = new Float32Array(size);
    this.blur = new Float32Array(size);
  }

  infer(rgba) {
    const { width, height, gray, depth, blur } = this;
    let ptr = 0;

    for (let i = 0; i < gray.length; i += 1) {
      const r = rgba[ptr] / 255;
      const g = rgba[ptr + 1] / 255;
      const b = rgba[ptr + 2] / 255;
      gray[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      ptr += 4;
    }

    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        let sum = 0;
        let count = 0;
        for (let oy = -1; oy <= 1; oy += 1) {
          const yy = y + oy;
          if (yy < 0 || yy >= height) continue;
          for (let ox = -1; ox <= 1; ox += 1) {
            const xx = x + ox;
            if (xx < 0 || xx >= width) continue;
            sum += gray[yy * width + xx];
            count += 1;
          }
        }
        blur[row + x] = sum / count;
      }
    }

    let minValue = Number.POSITIVE_INFINITY;
    let maxValue = Number.NEGATIVE_INFINITY;
    ptr = 0;

    for (let y = 0; y < height; y += 1) {
      const yn = height > 1 ? y / (height - 1) : 0;
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const i = row + x;
        const xn = width > 1 ? x / (width - 1) : 0;
        const luma = gray[i];
        const centerFalloff = 1 - Math.min(1, Math.hypot(xn - 0.5, yn - 0.52) * 1.8);
        const verticalPrior = Math.pow(yn, 0.68);
        const contrast = Math.abs(luma - blur[i]) * 3.2;
        const right = x + 1 < width ? gray[i + 1] : luma;
        const down = y + 1 < height ? gray[i + width] : luma;
        const edge = Math.min(1, (Math.abs(luma - right) + Math.abs(luma - down)) * 4.2);
        const r = rgba[ptr] / 255;
        const g = rgba[ptr + 1] / 255;
        const b = rgba[ptr + 2] / 255;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);

        let value =
          verticalPrior * 0.34 +
          centerFalloff * 0.16 +
          contrast * 0.21 +
          edge * 0.18 +
          chroma * 0.11 +
          (1 - luma) * 0.08;

        value = Math.max(0, Math.min(1, value));
        depth[i] = value;
        minValue = Math.min(minValue, value);
        maxValue = Math.max(maxValue, value);
        ptr += 4;
      }
    }

    const range = Math.max(0.0001, maxValue - minValue);
    for (let i = 0; i < depth.length; i += 1) {
      const normalized = (depth[i] - minValue) / range;
      depth[i] = smoothstep(0.02, 0.98, normalized);
    }

    return {
      depth,
      gray,
      width,
      height,
      kind: "proxy-relative-inverse-depth",
    };
  }
}

export class TemporalDepthStabilizer {
  constructor(width, height) {
    this.resize(width, height);
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    const size = width * height;
    this.prevStable = new Float32Array(size);
    this.prevRaw = new Float32Array(size);
    this.prevGray = new Float32Array(size);
    this.currentStable = new Float32Array(size);
    this.warpedStable = new Float32Array(size);
    this.warpedRaw = new Float32Array(size);
    this.warpedGray = new Float32Array(size);
    this.hasHistory = false;
  }

  reset() {
    this.hasHistory = false;
    this.prevStable.fill(0);
    this.prevRaw.fill(0);
    this.prevGray.fill(0);
  }

  stabilize(rawDepth, gray, motion, strength) {
    if (!this.hasHistory) {
      this.currentStable.set(rawDepth);
      this.prevStable.set(rawDepth);
      this.prevRaw.set(rawDepth);
      this.prevGray.set(gray);
      this.hasHistory = true;
      return {
        depth: this.currentStable,
        rawFlicker: 0,
        stableFlicker: 0,
      };
    }

    const baseRawWeight = 1 - strength;
    warpFloat(this.prevStable, this.warpedStable, this.width, this.height, motion.dx, motion.dy);
    warpFloat(this.prevRaw, this.warpedRaw, this.width, this.height, motion.dx, motion.dy);
    warpFloat(this.prevGray, this.warpedGray, this.width, this.height, motion.dx, motion.dy);

    let rawDelta = 0;
    let stableDelta = 0;

    for (let i = 0; i < rawDepth.length; i += 1) {
      const colorChange = Math.abs(gray[i] - this.warpedGray[i]);
      const adaptiveRawWeight = Math.min(0.86, baseRawWeight + colorChange * 0.92);
      const stable =
        rawDepth[i] * adaptiveRawWeight + this.warpedStable[i] * (1 - adaptiveRawWeight);
      this.currentStable[i] = stable;
      rawDelta += Math.abs(rawDepth[i] - this.warpedRaw[i]);
      stableDelta += Math.abs(stable - this.warpedStable[i]);
    }

    const inv = 1 / rawDepth.length;
    const rawFlicker = rawDelta * inv;
    const stableFlicker = stableDelta * inv;

    this.prevStable.set(this.currentStable);
    this.prevRaw.set(rawDepth);
    this.prevGray.set(gray);

    return {
      depth: this.currentStable,
      rawFlicker,
      stableFlicker,
    };
  }
}

export function estimateGlobalMotion(prevGray, gray, width, height) {
  if (!prevGray) {
    return { dx: 0, dy: 0, quality: 0 };
  }

  const maxShift = width >= 240 ? 10 : 8;
  const stride = width >= 240 ? 5 : 4;
  const step = 2;
  const margin = maxShift + 3;
  let bestError = Number.POSITIVE_INFINITY;
  let secondError = Number.POSITIVE_INFINITY;
  let bestDx = 0;
  let bestDy = 0;

  for (let dy = -maxShift; dy <= maxShift; dy += step) {
    for (let dx = -maxShift; dx <= maxShift; dx += step) {
      let error = 0;
      let count = 0;
      for (let y = margin; y < height - margin; y += stride) {
        const prevRow = y * width;
        const currRow = (y + dy) * width;
        for (let x = margin; x < width - margin; x += stride) {
          error += Math.abs(gray[currRow + x + dx] - prevGray[prevRow + x]);
          count += 1;
        }
      }

      const avgError = error / Math.max(1, count);
      if (avgError < bestError) {
        secondError = bestError;
        bestError = avgError;
        bestDx = dx;
        bestDy = dy;
      } else if (avgError < secondError) {
        secondError = avgError;
      }
    }
  }

  const quality = Math.max(0, Math.min(1, (secondError - bestError) / Math.max(0.0001, secondError)));
  return { dx: bestDx, dy: bestDy, quality };
}

export function trackFeatureMotion(prevGray, gray, width, height, motion, depth) {
  if (!prevGray) return [];

  const candidates = [];
  const grid = width >= 240 ? 12 : 10;
  const margin = 9;

  for (let y = margin; y < height - margin; y += grid) {
    for (let x = margin; x < width - margin; x += grid) {
      const i = y * width + x;
      const gx = Math.abs(prevGray[i + 1] - prevGray[i - 1]);
      const gy = Math.abs(prevGray[i + width] - prevGray[i - width]);
      const score = gx + gy + Math.abs(prevGray[i] - localMean(prevGray, width, height, x, y));
      if (score > 0.035) {
        candidates.push({ x, y, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const selected = candidates.slice(0, 130);
  const tracks = [];
  const searchRadius = width >= 240 ? 7 : 6;
  const patch = 2;
  const baseDx = Math.round(motion.dx);
  const baseDy = Math.round(motion.dy);

  for (const candidate of selected) {
    let bestError = Number.POSITIVE_INFINITY;
    let bestDx = 0;
    let bestDy = 0;

    for (let dy = baseDy - searchRadius; dy <= baseDy + searchRadius; dy += 1) {
      const yy = candidate.y + dy;
      if (yy < margin || yy >= height - margin) continue;
      for (let dx = baseDx - searchRadius; dx <= baseDx + searchRadius; dx += 1) {
        const xx = candidate.x + dx;
        if (xx < margin || xx >= width - margin) continue;

        let error = 0;
        let count = 0;
        for (let oy = -patch; oy <= patch; oy += 1) {
          const prevRow = (candidate.y + oy) * width;
          const currRow = (yy + oy) * width;
          for (let ox = -patch; ox <= patch; ox += 1) {
            error += Math.abs(gray[currRow + xx + ox] - prevGray[prevRow + candidate.x + ox]);
            count += 1;
          }
        }

        const avgError = error / count;
        if (avgError < bestError) {
          bestError = avgError;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    if (bestError < 0.18) {
      const i = candidate.y * width + candidate.x;
      tracks.push({
        x: candidate.x,
        y: candidate.y,
        toX: candidate.x + bestDx,
        toY: candidate.y + bestDy,
        dx: bestDx,
        dy: bestDy,
        error: bestError,
        depth: depth ? depth[i] : 0.5,
      });
    }
  }

  return tracks;
}

export function warpFloat(source, target, width, height, dx, dy) {
  for (let y = 0; y < height; y += 1) {
    const sy = y - dy;
    const y0 = Math.floor(sy);
    const y1 = y0 + 1;
    const wy = sy - y0;

    for (let x = 0; x < width; x += 1) {
      const sx = x - dx;
      const x0 = Math.floor(sx);
      const x1 = x0 + 1;
      const wx = sx - x0;
      const out = y * width + x;

      if (x0 < 0 || x1 >= width || y0 < 0 || y1 >= height) {
        target[out] = source[Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))];
        continue;
      }

      const i00 = y0 * width + x0;
      const i10 = y0 * width + x1;
      const i01 = y1 * width + x0;
      const i11 = y1 * width + x1;
      const top = source[i00] * (1 - wx) + source[i10] * wx;
      const bottom = source[i01] * (1 - wx) + source[i11] * wx;
      target[out] = top * (1 - wy) + bottom * wy;
    }
  }
}

function localMean(data, width, height, x, y) {
  let sum = 0;
  let count = 0;
  for (let oy = -2; oy <= 2; oy += 2) {
    const yy = y + oy;
    if (yy < 0 || yy >= height) continue;
    for (let ox = -2; ox <= 2; ox += 2) {
      const xx = x + ox;
      if (xx < 0 || xx >= width) continue;
      sum += data[yy * width + xx];
      count += 1;
    }
  }
  return sum / Math.max(1, count);
}

function smoothstep(edge0, edge1, value) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
