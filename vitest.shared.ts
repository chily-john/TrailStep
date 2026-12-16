import { configDefaults } from "vitest/config";

/**
 * Shared test-runner options imported by every package's `vitest.config.ts`.
 *
 * Each package runs `vitest` from its own directory, so a root config is never
 * loaded by `turbo run test`. This module is the single source of test timeouts
 * and artifact excludes; package configs spread it and keep only their own
 * overrides (resolve aliases, setup files, a longer timeout).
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
