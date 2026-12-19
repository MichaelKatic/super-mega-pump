import React from "react";
import { createRoot } from "react-dom/client";
import type { PumpTransport } from "@pump/shared";
import { PumpApp } from "@pump/ui";
import "@pump/ui/styles.css";

declare global {
  interface Window {
    pumpDesktop: PumpTransport;
  }
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <PumpApp transport={window.pumpDesktop} />
  </React.StrictMode>,
);
