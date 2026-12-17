# Realtime Depth Sentinel

手持摄像机实时深度热力图工具，包含：

- 屏幕中心点实时距离读数
- 中心区域最近距离扫描，默认中心 75% 区域、2.00m 内触发预警
- RGB 画面 + 深度热力图叠加显示
- A/B 两点校准：点击画面放置两个点，输入两点到摄像机的真实距离
- 本机深度后端：Depth Pro 质量优先，Metric Video Depth Anything Small 速度优先

## 前端运行

```bash
npm run serve
```

打开 [http://127.0.0.1:4183](http://127.0.0.1:4183)。

浏览器摄像头权限要求页面运行在 `localhost` / `127.0.0.1` 或 HTTPS 下。

## Depth Pro 后端

默认后端地址是 `http://127.0.0.1:7865/predict`。

```bash
npm run backend
```

默认 `DEPTH_ENGINE=depth-pro-hf`，会通过 Transformers 加载 `apple/DepthPro-hf`。第一次运行会下载模型，耗时较长。

可调参数：

```bash
DEPTH_ENGINE=depth-pro-hf DEPTH_OUTPUT_LONG_EDGE=320 npm run backend
```

Depth Pro 是质量优先模型，实际是否能达到 15fps 取决于 GPU/CPU、输入尺寸和后端加载方式。页面会显示真实热力图 FPS 和推理延迟。

## 速度优先后端

如果你已经下载了 `Video-Depth-Anything` 和 `metric_video_depth_anything_vits.pth`，可以用更轻的 metric streaming 路线：

```bash
DEPTH_ENGINE=vda-small npm run backend
```

页面里的“模型后端”也可以在 `Depth Pro 后端`、`Metric VDA Small`、`前端预览`之间切换。

## 两点校准

1. 启动画面后，选择“点 A”，点击画面上的已知目标点，输入 A 点真实距离。
2. 选择“点 B”，点击第二个已知目标点，输入 B 点真实距离。
3. 出现 `m = slope * raw + intercept` 后，中心距离和预警区域都会使用校准后的米制距离。

没有校准时：

- Depth Pro / metric 后端返回米制深度，页面直接使用模型米制值。
- 前端预览没有真实尺度，只适合验证 UI 和预警流程。
