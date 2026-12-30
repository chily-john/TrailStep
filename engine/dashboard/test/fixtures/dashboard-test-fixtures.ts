import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it as base } from "vitest";

export const it = base.extend<{ cwd: string }>({
  cwd: async ({ task }, use) => {
    const cwd = await mkdtemp(join(tmpdir(), `trailstep-dashboard-${task.id}-`));
    try {
      await use(cwd);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
});

/**
 * Run `run` with temporary environment overrides, restoring every touched key
 * (including absent keys) after it settles. Async work is awaited before the
 * environment is restored.
 *
 * Intentional per-package copy: dashboard is a private package with no test
 * dependency on trailtest; `it`'s cwd fixture removes its OS temp dir in a
 * Vitest fixture finally block, and behavior is pinned by test-fixtures.test.ts.
 */
export function withEnv<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => T,
): T {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  const restore = (): void => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  let result: T;
  try {
    result = run();
  } catch (error) {
    restore();
    throw error;
  }
  if (isPromiseLike(result)) {
    return Promise.resolve(result).then(
      (value) => {
        restore();
        return value;
      },
      (error: unknown) => {
        restore();
        throw error;
      },
    ) as T;
  }
  restore();
  return result;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { readonly then?: unknown }).then === "function"
  );
}
