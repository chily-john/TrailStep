import { defineConfig } from "vitest/config";

import { sharedResolveConfig, sharedTestConfig } from "../../vitest.shared.js";

export default defineConfig({
  resolve: sharedResolveConfig,
  test: {
    ...sharedTestConfig,
    setupFiles: ["src/test-support/setup-clean-env.ts"],
  },
});
