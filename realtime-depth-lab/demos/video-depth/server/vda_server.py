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


ROOT = Path(__file__).resolve().parents[3]
VDA_REPO_DIR = Path(os.environ.get("VDA_REPO_DIR", ROOT / ".models" / "Video-Depth-Anything"))
CHECKPOINT = Path(
    os.environ.get(
        "VDA_CHECKPOINT",
        VDA_REPO_DIR / "checkpoints" / "metric_video_depth_anything_vits.pth",
    ),
)
HOST = os.environ.get("VDA_HOST", "127.0.0.1")
PORT = int(os.environ.get("VDA_PORT", "7863"))
INPUT_SIZE = int(os.environ.get("VDA_INPUT_SIZE", "280"))
LONG_EDGE = int(os.environ.get("VDA_LONG_EDGE", "256"))
ENCODER = os.environ.get("VDA_ENCODER", "vits")


app = FastAPI(title="Video Depth Anything Streaming Adapter")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


MODEL_CONFIGS = {
    "vits": {"encoder": "vits", "features": 64, "out_channels": [48, 96, 192, 384]},
    "vitb": {"encoder": "vitb", "features": 128, "out_channels": [96, 192, 384, 768]},
    "vitl": {"encoder": "vitl", "features": 256, "out_channels": [256, 512, 1024, 1024]},
}


@dataclass
class VideoDepthAnythingStream:
    repo_dir: Path
    checkpoint: Path
    encoder: str
    model: Any | None = None
    torch: Any | None = None
    device: str | None = None
    error: str | None = None
    frame_index: int = 0
    frame_shape: tuple[int, int] | None = None

    def load(self) -> None:
        if self.model or self.error:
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

            if torch.backends.mps.is_available():
                device = "mps"
            elif torch.cuda.is_available():
                device = "cuda"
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
        self.frame_index = 0
        self.frame_shape = None

    def predict(self, image: Image.Image, input_size: int, reset: bool) -> dict[str, Any]:
        self.load()
        if not self.model or not self.torch or not self.device:
            raise HTTPException(status_code=503, detail=self.error or "Video Depth Anything model is not loaded.")

        frame = image_to_frame(image, LONG_EDGE)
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
            self.frame_index += 1

        finite = np.isfinite(depth)
        if not finite.any():
            raise HTTPException(status_code=500, detail="Video Depth Anything returned non-finite depth.")
        depth = np.where(finite, depth, np.nanmedian(depth[finite])).astype(np.float32)
        return {
            "width": int(depth.shape[1]),
            "height": int(depth.shape[0]),
            "depth": depth.reshape(-1).tolist(),
            "min": float(np.min(depth)),
            "max": float(np.max(depth)),
            "metric": True,
            "streaming": True,
            "source": "video-depth-anything-backend",
            "model": f"Metric-Video-Depth-Anything-Small/{self.encoder}",
            "device": self.device,
            "frameIndex": self.frame_index,
            "inputSize": input_size,
            "elapsed_ms": elapsed_ms,
        }


stream = VideoDepthAnythingStream(VDA_REPO_DIR, CHECKPOINT, ENCODER)
model_lock = threading.Lock()


@app.get("/health")
def health() -> dict[str, Any]:
    stream.load()
    return {
        "ok": stream.model is not None,
        "model": f"Metric-Video-Depth-Anything-Small/{ENCODER}",
        "device": stream.device,
        "metric_ready": stream.model is not None,
        "streaming": True,
        "repo_dir": str(VDA_REPO_DIR),
        "checkpoint": str(CHECKPOINT),
        "error": stream.error,
        "long_edge": LONG_EDGE,
        "input_size": INPUT_SIZE,
    }


@app.post("/reset")
def reset() -> dict[str, Any]:
    with model_lock:
        stream.reset()
    return {"ok": True, "frameIndex": stream.frame_index}


@app.post("/predict")
async def predict(
    image: UploadFile = File(...),
    input_size: int = Form(INPUT_SIZE),
    reset: bool = Form(False),
) -> dict[str, Any]:
    payload = await image.read()
    pil = Image.open(io.BytesIO(payload)).convert("RGB")
    return stream.predict(pil, input_size, reset)


def image_to_frame(image: Image.Image, long_edge: int) -> np.ndarray:
    width, height = image.size
    scale = long_edge / max(width, height)
    if scale < 1:
        target = (max(1, round(width * scale)), max(1, round(height * scale)))
        image = image.resize(target, Image.Resampling.BICUBIC)
    return np.asarray(image.convert("RGB"), dtype=np.uint8)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
