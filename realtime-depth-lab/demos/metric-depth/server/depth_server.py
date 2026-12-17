from __future__ import annotations

import io
import os
from dataclasses import dataclass
from typing import Any, TypedDict

import numpy as np
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image

HOST = os.environ.get("METRIC_DEPTH_HOST", "127.0.0.1")
PORT = int(os.environ.get("METRIC_DEPTH_PORT", "7861"))
DEFAULT_ADAPTER = os.environ.get("METRIC_DEPTH_ADAPTER", "depthpro")
DEFAULT_DEPTH_ANYTHING_MODEL = os.environ.get(
    "METRIC_DEPTH_MODEL_ID",
    "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf",
)
DEFAULT_DEPTH_PRO_MODEL = os.environ.get("METRIC_DEPTH_DEPTHPRO_MODEL_ID", "apple/DepthPro-hf")


def _normalize_adapter(raw: str) -> str:
    adapter = (raw or "").strip().lower()
    if not adapter:
        return DEFAULT_ADAPTER
    if adapter in {"depthpro", "depth-pro", "depth_pro", "depth-pro-hf"}:
        return "depthpro"
    if adapter in {"depthanything", "depth-anything", "depth-anything-v2", "depthanythingv2", "metric"}:
        return "depthanything"
    if adapter in {"custom", "metric-transformer"}:
        return "custom"
    return adapter


def resolve_model_id(adapter: str, model_id: str | None) -> str:
    if model_id:
        return model_id.strip()
    if adapter == "depthpro":
        return DEFAULT_DEPTH_PRO_MODEL
    if adapter == "depthanything":
        return DEFAULT_DEPTH_ANYTHING_MODEL
    raise ValueError(f"Unsupported metric adapter '{adapter}'. Start backend with METRIC_DEPTH_ADAPTER or send adapter/model_id explicitly.")


class HealthInfo(TypedDict):
    ok: bool
    adapter: str
    model: str
    metric_ready: bool
    error: str | None


@dataclass
class MetricModel:
    adapter: str
    model_id: str
    pipe: Any | None = None
    error: str | None = None

    def load(self) -> None:
        if self.pipe or self.error:
            return
        try:
            import torch
            from transformers import pipeline

            device = "mps" if torch.backends.mps.is_available() else "cpu"
            self.pipe = pipeline("depth-estimation", model=self.model_id, device=device)
        except Exception as exc:  # pragma: no cover - depends on local ML stack
            self.error = str(exc)

    def predict(self, image: Image.Image) -> dict[str, Any]:
        self.load()
        if not self.pipe:
            return fallback_depth(image, self.model_id, self.error)

        output = self.pipe(image)
        depth = extract_depth_array(output)
        if depth is None:
            return fallback_depth(image, self.model_id, "model returned unsupported depth format")

        depth = resize_depth(depth, 256)
        finite = np.isfinite(depth)
        if not finite.any():
            return fallback_depth(image, self.model_id, "model returned non-finite depth")

        depth = np.where(finite, depth, np.nanmedian(depth[finite])).astype(np.float32)
        return {
            "width": int(depth.shape[1]),
            "height": int(depth.shape[0]),
            "depth": depth.reshape(-1).tolist(),
            "min": float(np.min(depth)),
            "max": float(np.max(depth)),
            "metric": True,
            "model": self.model_id,
            "adapter": self.adapter,
            "fov": None,
        }


MODEL_CACHE: dict[str, MetricModel] = {}


app = FastAPI(title="Metric Depth Adapter")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_model(adapter: str, model_id: str) -> MetricModel:
    normalized_adapter = _normalize_adapter(adapter)
    resolved_model_id = resolve_model_id(normalized_adapter, model_id)
    key = f"{normalized_adapter}:{resolved_model_id}"
    model = MODEL_CACHE.get(key)
    if model is None:
        model = MetricModel(adapter=normalized_adapter, model_id=resolved_model_id)
        MODEL_CACHE[key] = model
    else:
        model.error = None
    model.load()
    return model


@app.get("/health")
def health() -> HealthInfo:
    adapter = _normalize_adapter(DEFAULT_ADAPTER)
    resolved_model_id = resolve_model_id(adapter, None)
    model = get_model(adapter, resolved_model_id)
    return {
        "ok": True,
        "adapter": adapter,
        "model": model.model_id,
        "metric_ready": model.pipe is not None,
        "error": model.error,
    }


@app.post("/predict")
async def predict(
    image: UploadFile = File(...),
    adapter: str = Form(DEFAULT_ADAPTER),
    model_id: str = Form(""),
) -> dict[str, Any]:
    payload = await image.read()
    pil = Image.open(io.BytesIO(payload)).convert("RGB")
    request_model = get_model(adapter, model_id)
    return request_model.predict(pil)


def extract_depth_array(output: Any) -> np.ndarray | None:
    if isinstance(output, dict):
        for key in ("predicted_depth", "depth"):
            if key in output:
                value = output[key]
                array = tensor_or_image_to_array(value)
                if array is not None:
                    return array
    return tensor_or_image_to_array(output)


def tensor_or_image_to_array(value: Any) -> np.ndarray | None:
    if hasattr(value, "detach"):
        value = value.detach().cpu().numpy()
    elif isinstance(value, Image.Image):
        value = np.asarray(value.convert("L"), dtype=np.float32)
        return value
    elif hasattr(value, "numpy"):
        value = value.numpy()

    if isinstance(value, np.ndarray):
        array = np.asarray(value, dtype=np.float32)
        while array.ndim > 2:
            array = array[0]
        return array
    return None


def resize_depth(depth: np.ndarray, long_edge: int) -> np.ndarray:
    height, width = depth.shape
    scale = long_edge / max(width, height)
    target = (max(1, int(width * scale)), max(1, int(height * scale)))
    image = Image.fromarray(depth.astype(np.float32), mode="F")
    return np.asarray(image.resize(target, Image.Resampling.BILINEAR), dtype=np.float32)


def fallback_depth(image: Image.Image, model_id: str, error: str | None) -> dict[str, Any]:
    small = image.resize((256, max(1, int(256 * image.height / image.width))))
    rgb = np.asarray(small, dtype=np.float32) / 255.0
    luma = rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722
    yy = np.linspace(0, 1, luma.shape[0], dtype=np.float32)[:, None]
    xx = np.linspace(-1, 1, luma.shape[1], dtype=np.float32)[None, :]
    relative = (1 - yy) * 0.52 + (1 - np.abs(xx)) * 0.16 + (1 - luma) * 0.32
    preview_meters = 8.0 - relative * 7.4
    return {
        "width": int(preview_meters.shape[1]),
        "height": int(preview_meters.shape[0]),
        "depth": preview_meters.astype(np.float32).reshape(-1).tolist(),
        "min": float(np.min(preview_meters)),
        "max": float(np.max(preview_meters)),
        "metric": False,
        "model": model_id,
        "error": error,
        "fov": None,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
