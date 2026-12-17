export type DepthSource =
  | "depth-anything-v2"
  | "depth-anything-v2-backend"
  | "depth-anything-3-backend"
  | "metric-backend"
  | "moge-2-backend"
  | "video-depth-anything-backend"
  | "anchor-fusion"
  | "temporal-filter"
  | "fallback";

export type DepthFrame = {
  width: number;
  height: number;
  values: Float32Array;
  min: number;
  max: number;
  inferenceMs: number;
  source: DepthSource;
  metric: boolean;
  unit: "relative" | "m";
  timestamp: number;
};

export type ProbePoint = {
  x: number;
  y: number;
  value: number;
  unit: "relative" | "m";
};

export type RuntimeStats = {
  fps: number;
  inferenceMs: number;
  source: string;
  status: string;
};
