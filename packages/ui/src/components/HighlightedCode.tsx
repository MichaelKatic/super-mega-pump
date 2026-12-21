import React, { memo, useMemo } from "react";
import { tokenize } from "../lib/syntaxHighlight.js";

export const HighlightedCode: React.FC<{ code: string; lang: string }> = memo(
  ({ code, lang }) => {
    const tokens = useMemo(() => tokenize(code, lang), [code, lang]);
    return (
      <code>
        {tokens.map((t, i) =>
          t.type === "plain" ? (
            <span key={i} className="smp-syn-plain">
              {t.text}
            </span>
          ) : (
            <span key={i} className={`smp-syn-${t.type}`}>
              {t.text}
            </span>
          ),
        )}
      </code>
    );
  },
);
