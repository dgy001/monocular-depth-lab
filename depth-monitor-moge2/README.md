# Depth Monitor

本地摄像头实时深度测距演示。浏览器负责读取 Mac 内置摄像头或 iPhone 连续互通相机，本机 Python 后端负责深度推理，前端显示视频、深度热力图、中心距离、中心准星近距预警和两点校准。

当前主界面只保留这条可用链路：

- 本地 / 外接摄像头输入。
- 主后端可选 `Depth-Anything-V2-Metric-Indoor-Small` 实时快模型或纯 MoGe-2。
- 实时测距、单帧读取、热力图显示。
- 中心准星距离低于 2m 的近距预警。
- A/B 两点手动距离校准。
- 可选融合校准：实时后端每帧运行，MoGe-2 参考后端按间隔校准快模型尺度。
- 推理尺寸、目标帧率、读数稳定性设置。

已移除 iPad 远程摄像头、二维码连接、localtunnel 和无关实验模型入口，避免出现看起来能用但当前流程不稳定的入口。

## 运行

开两个终端：

```bash
cd "/Users/intdgy/Documents/New project 4/WebcamDepthLab"
npm run backend
```

```bash
cd "/Users/intdgy/Documents/New project 4/WebcamDepthLab"
npm run dev
```

浏览器打开：

```text
http://localhost:5176/
```

后端默认地址：

```text
http://127.0.0.1:7861
```

纯 MoGe-2 模式需要另开一个 MoGe-2 后端：

```bash
npm run backend:moge
```

然后在页面“后端”里把模式切到“纯 MoGe-2”。这时主推理端点会切到：

```text
http://127.0.0.1:7862
```

纯 MoGe-2 模式下不运行融合校准，因为主后端已经是 MoGe-2。

## 摄像头

iPhone 当 Mac 外接摄像头时，优先用 Chrome 或 Safari 打开页面。进入页面后点“授权”，再在摄像头列表里选择 iPhone / Continuity Camera。

如果 FaceTime 能看到 iPhone，但页面看不到，通常是当前浏览器或内置 WebView 没暴露连续互通相机。Chrome 在 macOS 系统设置的“隐私与安全性 > 摄像头”里放行后最稳定。

## 校准流程

1. 点“检测”确认后端就绪。
2. 点“授权”，选择摄像头后点“打开摄像头”。
3. 把中心准星对准第一个已知距离目标，输入 A 的真实距离，点“采样”。
4. 把中心准星对准第二个已知距离目标，输入 B 的真实距离，点“采样”。
5. A/B 两点建议相距至少 0.8m。换摄像头、焦距或推理尺寸后需要重新校准。

## 融合校准

融合校准需要同时运行实时后端和 MoGe-2 后端：

```bash
npm run backend
```

```bash
npm run backend:moge
```

页面主后端保持：

```text
http://127.0.0.1:7861
```

融合参考端点默认：

```text
http://127.0.0.1:7862
```

实时预警仍然使用快后端每帧输出；融合模块按设定间隔把同一帧送到 MoGe-2，用参考结果拟合 `fast raw -> 米制距离`。如果手动 A/B 两点校准已完成，手动校准优先于融合校准。

## API

```text
GET  /health
GET  /network-info
POST /predict
```

`/predict` 接收一张图片，返回 float32 深度图的 base64 编码以及模型耗时、设备和分辨率信息。
