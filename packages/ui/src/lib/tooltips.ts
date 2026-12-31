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
  let visible = false;
  let titleObserver: MutationObserver | null = null;

  const stopObservingTitle = () => {
    if (titleObserver) {
      titleObserver.disconnect();
      titleObserver = null;
    }
  };

  const restore = () => {
    stopObservingTitle();
    if (target && stashed && !target.hasAttribute("title")) {
      target.setAttribute("title", stashed);
    }
    target = null;
    stashed = "";
    visible = false;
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

  const observeTitle = (el: HTMLElement) => {
    stopObservingTitle();
    if (typeof MutationObserver === "undefined") return;
    titleObserver = new MutationObserver(() => {
      if (target !== el) return;
      const next = el.getAttribute("title")?.trim();
      if (!next) return;
      // React updated `title` while hovered: lift it into the themed bubble so the
      // native browser tooltip doesn't double-show and live tooltip text stays fresh.
      stashed = next;
      el.removeAttribute("title");
      if (visible) {
        bubble.textContent = next;
        place(el);
      }
    });
    titleObserver.observe(el, { attributes: true, attributeFilter: ["title"] });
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
    observeTitle(el);
    timer = window.setTimeout(() => {
      if (target !== el || !el.isConnected) return;
      bubble.textContent = stashed;
      place(el);
      bubble.style.opacity = "1";
      visible = true;
    }, 350);
  };

  const onOut = (e: MouseEvent) => {
    if (!target) return;
    const to = e.relatedTarget as Node | null;
    if (to && target.contains(to)) return;
    hide();
  };

  // Only hide on scroll if the scrolled container actually contains the hovered target
  // (e.g. ignore chat timeline auto-scrolling when the AI streams a new message).
  const onScroll = (e: Event) => {
    if (!target) return;
    if (!target.isConnected) {
      hide();
      return;
    }
    const scroller = e.target;
    if (
      scroller === document ||
      scroller === window ||
      (scroller instanceof Node && scroller.contains(target))
    ) {
      hide();
    }
  };

  document.addEventListener("mouseover", onOver, true);
  document.addEventListener("mouseout", onOut, true);
  document.addEventListener("mousedown", hide, true);
  document.addEventListener("keydown", hide, true);
  window.addEventListener("blur", hide);
  document.addEventListener("scroll", onScroll, true);

  return () => {
    hide();
    document.removeEventListener("mouseover", onOver, true);
    document.removeEventListener("mouseout", onOut, true);
    document.removeEventListener("mousedown", hide, true);
    document.removeEventListener("keydown", hide, true);
    window.removeEventListener("blur", hide);
    document.removeEventListener("scroll", onScroll, true);
    bubble.remove();
    installed = false;
  };
}
