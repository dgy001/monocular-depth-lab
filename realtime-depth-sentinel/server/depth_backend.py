from __future__ import annotations

import io
import os
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image


HOST = os.environ.get("DEPTH_HOST", "127.0.0.1")
PORT = int(os.environ.get("DEPTH_PORT", "7865"))
DEFAULT_ENGINE = os.environ.get("DEPTH_ENGINE", "depth-pro-hf")
DEPTH_PRO_MODEL_ID = os.environ.get("DEPTH_PRO_MODEL_ID", "apple/DepthPro-hf")
DEFAULT_OUTPUT_LONG_EDGE = int(os.environ.get("DEPTH_OUTPUT_LONG_EDGE", "320"))
VDA_ENCODER = os.environ.get("VDA_ENCODER", "vits")
VDA_INPUT_SIZE = int(os.environ.get("VDA_INPUT_SIZE", "280"))

ROOT = Path(__file__).resolve().parents[1]
SIBLING_VDA = ROOT.parent / "New project 2" / ".models" / "Video-Depth-Anything"
VDA_REPO_DIR = Path(os.environ.get("VDA_REPO_DIR", ROOT / ".models" / "Video-Depth-Anything"))
if not VDA_REPO_DIR.exists() and SIBLING_VDA.exists():
  VDA_REPO_DIR = SIBLING_VDA
VDA_CHECKPOINT = Path(
  os.environ.get(
    "VDA_CHECKPOINT",
    VDA_REPO_DIR / "checkpoints" / "metric_video_depth_anything_vits.pth",
  )
)


app = FastAPI(title="Realtime Depth Sentinel Backend")
app.add_middleware(
  CORSMiddleware,
  allow_origins=["*"],
  allow_credentials=False,
  allow_methods=["*"],
  allow_headers=["*"],
)

model_lock = threading.Lock()


@dataclass
class DepthProHF:
  model_id: str
  processor: Any | None = None
  model: Any | None = None
  torch: Any | None = None
  device: str | None = None
  error: str | None = None

  def load(self) -> None:
    if self.model is not None or self.error is not None:
      return
    try:
      import torch
      from transformers import AutoImageProcessor, DepthProForDepthEstimation

      if torch.cuda.is_available():
        device = "cuda"
      elif getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        device = "mps"
      else:
        device = "cpu"

      processor = AutoImageProcessor.from_pretrained(self.model_id, use_fast=True)
      model = DepthProForDepthEstimation.from_pretrained(self.model_id)
      model = model.to(device).eval()

      self.torch = torch
      self.device = device
      self.processor = processor
      self.model = model
    except Exception as exc:  # pragma: no cover - depends on local ML stack
      self.error = str(exc)

  def predict(self, image: Image.Image, output_long_edge: int) -> dict[str, Any]:
    self.load()
    if self.model is None or self.processor is None or self.torch is None or self.device is None:
      raise HTTPException(status_code=503, detail=self.error or "Depth Pro model is not loaded.")

    started_at = time.perf_counter()
    with model_lock:
      inputs = self.processor(images=image, return_tensors="pt")
      inputs = {key: value.to(self.device) for key, value in inputs.items()}
      with self.torch.inference_mode():
        outputs = self.model(**inputs)
        predicted = self.processor.post_process_depth_estimation(
          outputs,
          target_sizes=[(image.height, image.width)],
        )[0]["predicted_depth"]

    if hasattr(predicted, "detach"):
      depth = predicted.detach().float().cpu().numpy()
    else:
      depth = np.asarray(predicted, dtype=np.float32)

    depth = sanitize_depth(depth)
    depth = resize_depth(depth, output_long_edge)
    elapsed_ms = (time.perf_counter() - started_at) * 1000
    return make_response(
      depth,
      metric=True,
      model=self.model_id,
      source="depth-pro-hf",
      elapsed_ms=elapsed_ms,
      device=self.device,
    )


