from __future__ import annotations

import base64
import io
import math
import os
import time
from dataclasses import dataclass
from typing import Any

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image


MODEL_ID = os.environ.get("MOGE_MODEL_ID", "Ruicheng/moge-2-vits-normal")
HOST = os.environ.get("MOGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("MOGE_PORT", "7862"))
LONG_EDGE = int(os.environ.get("MOGE_LONG_EDGE", "256"))
RESOLUTION_LEVEL = int(os.environ.get("MOGE_RESOLUTION_LEVEL", "5"))
USE_FP16 = os.environ.get("MOGE_USE_FP16", "auto").lower()


app = FastAPI(title="MoGe-2 Realtime Depth Backend")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@dataclass
class MoGeDepthModel:
    model_id: str
    model: Any | None = None
    torch: Any | None = None
    device: Any | None = None
    error: str | None = None

    def load(self) -> None:
        if self.model or self.error:
            return

        try:
            patch_numpy_legacy_aliases()

            import torch
            from moge.model.v2 import MoGeModel

            if torch.backends.mps.is_available():
                device = torch.device("mps")
            elif torch.cuda.is_available():
                device = torch.device("cuda")
            else:
                device = torch.device("cpu")

            self.torch = torch
            self.device = device
            self.model = MoGeModel.from_pretrained(self.model_id).to(device).eval()
        except Exception as exc:  # pragma: no cover - local ML stack dependent
            self.error = str(exc)

    def predict(self, image: Image.Image) -> dict[str, Any]:
        self.load()
        if not self.model or not self.torch or not self.device:
            raise HTTPException(status_code=503, detail=self.error or "MoGe-2 model is not loaded.")

        started_at = time.perf_counter()
        image = resize_image(image.convert("RGB"), LONG_EDGE)
        rgb = np.asarray(image, dtype=np.float32) / 255.0
        tensor = self.torch.from_numpy(rgb).permute(2, 0, 1).to(self.device)

        with self.torch.inference_mode():
            output = self.model.infer(
                tensor,
                resolution_level=RESOLUTION_LEVEL,
                use_fp16=should_use_fp16(self.device),
            )

        depth = tensor_to_numpy(output["depth"]).astype(np.float32, copy=False)
        mask = tensor_to_numpy(output.get("mask", np.ones_like(depth, dtype=bool))).astype(bool)
        intrinsics = tensor_to_numpy(output.get("intrinsics")) if "intrinsics" in output else None

        depth = sanitize_depth(depth, mask)
        fov_x, fov_y = intrinsics_to_fov(intrinsics)
        elapsed_ms = (time.perf_counter() - started_at) * 1000

        return {
            "width": int(depth.shape[1]),
            "height": int(depth.shape[0]),
            "depth_dtype": "float32",
            "depth_b64": encode_float32(depth),
            "mask_fraction": float(mask.mean()),
            "min": float(np.min(depth)),
            "max": float(np.max(depth)),
            "metric": True,
            "source": "moge-2-backend",
            "model": self.model_id,
            "device": str(self.device),
            "fov_x": fov_x,
            "fov_y": fov_y,
            "long_edge": LONG_EDGE,
            "resolution_level": RESOLUTION_LEVEL,
            "elapsed_ms": elapsed_ms,
        }


model = MoGeDepthModel(MODEL_ID)


@app.get("/health")
def health() -> dict[str, Any]:
    model.load()
    return {
        "ok": model.model is not None,
        "model": MODEL_ID,
        "device": str(model.device) if model.device else None,
        "metric_ready": model.model is not None,
        "error": model.error,
        "long_edge": LONG_EDGE,
        "resolution_level": RESOLUTION_LEVEL,
        "fp16": should_use_fp16(model.device) if model.device else False,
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


def should_use_fp16(device: Any | None) -> bool:
    if device is None:
        return False
    if USE_FP16 in {"1", "true", "yes", "on"}:
        return True
    if USE_FP16 in {"0", "false", "no", "off"}:
        return False
    return getattr(device, "type", "") == "cuda"


def patch_numpy_legacy_aliases() -> None:
    aliases = {
        "long": np.int_,
        "ulong": np.uint,
        "float": np.float64,
        "int": np.int_,
        "bool": np.bool_,
    }
    for name, value in aliases.items():
        if not hasattr(np, name):
            setattr(np, name, value)


def tensor_to_numpy(value: Any) -> np.ndarray:
    if hasattr(value, "detach"):
        return value.detach().float().cpu().numpy()
    return np.asarray(value)


def sanitize_depth(depth: np.ndarray, mask: np.ndarray) -> np.ndarray:
    finite = np.isfinite(depth) & mask
    if not finite.any():
        return np.zeros_like(depth, dtype=np.float32)
    median = float(np.nanmedian(depth[finite]))
    clean = np.where(finite, depth, median).astype(np.float32, copy=False)
    return np.maximum(clean, 0)


def encode_float32(depth: np.ndarray) -> str:
    contiguous = np.ascontiguousarray(depth.astype("<f4", copy=False))
    return base64.b64encode(contiguous.tobytes()).decode("ascii")


def intrinsics_to_fov(intrinsics: np.ndarray | None) -> tuple[float | None, float | None]:
    if intrinsics is None or intrinsics.shape != (3, 3):
        return None, None
    fx = float(intrinsics[0, 0])
    fy = float(intrinsics[1, 1])
    fov_x = math.degrees(2 * math.atan(0.5 / fx)) if fx > 0 else None
    fov_y = math.degrees(2 * math.atan(0.5 / fy)) if fy > 0 else None
    return fov_x, fov_y


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
