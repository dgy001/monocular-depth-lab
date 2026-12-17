#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV_DIR="${ROOT_DIR}/.venv"
DEPTH_PRO_DIR="${ROOT_DIR}/vendor/ml-depth-pro"
CHECKPOINT_LINK="${ROOT_DIR}/checkpoints/depth_pro.pt"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required. Install it first: https://docs.astral.sh/uv/"
  exit 1
fi

cd "${ROOT_DIR}"

if [ ! -d "${VENV_DIR}" ]; then
  uv venv --python 3.11 "${VENV_DIR}"
fi

source "${VENV_DIR}/bin/activate"

uv pip install -U pip setuptools wheel
uv pip install -e .

if [ ! -d "${DEPTH_PRO_DIR}/.git" ]; then
  mkdir -p "${ROOT_DIR}/vendor"
  git clone https://github.com/apple/ml-depth-pro.git "${DEPTH_PRO_DIR}"
fi

uv pip install -e "${DEPTH_PRO_DIR}"

if [ ! -f "${DEPTH_PRO_DIR}/checkpoints/depth_pro.pt" ]; then
  (
    cd "${DEPTH_PRO_DIR}"
    bash get_pretrained_models.sh
  )
fi

mkdir -p "${ROOT_DIR}/checkpoints"
if [ ! -e "${CHECKPOINT_LINK}" ]; then
  ln -s "../vendor/ml-depth-pro/checkpoints/depth_pro.pt" "${CHECKPOINT_LINK}"
fi

echo
echo "Setup complete."
echo "Run:"
echo "  source .venv/bin/activate"
echo "  python -m depth_heatmap_app.app"

