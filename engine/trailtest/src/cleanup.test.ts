import { existsSync } from "node:fs";

import { afterAll, describe, expect, it } from "vitest";

const createdDirs: string[] = [];

afterAll(() => {
  expect(createdDirs.length).toBeGreaterThan(0);
  for (const dir of createdDirs) {
    expect(existsSync(dir), `${dir} should be removed when the Vitest file finishes`).toBe(false);
  }
});

// Register the helper after this file's assertion hook: Vitest runs afterAll
// hooks last-in-first-out, so the helper's cleanup runs before the assertion.
const { tmpDir, tmpProject } = await import("./index.js");

describe("Vitest temp-dir cleanup", () => {
  it("creates real directories that the helper removes after the file", () => {
    const dir = tmpDir("trailtest-vitest-cleanup-");
    const project = tmpProject("trailtest-vitest-cleanup-project-");
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(project)).toBe(true);
    createdDirs.push(dir, project);
  });
});
