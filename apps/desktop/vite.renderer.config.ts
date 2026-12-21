import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@pump/shared": path.resolve(
        __dirname,
        "../../packages/shared/src/index.ts",
      ),
      "@pump/ui/styles.css": path.resolve(
        __dirname,
        "../../packages/ui/src/styles.css",
      ),
      "@pump/ui": path.resolve(__dirname, "../../packages/ui/src/index.ts"),
    },
  },
  server: {
    port: 5197,
    strictPort: true,
    // Errors are shown by src/devErrorToast.ts instead of the full-screen overlay
    hmr: { overlay: false },
    fs: {
      allow: [path.resolve(__dirname, "../..")],
    },
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "zustand",
      "zustand/react/shallow",
      "lucide-react",
    ],
    exclude: ["@pump/ui", "@pump/shared"],
  },
});
