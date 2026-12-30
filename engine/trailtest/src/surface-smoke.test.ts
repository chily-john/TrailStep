import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { runSurfaceSmoke } from "./index.js";

const cliEntry = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));

/* The real-surface smoke spawns the built CLI several times; it opts in to a
 * 30s budget over the shared 10s default while still requiring a local build. */
describe("runSurfaceSmoke", () => {
  it("exercises fixture run, wait -> answer -> continue, machine JSON and quiet stderr", async () => {
    const result = await runSurfaceSmoke({ cliEntry });

    expect(result.checks).toEqual([
      "fixture-run-machine-json",
      "fixture-output-machine-json",
      "pending-wait-core-read",
      "wait-answer-machine-json",
      "wait-answer-continue-machine-json",
      "continued-output-machine-json",
      "core-run-summaries",
    ]);
    expect(result.runId).toBe("smoke-run");
    expect(result.waitRunId).toBe("smoke-wait");
  }, 30_000);
});
