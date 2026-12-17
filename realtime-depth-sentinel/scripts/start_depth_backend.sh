#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

: "${DEPTH_PORT:=7865}"
: "${DEPTH_ENGINE:=depth-pro-hf}"
: "${DEPTH_OUTPUT_LONG_EDGE:=320}"
: "${VDA_ENCODER:=vits}"
: "${VDA_INPUT_SIZE:=280}"

echo "Starting Realtime Depth Sentinel backend"
echo "  engine: ${DEPTH_ENGINE}"
echo "  port:   ${DEPTH_PORT}"
echo "  output: long edge ${DEPTH_OUTPUT_LONG_EDGE}"

cd "$PROJECT_ROOT"

if command -v uv >/dev/null 2>&1; then
  PYTORCH_ENABLE_MPS_FALLBACK=1 \
  DEPTH_PORT="$DEPTH_PORT" \
  DEPTH_ENGINE="$DEPTH_ENGINE" \
  DEPTH_OUTPUT_LONG_EDGE="$DEPTH_OUTPUT_LONG_EDGE" \
  VDA_ENCODER="$VDA_ENCODER" \
  VDA_INPUT_SIZE="$VDA_INPUT_SIZE" \
  uv run --python 3.12 \
    --with fastapi \
    --with "uvicorn[standard]" \
    --with python-multipart \
    --with pillow \
    --with numpy \
    --with torch \
    --with torchvision \
    --with "transformers>=4.57.0" \
    --with opencv-python \
    --with matplotlib \
    --with "einops==0.4.1" \
    --with easydict \
    --with tqdm \
    python server/depth_backend.py
else
  echo "uv is not installed. Install uv or run server/depth_backend.py in a Python environment with FastAPI, torch, transformers, pillow and numpy." >&2
  exit 1
fi
