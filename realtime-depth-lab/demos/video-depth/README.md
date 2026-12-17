# Video Depth Geometry Lab

一个本机实时演示，用浏览器摄像头展示“视频/多帧深度稳定与几何”的核心价值：

- 摄像头实时输入，另带无权限时可用的合成动态场景。
- 单帧相对深度与时序稳定深度并排对比。
- FPS、raw flicker、stable flicker、稳定收益等实时指标。
- 稀疏特征运动、全局运动趋势、相机轨迹草图和相对深度点云预览。

## 运行

摄像头 API 需要 `localhost` 或 HTTPS 上下文：

```bash
cd "/Users/intdgy/Documents/New project 2/demos/video-depth"
python3 -m http.server 5176
```

打开：

```text
http://localhost:5176
```

也可以用目录内的 npm script：

```bash
npm run dev
```

## Demo 做了什么

React 版视频页调用本机 Video Depth Anything streaming 后端。旧的独立静态 demo 目录仍保留 `src/depth-adapters.js` 里的轻量代理实现，只用于离线解释链路，不代表真实 VDA 输出。

1. 从摄像头或合成场景取帧。
2. 调用 `Metric-Video-Depth-Anything-Small/vits` streaming 后端输出 metric depth。
3. 前端对 VDA 输出做轻量 UI 平滑，便于观察 raw/stable flicker。
4. 用低分辨率图像差异估计运动趋势，作为展示指标，不替代 VDA 模型输出。

## 与真实视频模型的关系

Video Depth Anything、DepthCrafter 这类方向通常直接建模跨帧时序一致性，输出比逐帧单图深度更稳定的视频深度。VGGT、InfiniteVGGT 这类方向更偏几何理解，可输出或辅助恢复相机、点云、场景结构等信息。

本 React demo 对应这些系统中的在线展示层和轻量后处理层：

- `server/vda_server.py` 是真实 VDA-small metric streaming 入口，调用官方 `infer_video_depth_one()`。
- 前端的 `VDA + UI smoothing` 只做轻量显示平滑。真实视频模型已经提供时序建模，这层不是模型替代品。
- 旧静态 demo 里的 `trackFeatureMotion()` 和几何画布只做浏览器端运动可视化；它们不是 VGGT / InfiniteVGGT 输出。

启动真实 VDA-small metric streaming 后端：

```bash
cd "/Users/intdgy/Documents/New project 2/demos/video-depth"
bash scripts/start_vda_backend.sh
```

后端监听 `http://127.0.0.1:7863/predict`，并提供 `/reset` 清理 temporal cache。默认权重是 `Metric-Video-Depth-Anything-Small` 的 `metric_video_depth_anything_vits.pth`。

后端返回 `width`、`height`、按行展开的米制 `depth`、`streaming: true`、`source: "video-depth-anything-backend"`、模型名、设备和 `frameIndex`。

## 尺度和准确性限制

- React 视频页的 raw depth 来自 VDA metric-small，但真实场景距离仍建议用尺、锚点或传感器校验。
- 当前运动估计是低分辨率全局平移 + 稀疏块匹配，不能替代 SLAM、bundle adjustment 或模型级 camera pose。
- Motion / point trend 视图是前端可视化，用来观察趋势和闪烁，不应用于测量。
- 高速运动、低纹理、强反光、严重遮挡或滚动快门会降低 flicker 指标和轨迹可信度。
