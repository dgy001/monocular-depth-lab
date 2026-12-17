#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."
: "${UV_HTTP_TIMEOUT:=120}"

: "${MOGE_MODEL_ID:=Ruicheng/moge-2-vits-normal}"
: "${MOGE_LONG_EDGE:=384}"
: "${MOGE_RESOLUTION_LEVEL:=6}"
: "${MOGE_PORT:=7862}"

echo "Starting MoGe-2 geometry backend"
echo "  model: ${MOGE_MODEL_ID}"
echo "  port:  ${MOGE_PORT}"
echo "  size:  long edge ${MOGE_LONG_EDGE}, resolution level ${MOGE_RESOLUTION_LEVEL}"

export UV_HTTP_TIMEOUT
export UV_NO_PROGRESS=1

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
