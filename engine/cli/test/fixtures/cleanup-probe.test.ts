import { existsSync, writeFileSync } from "node:fs";

import { expect, it } from "vitest";

import { tmpProject } from "../../src/test-support/isolated.js";

it("creates CLI helper dirs for the outer Vitest cleanup probe", () => {
  const project = tmpProject("trailtest-cli-vitest-probe-");
  const marker = process.env.CLI_CLEANUP_PROBE_MARKER;
  if (marker !== undefined) {
    writeFileSync(marker, JSON.stringify({ home: process.env.HOME, project }), "utf8");
  }
  expect(existsSync(project)).toBe(true);
});
