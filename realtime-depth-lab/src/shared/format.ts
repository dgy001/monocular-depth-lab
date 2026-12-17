export function formatMs(value: number) {
  if (!Number.isFinite(value)) return "n/a";
  return `${Math.round(value)} ms`;
}

export function formatFps(value: number) {
  if (!Number.isFinite(value)) return "n/a";
  return value.toFixed(1);
}

export function formatDepth(value: number, unit: "relative" | "m") {
  if (!Number.isFinite(value)) return "n/a";
  return unit === "m" ? `${value.toFixed(2)} m` : value.toFixed(3);
}
