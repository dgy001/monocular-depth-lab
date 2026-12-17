from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from time import perf_counter
from typing import Optional

import numpy as np


@dataclass(frozen=True)
class DepthPrediction:
    depth_m: np.ndarray
    focal_length_px: Optional[float]
    inference_ms: float


def choose_torch_device(requested: str = "auto") -> str:
    import torch

    if requested != "auto":
        return requested
    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def default_checkpoint_candidates(root: Path) -> list[Path]:
    return [
        root / "checkpoints" / "depth_pro.pt",
        root / "vendor" / "ml-depth-pro" / "checkpoints" / "depth_pro.pt",
        Path.cwd() / "checkpoints" / "depth_pro.pt",
    ]


def resolve_checkpoint(root: Path, checkpoint: Optional[str]) -> Path:
    if checkpoint:
        path = Path(checkpoint).expanduser()
        if path.exists():
            return path
        raise FileNotFoundError(f"Depth Pro checkpoint not found: {path}")
    for candidate in default_checkpoint_candidates(root):
        if candidate.exists():
            return candidate
    formatted = "\n".join(f"  - {candidate}" for candidate in default_checkpoint_candidates(root))
    raise FileNotFoundError(
        "Depth Pro checkpoint was not found. Run scripts/setup.sh or pass --checkpoint.\n"
        f"Checked:\n{formatted}"
    )


class DepthProEstimator:
    def __init__(
        self,
        checkpoint: Path,
        device: str = "auto",
        focal_length_px: Optional[float] = None,
    ) -> None:
        import torch
        import depth_pro
        from depth_pro.depth_pro import DEFAULT_MONODEPTH_CONFIG_DICT, DepthProConfig

        self.torch = torch
        self.depth_pro = depth_pro
        self.device_name = choose_torch_device(device)
        self.device = torch.device(self.device_name)
        self.focal_length_px = focal_length_px

        base = DEFAULT_MONODEPTH_CONFIG_DICT
        config = DepthProConfig(
            patch_encoder_preset=base.patch_encoder_preset,
            image_encoder_preset=base.image_encoder_preset,
            decoder_features=base.decoder_features,
            checkpoint_uri=str(checkpoint),
            fov_encoder_preset=base.fov_encoder_preset,
            use_fov_head=base.use_fov_head,
        )

        self.model, self.transform = depth_pro.create_model_and_transforms(
            config=config,
            device=self.device,
            precision=torch.float32,
        )
        self.model.eval()

    def infer_bgr(self, frame_bgr: np.ndarray) -> DepthPrediction:
        from PIL import Image

        rgb = frame_bgr[:, :, ::-1]
        image = Image.fromarray(rgb)
        tensor = self.transform(image)
        f_px = None
        if self.focal_length_px is not None:
            f_px = self.torch.tensor(self.focal_length_px, device=self.device)

        start = perf_counter()
        with self.torch.inference_mode():
            prediction = self.model.infer(tensor, f_px=f_px)
        elapsed_ms = (perf_counter() - start) * 1000.0

        depth = prediction["depth"].detach().to("cpu").float().numpy()
        focal = prediction.get("focallength_px")
        focal_value = None if focal is None else float(focal.detach().to("cpu").item())
        return DepthPrediction(depth_m=depth, focal_length_px=focal_value, inference_ms=elapsed_ms)

