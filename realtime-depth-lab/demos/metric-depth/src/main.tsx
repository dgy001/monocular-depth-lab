import React from "react";
import { createRoot } from "react-dom/client";
import MetricDepthDemo from "../MetricDepthDemo";

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MetricDepthDemo />
  </React.StrictMode>,
);
