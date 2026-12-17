import type { DepthFrame } from "./depthTypes";

export function colorizeDepthToCanvas(frame: DepthFrame, canvas: HTMLCanvasElement, invert = true) {
  canvas.width = frame.width;
  canvas.height = frame.height;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const imageData = ctx.createImageData(frame.width, frame.height);
  const span = Math.max(1e-6, frame.max - frame.min);

  for (let index = 0; index < frame.values.length; index += 1) {
    let normalized = (frame.values[index] - frame.min) / span;
    if (invert) normalized = 1 - normalized;
    const [r, g, b] = turbo(normalized);
    const offset = index * 4;
    imageData.data[offset] = r;
    imageData.data[offset + 1] = g;
    imageData.data[offset + 2] = b;
    imageData.data[offset + 3] = 255;
  }

  ctx.putImageData(imageData, 0, 0);
}

export function sampleDepth(frame: DepthFrame | null, normalizedX: number, normalizedY: number) {
  if (!frame) return null;
  const x = Math.min(frame.width - 1, Math.max(0, Math.round(normalizedX * frame.width)));
  const y = Math.min(frame.height - 1, Math.max(0, Math.round(normalizedY * frame.height)));
  const value = frame.values[y * frame.width + x];
  return { x, y, value, unit: frame.unit };
}

export function normalizeDepth(values: Float32Array) {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (Number.isFinite(value)) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  return { min, max };
}

function turbo(x: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, x));
  const r = clamp(34.61 + t * (1172.33 + t * (-10793.56 + t * (33300.12 + t * (-38394.49 + t * 14825.05)))));
  const g = clamp(23.31 + t * (557.33 + t * (1225.33 + t * (-3574.96 + t * (1073.77 + t * 707.56)))));
  const b = clamp(27.2 + t * (3211.1 + t * (-15327.97 + t * (27814 + t * (-22569.18 + t * 6838.66)))));
  return [r, g, b];
}

function clamp(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}
