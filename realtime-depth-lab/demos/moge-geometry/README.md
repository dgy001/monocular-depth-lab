# MoGe-2 Geometry Demo

MoGe-2 输出同一次推理的 metric depth、metric point map、surface normal 和相机内参/FOV。本目录只负责本机后端适配和前端实时展示，不提供启发式 fallback。

## 启动

```bash
cd "/Users/intdgy/Documents/New project 2/demos/moge-geometry"
bash scripts/start_moge_backend.sh
```

默认模型是 `Ruicheng/moge-2-vits-normal`，在 M4 / 16GB 上优先保证实时。想试更大的模型可以显式指定：

```bash
MOGE_MODEL_ID=Ruicheng/moge-2-vitb-normal bash scripts/start_moge_backend.sh
MOGE_MODEL_ID=Ruicheng/moge-2-vitl-normal bash scripts/start_moge_backend.sh
```

后端监听：

```text
http://127.0.0.1:7862/predict
```

`/predict` 返回米制 `depth`、`normal_rgb`、采样后的 `points_xyz`、`fov_x`、`fov_y`、`intrinsics`、模型名和设备。
