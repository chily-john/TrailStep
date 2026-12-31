import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import {
  type ResolvedVerificationContract,
  runDeterministicVerificationCommands,
} from "./verification-contract.js";

function contract(
  commands: ResolvedVerificationContract["commands"],
): ResolvedVerificationContract {
  return { schemaVersion: 1, source: "file", commands };
}

describe("runDeterministicVerificationCommands", () => {
  it("executes deterministic keys in order, never spawns excluded or unavailable keys, and returns runner checks", async () => {
    const cwd = tmpProject("trailstep-verification-execute-");
    const outcomes = await runDeterministicVerificationCommands({
      verification: contract({
        edit: "node -e \"require('fs').appendFileSync('order.txt','edit;')\"",
        focusedTests:
          "node -e \"require('fs').appendFileSync('order.txt','focused;'); console.log('FOCUSED_OK')\"",
        fullGate: "node -e \"console.log('full')\"",
        realSurface: "node -e \"console.log('surface')\"",
        generatedSync: "node -e \"require('fs').writeFileSync('generated-canary.txt','ran')\"",
      }),
      keys: ["focusedTests", "generatedSync", "missing", "edit"],
      cwd,
      timeoutMs: 5_000,
    });

    expect(outcomes.map((outcome) => [outcome.key, outcome.status])).toEqual([
      ["focusedTests", "executed"],
      ["generatedSync", "excluded"],
      ["missing", "unavailable"],
      ["edit", "executed"],
    ]);
    expect(await readFile(join(cwd, "order.txt"), "utf8")).toBe("focused;edit;");
    expect(existsSync(join(cwd, "generated-canary.txt"))).toBe(false);

    const focused = outcomes[0];
    expect(focused?.status).toBe("executed");
    if (focused?.status === "executed") {
      expect(focused.result.classification).toBe("passed");
      expect(focused.check).toMatchObject({
        passed: true,
        provenance: "runner",
      });
      expect(focused.check.outputExcerpt).toContain("FOCUSED_OK");
    }
  });

  it("reports missing deterministic commands as unavailable without spawning", async () => {
    const cwd = tmpProject("trailstep-verification-execute-missing-");
    const outcomes = await runDeterministicVerificationCommands({
      verification: contract({
        edit: "node -e \"require('fs').writeFileSync('edit-canary.txt','ran')\"",
      }),
      keys: ["fullGate"],
      cwd,
      timeoutMs: 5_000,
    });

    expect(outcomes).toEqual([{ key: "fullGate", status: "unavailable" }]);
    expect(existsSync(join(cwd, "edit-canary.txt"))).toBe(false);
  });
});
