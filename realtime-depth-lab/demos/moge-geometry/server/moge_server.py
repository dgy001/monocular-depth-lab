from __future__ import annotations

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
LONG_EDGE = int(os.environ.get("MOGE_LONG_EDGE", "384"))
RESOLUTION_LEVEL = int(os.environ.get("MOGE_RESOLUTION_LEVEL", "6"))
POINT_TARGET = int(os.environ.get("MOGE_POINT_TARGET", "2600"))


app = FastAPI(title="MoGe-2 Geometry Adapter")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@dataclass
class MoGeGeometryModel:
    model_id: str
    model: Any | None = None
    torch: Any | None = None
    device: Any | None = None
    error: str | None = None

    def load(self) -> None:
        if self.model or self.error:
            return
        try:
            import torch
            patch_numpy_legacy_aliases()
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
        except Exception as exc:  # pragma: no cover - depends on local ML stack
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
                use_fp16=self.device.type == "cuda",
            )

        depth = tensor_to_numpy(output["depth"]).astype(np.float32)
        mask = tensor_to_numpy(output.get("mask", np.ones_like(depth, dtype=bool))).astype(bool)
        normal = tensor_to_numpy(output.get("normal")) if "normal" in output else None
        points = tensor_to_numpy(output.get("points")) if "points" in output else None
        intrinsics = tensor_to_numpy(output.get("intrinsics")) if "intrinsics" in output else None

        depth = sanitize_depth(depth, mask)
        normal_rgb = encode_normal(normal, depth.shape) if normal is not None else []
        point_sample = sample_points(points, mask, POINT_TARGET) if points is not None else []
        fov_x, fov_y = intrinsics_to_fov(intrinsics)

        return {
            "width": int(depth.shape[1]),
            "height": int(depth.shape[0]),
            "depth": depth.reshape(-1).tolist(),
            "normal_rgb": normal_rgb,
            "points_xyz": point_sample,
            "point_map_width": int(points.shape[1]) if points is not None else 0,
            "point_map_height": int(points.shape[0]) if points is not None else 0,
            "rendered_points": int(len(point_sample) // 3),
            "mask_fraction": float(mask.mean()),
            "min": float(np.min(depth)),
            "max": float(np.max(depth)),
            "metric": True,
            "source": "moge-2-backend",
            "model": self.model_id,
            "device": str(self.device),
            "fov_x": fov_x,
            "fov_y": fov_y,
            "intrinsics": intrinsics.tolist() if intrinsics is not None else None,
            "resolution_level": RESOLUTION_LEVEL,
            "elapsed_ms": (time.perf_counter() - started_at) * 1000,
        }


model = MoGeGeometryModel(MODEL_ID)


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
    }


@app.post("/predict")
async def predict(image: UploadFile = File(...)) -> dict[str, Any]:
    payload = await image.read()
    pil = Image.open(io.BytesIO(payload)).convert("RGB")
    return model.predict(pil)


def resize_image(image: Image.Image, long_edge: int) -> Image.Image:
    width, height = image.size
    scale = long_edge / max(width, height)
    if scale >= 1:
        return image
    target = (max(1, round(width * scale)), max(1, round(height * scale)))
    return image.resize(target, Image.Resampling.BICUBIC)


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
    clean = np.where(finite, depth, median).astype(np.float32)
    return np.maximum(clean, 0)


def encode_normal(normal: np.ndarray, shape: tuple[int, int]) -> list[int]:
    if normal.shape[:2] != shape:
        return []
    rgb = np.clip((normal.astype(np.float32) * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    return rgb.reshape(-1).tolist()


def sample_points(points: np.ndarray, mask: np.ndarray, target: int) -> list[float]:
    height, width = points.shape[:2]
    stride = max(1, int(math.sqrt((height * width) / max(1, target))))
    sampled = points[::stride, ::stride, :]
    sampled_mask = mask[::stride, ::stride]
    finite = np.isfinite(sampled).all(axis=2) & sampled_mask
    if not finite.any():
        return []
    selected = sampled[finite].astype(np.float32)
    if selected.shape[0] > target:
        step = max(1, selected.shape[0] // target)
        selected = selected[::step][:target]
    return selected.reshape(-1).tolist()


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
