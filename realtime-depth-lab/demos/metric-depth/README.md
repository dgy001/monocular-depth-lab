# Metric Depth Demo

本目录演示“单张图直接输出米制深度”的产品形态：前端实时取摄像头帧，优先调用本机 metric depth 后端；后端未连接时，界面会清楚标成 preview，不伪称真实米制模型。

## 根应用运行

推荐从项目根目录运行统一入口：

```bash
cd "/Users/intdgy/Documents/New project 2"
npm install
npm run dev
```

## 可选后端

前端默认请求：

```text
http://127.0.0.1:7861/predict
```

启动后端：

```bash
cd "/Users/intdgy/Documents/New project 2/demos/metric-depth"
bash scripts/start_backend.sh
```

默认尝试 Hugging Face `depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf`，这是 Transformers 兼容的 Depth Anything V2 metric 小模型。也可以指定模型：

```bash
METRIC_DEPTH_MODEL_ID=apple/DepthPro-hf bash scripts/start_backend.sh
```

Proximity 实时预警页还能直接通过 `adapter` 与 `model_id` 选择器切模型。默认会发：

```text
adapter=depthpro
model_id=apple/DepthPro-hf
```

要切到其他模型只需改成 `adapter=depthanything`（配合 Depth-Anything V2 Metric）。`adapter=custom` 需要手工填写完整的可运行模型ID。

如果依赖或权重不可用，后端会返回 `metric: false`，前端会继续使用明确标注的降级预览。

## 接入真实模型

`server/depth_server.py` 的 `MetricModel` 是替换点。Depth Pro、MoGe、Metric3D v2、UniDepthV2 的本地适配器只要返回同一 JSON 形状即可：

```json
{
  "width": 256,
  "height": 144,
  "depth": [1.2, 1.21],
  "metric": true,
  "model": "apple/DepthPro-hf",
  "fov": 72
}
```

`depth` 必须是按行展开的米制深度数组。
