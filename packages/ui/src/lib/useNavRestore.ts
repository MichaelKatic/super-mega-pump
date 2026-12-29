import { useEffect } from "react";
import { useNavHistoryStore, type NavRestoreRequest } from "../store/useNavHistoryStore.js";

/**
 * Lets a tab body apply a history jump (scroll offset / line). Content often loads after the
 * tab activates, so the request is applied twice before it is cleared.
 */
export function useNavRestore(
  tabId: string | null,
  apply: (req: NavRestoreRequest) => void,
): void {
  const pending = useNavHistoryStore((s) => s.pending);
  useEffect(() => {
    if (!pending || !tabId || pending.tabId !== tabId) return;
    const first = setTimeout(() => apply(pending), 60);
    const second = setTimeout(() => {
      apply(pending);
      useNavHistoryStore.getState().clearPending(pending.nonce);
    }, 350);
    return () => {
      clearTimeout(first);
      clearTimeout(second);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, tabId]);
}
