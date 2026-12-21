/**
 * Dev-only replacement for Vite's full-screen error overlay.
 * Shows build/HMR errors in a small themed modal, flips to a green
 * "Issue resolved" state once a fix lands, and only closes when the user
 * dismisses it. Standalone on purpose (no app imports) so it still works when
 * the app bundle itself fails to compile. Production builds: no-op.
 */
interface ViteErrorPayload {
  message?: string;
  stack?: string;
  frame?: string;
  plugin?: string;
  id?: string;
  loc?: { file?: string; line?: number; column?: number };
}

interface HotLike {
  on(event: string, cb: (payload: never) => void): void;
}

const STORAGE_KEY = "smp-dev-error";
const hot = (import.meta as unknown as { hot?: HotLike }).hot;

if (hot) {
  let host: HTMLDivElement | null = null;
  let current: ViteErrorPayload | null = null;

  const css = `
    :host { all: initial; }
    .backdrop { position: fixed; inset: 0; z-index: 2147483000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0,0,0,.6); backdrop-filter: blur(2px); font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    .card { width: min(560px, 100%); max-height: 70vh; display: flex; flex-direction: column; border-radius: 12px; overflow: hidden; color: var(--smp-text, #e6edf3); background: var(--smp-panel, #0d1117); border: 1px solid var(--smp-border, #1f2633); box-shadow: 0 20px 50px rgba(0,0,0,.55); }
    .bar { height: 3px; background: #f43f5e; }
    .card.ok .bar { background: #22c55e; }
    .head { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--smp-border, #1f2633); }
    .title { font-size: 13px; font-weight: 600; flex: 1; }
    .badge { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; background: rgba(244,63,94,.18); color: #fb7185; }
    .ok .badge { width: 28px; height: 28px; background: rgba(34,197,94,.18); color: #22c55e; border: 2px solid #22c55e; box-sizing: border-box; }
    .close { background: none; border: 0; color: var(--smp-muted, #94a3b8); font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 6px; border-radius: 6px; }
    .close:hover { color: var(--smp-text, #e6edf3); background: var(--smp-surface, #131922); }
    .body { padding: 12px 14px; overflow: auto; font-size: 12px; }
    .file { color: var(--smp-accent, #22d3ee); font-family: ui-monospace, Consolas, monospace; font-size: 11px; margin-bottom: 6px; word-break: break-all; }
    .msg { color: #fb7185; font-family: ui-monospace, Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
    pre { margin: 8px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--smp-bg, #090b10); border: 1px solid var(--smp-border, #1f2633); color: var(--smp-text, #e6edf3); font: 11px/1.5 ui-monospace, Consolas, monospace; overflow: auto; max-height: 180px; }
    details { margin-top: 8px; color: var(--smp-muted, #94a3b8); }
    summary { cursor: pointer; font-size: 11px; }
    .okmsg { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 14px 0; color: var(--smp-text, #e6edf3); }
    .okmsg .sub { color: var(--smp-muted, #94a3b8); font-size: 11px; text-align: center; }
    .foot { display: flex; justify-content: flex-end; padding: 10px 14px; border-top: 1px solid var(--smp-border, #1f2633); }
    .btn { cursor: pointer; border-radius: 8px; padding: 6px 14px; font-size: 12px; font-weight: 600; border: 1px solid var(--smp-border, #1f2633); background: var(--smp-surface, #131922); color: var(--smp-text, #e6edf3); }
    .btn:hover { border-color: var(--smp-accent, #22d3ee); }
    .ok .btn { border-color: #22c55e; color: #86efac; }
  `;

  const esc = (s: string): string =>
    s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

  const dismiss = (): void => {
    host?.remove();
    host = null;
    current = null;
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  };

  const mount = (inner: string, ok: boolean): void => {
    if (!host) {
      host = document.createElement("div");
      host.attachShadow({ mode: "open" });
      document.documentElement.appendChild(host);
    }
    const root = host.shadowRoot!;
    root.innerHTML = `<style>${css}</style>
      <div class="backdrop"><div class="card ${ok ? "ok" : ""}" role="alertdialog">
        <div class="bar"></div>${inner}
      </div></div>`;
    root.querySelectorAll("[data-close]").forEach((el) =>
      el.addEventListener("click", dismiss),
    );
  };

  const showError = (err: ViteErrorPayload): void => {
    current = err;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(err));
    } catch {
      /* ignore */
    }
    const file = err.loc?.file ?? err.id ?? "";
    const where = file
      ? `${file}${err.loc?.line ? `:${err.loc.line}${err.loc.column ? `:${err.loc.column}` : ""}` : ""}`
      : "";
    const stack = (err.stack ?? "").trim();
    mount(
      `<div class="head"><span class="badge">!</span>
         <span class="title">${esc(err.plugin ? `Build error · ${err.plugin}` : "Build error")}</span>
         <button class="close" data-close aria-label="Close">×</button></div>
       <div class="body">
         ${where ? `<div class="file">${esc(where)}</div>` : ""}
         <div class="msg">${esc(err.message ?? "Unknown error")}</div>
         ${err.frame ? `<pre>${esc(err.frame)}</pre>` : ""}
         ${stack ? `<details><summary>Stack trace</summary><pre>${esc(stack)}</pre></details>` : ""}
       </div>`,
      false,
    );
  };

  const showResolved = (): void => {
    const file = current?.loc?.file ?? current?.id ?? "";
    current = null;
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    mount(
      `<div class="head"><span class="badge">✓</span>
         <span class="title">Issue resolved</span>
         <button class="close" data-close aria-label="Close">×</button></div>
       <div class="body"><div class="okmsg">
         <span class="badge">✓</span>
         <strong>Issue resolved</strong>
         <span class="sub">${file ? `${esc(file)} compiles again.` : "The build error is fixed."}</span>
       </div></div>
       <div class="foot"><button class="btn" data-close>Close</button></div>`,
      true,
    );
  };

  hot.on("vite:error", ((payload: { err?: ViteErrorPayload }) => {
    if (payload?.err) showError(payload.err);
  }) as (p: never) => void);

  // A successful update after an error means the problem is fixed.
  hot.on("vite:afterUpdate", (() => {
    if (current) showResolved();
  }) as (p: never) => void);

  // The page reloaded (e.g. after a fix): restore the previous error as resolved
  // unless the server re-reports it, so the user can still review and close it.
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored) {
      current = JSON.parse(stored) as ViteErrorPayload;
      window.setTimeout(() => {
        if (current && !host) showResolved();
      }, 2500);
    }
  } catch {
    /* ignore */
  }
}
