# Depth Heatmap Camera

本项目实现手持摄像机/USB 摄像头的实时深度热力图显示、中心点测距、中心区域近距离预警，以及两点绝对距离校准。

## 功能

- 使用 Apple Depth Pro 做单目 metric depth 推理。
- 实时叠加摄像头画面、深度热力图、屏幕中心距离、预警距离、推理 FPS 和渲染 FPS。
- 默认监控屏幕中心 75% 区域；区域内足够比例的有效像素小于等于 2 米时触发红色预警和终端蜂鸣，同时显示 p5 深度辅助判断。
- 支持两点校准：在画面中点击两个点，并输入它们到摄像机的实测绝对距离。
- 校准参数保存到 `calibration.json`，下次启动自动加载。

## 安装

官方 Depth Pro README 推荐 Python 3.9，并要求 `numpy<2`。当前机器默认 Python 3.14 不适合直接运行本项目，建议使用下面的脚本创建隔离环境：

```bash
bash scripts/setup.sh
```

脚本会：

1. 用 `uv` 创建 `.venv`，优先使用 Python 3.11。
2. 安装 OpenCV、PyTorch、Depth Pro 所需依赖。
3. 克隆 Apple 官方 `ml-depth-pro` 到 `vendor/ml-depth-pro`。
4. 安装 `depth_pro` 包。
5. 下载官方 `depth_pro.pt` 权重，并在项目根目录创建 `checkpoints/depth_pro.pt` 链接。

如果你已经手动下载好了权重，也可以放到：

```text
checkpoints/depth_pro.pt
```

或启动时通过 `--checkpoint /path/to/depth_pro.pt` 指定。

## 启动

```bash
source .venv/bin/activate
python -m depth_heatmap_app.app
```

常用参数：

```bash
python -m depth_heatmap_app.app \
  --camera 0 \
  --width 1280 \
  --height 720 \
  --warn-distance 2.0 \
  --warning-area 0.75 \
  --target-infer-fps 15
```

## 操作

- `q` 或 `Esc`：退出。
- `c`：两点校准。程序会暂停当前画面，请在窗口中点击两个点，然后在终端输入这两个点的实测距离。
- `r`：重置校准。
- `[` / `]`：降低/提高热力图透明度。
- `-` / `=`：降低/提高可视化最大深度。

## 性能说明

Depth Pro 的官方描述是可在标准 GPU 上约 0.3 秒生成 2.25MP 深度图；这通常不足以让深度推理本身稳定达到 15 FPS。这个应用把摄像头渲染和模型推理解耦：画面会以摄像头帧率持续刷新，深度层使用后台线程尽可能按 `--target-infer-fps` 更新。

如果必须让“深度推理 FPS”本身达到 15 FPS，需要更强 GPU、模型量化/导出优化，或改用更小的深度模型。当前实现优先满足你指定的 Depth Pro 效果和 metric depth。
