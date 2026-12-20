import React, { memo, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  RotateCw,
} from "lucide-react";
import { openLinkWithMode } from "../store/useLinkPrefsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  getTitle: () => string;
  getURL: () => string;
}

export const WebTabView: React.FC<{
  tabId: string;
  url: string;
}> = memo(({ tabId, url }) => {
  const updateWebTab = usePumpStore((s) => s.updateWebTab);
  const [addressInput, setAddressInput] = useState(url);
  const [currentUrl, setCurrentUrl] = useState(url);
  const [loading, setLoading] = useState(false);
  const [needsRelaunchForWebview, setNeedsRelaunchForWebview] = useState(false);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const isElectron =
    typeof window !== "undefined" &&
    Boolean((window as unknown as { pumpDesktop?: unknown }).pumpDesktop);

  useEffect(() => {
    setAddressInput(url);
    setCurrentUrl(url);
  }, [url]);

  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv || !isElectron) return;
    // When Electron hasn't been relaunched since enabling webviewTag: true,
    // <webview> is an un-upgraded HTMLUnknownElement without .reload().
    if (typeof wv.reload !== "function") {
      setNeedsRelaunchForWebview(true);
      return;
    }
    setNeedsRelaunchForWebview(false);

    const onStart = () => setLoading(true);
    const onStop = () => setLoading(false);
    const onTitle = (e: Event) => {
      const title = (e as Event & { title?: string }).title;
      if (title) {
        updateWebTab(tabId, { title });
      }
    };
    const onNavigate = (e: Event) => {
      const nextUrl = (e as Event & { url?: string }).url;
      if (nextUrl) {
        setAddressInput(nextUrl);
        updateWebTab(tabId, { url: nextUrl });
      }
    };

    wv.addEventListener("did-start-loading", onStart);
    wv.addEventListener("did-stop-loading", onStop);
    wv.addEventListener("page-title-updated", onTitle);
    wv.addEventListener("did-navigate", onNavigate);
    wv.addEventListener("did-navigate-in-page", onNavigate);
    return () => {
      wv.removeEventListener("did-start-loading", onStart);
      wv.removeEventListener("did-stop-loading", onStop);
      wv.removeEventListener("page-title-updated", onTitle);
      wv.removeEventListener("did-navigate", onNavigate);
      wv.removeEventListener("did-navigate-in-page", onNavigate);
    };
  }, [isElectron, tabId, updateWebTab]);

  const handleNavigateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let target = addressInput.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    setCurrentUrl(target);
    setAddressInput(target);
    updateWebTab(tabId, { url: target });
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[#090b10]">
      <form
        onSubmit={handleNavigateSubmit}
        className="flex shrink-0 items-center gap-1.5 border-b border-slate-800/80 bg-[#0d1117] px-2.5 py-1.5"
      >
        <button
          type="button"
          onClick={() => {
            try {
              webviewRef.current?.goBack();
            } catch {
              // ignore
            }
          }}
          title="Back"
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            try {
              webviewRef.current?.goForward();
            } catch {
              // ignore
            }
          }}
          title="Forward"
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            try {
              webviewRef.current?.reload();
            } catch {
              setCurrentUrl((u) => u);
            }
          }}
          title="Reload"
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <RotateCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin text-cyan-400" : ""}`}
          />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-800 bg-[#090b10] px-2.5 py-1 focus-within:border-cyan-500/60">
          <Globe className="h-3.5 w-3.5 shrink-0 text-cyan-400/80" />
          <input
            type="text"
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-200 focus:outline-none"
          />
        </div>

        <button
          type="button"
          onClick={() => openLinkWithMode(addressInput || currentUrl, "external")}
          title="Open in default system browser"
          className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#131922] px-2 py-1 text-[11px] text-slate-300 transition hover:border-cyan-500/60 hover:text-white"
        >
          <ExternalLink className="h-3 w-3" />
          <span>Browser</span>
        </button>
      </form>

      <div className="relative min-h-0 flex-1 bg-[#090b10]">
        {isElectron && needsRelaunchForWebview ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Globe className="h-8 w-8 text-cyan-400/80" />
            <div className="text-sm font-medium text-slate-200">
              Relaunch Super Mega Pump once to enable embedded Web Tabs
            </div>
            <p className="max-w-md text-xs text-slate-400">
              Electron needs a one-time restart to activate the built-in{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 text-cyan-200">
                webview
              </code>{" "}
              engine. After relaunching, sites like Amazon will load directly in
              this tab.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const desktop = (
                    window as unknown as {
                      pumpDesktop?: { relaunchApp?: () => Promise<unknown> };
                    }
                  ).pumpDesktop;
                  void desktop?.relaunchApp?.();
                }}
                className="rounded-md bg-amber-500/90 px-3 py-1.5 text-xs font-medium text-slate-950 transition hover:bg-amber-400"
              >
                Relaunch Now
              </button>
              <button
                type="button"
                onClick={() =>
                  openLinkWithMode(addressInput || currentUrl, "external")
                }
                className="rounded-md border border-slate-700 bg-[#131922] px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-500/60 hover:text-white"
              >
                Open in Default Browser
              </button>
            </div>
          </div>
        ) : isElectron ? (
          React.createElement("webview", {
            ref: webviewRef,
            src: currentUrl,
            partition: "persist:smp-web",
            style: {
              width: "100%",
              height: "100%",
              display: "flex",
              backgroundColor: "#ffffff",
            },
            allowpopups: "true",
          })
        ) : (
          <iframe
            src={currentUrl}
            title={currentUrl}
            className="h-full w-full border-0 bg-white"
            sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
          />
        )}
      </div>
    </div>
  );
});
