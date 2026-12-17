from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
import queue
import threading
from time import monotonic, perf_counter, sleep
from typing import Optional

import numpy as np

from .calibration import (
    CalibrationPoint,
    TwoPointCalibration,
    center_roi,
    format_distance,
    median_depth_around,
    near_fraction_in_roi,
    parse_positive_float,
    percentile_depth_in_roi,
)
from .depthpro_runner import DepthPrediction, DepthProEstimator, resolve_checkpoint


APP_TITLE = "Depth Heatmap Camera"


@dataclass
class SharedDepthState:
    prediction: Optional[DepthPrediction] = None
    fps: float = 0.0
    error: Optional[str] = None


def project_root() -> Path:
    return Path(__file__).resolve().parents[2]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=APP_TITLE)
    parser.add_argument("--camera", type=int, default=0, help="OpenCV camera index.")
    parser.add_argument("--width", type=int, default=1280, help="Camera capture width.")
    parser.add_argument("--height", type=int, default=720, help="Camera capture height.")
    parser.add_argument("--camera-fps", type=float, default=30.0, help="Requested camera FPS.")
    parser.add_argument("--checkpoint", type=str, default=None, help="Path to depth_pro.pt.")
    parser.add_argument(
        "--device",
        type=str,
        default="auto",
        help="auto, cpu, mps, cuda, cuda:0, ...",
    )
    parser.add_argument("--focal-length-px", type=float, default=None)
    parser.add_argument(
        "--warn-distance",
        type=float,
        default=2.0,
        help="Warning threshold in meters.",
    )
    parser.add_argument("--warning-area", type=float, default=0.75, help="Centered area fraction.")
    parser.add_argument("--warning-percentile", type=float, default=5.0)
    parser.add_argument(
        "--warning-min-ratio",
        type=float,
        default=0.005,
        help="Minimum valid pixel ratio inside the warning area that must be <= warn distance.",
    )
    parser.add_argument("--target-infer-fps", type=float, default=15.0)
    parser.add_argument(
        "--center-radius",
        type=int,
        default=8,
        help="Center distance median radius.",
    )
    parser.add_argument("--opacity", type=float, default=0.45, help="Heatmap opacity.")
    parser.add_argument(
        "--max-depth",
        type=float,
        default=8.0,
        help="Depth visualization far bound.",
    )
    parser.add_argument("--calibration", type=Path, default=project_root() / "calibration.json")
    return parser


def open_camera(args: argparse.Namespace):
    import cv2

    cap = cv2.VideoCapture(args.camera)
    if not cap.isOpened():
        raise RuntimeError(f"Could not open camera index {args.camera}.")
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, args.width)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, args.height)
    cap.set(cv2.CAP_PROP_FPS, args.camera_fps)
    return cap


def draw_text(
    image: np.ndarray,
    text: str,
    origin: tuple[int, int],
    color: tuple[int, int, int] = (255, 255, 255),
    scale: float = 0.72,
    thickness: int = 2,
) -> None:
    import cv2

    x, y = origin
    cv2.putText(
        image,
        text,
        (x + 1, y + 1),
        cv2.FONT_HERSHEY_SIMPLEX,
        scale,
        (0, 0, 0),
        thickness + 2,
    )
    cv2.putText(image, text, origin, cv2.FONT_HERSHEY_SIMPLEX, scale, color, thickness)


def depth_to_heatmap(depth_m: np.ndarray, max_depth_m: float) -> np.ndarray:
    import cv2

    clipped = np.clip(depth_m, 0.05, max_depth_m)
    nearness = 1.0 - ((clipped - 0.05) / max(max_depth_m - 0.05, 1e-3))
    nearness[~np.isfinite(nearness)] = 0
    gray = np.uint8(np.clip(nearness * 255.0, 0, 255))
    return cv2.applyColorMap(gray, cv2.COLORMAP_TURBO)


