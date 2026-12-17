#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_DIR"

: "${UV_HTTP_TIMEOUT:=120}"
: "${METRIC_DEPTH_MODEL_ID:=depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf}"
: "${METRIC_DEPTH_HOST:=127.0.0.1}"
: "${METRIC_DEPTH_PORT:=7861}"
: "${METRIC_DEPTH_LONG_EDGE:=256}"
: "${PYTORCH_ENABLE_MPS_FALLBACK:=1}"

export UV_HTTP_TIMEOUT
export UV_NO_PROGRESS=1
export PYTORCH_ENABLE_MPS_FALLBACK
export METRIC_DEPTH_MODEL_ID
export METRIC_DEPTH_HOST
export METRIC_DEPTH_PORT
export METRIC_DEPTH_LONG_EDGE

echo "Starting realtime metric depth backend"
echo "  model: ${METRIC_DEPTH_MODEL_ID}"
echo "  host:  ${METRIC_DEPTH_HOST}:${METRIC_DEPTH_PORT}"
echo "  size:  long edge ${METRIC_DEPTH_LONG_EDGE}"

uv run --python 3.12 \
  --with "fastapi" \
  --with "uvicorn[standard]" \
  --with "python-multipart" \
  --with "pillow" \
  --with "numpy" \
  --with "torch" \
  --with "torchvision" \
  --with "transformers>=4.45.0,<5" \
  python server/metric_depth_server.py
