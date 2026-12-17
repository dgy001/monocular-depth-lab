from __future__ import annotations

import base64
import io
import os
import socket
import time
from dataclasses import dataclass
from typing import Any

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image


MODEL_ID = os.environ.get(
    "METRIC_DEPTH_MODEL_ID",
    "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf",
)
HOST = os.environ.get("METRIC_DEPTH_HOST", "127.0.0.1")
PORT = int(os.environ.get("METRIC_DEPTH_PORT", "7861"))
LONG_EDGE = int(os.environ.get("METRIC_DEPTH_LONG_EDGE", "256"))


app = FastAPI(title="Realtime Metric Depth Backend")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@dataclass
class MetricDepthModel:
    model_id: str
    pipe: Any | None = None
    device: str | None = None
    error: str | None = None

    def load(self) -> None:
        if self.pipe or self.error:
            return
        try:
            import torch
            from transformers import pipeline

            self.device = "mps" if torch.backends.mps.is_available() else "cpu"
            self.pipe = pipeline("depth-estimation", model=self.model_id, device=self.device)
        except Exception as exc:  # pragma: no cover - local ML stack dependent
            self.error = str(exc)

    def predict(self, image: Image.Image) -> dict[str, Any]:
        self.load()
        if not self.pipe:
            raise HTTPException(status_code=503, detail=self.error or "Metric depth model is not loaded.")

        image = resize_image(image.convert("RGB"), LONG_EDGE)
        started_at = time.perf_counter()
        output = self.pipe(image)
        depth = extract_depth_array(output)
        if depth is None:
            raise HTTPException(status_code=500, detail="Model returned unsupported depth format.")

        depth = sanitize_depth(depth)
        elapsed_ms = (time.perf_counter() - started_at) * 1000
        return {
            "width": int(depth.shape[1]),
            "height": int(depth.shape[0]),
            "depth_dtype": "float32",
            "depth_b64": encode_float32(depth),
            "min": float(np.min(depth)),
            "max": float(np.max(depth)),
            "metric": True,
            "source": "metric-depth-backend",
            "model": self.model_id,
            "device": self.device,
            "long_edge": LONG_EDGE,
            "elapsed_ms": elapsed_ms,
        }


model = MetricDepthModel(MODEL_ID)


@app.get("/health")
def health() -> dict[str, Any]:
    model.load()
    return {
        "ok": model.pipe is not None,
        "model": MODEL_ID,
        "device": model.device,
        "metric_ready": model.pipe is not None,
        "error": model.error,
        "long_edge": LONG_EDGE,
    }


@app.get("/network-info")
def network_info() -> dict[str, Any]:
    return {
        "host": socket.gethostname(),
        "ips": discover_lan_ips(),
        "relay_port": PORT,
    }


@app.post("/predict")
async def predict(image: UploadFile = File(...)) -> dict[str, Any]:
    payload = await image.read()
    try:
        pil = Image.open(io.BytesIO(payload)).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Cannot decode image: {exc}") from exc
    return model.predict(pil)


def resize_image(image: Image.Image, long_edge: int) -> Image.Image:
    width, height = image.size
    if width <= 0 or height <= 0:
        return image
    scale = long_edge / max(width, height)
    if scale >= 1:
        return image
    target = (max(1, round(width * scale)), max(1, round(height * scale)))
    return image.resize(target, Image.Resampling.BICUBIC)


def discover_lan_ips() -> list[str]:
    ips: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if is_lan_ip(ip):
                ips.add(ip)
    except Exception:
        pass

    # This UDP connect does not send packets; it asks the OS which local
    # interface would be used for ordinary LAN/WAN traffic.
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
            if is_lan_ip(ip):
                ips.add(ip)
    except Exception:
        pass

    return sorted(ips)


def is_lan_ip(ip: str) -> bool:
    return not (
        ip.startswith("127.")
        or ip.startswith("169.254.")
        or ip == "0.0.0.0"
    )


def extract_depth_array(output: Any) -> np.ndarray | None:
    if isinstance(output, dict):
        for key in ("predicted_depth", "depth"):
            if key in output:
                array = tensor_or_image_to_array(output[key])
                if array is not None:
                    return array
    return tensor_or_image_to_array(output)


def tensor_or_image_to_array(value: Any) -> np.ndarray | None:
    if hasattr(value, "detach"):
        value = value.detach().float().cpu().numpy()
    elif hasattr(value, "numpy"):
        value = value.numpy()
    elif isinstance(value, Image.Image):
        return np.asarray(value.convert("F"), dtype=np.float32)

    if isinstance(value, np.ndarray):
        array = np.asarray(value, dtype=np.float32)
        while array.ndim > 2:
            array = array[0]
        return array
    return None


def sanitize_depth(depth: np.ndarray) -> np.ndarray:
    while depth.ndim > 2:
        depth = depth[0]
    finite = np.isfinite(depth)
    if not finite.any():
        return np.zeros_like(depth, dtype=np.float32)
    median = float(np.nanmedian(depth[finite]))
    clean = np.where(finite, depth, median).astype(np.float32, copy=False)
    return np.maximum(clean, 0)


def encode_float32(depth: np.ndarray) -> str:
    contiguous = np.ascontiguousarray(depth.astype("<f4", copy=False))
    return base64.b64encode(contiguous.tobytes()).decode("ascii")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
