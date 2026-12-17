#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL_DIR="$ROOT_DIR/DepthApp/models/DepthAnythingV2SmallF16.mlpackage"
BASE_URL="https://huggingface.co/apple/coreml-depth-anything-v2-small/resolve/main/DepthAnythingV2SmallF16.mlpackage"

mkdir -p "$MODEL_DIR/Data/com.apple.CoreML/weights"

curl -L --fail --retry 3 \
  -o "$MODEL_DIR/Manifest.json" \
  "$BASE_URL/Manifest.json"

curl -L --fail --retry 3 \
  -o "$MODEL_DIR/Data/com.apple.CoreML/model.mlmodel" \
  "$BASE_URL/Data/com.apple.CoreML/model.mlmodel"

curl -L --fail --retry 3 \
  -o "$MODEL_DIR/Data/com.apple.CoreML/weights/weight.bin" \
  "$BASE_URL/Data/com.apple.CoreML/weights/weight.bin"

echo "Downloaded DepthAnythingV2SmallF16.mlpackage to $MODEL_DIR"
