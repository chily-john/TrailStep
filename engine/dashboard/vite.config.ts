import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

import { trailstepDashboardPlugin } from "./src/server/server";

export default defineConfig(({ command }) => ({
  build: {
    target: "es2022",
  },
  optimizeDeps: {
    esbuildOptions: {
      target: "es2022",
    },
  },
  plugins: [svelte(), ...(command === "serve" ? [trailstepDashboardPlugin()] : [])],
}));
