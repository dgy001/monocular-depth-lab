# Realtime Depth Lab

本地实时单目深度演示套件，覆盖六条路线：

- 纯单目相对深度：Depth Anything V2 / Transformers.js / ONNX。
- 单图米制深度：Depth Anything V2 Metric 本机后端。
- 空间一致相对几何：Depth Anything 3 Small 本机后端，输出 relative depth、confidence、相机内外参和点图采样。
- 单图米制几何：MoGe-2 本机后端，输出 metric depth、normal、FOV 和 point map 采样。
- 稀疏真实锚点融合：用人工或传感器锚点把相对深度拟合到米制尺度。
- 视频/多帧方向：Video Depth Anything metric-small streaming 后端、连续帧稳定和闪烁指标。

## 运行

```bash
npm install
npm run dev
```

打开 Vite 输出的本地地址，浏览器会请求摄像头权限。所有摄像头帧默认只在本机浏览器处理。

## 真实性边界

相对深度模型不会天然知道“1 米”有多长。米制读数只有在真实 metric 后端在线，或已输入真实距离锚点时才应被当作米制估计。

## Metric 后端

默认 metric 后端会尝试加载真实模型 `depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf`：

```bash
cd demos/metric-depth
bash scripts/start_backend.sh
```

后端监听 `http://127.0.0.1:7861/predict`，前端 `米制单图` tab 会自动调用它。未启动后端时，页面会标成 preview，不应当作米制模型输出。

## Depth Anything 3 后端

DA3 后端默认使用 M4 / 16GB 上更现实的 `depth-anything/DA3-SMALL`。它输出空间一致的相对几何，不输出米制距离：

```bash
bash demos/depth-anything-3/scripts/start_da3_backend.sh
```

后端监听 `http://127.0.0.1:7864/predict`。如果 GitHub/Hugging Face 网络不可用，启动脚本会停在官方源码或权重下载阶段。

## MoGe-2 几何后端

MoGe-2 后端默认使用能在 M4 / 16GB 上跑动的 `Ruicheng/moge-2-vits-normal`：

```bash
cd demos/moge-geometry
bash scripts/start_moge_backend.sh
```

后端监听 `http://127.0.0.1:7862/predict`。后端成功加载并在线时，前端 `MoGe-2 几何` tab 会显示真实 MoGe-2 返回的米制深度、法线、FOV 和 point map 采样。

## Video Depth Anything 后端

VDA 后端默认使用官方 `Metric-Video-Depth-Anything-Small/vits` 流式模型：

```bash
bash demos/video-depth/scripts/start_vda_backend.sh
```

后端监听 `http://127.0.0.1:7863/predict`，并提供 `POST /reset` 清理流式 temporal cache。
