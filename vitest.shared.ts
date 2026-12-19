import { fileURLToPath } from "node:url";
import { configDefaults } from "vitest/config";

/**
 * D9 single source-resolution policy: every package's Vitest config resolves
 * `@trailstep/core` to its workspace source entry. Loading the package
 * `dist/` entry in per-package `test:fast` would silently test stale build
 * output; the packed-tarball/build CI keeps the dist boundary covered.
 */
export const sharedResolveConfig = {
  alias: {
    "@trailstep/core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
    "@trailstep/trailtest": fileURLToPath(
      new URL("./packages/trailtest/src/index.ts", import.meta.url),
    ),
  },
};

/**
 * Shared test-runner options imported by every package's `vitest.config.ts`.
 *
 * Each package runs `vitest` from its own directory, so a root config is never
 * loaded by `turbo run test`. This module is the single source of test timeouts,
 * artifact excludes, and the D9 core source alias; package configs spread it and
 * keep only their own overrides (setup files, a longer timeout).
 */
export const sharedTestConfig = {
  exclude: [...configDefaults.exclude, "data/**", ".trailstep/**", "**/.trailstep/**"],
  // Workflow-level tests do real filesystem work (sandbox creation, event
  // writes, artifact output). The 5s Vitest default is too tight for them
  // when the whole suite runs in parallel, which made them flaky rather
  // than broken.
  testTimeout: 30_000,
  hookTimeout: 30_000,
};
