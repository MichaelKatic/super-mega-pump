import React, { useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

interface DiffViewerProps {
  oldContent: string;
  newContent: string;
}

const darkTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#090b10",
      color: "#e6edf3",
      fontSize: "12px",
      height: "100%",
    },
    ".cm-gutters": {
      backgroundColor: "#0d1117",
      color: "#6e7681",
      borderRight: "1px solid #1f2633",
    },
    ".cm-changedLine": {
      backgroundColor: "rgba(56, 189, 248, 0.08)",
    },
    ".cm-deletedChunk": {
      backgroundColor: "rgba(244, 63, 94, 0.14)",
    },
    ".cm-insertedLine": {
      backgroundColor: "rgba(16, 185, 129, 0.14)",
    },
  },
  { dark: true },
);

export const DiffViewer: React.FC<DiffViewerProps> = ({
  oldContent,
  newContent,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    el.innerHTML = "";
    const view = new MergeView({
      parent: el,
      a: {
        doc: oldContent,
        extensions: [
          EditorView.editable.of(false),
          EditorState.readOnly.of(true),
          darkTheme,
        ],
      },
      b: {
        doc: newContent,
        extensions: [
          EditorView.editable.of(false),
          EditorState.readOnly.of(true),
          darkTheme,
        ],
      },
      collapseUnchanged: { margin: 3, minSize: 4 },
    });

    return () => {
      view.destroy();
    };
  }, [oldContent, newContent]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full overflow-auto rounded-md border bg-[#090b10]"
    />
  );
};
