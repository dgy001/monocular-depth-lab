from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Iterable, Optional, Sequence, Tuple

import numpy as np


@dataclass(frozen=True)
class CalibrationPoint:
    pixel: Tuple[int, int]
    raw_depth_m: float
    actual_depth_m: float


@dataclass(frozen=True)
class TwoPointCalibration:
    scale: float = 1.0
    bias: float = 0.0
    points: Tuple[CalibrationPoint, CalibrationPoint] | Tuple[()] = ()
    created_at: str = ""

    @property
    def enabled(self) -> bool:
        return bool(self.points)

    def apply(self, depth_m: np.ndarray | float) -> np.ndarray | float:
        corrected = np.asarray(depth_m, dtype=np.float32) * self.scale + self.bias
        corrected = np.maximum(corrected, 0.01)
        if np.isscalar(depth_m):
            return float(corrected)
        return corrected

    def label(self) -> str:
        if not self.enabled:
            return "calibration: off"
        return f"calibration: y={self.scale:.3f}x{self.bias:+.3f}m"

    @classmethod
    def fit(cls, first: CalibrationPoint, second: CalibrationPoint) -> "TwoPointCalibration":
        raw_delta = second.raw_depth_m - first.raw_depth_m
        if abs(raw_delta) < 1e-4:
            raise ValueError("Two calibration points must have different raw depth values.")
        scale = (second.actual_depth_m - first.actual_depth_m) / raw_delta
        bias = first.actual_depth_m - scale * first.raw_depth_m
        if not np.isfinite(scale) or not np.isfinite(bias):
            raise ValueError("Calibration produced non-finite scale or bias.")
        return cls(
            scale=float(scale),
            bias=float(bias),
            points=(first, second),
            created_at=datetime.now(timezone.utc).isoformat(),
        )

    @classmethod
    def load(cls, path: Path) -> "TwoPointCalibration":
        if not path.exists():
            return cls()
        data = json.loads(path.read_text(encoding="utf-8"))
        points = tuple(
            CalibrationPoint(
                pixel=tuple(item["pixel"]),
                raw_depth_m=float(item["raw_depth_m"]),
                actual_depth_m=float(item["actual_depth_m"]),
            )
            for item in data.get("points", [])
        )
        if len(points) != 2:
            return cls(scale=float(data.get("scale", 1.0)), bias=float(data.get("bias", 0.0)))
        return cls(
            scale=float(data["scale"]),
            bias=float(data["bias"]),
            points=(points[0], points[1]),
            created_at=str(data.get("created_at", "")),
        )

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = asdict(self)
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def finite_depth_values(depth_m: np.ndarray) -> np.ndarray:
    values = depth_m[np.isfinite(depth_m)]
    return values[values > 0]


def median_depth_around(
    depth_m: np.ndarray,
    pixel: Tuple[int, int],
    radius_px: int,
) -> Optional[float]:
    x, y = pixel
    height, width = depth_m.shape[:2]
    x0 = max(0, x - radius_px)
    x1 = min(width, x + radius_px + 1)
    y0 = max(0, y - radius_px)
    y1 = min(height, y + radius_px + 1)
    values = finite_depth_values(depth_m[y0:y1, x0:x1])
    if values.size == 0:
        return None
    return float(np.median(values))


def center_roi(shape: Sequence[int], fraction: float) -> Tuple[int, int, int, int]:
    if not 0 < fraction <= 1:
        raise ValueError("fraction must be in (0, 1].")
    height, width = int(shape[0]), int(shape[1])
    roi_w = max(1, int(round(width * fraction)))
    roi_h = max(1, int(round(height * fraction)))
    x0 = (width - roi_w) // 2
    y0 = (height - roi_h) // 2
    return x0, y0, x0 + roi_w, y0 + roi_h


def percentile_depth_in_roi(
    depth_m: np.ndarray,
    roi: Tuple[int, int, int, int],
    percentile: float = 10.0,
) -> Optional[float]:
    x0, y0, x1, y1 = roi
    values = finite_depth_values(depth_m[y0:y1, x0:x1])
    if values.size == 0:
        return None
    return float(np.percentile(values, percentile))


def near_fraction_in_roi(
    depth_m: np.ndarray,
    roi: Tuple[int, int, int, int],
    threshold_m: float,
) -> Optional[float]:
    x0, y0, x1, y1 = roi
    values = finite_depth_values(depth_m[y0:y1, x0:x1])
    if values.size == 0:
        return None
    return float(np.count_nonzero(values <= threshold_m) / values.size)


def parse_positive_float(value: str) -> float:
    parsed = float(value)
    if not np.isfinite(parsed) or parsed <= 0:
        raise ValueError("Distance must be a positive finite number.")
    return parsed


def format_distance(distance_m: Optional[float]) -> str:
    if distance_m is None:
        return "--"
    if distance_m < 10:
        return f"{distance_m:.2f} m"
    return f"{distance_m:.1f} m"


def pairwise_pixels(points: Iterable[Tuple[int, int]]) -> Tuple[Tuple[int, int], Tuple[int, int]]:
    items = tuple(points)
    if len(items) != 2:
        raise ValueError("Exactly two points are required.")
    return items[0], items[1]
