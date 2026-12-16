import { defineConfig } from "vitest/config";

import { sharedTestConfig } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...sharedTestConfig,
    // create-flows workflow-level e2e suites run longer than the shared 30s.
    testTimeout: 60_000,
  },
});
