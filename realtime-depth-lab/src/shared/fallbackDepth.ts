import { normalizeDepth } from "./colorizeDepth";
import type { DepthFrame } from "./depthTypes";

export function estimateFallbackDepth(source: HTMLCanvasElement, targetWidth = 256, targetHeight = 144): DepthFrame {
  const startedAt = performance.now();
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable.");
  }

  ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
  const pixels = ctx.getImageData(0, 0, targetWidth, targetHeight).data;
  const values = new Float32Array(targetWidth * targetHeight);

  for (let y = 0; y < targetHeight; y += 1) {
    for (let x = 0; x < targetWidth; x += 1) {
      const offset = (y * targetWidth + x) * 4;
      const luma = (pixels[offset] * 0.2126 + pixels[offset + 1] * 0.7152 + pixels[offset + 2] * 0.0722) / 255;
      const verticalPrior = 1 - y / Math.max(1, targetHeight - 1);
      const center = 1 - Math.min(1, Math.hypot(x / targetWidth - 0.5, y / targetHeight - 0.5) * 1.8);
      const edge = localContrast(pixels, targetWidth, targetHeight, x, y);
      values[y * targetWidth + x] = verticalPrior * 0.48 + center * 0.18 + (1 - luma) * 0.18 + edge * 0.16;
    }
  }

  blur(values, targetWidth, targetHeight);
  const { min, max } = normalizeDepth(values);

  return {
    width: targetWidth,
    height: targetHeight,
    values,
    min,
    max,
    inferenceMs: performance.now() - startedAt,
    source: "fallback",
    metric: false,
    unit: "relative",
    timestamp: performance.now(),
  };
}

function localContrast(data: Uint8ClampedArray, width: number, height: number, x: number, y: number) {
  const current = lumaAt(data, width, x, y);
  const right = lumaAt(data, width, Math.min(width - 1, x + 1), y);
  const down = lumaAt(data, width, x, Math.min(height - 1, y + 1));
  return Math.min(1, Math.abs(current - right) + Math.abs(current - down));
}

function lumaAt(data: Uint8ClampedArray, width: number, x: number, y: number) {
  const offset = (y * width + x) * 4;
  return (data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722) / 255;
}

function blur(values: Float32Array, width: number, height: number) {
  const copy = new Float32Array(values);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      let sum = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          sum += copy[(y + oy) * width + x + ox];
        }
      }
      values[y * width + x] = sum / 9;
    }
  }
}
