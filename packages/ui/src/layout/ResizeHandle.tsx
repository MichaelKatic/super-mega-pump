import React, { memo, useRef, useState } from "react";

interface ResizeHandleProps {
  /** "vertical" = vertical bar dragged left/right; "horizontal" = horizontal bar dragged up/down */
  orientation: "vertical" | "horizontal";
  onResizeStart?: () => void;
  onDragDelta: (deltaPx: number) => void;
  className?: string;
}

export const ResizeHandle: React.FC<ResizeHandleProps> = memo(
  ({ orientation, onResizeStart, onDragDelta, className = "" }) => {
    const [active, setActive] = useState(false);
    const startPosRef = useRef<number>(0);

    const isVertical = orientation === "vertical";

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      startPosRef.current = isVertical ? e.clientX : e.clientY;
      setActive(true);
      onResizeStart?.();
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!active) return;
      const current = isVertical ? e.clientX : e.clientY;
      onDragDelta(current - startPosRef.current);
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!active) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setActive(false);
    };

    return (
      <div
        role="separator"
        aria-orientation={orientation}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`shrink-0 select-none transition-colors ${
          isVertical
            ? "w-[4px] cursor-col-resize"
            : "h-[4px] cursor-row-resize"
        } ${
          active
            ? "bg-cyan-400/70"
            : "bg-slate-800/80 hover:bg-cyan-500/50"
        } ${className}`}
      />
    );
  },
);
