import { defineConfig } from "vitest/config";

import { sharedTestConfig } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...sharedTestConfig,
    setupFiles: ["src/test-support/setup-clean-env.ts"],
  },
});
