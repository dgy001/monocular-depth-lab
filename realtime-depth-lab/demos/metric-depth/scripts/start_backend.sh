#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required for the backend bootstrap. Install uv or run the Python file manually." >&2
  exit 1
fi
: "${UV_HTTP_TIMEOUT:=120}"

export UV_HTTP_TIMEOUT
export UV_NO_PROGRESS=1

uv run --python 3.12 --with fastapi --with "uvicorn[standard]" --with python-multipart --with pillow --with numpy --with "transformers>=4.45.0" --with torch --with torchvision \
  python server/depth_server.py
