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

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <PumpApp transport={window.pumpDesktop} />
    </RootErrorBoundary>
  </React.StrictMode>,
);