def resize_depth(depth_m: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    import cv2

    height, width = shape
    if depth_m.shape[:2] == (height, width):
        return depth_m
    return cv2.resize(depth_m, (width, height), interpolation=cv2.INTER_LINEAR)


def overlay_depth(
    frame_bgr: np.ndarray,
    depth_m: Optional[np.ndarray],
    opacity: float,
    max_depth_m: float,
) -> np.ndarray:
    import cv2

    if depth_m is None:
        return frame_bgr.copy()
    resized = resize_depth(depth_m, frame_bgr.shape[:2])
    heatmap = depth_to_heatmap(resized, max_depth_m)
    return cv2.addWeighted(frame_bgr, 1.0 - opacity, heatmap, opacity, 0)


def inference_worker(
    estimator: DepthProEstimator,
    frame_queue: "queue.Queue[np.ndarray]",
    state: SharedDepthState,
    stop_event: threading.Event,
    target_fps: float,
) -> None:
    min_interval = 0.0 if target_fps <= 0 else 1.0 / target_fps
    last_start = 0.0
    smoothed_fps = 0.0

    while not stop_event.is_set():
        try:
            frame = frame_queue.get(timeout=0.1)
        except queue.Empty:
            continue

        while True:
            try:
                frame = frame_queue.get_nowait()
            except queue.Empty:
                break

        wait = min_interval - (monotonic() - last_start)
        if wait > 0:
            sleep(wait)
        last_start = monotonic()

        try:
            prediction = estimator.infer_bgr(frame)
            instant_fps = 1000.0 / prediction.inference_ms if prediction.inference_ms > 0 else 0.0
            smoothed_fps = (
                instant_fps if smoothed_fps == 0 else smoothed_fps * 0.85 + instant_fps * 0.15
            )
            state.prediction = prediction
            state.fps = smoothed_fps
            state.error = None
        except Exception as exc:  # pragma: no cover - defensive runtime surface
            state.error = str(exc)
            sleep(0.5)


def put_latest_frame(frame_queue: "queue.Queue[np.ndarray]", frame: np.ndarray) -> None:
    try:
        frame_queue.put_nowait(frame.copy())
    except queue.Full:
        try:
            frame_queue.get_nowait()
        except queue.Empty:
            pass
        frame_queue.put_nowait(frame.copy())


def request_distance(label: str) -> float:
    while True:
        raw = input(f"{label} actual distance to camera (meters): ").strip()
        try:
            return parse_positive_float(raw)
        except ValueError as exc:
            print(f"Invalid distance: {exc}")


def collect_calibration_points(window_name: str, frame: np.ndarray) -> list[tuple[int, int]]:
    import cv2

    points: list[tuple[int, int]] = []
    preview = frame.copy()

    def on_mouse(event, x, y, _flags, _param) -> None:
        if event != cv2.EVENT_LBUTTONDOWN or len(points) >= 2:
            return
        points.append((x, y))

    cv2.setMouseCallback(window_name, on_mouse)
    while len(points) < 2:
        preview = frame.copy()
        for index, point in enumerate(points, start=1):
            cv2.circle(preview, point, 7, (0, 255, 255), -1)
            draw_text(preview, str(index), (point[0] + 10, point[1] - 10), (0, 255, 255))
        draw_text(
            preview,
            "Calibration: click two points, then enter distances in terminal",
            (24, 36),
        )
        cv2.imshow(window_name, preview)
        key = cv2.waitKey(20) & 0xFF
        if key in (27, ord("q")):
            points.clear()
            break
    cv2.setMouseCallback(window_name, lambda *args: None)
    return points


def run_calibration(
    window_name: str,
    frame: np.ndarray,
    depth_m: Optional[np.ndarray],
    calibration_path: Path,
) -> TwoPointCalibration:
    if depth_m is None:
        print("No depth prediction is available yet; wait for the first depth frame.")
        return TwoPointCalibration.load(calibration_path)

    points = collect_calibration_points(window_name, frame)
    if len(points) != 2:
        print("Calibration cancelled.")
        return TwoPointCalibration.load(calibration_path)

    resized_depth = resize_depth(depth_m, frame.shape[:2])
    calibration_points: list[CalibrationPoint] = []
    for index, pixel in enumerate(points, start=1):
        raw_depth = median_depth_around(resized_depth, pixel, radius_px=5)
        if raw_depth is None:
            print(f"Point {index} has no valid raw depth; calibration cancelled.")
            return TwoPointCalibration.load(calibration_path)
        actual = request_distance(f"Point {index}")
        calibration_points.append(
            CalibrationPoint(pixel=pixel, raw_depth_m=raw_depth, actual_depth_m=actual)
        )

    calibration = TwoPointCalibration.fit(calibration_points[0], calibration_points[1])
    calibration.save(calibration_path)
    print(f"Saved calibration to {calibration_path}: {calibration.label()}")
    return calibration


def render_frame(
    frame: np.ndarray,
    state: SharedDepthState,
    calibration: TwoPointCalibration,
    args: argparse.Namespace,
    render_fps: float,
    beep_state: dict[str, float],
) -> np.ndarray:
    import cv2

    raw_depth = None if state.prediction is None else state.prediction.depth_m
    corrected_depth = (
        None if raw_depth is None else calibration.apply(resize_depth(raw_depth, frame.shape[:2]))
    )
    output = overlay_depth(frame, corrected_depth, args.opacity, args.max_depth)

    height, width = frame.shape[:2]
    center = (width // 2, height // 2)
    roi = center_roi((height, width), args.warning_area)
    center_distance = (
        None
        if corrected_depth is None
        else median_depth_around(corrected_depth, center, args.center_radius)
    )
    warning_distance = (
        None
        if corrected_depth is None
        else percentile_depth_in_roi(corrected_depth, roi, args.warning_percentile)
    )
    warning_ratio = (
        None
        if corrected_depth is None
        else near_fraction_in_roi(corrected_depth, roi, args.warn_distance)
    )
    warning = warning_ratio is not None and warning_ratio >= args.warning_min_ratio

    color = (0, 0, 255) if warning else (0, 220, 120)
    cv2.rectangle(output, (roi[0], roi[1]), (roi[2], roi[3]), color, 2)
    cv2.drawMarker(
        output,
        center,
        (255, 255, 255),
        markerType=cv2.MARKER_CROSS,
        markerSize=24,
        thickness=2,
    )
    cv2.circle(output, center, max(2, args.center_radius), (255, 255, 255), 1)

    if warning:
        cv2.rectangle(output, (0, 0), (width - 1, height - 1), (0, 0, 255), 8)
        now = monotonic()
        if now - beep_state.get("last_beep", 0.0) > 0.8:
            print("\a", end="", flush=True)
            beep_state["last_beep"] = now

    y = 34
    draw_text(output, f"center: {format_distance(center_distance)}", (24, y), (255, 255, 255))
    y += 30
    draw_text(
        output,
        (
            f"zone p{args.warning_percentile:g}: {format_distance(warning_distance)}  "
            f"near: {0.0 if warning_ratio is None else warning_ratio * 100:.1f}% "
            f"/ warn <= {args.warn_distance:.2f} m"
        ),
        (24, y),
        color,
    )
    y += 30
    if state.prediction is None:
        draw_text(output, "depth: loading", (24, y), (0, 255, 255))
    else:
        draw_text(
            output,
            f"depth FPS: {state.fps:.1f}  render FPS: {render_fps:.1f}  "
            f"infer: {state.prediction.inference_ms:.0f} ms",
            (24, y),
            (255, 255, 255),
        )
    y += 30
    draw_text(output, calibration.label(), (24, y), (220, 220, 220), scale=0.62, thickness=1)
    if state.error:
        draw_text(
            output,
            f"depth error: {state.error[:90]}",
            (24, height - 26),
            (0, 0, 255),
            scale=0.62,
        )
    elif warning:
        draw_text(
            output,
            "WARNING: object inside center zone is too close",
            (24, height - 26),
            (0, 0, 255),
        )
    else:
        draw_text(
            output,
            "c calibrate  r reset  [/] opacity  -/= depth range  q quit",
            (24, height - 26),
            (220, 220, 220),
            scale=0.58,
            thickness=1,
        )

    return output


def run(args: argparse.Namespace) -> None:
    import cv2

    root = project_root()
    checkpoint = resolve_checkpoint(root, args.checkpoint)
    calibration = TwoPointCalibration.load(args.calibration)

    print(f"Loading Depth Pro checkpoint: {checkpoint}")
    estimator = DepthProEstimator(
        checkpoint=checkpoint,
        device=args.device,
        focal_length_px=args.focal_length_px,
    )
    print(f"Depth Pro device: {estimator.device_name}")
    print(calibration.label())

    cap = open_camera(args)
    frame_queue: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=1)
    state = SharedDepthState()
    stop_event = threading.Event()
    worker = threading.Thread(
        target=inference_worker,
        args=(estimator, frame_queue, state, stop_event, args.target_infer_fps),
        daemon=True,
    )
    worker.start()

    cv2.namedWindow(APP_TITLE, cv2.WINDOW_NORMAL)
    render_fps = 0.0
    last_render = perf_counter()
    beep_state: dict[str, float] = {}

    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                raise RuntimeError("Camera read failed.")
            put_latest_frame(frame_queue, frame)

            now = perf_counter()
            dt = now - last_render
            last_render = now
            instant_render_fps = 1.0 / dt if dt > 0 else 0.0
            render_fps = (
                instant_render_fps
                if render_fps == 0
                else render_fps * 0.9 + instant_render_fps * 0.1
            )

            output = render_frame(frame, state, calibration, args, render_fps, beep_state)
            cv2.imshow(APP_TITLE, output)

            key = cv2.waitKey(1) & 0xFF
            if key in (27, ord("q")):
                break
            if key == ord("c"):
                latest_depth = None if state.prediction is None else state.prediction.depth_m
                calibration = run_calibration(APP_TITLE, output, latest_depth, args.calibration)
            elif key == ord("r"):
                calibration = TwoPointCalibration()
                if args.calibration.exists():
                    args.calibration.unlink()
                print("Calibration reset.")
            elif key == ord("["):
                args.opacity = max(0.0, args.opacity - 0.05)
            elif key == ord("]"):
                args.opacity = min(0.9, args.opacity + 0.05)
            elif key == ord("-"):
                args.max_depth = max(1.0, args.max_depth - 0.5)
            elif key in (ord("="), ord("+")):
                args.max_depth = min(50.0, args.max_depth + 0.5)
    finally:
        stop_event.set()
        worker.join(timeout=2)
        cap.release()
        cv2.destroyAllWindows()


def main() -> None:
    args = build_parser().parse_args()
    run(args)


if __name__ == "__main__":
    main()
