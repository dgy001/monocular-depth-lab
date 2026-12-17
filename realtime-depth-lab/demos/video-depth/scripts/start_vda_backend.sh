#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
MODEL_ROOT="$PROJECT_ROOT/.models"
VDA_REPO_DIR="${VDA_REPO_DIR:-$MODEL_ROOT/Video-Depth-Anything}"
CHECKPOINT_DIR="$VDA_REPO_DIR/checkpoints"
CHECKPOINT="$CHECKPOINT_DIR/metric_video_depth_anything_vits.pth"

: "${VDA_PORT:=7863}"
: "${VDA_INPUT_SIZE:=280}"
: "${VDA_LONG_EDGE:=256}"
: "${VDA_ENCODER:=vits}"
: "${UV_HTTP_TIMEOUT:=120}"

mkdir -p "$MODEL_ROOT"
if [ ! -d "$VDA_REPO_DIR/.git" ]; then
  git clone --depth 1 https://github.com/DepthAnything/Video-Depth-Anything.git "$VDA_REPO_DIR"
fi

mkdir -p "$CHECKPOINT_DIR"
if [ ! -f "$CHECKPOINT" ]; then
  curl -L -o "$CHECKPOINT" \
    "https://huggingface.co/depth-anything/Metric-Video-Depth-Anything-Small/resolve/main/metric_video_depth_anything_vits.pth?download=true"
fi

echo "Starting Video Depth Anything streaming backend"
echo "  model: Metric-Video-Depth-Anything-Small/${VDA_ENCODER}"
echo "  port:  ${VDA_PORT}"
echo "  repo:  ${VDA_REPO_DIR}"
echo "  size:  long edge ${VDA_LONG_EDGE}, input size ${VDA_INPUT_SIZE}"

cd "$PROJECT_ROOT/demos/video-depth"
export UV_HTTP_TIMEOUT
export UV_NO_PROGRESS=1
PYTHONPATH="$VDA_REPO_DIR" \
PYTORCH_ENABLE_MPS_FALLBACK=1 \
VDA_REPO_DIR="$VDA_REPO_DIR" \
VDA_CHECKPOINT="$CHECKPOINT" \
uv run --python 3.12 \
  --with "fastapi" \
  --with "uvicorn[standard]" \
  --with "python-multipart" \
  --with "pillow" \
  --with "numpy==1.26.4" \
  --with "torch" \
  --with "torchvision" \
  --with "opencv-python" \
  --with "matplotlib" \
  --with "einops==0.4.1" \
  --with "easydict" \
  --with "tqdm" \
  python server/vda_server.py
