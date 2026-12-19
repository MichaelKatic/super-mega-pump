import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rollupOptions: {
      external: ["ws", "bufferutil", "utf-8-validate"],
    },
  },
});
