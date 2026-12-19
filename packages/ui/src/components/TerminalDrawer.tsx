import React, { memo, useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { usePumpStore } from "../store/usePumpStore.js";

export const TerminalDrawer: React.FC = memo(() => {
  const {
    transport,
    projects,
    activeProjectId,
    terminalLaunchCmd,
    registerPtyListener,
  } = usePumpStore(
    useShallow((s) => ({
      transport: s.transport,
      projects: s.projects,
      activeProjectId: s.activeProjectId,
      terminalLaunchCmd: s.terminalLaunchCmd,
      registerPtyListener: s.registerPtyListener,
    })),
  );

  const hostRef = useRef<HTMLDivElement | null>(null);
  const ptyIdRef = useRef<string | null>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  useEffect(() => {
    if (!transport || !hostRef.current) return;

    const term = new Terminal({
      theme: {
        background: "#090b10",
        foreground: "#e6edf3",
      },
      fontSize: 12,
      fontFamily: "Cascadia Code, Consolas, monospace",
      cursorBlink: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();

    let disposed = false;
    let unregisterListener: (() => void) | undefined;

    const cwd = activeProject?.rootPath ?? ".";
    void transport
      .call("pty.create", {
        cwd,
        cols: term.cols,
        rows: term.rows,
        accountId: terminalLaunchCmd?.accountId ?? null,
        command: terminalLaunchCmd?.command,
      })
      .then(({ ptyId }) => {
        if (disposed) {
          void transport.call("pty.kill", { ptyId });
          return;
        }
        ptyIdRef.current = ptyId;
        unregisterListener = registerPtyListener(ptyId, (chunk) => {
          term.write(chunk);
        });
      });

    const dataDisp = term.onData((data) => {
      if (ptyIdRef.current) {
        void transport.call("pty.write", { ptyId: ptyIdRef.current, data });
      }
    });

    const syncSize = () => {
      try {
        fit.fit();
        if (ptyIdRef.current) {
          void transport.call("pty.resize", {
            ptyId: ptyIdRef.current,
            cols: term.cols,
            rows: term.rows,
          });
        }
      } catch {
        // ignore fit errors during teardown
      }
    };

    const ro = new ResizeObserver(() => syncSize());
    ro.observe(hostRef.current);
    window.addEventListener("resize", syncSize);

    return () => {
      disposed = true;
      ro.disconnect();
      window.removeEventListener("resize", syncSize);
      dataDisp.dispose();
      unregisterListener?.();
      if (ptyIdRef.current) {
        void transport.call("pty.kill", { ptyId: ptyIdRef.current });
        ptyIdRef.current = null;
      }
      term.dispose();
    };
  }, [
    transport,
    activeProject?.rootPath,
    terminalLaunchCmd,
    registerPtyListener,
  ]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      <div ref={hostRef} className="min-h-0 flex-1 p-1.5" />
    </div>
  );
});
