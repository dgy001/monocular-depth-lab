#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_DIR"

: "${UV_HTTP_TIMEOUT:=120}"
: "${MOGE_MODEL_ID:=Ruicheng/moge-2-vits-normal}"
: "${MOGE_HOST:=127.0.0.1}"
: "${MOGE_PORT:=7862}"
: "${MOGE_LONG_EDGE:=256}"
: "${MOGE_RESOLUTION_LEVEL:=5}"
: "${PYTORCH_ENABLE_MPS_FALLBACK:=1}"

export UV_HTTP_TIMEOUT
export UV_NO_PROGRESS=1
export PYTORCH_ENABLE_MPS_FALLBACK
export MOGE_MODEL_ID
export MOGE_HOST
export MOGE_PORT
export MOGE_LONG_EDGE
export MOGE_RESOLUTION_LEVEL

echo "Starting MoGe-2 realtime depth backend"
echo "  model: ${MOGE_MODEL_ID}"
echo "  host:  ${MOGE_HOST}:${MOGE_PORT}"
echo "  speed: long edge ${MOGE_LONG_EDGE}, resolution level ${MOGE_RESOLUTION_LEVEL}"

uv run --python 3.12 \
  --with "git+https://github.com/microsoft/MoGe.git" \
  --with "fastapi" \
  --with "uvicorn[standard]" \
  --with "python-multipart" \
  --with "pillow" \
  --with "numpy" \
  --with "torch" \
  --with "torchvision" \
  python server/moge_server.py
