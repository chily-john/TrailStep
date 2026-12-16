import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { sharedTestConfig } from "../../vitest.shared.js";

export default defineConfig({
  resolve: {
    alias: {
      "@trailstep/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
    },
  },
  test: { ...sharedTestConfig },
});
