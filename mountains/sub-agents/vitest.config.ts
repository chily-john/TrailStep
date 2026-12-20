import { defineConfig } from "vitest/config";

import { sharedResolveConfig, sharedTestConfig } from "../../vitest.shared.js";

export default defineConfig({
  resolve: sharedResolveConfig,
  test: { ...sharedTestConfig },
});
