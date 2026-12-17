export function copyVideoToCanvas(video: HTMLVideoElement, canvas: HTMLCanvasElement, width = 512) {
  const ratio = video.videoWidth && video.videoHeight ? video.videoHeight / video.videoWidth : 9 / 16;
  canvas.width = width;
  canvas.height = Math.max(1, Math.round(width * ratio));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable.");
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function copyCanvasToCanvas(source: HTMLCanvasElement, canvas: HTMLCanvasElement, width = 512) {
  const ratio = source.height / Math.max(1, source.width);
  canvas.width = width;
  canvas.height = Math.max(1, Math.round(width * ratio));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable.");
  }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
