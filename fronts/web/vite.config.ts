import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// "/dvf/" behind the private portal; "/" on a hostname of its own.
export default defineConfig({
  base: process.env.DVF_BASE ?? "/dvf/",
  plugins: [react()],
  build: { assetsInlineLimit: 0, chunkSizeWarningLimit: 1500 },
});
