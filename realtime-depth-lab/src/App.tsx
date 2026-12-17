import { Activity, Anchor, Boxes, Camera, Gauge, Layers3, ScanSearch, Video } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";

const RelativeDepthDemo = lazy(() => import("../demos/relative-depth/RelativeDepthDemo"));
const MetricDepthDemo = lazy(() => import("../demos/metric-depth/MetricDepthDemo"));
const DepthAnything3Demo = lazy(() => import("../demos/depth-anything-3/DepthAnything3Demo"));
const MoGeGeometryDemo = lazy(() => import("../demos/moge-geometry/MoGeGeometryDemo"));
const AnchorFusionDemo = lazy(() => import("../demos/anchor-fusion/AnchorFusionDemo"));
const VideoDepthDemo = lazy(() => import("../demos/video-depth/VideoDepthDemo"));
const ProximityAlertDemo = lazy(() => import("../demos/proximity-alert/ProximityAlertDemo"));

type DemoKey = "relative" | "metric" | "da3" | "moge" | "anchor" | "video" | "proximity";

const demos: Array<{
  key: DemoKey;
  label: string;
  eyebrow: string;
  icon: typeof Camera;
  status: string;
  promise: string;
}> = [
  {
    key: "relative",
    label: "相对深度",
    eyebrow: "Depth Anything V2 / backend + ONNX",
    icon: Layers3,
    status: "浏览器可直接运行",
    promise: "近远关系、边界和排序最稳；不输出米。",
  },
  {
    key: "metric",
    label: "米制单图",
    eyebrow: "Depth Anything V2 Metric",
    icon: Gauge,
    status: "需启动本机后端",
    promise: "后端在线时调用本机 metric depth 模型，显示米制深度读数。",
  },
  {
    key: "da3",
    label: "Depth Anything 3",
    eyebrow: "any-view / spatial consistency",
    icon: ScanSearch,
    status: "需启动 DA3-SMALL 后端",
    promise: "后端在线时输出相对深度、置信度、相机内外参和空间一致点图采样。",
  },
  {
    key: "moge",
    label: "MoGe-2 几何",
    eyebrow: "metric depth / normal / FOV / point map",
    icon: Boxes,
    status: "需启动 MoGe-2 后端",
    promise: "后端在线时，同一次推理输出米制深度、法线、FOV 和点图采样。",
  },
  {
    key: "anchor",
    label: "锚点融合",
    eyebrow: "Sparse metric anchors",
    icon: Anchor,
    status: "交互式标定",
    promise: "用真实距离锚点把相对深度拟合到米制尺度；这里不是 Prompt Depth Anything 本体。",
  },
  {
    key: "proximity",
    label: "最近距离预警",
    eyebrow: "MoGe-2 + 两点校准 + ROI 预警",
    icon: Camera,
    status: "需启动 metric 后端",
    promise: "实时中心距离、中心75%最近点、<2m 告警。两点采样填米数后进行线性换算，基于 MoGe-2 深度输出。",
  },
  {
    key: "video",
    label: "视频稳定",
    eyebrow: "Video Depth Anything metric-small streaming",
    icon: Video,
    status: "需启动 VDA 后端",
    promise: "后端在线时逐帧调用官方 VDA metric-small streaming 模型，并做轻量 UI 平滑。",
  },
];

function App() {
  const [active, setActive] = useState<DemoKey>("relative");
  const activeDemo = useMemo(() => demos.find((demo) => demo.key === active)!, [active]);
  const ActiveIcon = activeDemo.icon;

  return (
    <main className="appShell">
      <aside className="rail" aria-label="Depth demo navigation">
        <div className="brandBlock">
          <div className="brandMark">
            <ScanSearch size={22} />
          </div>
          <div>
            <div className="brandName">Realtime Depth Lab</div>
            <div className="brandMeta">7 条单目/多帧深度路线，本机演示</div>
          </div>
        </div>

        <nav className="demoNav">
          {demos.map((demo) => {
            const Icon = demo.icon;
            return (
              <button
                className={demo.key === active ? "navItem isActive" : "navItem"}
                key={demo.key}
                onClick={() => setActive(demo.key)}
                type="button"
              >
                <Icon size={18} />
                <span>
                  <strong>{demo.label}</strong>
                  <small>{demo.eyebrow}</small>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="runCard">
          <div className="runHeader">
            <Activity size={16} />
            <span>运行边界</span>
          </div>
          <p>
            相机权限只在本地浏览器使用。米制读数只有在真实模型后端或人工锚点提供尺度时才可信。
          </p>
        </div>
      </aside>

      <section className="stage">
        <header className="stageHeader">
          <div>
            <div className="sectionKicker">{activeDemo.eyebrow}</div>
            <h1>
              <ActiveIcon size={30} />
              {activeDemo.label}
            </h1>
            <p>{activeDemo.promise}</p>
          </div>
          <div className="statusPill">{activeDemo.status}</div>
        </header>

        <Suspense
          fallback={
            <div className="loadingPanel">
              <div className="spinner" />
              <span>加载实时演示模块...</span>
            </div>
          }
        >
          {active === "relative" && <RelativeDepthDemo />}
          {active === "metric" && <MetricDepthDemo />}
          {active === "da3" && <DepthAnything3Demo />}
          {active === "moge" && <MoGeGeometryDemo />}
          {active === "anchor" && <AnchorFusionDemo />}
          {active === "proximity" && <ProximityAlertDemo />}
          {active === "video" && <VideoDepthDemo />}
        </Suspense>
      </section>
    </main>
  );
}

export default App;
