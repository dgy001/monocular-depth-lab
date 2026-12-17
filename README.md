# 📐 Monocular Depth Lab

> **Metric 3D distance from a single camera—no LiDAR required.**
> Six real-time monocular depth benches spanning **iPadOS Core ML + ARKit**, **Apple Depth Pro**, **MoGe-2**, **Depth Anything V2 Metric**, and **Browser ONNX / WebAssembly**.
>
> *无 LiDAR 的单目摄像头公制测距全景实验台：从 iPadOS 原生 Core ML + ARKit 尺度融合，到桌面端 Depth Pro / MoGe-2 / 浏览器端 ONNX 实时热力图与 2 米近距预警。*

Single-camera depth networks usually output *relative* disparity ("closer vs. farther"), not real meters. This repository documents my progressive journey solving **real-time metric monocular ranging** across mobile, Python GPU/MPS, and browser stacks.

---

### 🗂️ What's Inside (6 Benches)

| Directory | Stack | Core Idea |
| :--- | :--- | :--- |
| [`ipados-monocular-measure/`](./ipados-monocular-measure) | **Swift / ARKit / Core ML** | Native iPadOS app fusing Core ML **Depth Anything V2 Small** with **ARKit visual-inertial odometry** & sparse plane raycasts to lock metric scale **without LiDAR (`sceneDepth` disabled)** |
| [`depth-heatmap-pro/`](./depth-heatmap-pro) | **Python / Apple Depth Pro** | Live USB/webcam metric depth heatmap, center crosshair distance, **2.0 m proximity warning + beep**, and persistent 2-point real-world calibration |
| [`depth-monitor-moge2/`](./depth-monitor-moge2) | **React + Python (MoGe-2 / DA-V2 Metric)** | Continuity Camera / webcam live monitor switching between fast `Depth-Anything-V2-Metric-Indoor-Small` and `MoGe-2` |
| [`realtime-depth-lab/`](./realtime-depth-lab) | **React + TypeScript + Python** | Multi-pipeline benchmark suite comparing 6 monocular depth approaches side-by-side |
| [`webcam-depth-lab/`](./webcam-depth-lab) | **Browser ONNX / Transformers.js** | Pure client-side Depth Anything inference with live 2-point metric fitting |
| [`realtime-depth-sentinel/`](./realtime-depth-sentinel) | **Vanilla JS / WebGL** | Lightweight proximity-sentinel prototype with 75% center-zone 2 m alert |

---

### 🚀 Getting Started

* **iPadOS App (`ipados-monocular-measure/`):**
  1. Download the Apple Core ML package (excluded from git due to GitHub file size limits):
     ```bash
     cd ipados-monocular-measure
     ./scripts/download_depth_anything_v2.sh
     ```
  2. Open `MonocularMeasure.xcodeproj` in Xcode, pick your Development Team, and run on a physical iPad (ARKit + camera require real hardware).

* **Python / Web Benches:**
  Model weights (`.onnx`, `.pth`, `.mlpackage`) are excluded from this repository via `.gitignore`; each subproject's README details how to install dependencies and fetch weights on first run.
