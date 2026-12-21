import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Horizontally scrolling tab strip. When tabs are clipped by the left/right
 * edge, shows an arrow that scrolls one tab at a time so the next tab sits
 * flush against that edge. Tab elements must carry `data-tab-pill`.
 */
/** Within this many px of an end, snap to the end instead of stopping short. */
const EDGE_SNAP_PX = 16;

export const TabStripScroller: React.FC<{
  innerRef?: React.MutableRefObject<HTMLDivElement | null>;
  onWheel?: React.WheelEventHandler<HTMLDivElement>;
  className?: string;
  children: React.ReactNode;
}> = ({ innerRef, onWheel, className = "", children }) => {
  const localRef = useRef<HTMLDivElement | null>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      localRef.current = el;
      if (innerRef) innerRef.current = el;
    },
    [innerRef],
  );

  const update = useCallback(() => {
    const el = localRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 1);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);

  useEffect(() => {
    const el = localRef.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
      mo.disconnect();
    };
  }, [update]);

  // Keep the newly active tab (e.g. a just-opened one) visible in scroll mode.
  const lastRevealed = useRef<Element | null>(null);
  useEffect(() => {
    const el = localRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(
      '[data-tab-pill][aria-selected="true"]',
    );
    if (!active || active === lastRevealed.current) return;
    lastRevealed.current = active;
    if (el.scrollWidth <= el.clientWidth) return;
    const box = el.getBoundingClientRect();
    const r = active.getBoundingClientRect();
    const margin = 44; // clear the edge arrow overlays
    if (r.right > box.right - margin) {
      el.scrollBy({ left: r.right - box.right + margin, behavior: "smooth" });
    } else if (r.left < box.left + margin) {
      el.scrollBy({ left: r.left - box.left - margin, behavior: "smooth" });
    }
  });

  const step = (dir: "left" | "right") => {
    const el = localRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const pills = Array.from(
      el.querySelectorAll<HTMLElement>("[data-tab-pill]"),
    );
    if (dir === "right") {
      const next = pills.find(
        (p) => p.getBoundingClientRect().right > box.right + 1,
      );
      const delta = next ? next.getBoundingClientRect().right - box.right : 0;
      // If only the strip's trailing padding would remain, go all the way.
      if (next && el.scrollLeft + delta < el.scrollWidth - el.clientWidth - EDGE_SNAP_PX) {
        el.scrollBy({ left: delta, behavior: "smooth" });
      } else {
        el.scrollTo({ left: el.scrollWidth, behavior: "smooth" });
      }
    } else {
      const prev = [...pills]
        .reverse()
        .find((p) => p.getBoundingClientRect().left < box.left - 1);
      const delta = prev ? prev.getBoundingClientRect().left - box.left : 0;
      // The first tab sits after the strip's left padding: reaching it means 0.
      if (prev && el.scrollLeft + delta > EDGE_SNAP_PX) {
        el.scrollBy({ left: delta, behavior: "smooth" });
      } else {
        el.scrollTo({ left: 0, behavior: "smooth" });
      }
    }
  };

  // Overlay only: absolutely positioned, always mounted (toggled via opacity)
  // so showing/hiding never affects the layout or position of the tabs.
  const arrowCls =
    "absolute bottom-[10px] top-0 z-30 flex w-10 items-center text-slate-300 transition-opacity hover:text-cyan-300";

  return (
    <div className="relative flex min-w-0 flex-1">
      <div
        ref={setRef}
        onWheel={onWheel}
        className={`min-w-0 flex-1 ${className}`}
      >
        {children}
      </div>
      <button
        type="button"
        tabIndex={canLeft ? 0 : -1}
        onClick={() => step("left")}
        title="Scroll tabs left"
        style={{
          background:
            "linear-gradient(to right, var(--smp-surface, #0b0f17) 45%, transparent)",
        }}
        className={`${arrowCls} left-0 justify-start pl-1 ${
          canLeft ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      <button
        type="button"
        tabIndex={canRight ? 0 : -1}
        onClick={() => step("right")}
        title="Scroll tabs right"
        style={{
          background:
            "linear-gradient(to left, var(--smp-surface, #0b0f17) 45%, transparent)",
        }}
        className={`${arrowCls} right-0 justify-end pr-1 ${
          canRight ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
};
