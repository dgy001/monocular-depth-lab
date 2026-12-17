from __future__ import annotations

import io
import math
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image


ROOT = Path(__file__).resolve().parents[3]
DA3_REPO_DIR = Path(os.environ.get("DA3_REPO_DIR", ROOT / ".models" / "Depth-Anything-3"))
MODEL_ID = os.environ.get("DA3_MODEL_ID", "depth-anything/DA3-SMALL")
HOST = os.environ.get("DA3_HOST", "127.0.0.1")
PORT = int(os.environ.get("DA3_PORT", "7864"))
PROCESS_RES = int(os.environ.get("DA3_PROCESS_RES", "392"))
LONG_EDGE = int(os.environ.get("DA3_LONG_EDGE", "640"))
POINT_TARGET = int(os.environ.get("DA3_POINT_TARGET", "2200"))


app = FastAPI(title="Depth Anything 3 Adapter")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@dataclass
class DepthAnything3Model:
    model_id: str
    model: Any | None = None
    torch: Any | None = None
    device: str | None = None
    error: str | None = None

    def load(self) -> None:
        if self.model or self.error:
            return
        try:
            da3_src = DA3_REPO_DIR / "src"
            if da3_src.exists() and str(da3_src) not in sys.path:
                sys.path.insert(0, str(da3_src))

            import torch
            patch_numpy_legacy_aliases()
            from depth_anything_3.api import DepthAnything3

            if torch.backends.mps.is_available():
                device = "mps"
            elif torch.cuda.is_available():
                device = "cuda"
            else:
                device = "cpu"
            self.torch = torch
            self.device = device
            self.model = DepthAnything3.from_pretrained(self.model_id).to(device).eval()
        except Exception as exc:  # pragma: no cover - depends on local ML stack
            self.error = str(exc)

    def predict(self, image: Image.Image) -> dict[str, Any]:
        self.load()
        if not self.model or not self.torch or not self.device:
            raise HTTPException(status_code=503, detail=self.error or "Depth Anything 3 model is not loaded.")

        image = resize_image(image.convert("RGB"), LONG_EDGE)
        started_at = time.perf_counter()
        with self.torch.inference_mode():
            prediction = self.model.inference(
                [image],
                process_res=PROCESS_RES,
                process_res_method="upper_bound_resize",
            )
        elapsed_ms = (time.perf_counter() - started_at) * 1000

        depth = first_array(prediction, "depth")
        if depth is None:
            raise HTTPException(status_code=500, detail="Depth Anything 3 returned no depth.")
        depth = sanitize(depth.astype(np.float32))
        conf = first_array(prediction, "conf")
        confidence = encode_confidence(conf, depth.shape)
        intrinsics = first_matrix(prediction, "intrinsics")
        extrinsics = first_matrix(prediction, "extrinsics")
        points = sample_points(depth, intrinsics, extrinsics, POINT_TARGET)
        fov_x, fov_y = intrinsics_to_fov(intrinsics, depth.shape)

        return {
            "width": int(depth.shape[1]),
            "height": int(depth.shape[0]),
            "depth": depth.reshape(-1).tolist(),
            "confidence": confidence,
            "points_xyz": points,
            "rendered_points": int(len(points) // 3),
            "min": float(np.min(depth)),
            "max": float(np.max(depth)),
            "metric": False,
            "unit": "relative",
            "source": "depth-anything-3-backend",
            "model": self.model_id,
            "device": self.device,
            "fov_x": fov_x,
            "fov_y": fov_y,
            "intrinsics": intrinsics.reshape(-1).tolist() if intrinsics is not None else None,
            "extrinsics": extrinsics.reshape(-1).tolist() if extrinsics is not None else None,
            "process_res": PROCESS_RES,
            "elapsed_ms": elapsed_ms,
        }


model = DepthAnything3Model(MODEL_ID)


@app.get("/health")
def health() -> dict[str, Any]:
    model.load()
    return {
        "ok": model.model is not None,
        "model": MODEL_ID,
        "device": model.device,
        "metric_ready": False,
        "geometry_ready": model.model is not None,
        "repo_dir": str(DA3_REPO_DIR),
        "error": model.error,
        "process_res": PROCESS_RES,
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


def first_array(prediction: Any, name: str) -> np.ndarray | None:
    value = getattr(prediction, name, None)
    if value is None and isinstance(prediction, dict):
        value = prediction.get(name)
    if value is None:
        return None
    if isinstance(value, (list, tuple)):
        value = value[0]
    return to_numpy(value)


def first_matrix(prediction: Any, name: str) -> np.ndarray | None:
    array = first_array(prediction, name)
    if array is None:
        return None
    array = np.asarray(array, dtype=np.float32)
    while array.ndim > 2:
        if array.shape[0] == 0:
            return None
        array = array[0]
    if array.shape == (4, 4):
        return array[:3, :4]
    if array.shape == (3, 3) or array.shape == (3, 4):
        return array
    return None


def to_numpy(value: Any) -> np.ndarray | None:
    if hasattr(value, "detach"):
        value = value.detach().float().cpu().numpy()
    elif hasattr(value, "numpy"):
        value = value.numpy()
    if isinstance(value, Image.Image):
        return np.asarray(value, dtype=np.float32)
    if isinstance(value, np.ndarray):
        return np.asarray(value, dtype=np.float32)
    return None


def sanitize(depth: np.ndarray) -> np.ndarray:
    while depth.ndim > 2:
        depth = depth[0]
    finite = np.isfinite(depth)
    if not finite.any():
        return np.zeros_like(depth, dtype=np.float32)
    median = float(np.nanmedian(depth[finite]))
    return np.where(finite, depth, median).astype(np.float32)


def encode_confidence(conf: np.ndarray | None, shape: tuple[int, int]) -> list[int]:
    if conf is None:
        return []
    conf = sanitize(np.asarray(conf, dtype=np.float32))
    if conf.shape != shape:
        return []
    min_value = float(np.min(conf))
    span = max(1e-6, float(np.max(conf)) - min_value)
    encoded = np.clip((conf - min_value) / span * 255.0, 0, 255).astype(np.uint8)
    return encoded.reshape(-1).tolist()


def sample_points(
    depth: np.ndarray,
    intrinsics: np.ndarray | None,
    extrinsics: np.ndarray | None,
    target: int,
) -> list[float]:
    if intrinsics is None:
        return []
    height, width = depth.shape
    fx, fy, cx, cy = normalize_intrinsics(intrinsics, width, height)
    stride = max(1, int(math.sqrt((height * width) / max(1, target))))
    ys, xs = np.mgrid[0:height:stride, 0:width:stride].astype(np.float32)
    z = depth[0:height:stride, 0:width:stride].astype(np.float32)
    points = np.stack(((xs - cx) / fx * z, (ys - cy) / fy * z, z), axis=-1)
    finite = np.isfinite(points).all(axis=2)
    points = points[finite]
    if extrinsics is not None:
        pose = np.eye(4, dtype=np.float32)
        pose[:3, :4] = extrinsics.astype(np.float32)
        try:
            c2w = np.linalg.inv(pose)
            points_h = np.concatenate([points, np.ones((points.shape[0], 1), dtype=np.float32)], axis=1)
            points = (points_h @ c2w.T)[:, :3]
        except np.linalg.LinAlgError:
            pass
    if points.shape[0] > target:
        step = max(1, points.shape[0] // target)
        points = points[::step][:target]
    return points.astype(np.float32).reshape(-1).tolist()


def normalize_intrinsics(intrinsics: np.ndarray, width: int, height: int) -> tuple[float, float, float, float]:
    fx = float(intrinsics[0, 0])
    fy = float(intrinsics[1, 1])
    cx = float(intrinsics[0, 2])
    cy = float(intrinsics[1, 2])
    if fx < 10 and fy < 10:
        fx *= width
        fy *= height
        cx *= width
        cy *= height
    return max(1e-6, fx), max(1e-6, fy), cx, cy


def intrinsics_to_fov(intrinsics: np.ndarray | None, shape: tuple[int, int]) -> tuple[float | None, float | None]:
    if intrinsics is None:
        return None, None
    height, width = shape
    fx, fy, _, _ = normalize_intrinsics(intrinsics, width, height)
    return math.degrees(2 * math.atan(width / (2 * fx))), math.degrees(2 * math.atan(height / (2 * fy)))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
