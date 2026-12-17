import { normalizeDepth } from "./colorizeDepth";
import type { DepthFrame } from "./depthTypes";

type DepthAnythingOptions = {
  modelId: string;
  device: "auto" | "webgpu" | "wasm";
  dtype: "auto" | "fp32" | "fp16" | "q8";
};

const estimators = new Map<string, Promise<unknown>>();

export async function estimateDepthAnything(
  canvas: HTMLCanvasElement,
  options: DepthAnythingOptions,
): Promise<DepthFrame> {
  const startedAt = performance.now();
  const estimator = await getEstimator(options);
  const output = await runEstimator(estimator, canvas);
  const depthImage = (output as { depth?: unknown }).depth ?? output;
  const { width, height, values } = extractDepthValues(depthImage);
  const { min, max } = normalizeDepth(values);

  return {
    width,
    height,
    values,
    min,
    max,
    inferenceMs: performance.now() - startedAt,
    source: "depth-anything-v2",
    metric: false,
    unit: "relative",
    timestamp: performance.now(),
  };
}

async function getEstimator(options: DepthAnythingOptions) {
  const key = `${options.modelId}:${options.device}:${options.dtype}`;
  if (!estimators.has(key)) {
    const estimatorPromise = import("@huggingface/transformers")
      .then(async (module) => {
        const env = module.env as unknown as {
          allowLocalModels?: boolean;
          backends?: { onnx?: { wasm?: { numThreads?: number } } };
        };
        env.allowLocalModels = false;
        if (env.backends?.onnx?.wasm) {
          env.backends.onnx.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 4);
        }

        const pipelineOptions: Record<string, string> = {};
        if (options.device !== "auto") pipelineOptions.device = options.device;
        if (options.dtype !== "auto") pipelineOptions.dtype = options.dtype;
        return module.pipeline("depth-estimation", options.modelId, pipelineOptions);
      })
      .catch((error) => {
        estimators.delete(key);
        throw error;
      });
    estimators.set(key, estimatorPromise);
  }

  return estimators.get(key)!;
}

async function runEstimator(estimator: unknown, canvas: HTMLCanvasElement) {
  const callable = estimator as (input: string | unknown) => Promise<unknown>;
  const module = await import("@huggingface/transformers");
  const RawImage = (module as unknown as { RawImage?: unknown }).RawImage as
    | { fromCanvas?: (canvas: HTMLCanvasElement) => Promise<unknown> | unknown }
    | undefined;

  if (RawImage?.fromCanvas) {
    return callable(await RawImage.fromCanvas(canvas));
  }

  const url = await canvasToObjectUrl(canvas);
  try {
    return await callable(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function extractDepthValues(depthImage: unknown) {
  const candidate = depthImage as {
    width?: number;
    height?: number;
    data?: ArrayLike<number>;
    size?: [number, number];
  };

  const width = candidate.width ?? candidate.size?.[0];
  const height = candidate.height ?? candidate.size?.[1];
  const data = candidate.data;

  if (!width || !height || !data) {
    throw new Error("Depth estimator returned an unsupported image format.");
  }

  const values = new Float32Array(width * height);
  if (data.length === width * height) {
    for (let index = 0; index < values.length; index += 1) {
      values[index] = Number(data[index]);
    }
  } else if (data.length >= width * height * 4) {
    for (let index = 0; index < values.length; index += 1) {
      const offset = index * 4;
      values[index] =
        Number(data[offset]) * 0.2126 + Number(data[offset + 1]) * 0.7152 + Number(data[offset + 2]) * 0.0722;
    }
  } else {
    throw new Error("Depth estimator returned an unexpected data length.");
  }

  return { width, height, values };
}

function canvasToObjectUrl(canvas: HTMLCanvasElement) {
  return new Promise<string>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Cannot encode the current frame."));
          return;
        }
        resolve(URL.createObjectURL(blob));
      },
      "image/jpeg",
      0.82,
    );
  });
}
