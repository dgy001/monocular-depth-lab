import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { RawImage, env, pipeline } from '@huggingface/transformers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5174;
const HOST = '0.0.0.0';
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const CPU_COUNT = os.cpus().length || 4;
const POOL_SIZE_OVERRIDE = readPositiveInteger(process.env.INFER_POOL_SIZE, null);
const THREADS_OVERRIDE = readPositiveInteger(process.env.ORT_THREADS, null);
const DEFAULT_POOL_SIZE = 1;
const DEFAULT_THREADS_PER_SESSION = Math.max(2, Math.min(4, Math.floor(CPU_COUNT / 3)));
const QUALITY_THREADS_PER_SESSION = DEFAULT_THREADS_PER_SESSION;

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = `${path.join(__dirname, 'public/models')}${path.sep}`;
env.useBrowserCache = false;

const modelPools = new Map();

const vite = await createViteServer({
  server: {
    middlewareMode: true,
    host: HOST,
    port: PORT,
    strictPort: true,
    allowedHosts: true,
  },
  appType: 'spa',
});

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname === '/api/model') {
      await handleModelRequest(request, response);
      return;
    }
    if (url.pathname === '/api/infer') {
      await handleInferRequest(request, response, url);
      return;
    }
    vite.middlewares(request, response);
  } catch (error) {
    sendJson(response, 500, {
      ok: false,
      error: formatError(error),
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Webcam Depth Lab ready at http://localhost:${PORT}/`);
  console.log(`Inference defaults: ${DEFAULT_POOL_SIZE} model instance(s), ${DEFAULT_THREADS_PER_SESSION} CPU thread(s) each`);
  console.log(`Quality mode: 1 model instance, ${QUALITY_THREADS_PER_SESSION} CPU thread(s)`);
});

async function handleModelRequest(request, response) {
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, error: 'POST required' });
    return;
  }

  const body = await readJson(request);
  const modelId = sanitizeModelId(body.modelId);
  const startedAt = performance.now();
  const pool = await getEstimatorPool(modelId);
  sendJson(response, 200, {
    ok: true,
    modelId,
    loadMs: Math.round(performance.now() - startedAt),
    poolSize: pool.slots.length,
    threadsPerSession: pool.config.threadsPerSession,
    target: 'server',
  });
}

async function handleInferRequest(request, response, url) {
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, error: 'POST required' });
    return;
  }

  const modelId = sanitizeModelId(url.searchParams.get('modelId'));
  const width = readDimension(url.searchParams.get('width'));
  const height = readDimension(url.searchParams.get('height'));
  const channels = readChannels(url.searchParams.get('channels'));
  const sampleRadius = Math.max(1, Math.min(24, Number(url.searchParams.get('sampleRadius')) || 7));
  const sampleX = readSampleCoordinate(url.searchParams.get('sampleX'), 0.5);
  const sampleY = readSampleCoordinate(url.searchParams.get('sampleY'), 0.5);
  const body = await readBody(request);
  const expectedBytes = width * height * channels;

  if (body.byteLength !== expectedBytes) {
    sendJson(response, 400, {
      ok: false,
      error: `Invalid frame size: got ${body.byteLength}, expected ${expectedBytes}`,
    });
    return;
  }

  const image = new RawImage(new Uint8ClampedArray(body.buffer, body.byteOffset, body.byteLength), width, height, channels);
  const queueStartedAt = performance.now();
  const slot = await acquireEstimatorSlot(modelId);
  const queueMs = performance.now() - queueStartedAt;
  const startedAt = performance.now();
  try {
    const output = await slot.estimator(image);
    const inferenceMs = performance.now() - startedAt;
    const map = parseDepthOutput(output);
    const stats = centerStats(map, sampleRadius, sampleX, sampleY);

    sendJson(response, 200, {
      ok: true,
      raw: stats.raw,
      localConfidence: stats.localConfidence,
      localSpread: stats.localSpread,
      localSamples: stats.sampleCount,
      sampleX,
      sampleY,
      inferenceMs,
      queueMs,
      mapWidth: map.width,
      mapHeight: map.height,
      modelId,
      channels,
      poolSize: slot.pool.config.poolSize,
      threadsPerSession: slot.pool.config.threadsPerSession,
      target: 'server',
    });
  } finally {
    releaseEstimatorSlot(slot);
  }
}

async function getEstimatorPool(modelId) {
  if (!modelPools.has(modelId)) {
    modelPools.set(modelId, createEstimatorPool(modelId));
  }
  return modelPools.get(modelId).ready;
}

function createEstimatorPool(modelId) {
  const config = getRuntimeConfig(modelId);
  const pool = {
    modelId,
    config,
    slots: [],
    waiters: [],
    ready: null,
  };
  pool.ready = (async () => {
    const estimators = await Promise.all(
      Array.from({ length: config.poolSize }, () => createEstimator(modelId, config)),
    );
    pool.slots = estimators.map((estimator, index) => ({
      estimator,
      index,
      busy: false,
      pool,
    }));
    return pool;
  })();
  return pool;
}

