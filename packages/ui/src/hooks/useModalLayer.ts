import { useEffect, useId, useRef } from "react";
import type React from "react";

/**
 * Shared modal stack. Each open modal registers a layer; only the topmost
 * layer reacts to backdrop clicks and Escape, so closing never cascades.
 */
const stack: string[] = [];
const closers = new Map<string, () => void>();
let escapeBound = false;

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  closers.get(top)?.();
}

function syncEscapeListener() {
  if (stack.length > 0 && !escapeBound) {
    window.addEventListener("keydown", onKeyDown);
    escapeBound = true;
  } else if (stack.length === 0 && escapeBound) {
    window.removeEventListener("keydown", onKeyDown);
    escapeBound = false;
  }
}

export interface ModalBackdropProps {
  onMouseDown: (e: React.MouseEvent) => void;
  onClick: (e: React.MouseEvent) => void;
}

/**
 * Register a modal in the stack while `active`. Spread the returned props on
 * the backdrop element: clicks directly on it (not on the dialog inside) close
 * the modal only if it is the topmost one.
 */
export function useModalLayer(
  active: boolean,
  onClose: () => void,
): ModalBackdropProps {
  const id = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const pressedOnBackdrop = useRef(false);

  useEffect(() => {
    if (!active) return;
    stack.push(id);
    closers.set(id, () => closeRef.current());
    syncEscapeListener();
    return () => {
      const idx = stack.indexOf(id);
      if (idx >= 0) stack.splice(idx, 1);
      closers.delete(id);
      syncEscapeListener();
    };
  }, [active, id]);

  return {
    onMouseDown: (e) => {
      pressedOnBackdrop.current = e.target === e.currentTarget;
    },
    onClick: (e) => {
      const wasBackdropPress = pressedOnBackdrop.current;
      pressedOnBackdrop.current = false;
      if (e.target !== e.currentTarget || !wasBackdropPress) return;
      if (stack[stack.length - 1] !== id) return;
      closeRef.current();
    },
  };
}
