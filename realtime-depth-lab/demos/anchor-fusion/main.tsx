import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import AnchorFusionDemo from "./AnchorFusionDemo";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AnchorFusionDemo />
  </StrictMode>,
);
