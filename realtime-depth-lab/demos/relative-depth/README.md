# Relative Depth Lab

本目录是一个独立的浏览器端“纯单目相对深度”实时演示。它优先使用 Transformers.js 在本机浏览器中加载 Depth Anything V2 ONNX 模型，对摄像头或上传视频逐帧估计相对深度；如果模型下载、WebGPU、WASM 或浏览器权限受限，会自动或手动切到清晰标注的单目启发式代理模式，保证 demo 仍可运行。

## 运行

```bash
cd demos/relative-depth
npm install
npm run dev
```

然后打开 Vite 输出的本地地址，通常是 `http://127.0.0.1:5173/`。

浏览器摄像头通常要求安全上下文，`localhost` 和 `127.0.0.1` 可以工作。首次加载模型会从 Hugging Face 下载 ONNX 权重并缓存到浏览器缓存中，耗时取决于网络和设备。

## 功能

- 摄像头实时输入：点击“启动摄像头”后逐帧处理。
- 上传视频或图片：上传视频后循环播放并逐帧估计，图片会作为单帧输入持续显示。
- 深度图可视化：支持 Magma、Turbo、Mono 色带，暖色或亮色默认表示同帧内相对更近。
- 深度边缘：基于深度图 Sobel 梯度叠加边缘，便于观察物体边界和近远突变。
- 指标：显示输出 FPS、单帧推理耗时、输入分辨率和当前运行模式。
- 关系说明：根据中心区域和边缘区域的相对深度均值，给出“中心更近/更远/接近”的说明。
- 截图：可保存当前深度图 PNG。

## 模型来源

默认模型是 `onnx-community/depth-anything-v2-small-ONNX`。它是 Depth Anything V2 Small 的 ONNX/Transformers.js 兼容版本，Hugging Face 模型页说明可通过：

```js
import { pipeline } from "@huggingface/transformers";
const depthEstimator = await pipeline(
  "depth-estimation",
  "onnx-community/depth-anything-v2-small-ONNX",
);
```

Transformers.js 使用 ONNX Runtime Web 在浏览器中运行模型，并支持通过 `{ device: "webgpu" }` 使用 WebGPU；本 demo 的 Backend 选择为“自动”时会优先尝试 WebGPU，失败后回退到 WASM。

参考：

- https://huggingface.co/onnx-community/depth-anything-v2-small-ONNX
- https://huggingface.co/docs/transformers.js/en/index
- https://huggingface.co/docs/transformers.js/en/guides/webgpu
- https://github.com/DepthAnything/Depth-Anything-V2

## 降级策略

当模型加载或推理失败时，界面会显示“启发式代理”或“模型不可用”。这个模式只使用单帧图像的亮度、色彩显著性、边缘、画面中心先验和画面下方先验生成一个实时深度代理图。它用于保持交互和指标演示，不等同 Depth Anything V2，也不应作为视觉测量结果。

## 限制

- 这是相对深度，不输出米制距离，不代表真实尺度。
- 深度值只适合比较同一帧内部的近远关系，不适合跨镜头、跨视频或跨相机直接比较。
- 单目深度会受反光、透明物体、低纹理区域、强运动模糊和极暗画面影响。
- WebGPU 在不同浏览器中的支持程度不同；如果 WebGPU 不可用，请选择 WASM。
- 模型首次下载需要网络访问 Hugging Face；离线时请使用降级模式，或提前准备本地模型并扩展加载路径。
