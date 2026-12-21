/**
 * Replaces the browser's native `title` tooltips with a themed one.
 * Works for every element in the app: on hover the `title` is lifted into a
 * custom bubble (and restored afterwards so the DOM stays accessible).
 */
let installed = false;

export function installThemedTooltips(): () => void {
  if (installed || typeof document === "undefined") return () => {};
  installed = true;

  const bubble = document.createElement("div");
  bubble.setAttribute("role", "tooltip");
  Object.assign(bubble.style, {
    position: "fixed",
    zIndex: "2147483000",
    left: "0",
    top: "0",
    maxWidth: "300px",
    padding: "5px 9px",
    borderRadius: "8px",
    border: "1px solid var(--smp-border, #1f2633)",
    background: "var(--smp-surface, #131922)",
    color: "var(--smp-text, #e6edf3)",
    font: "500 11px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif",
    boxShadow: "0 8px 24px rgba(0,0,0,.45)",
    whiteSpace: "pre-line",
    pointerEvents: "none",
    opacity: "0",
    transition: "opacity 120ms ease",
  } as Partial<CSSStyleDeclaration>);
  document.body.appendChild(bubble);

  let target: HTMLElement | null = null;
  let stashed = "";
  let timer: number | undefined;

  const restore = () => {
    if (target && stashed && !target.hasAttribute("title")) {
      target.setAttribute("title", stashed);
    }
    target = null;
    stashed = "";
  };

  const hide = () => {
    window.clearTimeout(timer);
    bubble.style.opacity = "0";
    restore();
  };

  const place = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    const margin = 8;
    let x = r.left + r.width / 2 - b.width / 2;
    x = Math.max(margin, Math.min(x, window.innerWidth - b.width - margin));
    let y = r.bottom + 8;
    if (y + b.height > window.innerHeight - margin) y = r.top - b.height - 8;
    bubble.style.left = `${Math.round(x)}px`;
    bubble.style.top = `${Math.round(Math.max(margin, y))}px`;
  };

  const onOver = (e: MouseEvent) => {
    const el = (e.target as Element | null)?.closest?.("[title]") as HTMLElement | null;
    if (!el || el === target) return;
    const text = el.getAttribute("title")?.trim();
    if (!text) return;
    hide();
    target = el;
    stashed = text;
    el.removeAttribute("title");
    timer = window.setTimeout(() => {
      bubble.textContent = text;
      place(el);
      bubble.style.opacity = "1";
    }, 350);
  };

  const onOut = (e: MouseEvent) => {
    if (!target) return;
    const to = e.relatedTarget as Node | null;
    if (to && target.contains(to)) return;
    hide();
  };

  document.addEventListener("mouseover", onOver, true);
  document.addEventListener("mouseout", onOut, true);
  document.addEventListener("mousedown", hide, true);
  document.addEventListener("keydown", hide, true);
  window.addEventListener("blur", hide);
  document.addEventListener("scroll", hide, true);

  return () => {
    hide();
    document.removeEventListener("mouseover", onOver, true);
    document.removeEventListener("mouseout", onOut, true);
    document.removeEventListener("mousedown", hide, true);
    document.removeEventListener("keydown", hide, true);
    window.removeEventListener("blur", hide);
    document.removeEventListener("scroll", hide, true);
    bubble.remove();
    installed = false;
  };
}
