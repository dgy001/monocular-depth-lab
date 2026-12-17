#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
MODEL_ROOT="$PROJECT_ROOT/.models"
DA3_REPO_DIR="${DA3_REPO_DIR:-$MODEL_ROOT/Depth-Anything-3}"

: "${DA3_MODEL_ID:=depth-anything/DA3-SMALL}"
: "${DA3_PROCESS_RES:=392}"
: "${DA3_PORT:=7864}"
: "${UV_HTTP_TIMEOUT:=120}"

mkdir -p "$MODEL_ROOT"
if [ ! -d "$DA3_REPO_DIR/.git" ]; then
  git clone --depth 1 https://github.com/ByteDance-Seed/Depth-Anything-3.git "$DA3_REPO_DIR"
fi

echo "Starting Depth Anything 3 backend"
echo "  model: ${DA3_MODEL_ID}"
echo "  port:  ${DA3_PORT}"
echo "  repo:  ${DA3_REPO_DIR}"
echo "  process_res: ${DA3_PROCESS_RES}"

cd "$PROJECT_ROOT/demos/depth-anything-3"
export UV_HTTP_TIMEOUT

DA3_PYTHON_VERSION="${DA3_PYTHON_VERSION:-3.12}"
PYTHONPATH="$DA3_REPO_DIR/src${PYTHONPATH:+:$PYTHONPATH}" \
PYTORCH_ENABLE_MPS_FALLBACK=1 \
KMP_DUPLICATE_LIB_OK=TRUE \
DA3_REPO_DIR="$DA3_REPO_DIR" \
UV_NO_PROGRESS=1 \
uv run --python "$DA3_PYTHON_VERSION" \
  --with fastapi \
  --with "uvicorn[standard]" \
  --with python-multipart \
  --with pillow \
  --with "numpy<2" \
  --with torch \
  --with torchvision \
  --with transformers \
  --with einops \
  --with omegaconf \
  --with huggingface-hub \
  --with requests \
  --with imageio \
  --with "opencv-python" \
  --with "moviepy==1.0.3" \
  --with open3d \
  --with e3nn \
  --with plyfile \
  --with pycolmap \
  --with gsplat \
  --with evo \
  --with trimesh \
  python server/da3_server.py
