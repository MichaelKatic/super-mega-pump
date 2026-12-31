import React from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PumpTransport } from "@pump/shared";
import { PumpApp } from "@pump/ui";
import "@pump/ui/styles.css";

declare global {
  interface Window {
    pumpDesktop?: PumpTransport;
    __smpReactRoot?: Root;
  }
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    document.getElementById("smp-boot-splash")?.remove();
    console.error("[PumpApp ErrorBoundary]", error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, color: "#f8fafc", background: "#090b10", height: "100vh", fontFamily: "monospace", overflow: "auto" }}>
          <h2 style={{ color: "#fb7185", marginBottom: 8 }}>Super Mega Pump UI Error</h2>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, color: "#cbd5e1" }}>
            {this.state.error.message + "\n\n" + (this.state.error.stack ?? "")}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{ marginTop: 16, padding: "6px 14px", background: "#0891b2", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const desktopTransport = window.pumpDesktop;

if (!desktopTransport) {
  document.getElementById("smp-boot-splash")?.remove();
}

const rootContainer = document.getElementById("root")!;
const root = window.__smpReactRoot ?? createRoot(rootContainer);
window.__smpReactRoot = root;

root.render(
  <React.StrictMode>
    <RootErrorBoundary>
      {desktopTransport ? (
        <PumpApp transport={desktopTransport} />
      ) : (
        <div
          style={{
            padding: 24,
            color: "#f8fafc",
            background: "#090b10",
            height: "100vh",
            fontFamily: "system-ui, -apple-system, sans-serif",
            overflow: "auto",
          }}
        >
          <h2 style={{ color: "#fb7185", marginBottom: 8 }}>
            Desktop bridge unavailable
          </h2>
          <p style={{ fontSize: 14, color: "#cbd5e1", maxWidth: 560, lineHeight: 1.5 }}>
            <code>window.pumpDesktop</code> is not available. This happens when{" "}
            <code>http://localhost:5197</code> is opened in a regular browser tab
            instead of the Electron desktop app, or when the Electron preload script
            failed to load.
          </p>
          <p style={{ fontSize: 13, color: "#94a3b8", maxWidth: 560, lineHeight: 1.5 }}>
            Launch Super Mega Pump via <code>pnpm dev</code> or{" "}
            <code>SuperMegaPump.exe</code>. If you are already inside the desktop
            app, restart it so Electron Forge rebuilds <code>preload.js</code>.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginTop: 16,
              padding: "6px 14px",
              background: "#0891b2",
              color: "#fff",
              border: "none",
              borderRadius: 6,
              cursor: "pointer",
            }}
          >
            Reload
          </button>
        </div>
      )}
    </RootErrorBoundary>
  </React.StrictMode>,
);