MODEL_CONFIGS = {
  "vits": {"encoder": "vits", "features": 64, "out_channels": [48, 96, 192, 384]},
  "vitb": {"encoder": "vitb", "features": 128, "out_channels": [96, 192, 384, 768]},
  "vitl": {"encoder": "vitl", "features": 256, "out_channels": [256, 512, 1024, 1024]},
}


@dataclass
class VDASmall:
  repo_dir: Path
  checkpoint: Path
  encoder: str
  model: Any | None = None
  torch: Any | None = None
  device: str | None = None
  error: str | None = None
  frame_shape: tuple[int, int] | None = None

  def load(self) -> None:
    if self.model is not None or self.error is not None:
      return
    try:
      if str(self.repo_dir) not in sys.path:
        sys.path.insert(0, str(self.repo_dir))

      import torch
      from video_depth_anything.video_depth_stream import VideoDepthAnything

      if self.encoder not in MODEL_CONFIGS:
        raise ValueError(f"Unsupported VDA encoder: {self.encoder}")
      if not self.checkpoint.exists():
        raise FileNotFoundError(f"Missing VDA checkpoint: {self.checkpoint}")

      if torch.cuda.is_available():
        device = "cuda"
      elif getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        device = "mps"
      else:
        device = "cpu"

      model = VideoDepthAnything(**MODEL_CONFIGS[self.encoder])
      state = torch.load(str(self.checkpoint), map_location="cpu")
      model.load_state_dict(state, strict=True)
      self.torch = torch
      self.device = device
      self.model = model.to(device).eval()
    except Exception as exc:  # pragma: no cover - depends on local ML stack
      self.error = str(exc)

  def reset(self) -> None:
    if self.model is not None:
      self.model.transform = None
      self.model.frame_id_list = []
      self.model.frame_cache_list = []
      self.model.id = -1
      for name in ("frame_height", "frame_width"):
        if hasattr(self.model, name):
          delattr(self.model, name)
    self.frame_shape = None

  def predict(self, image: Image.Image, output_long_edge: int, input_size: int, reset: bool) -> dict[str, Any]:
    self.load()
    if self.model is None or self.device is None:
      raise HTTPException(status_code=503, detail=self.error or "Video Depth Anything model is not loaded.")

    frame = image_to_frame(image, output_long_edge)
    shape = frame.shape[:2]
    with model_lock:
      if reset or (self.frame_shape is not None and shape != self.frame_shape):
        self.reset()
      self.frame_shape = shape
      started_at = time.perf_counter()
      depth = self.model.infer_video_depth_one(
        frame,
        input_size=input_size,
        device=self.device,
        fp32=self.device != "cuda",
      ).astype(np.float32)
      elapsed_ms = (time.perf_counter() - started_at) * 1000

    depth = sanitize_depth(depth)
    return make_response(
      depth,
      metric=True,
      model=f"Metric-Video-Depth-Anything-Small/{self.encoder}",
      source="video-depth-anything-small",
      elapsed_ms=elapsed_ms,
      device=self.device,
    )


depth_pro = DepthProHF(DEPTH_PRO_MODEL_ID)
vda_small = VDASmall(VDA_REPO_DIR, VDA_CHECKPOINT, VDA_ENCODER)


@app.get("/health")
def health(engine: str = DEFAULT_ENGINE) -> dict[str, Any]:
  return {
    "ok": True,
    "default_engine": DEFAULT_ENGINE,
    "requested_engine": engine,
    "depth_pro_model": DEPTH_PRO_MODEL_ID,
    "vda_repo_dir": str(VDA_REPO_DIR),
    "vda_checkpoint": str(VDA_CHECKPOINT),
    "vda_checkpoint_exists": VDA_CHECKPOINT.exists(),
  }


@app.post("/reset")
def reset() -> dict[str, Any]:
  with model_lock:
    vda_small.reset()
  return {"ok": True}


