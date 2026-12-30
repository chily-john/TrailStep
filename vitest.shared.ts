import { fileURLToPath } from "node:url";
import { configDefaults } from "vitest/config";
import { SlowTestReporter } from "./engine/trailtest/src/vitest-slow-reporter.js";

/**
 * D9 single source-resolution policy: every package's Vitest config resolves
 * `@trailstep/core` to its workspace source entry. Loading the package
 * `dist/` entry in per-package `test:fast` would silently test stale build
 * output; the packed-tarball/build CI keeps the dist boundary covered.
 */
export const sharedResolveConfig = {
  alias: {
    "@trailstep/core": fileURLToPath(new URL("./engine/core/src/index.ts", import.meta.url)),
    "@trailstep/trailtest": fileURLToPath(
      new URL("./engine/trailtest/src/index.ts", import.meta.url),
    ),
  },
};

/**
 * Shared test-runner options imported by every package's `vitest.config.ts`.
 *
 * Each package runs `vitest` from its own directory, so a root config is never
 * loaded by `turbo run test`. This module is the single source of test timeouts,
 * artifact excludes, per-file temp/environment setup and the D9 core source
 * alias; package configs spread it and keep only their own overrides (a longer
 * timeout).
 */
export const sharedTestConfig = {
  exclude: [...configDefaults.exclude, "data/**", ".trailstep/**", "**/.trailstep/**"],
  // Every test file gets a private, afterAll-cleaned OS temp root plus isolated
  // HOME/env from this one setup file (Vitest workers do not run process exit
  // hooks, so cleanup must ride Vitest's lifecycle).
  setupFiles: [
    fileURLToPath(new URL("./engine/cli/src/test-support/setup-clean-env.ts", import.meta.url)),
  ],
  // Every package keeps the default suite timeout tight (10s) so a hang is
  // reported quickly. Genuinely slow tests opt in explicitly at the test or
  // e2e-script level, and the slow-test reporter surfaces anything that
  // approaches the threshold.
  reporters: ["default", new SlowTestReporter()],
  testTimeout: 10_000,
  hookTimeout: 10_000,
};