function createEstimator(modelId, config) {
  return pipeline('depth-estimation', modelId, {
    device: 'cpu',
    session_options: createSessionOptions(config.threadsPerSession),
  });
}

function getRuntimeConfig(modelId) {
  const qualityMode = /(?:518|standard)/.test(modelId);
  return {
    poolSize: POOL_SIZE_OVERRIDE || (qualityMode ? 1 : DEFAULT_POOL_SIZE),
    threadsPerSession: THREADS_OVERRIDE || (qualityMode ? QUALITY_THREADS_PER_SESSION : DEFAULT_THREADS_PER_SESSION),
  };
}

function createSessionOptions(threadsPerSession) {
  return {
    executionProviders: ['cpu'],
    intraOpNumThreads: threadsPerSession,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
    executionMode: 'parallel',
    enableCpuMemArena: true,
    enableMemPattern: true,
  };
}

async function acquireEstimatorSlot(modelId) {
  const pool = await getEstimatorPool(modelId);
  const freeSlot = pool.slots.find((slot) => !slot.busy);
  if (freeSlot) {
    freeSlot.busy = true;
    return freeSlot;
  }
  return new Promise((resolve) => {
    pool.waiters.push(resolve);
  });
}

function releaseEstimatorSlot(slot) {
  const next = slot.pool.waiters.shift();
  if (next) {
    next(slot);
  } else {
    slot.busy = false;
  }
}

function parseDepthOutput(output) {
  const tensor = output?.predicted_depth || output?.depth;
  if (tensor?.data && tensor?.dims) {
    const height = tensor.dims.at(-2);
    const width = tensor.dims.at(-1);
    return {
      width,
      height,
      data: Float32Array.from(tensor.data),
    };
  }

  if (output?.depth?.data && output?.depth?.width && output?.depth?.height) {
    const source = output.depth.data;
    const data = new Float32Array(output.depth.width * output.depth.height);
    const channels = source.length / data.length;
    for (let i = 0; i < data.length; i += 1) {
      data[i] = source[Math.floor(i * channels)] / 255;
    }
    return {
      width: output.depth.width,
      height: output.depth.height,
      data,
    };
  }

  throw new Error('Model did not return a readable depth map');
}

function centerStats(map, radius, sampleX = 0.5, sampleY = 0.5) {
  const cx = Math.round(clamp(sampleX, 0, 1) * (map.width - 1));
  const cy = Math.round(clamp(sampleY, 0, 1) * (map.height - 1));
  const samples = [];
  let expected = 0;
  for (let y = Math.max(0, cy - radius); y <= Math.min(map.height - 1, cy + radius); y += 1) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(map.width - 1, cx + radius); x += 1) {
      expected += 1;
      const value = map.data[y * map.width + x];
      if (Number.isFinite(value) && value > 0) samples.push(value);
    }
  }
  samples.sort((a, b) => a - b);
  if (!samples.length) {
    return {
      raw: null,
      localConfidence: 0,
      localSpread: Infinity,
      sampleCount: 0,
    };
  }

  const raw = samples[Math.floor(samples.length / 2)];
  const deviations = samples.map((value) => Math.abs(value - raw)).sort((a, b) => a - b);
  const mad = deviations[Math.floor(deviations.length / 2)];
  const localSpread = mad / Math.max(Math.abs(raw), 1e-6);
  const coverage = samples.length / Math.max(expected, 1);

  return {
    raw,
    localConfidence: localConfidenceScore(localSpread, coverage),
    localSpread,
    sampleCount: samples.length,
  };
}

function localConfidenceScore(localSpread, coverage) {
  const spreadScore = 1 - clamp((localSpread - 0.015) / 0.11, 0, 1);
  const coverageScore = clamp((coverage - 0.65) / 0.25, 0, 1);
  return clamp((spreadScore * 0.82) + (coverageScore * 0.18), 0, 1);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

async function readJson(request) {
  const body = await readBody(request);
  if (body.byteLength === 0) return {};
  return JSON.parse(Buffer.from(body).toString('utf8'));
}

async function readBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function readDimension(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 32 || number > 1024) {
    throw new Error(`Invalid image dimension: ${value}`);
  }
  return number;
}

function readChannels(value) {
  const number = Number(value);
  if (number !== 3 && number !== 4) {
    throw new Error(`Invalid channel count: ${value}`);
  }
  return number;
}

function readSampleCoordinate(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return clamp(number, 0, 1);
}

function sanitizeModelId(value) {
  const modelId = String(value || 'local-depth-anything-small-168');
  if (!/^[A-Za-z0-9_./-]+$/.test(modelId)) {
    throw new Error(`Invalid model id: ${modelId}`);
  }
  return modelId;
}

function readPositiveInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) return fallback;
  return number;
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

function formatError(error) {
  return [error?.name, error?.message].filter(Boolean).join(': ') || String(error);
}