@app.post("/predict")
async def predict(
  image: UploadFile = File(...),
  engine: str = Form(DEFAULT_ENGINE),
  output_long_edge: int = Form(DEFAULT_OUTPUT_LONG_EDGE),
  input_size: int = Form(VDA_INPUT_SIZE),
  reset_stream: bool = Form(False),
) -> dict[str, Any]:
  payload = await image.read()
  pil = Image.open(io.BytesIO(payload)).convert("RGB")
  long_edge = max(128, min(1024, int(output_long_edge)))

  if engine == "depth-pro-hf":
    return depth_pro.predict(pil, long_edge)
  if engine == "vda-small":
    return vda_small.predict(pil, long_edge, max(128, min(768, int(input_size))), reset_stream)
  if engine == "fallback":
    return fallback_depth(pil, long_edge)

  raise HTTPException(status_code=400, detail=f"Unsupported engine: {engine}")


def image_to_frame(image: Image.Image, long_edge: int) -> np.ndarray:
  width, height = image.size
  scale = long_edge / max(width, height)
  if scale < 1:
    target = (max(1, round(width * scale)), max(1, round(height * scale)))
    image = image.resize(target, Image.Resampling.BICUBIC)
  return np.asarray(image.convert("RGB"), dtype=np.uint8)


def sanitize_depth(depth: np.ndarray) -> np.ndarray:
  depth = np.asarray(depth, dtype=np.float32)
  while depth.ndim > 2:
    depth = depth[0]
  finite = np.isfinite(depth)
  if not finite.any():
    raise HTTPException(status_code=500, detail="Model returned non-finite depth.")
  return np.where(finite, depth, np.nanmedian(depth[finite])).astype(np.float32)


def resize_depth(depth: np.ndarray, long_edge: int) -> np.ndarray:
  height, width = depth.shape
  scale = long_edge / max(width, height)
  if scale >= 1:
    return depth
  target = (max(1, int(width * scale)), max(1, int(height * scale)))
  image = Image.fromarray(depth.astype(np.float32), mode="F")
  return np.asarray(image.resize(target, Image.Resampling.BILINEAR), dtype=np.float32)


def make_response(
  depth: np.ndarray,
  *,
  metric: bool,
  model: str,
  source: str,
  elapsed_ms: float,
  device: str | None,
) -> dict[str, Any]:
  finite = np.isfinite(depth)
  if not finite.any():
    raise HTTPException(status_code=500, detail="Depth output is empty.")
  return {
    "width": int(depth.shape[1]),
    "height": int(depth.shape[0]),
    "depth": depth.reshape(-1).astype(float).tolist(),
    "min": float(np.min(depth[finite])),
    "max": float(np.max(depth[finite])),
    "metric": metric,
    "model": model,
    "source": source,
    "elapsed_ms": elapsed_ms,
    "device": device,
  }


def fallback_depth(image: Image.Image, output_long_edge: int) -> dict[str, Any]:
  started_at = time.perf_counter()
  frame = image_to_frame(image, output_long_edge)
  rgb = frame.astype(np.float32) / 255.0
  luma = rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722
  height, width = luma.shape
  yy = np.linspace(0, 1, height, dtype=np.float32)[:, None]
  xx = np.linspace(-1, 1, width, dtype=np.float32)[None, :]
  relative = (1 - yy) * 0.48 + (1 - np.abs(xx)) * 0.18 + (1 - luma) * 0.22
  depth = 8.0 - relative * 7.4
  elapsed_ms = (time.perf_counter() - started_at) * 1000
  return make_response(
    depth.astype(np.float32),
    metric=False,
    model="backend fallback",
    source="backend-fallback",
    elapsed_ms=elapsed_ms,
    device="cpu",
  )


if __name__ == "__main__":
  import uvicorn

  uvicorn.run(app, host=HOST, port=PORT)
