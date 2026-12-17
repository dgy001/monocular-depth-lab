# MonocularMeasure

MonocularMeasure 是一个 iPadOS 原生单目测距工具。它使用 Apple 官方 Core ML 版 Depth Anything V2 Small 在设备端生成连续深度图，再用 ARKit world tracking 的视觉惯性尺度对 Depth Anything 的相对视差输出做在线公制校准。

本工程不读取 LiDAR 深度图，不启用 `sceneDepth`、`smoothedSceneDepth`、scene mesh 或场景重建。ARKit 只用于相机姿态、视觉惯性里程计和稀疏 estimated-plane raycast 尺度约束。

## 当前成品

- iPad 全屏取景器
- 中心准星目标点测距
- Depth Anything V2 实时深度叠加
- 连续距离读数、稳定度、模型帧率、AR 追踪状态
- 一键隐藏深度叠加、一键重置尺度
- 已内置 `DepthAnythingV2SmallF16.mlpackage`

## 运行方式

1. 用 Xcode 打开 `MonocularMeasure.xcodeproj`。
2. 选择 `MonocularMeasure` scheme。
3. 在 Signing & Capabilities 里选择你的 Apple Developer Team。
4. 连接 iPad 真机运行。ARKit 和相机不能在普通 iOS Simulator 中完整验证。

如果模型目录被清理，可以重新下载：

```bash
./scripts/download_depth_anything_v2.sh
```

## 方案选择

调研结果：

- Depth Pro 是目前很强的单帧 zero-shot metric monocular depth 方案，特点是边界锐利、公制输出强，但官方公开路径主要是 PyTorch/Transformers 研究实现，不适合作为第一版 iPad 实时工具的低风险集成基础。
- Depth Anything V2 已有 Apple 官方 Core ML 包和 Hugging Face iOS 示例，模型体积约 49.8MB，Apple 页面给出的移动端推理时间在 iPhone 16 Pro 上约 26.21ms、iPhone 15 Pro Max 上约 33.90ms，更适合手持连续测距。
- 纯单目深度模型存在尺度歧义。工程上必须加入尺度来源。本项目使用 ARKit visual-inertial odometry 的公制世界坐标做稀疏校准，但不依赖 LiDAR。

## 主要文件

- `DepthApp/DataModel.swift`：ARKit 会话、Core ML 推理、尺度融合、距离滤波。
- `DepthApp/CameraView.swift`：iPad 测距 HUD。
- `DepthApp/ViewfinderView.swift`：ARKit 相机预览。
- `DepthApp/models/DepthAnythingV2SmallF16.mlpackage`：Core ML 深度模型。
- `scripts/download_depth_anything_v2.sh`：模型下载脚本。

## 已知限制

- 这不是激光测距仪。透明、反光、弱纹理、纯白墙面、强运动、暗光会降低稳定性。
- Depth Anything V2 的相对输出接近 inverse depth/disparity，当前使用 `distance ~= scale / rawDepth` 并在线平滑尺度。
- 若 ARKit 暂时无法给出中心 raycast，app 会继续使用已校准的 DL 连续估计；如果还没有尺度锁定，则显示校准中。
- 第一版测的是相机到中心目标点的距离，不是两点间长度或面积。

## 来源

- Apple Core ML Models: https://developer.apple.com/machine-learning/models/
- Apple Core ML Depth Anything V2 Small: https://huggingface.co/apple/coreml-depth-anything-v2-small
- Hugging Face Core ML example: https://github.com/huggingface/coreml-examples/tree/main/depth-anything-example
- Depth Anything V2: https://github.com/DepthAnything/Depth-Anything-V2
- Apple Depth Pro: https://github.com/apple/ml-depth-pro
- ARKit world tracking: https://developer.apple.com/documentation/arkit/understanding-world-tracking
