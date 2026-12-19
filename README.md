# Monocular Depth Lab · 单目深度实验

Six experiments compare relative depth, metric estimates, sparse calibration and video stability. Different colors in a relative depth map indicate ordering. Measurements in meters require calibration or a metric model.

## Start with the browser

Use Node.js 24. Run the following from the repository root.

```sh
cd realtime-depth-lab
npm ci
npm run dev
```

Open the URL printed by Vite. Start with relative depth. The first model load may require network access. Panels marked **preview** are simulated until their corresponding Python service is running.

## Choose a bench

| Experiment | What to look for |
| --- | --- |
| [Realtime Depth Lab](realtime-depth-lab/README.md) | Compare six pipelines in one interface |
| [Webcam Depth Lab](webcam-depth-lab/README.md) | Fit scale from two points in the browser |
| [Depth Monitor](depth-monitor-moge2/README.md) | Compare MoGe-2 and metric depth backends |
| [Depth Sentinel](realtime-depth-sentinel/README.md) | Inspect a center-region proximity threshold |
| [Depth Heatmap Pro](depth-heatmap-pro/README.md) | View a Python heatmap using Apple Depth Pro |
| [Monocular Measure](ipados-monocular-measure/README.md) | Pair a Core ML estimate with ARKit on a physical iPad |

## Native iPad setup

从仓库根目录执行以下命令，下载权重后在 Xcode 中选择自己的签名团队。实机验证需要支持 ARKit 的 iPad 及相机权限。

```sh
cd ipados-monocular-measure
./scripts/download_depth_anything_v2.sh
open MonocularMeasure.xcodeproj
```

CI builds three browser clients and checks the sentinel script. It does not validate camera calibration, model accuracy or obstacle safety. Keep camera captures and downloaded weights local.
