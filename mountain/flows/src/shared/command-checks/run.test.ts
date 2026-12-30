import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCommandCheck } from "./command-checks.js";

const created: string[] = [];
let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "trailstep-command-checks-"));
  created.push(cwd);
});

afterEach(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("runCommandCheck", () => {
  it("runs an allowlisted command and reports passed with combined output", async () => {
    const result = await runCommandCheck({
      command: "node -e \"console.log('focused ok')\"",
      cwd,
    });
    expect(result).toEqual({
      command: "node -e \"console.log('focused ok')\"",
      classification: "passed",
      passed: true,
      output: "focused ok",
    });
  });

  it("allows broad project commands through the generic policy", async () => {
    const result = await runCommandCheck({ command: "pnpm test", cwd });
    // The generic runner does not reject broad commands as a policy failure;
    // it actually executes `pnpm test` (which fails in this empty temp dir).
    expect(result.classification).not.toBe("skipped");
    expect(result.passed).toBe(false);
  });

  it("skips parse, policy, caller-policy and missing-cwd failures with reasons", async () => {
    expect(await runCommandCheck({ command: "rm -rf dist", cwd })).toEqual({
      command: "rm -rf dist",
      classification: "skipped",
      passed: false,
      reason: "command 'rm' is not allowlisted",
    });
    expect(await runCommandCheck({ command: "pnpm lint | tee log", cwd })).toEqual({
      command: "pnpm lint | tee log",
      classification: "skipped",
      passed: false,
      reason: "shell metacharacter '|' is not allowlisted",
    });
    expect(await runCommandCheck({ command: "pnpm lint", cwd: undefined })).toEqual({
      command: "pnpm lint",
      classification: "skipped",
      passed: false,
      reason: "workflow cwd is unavailable",
    });
    expect(
      await runCommandCheck({
        command: 'node -e "process.exit(0)"',
        cwd,
        validateCommand: () => ({ ok: false, reason: "story broad rejection" }),
      }),
    ).toEqual({
      command: 'node -e "process.exit(0)"',
      classification: "skipped",
      passed: false,
      reason: "story broad rejection",
    });
  });

  it("classifies the three vacuous exit-zero patterns as vacuous and not passed", async () => {
    for (const text of ["No test files found", "Test Files 1 skipped (1)", "Tests 2 skipped (2)"]) {
      const command = `node -e "console.log('${text}')"`;
      const result = await runCommandCheck({ command, cwd });
      expect(result.classification).toBe("vacuous");
      expect(result.passed).toBe(false);
      expect(result.output).toContain(text);
    }
  });

  it("classifies nonzero exits and timeouts as failed with detail and reason", async () => {
    const nonzero = await runCommandCheck({
      command: "node -e \"console.error('boom'); process.exit(3)\"",
      cwd,
    });
    expect(nonzero.classification).toBe("failed");
    expect(nonzero.passed).toBe(false);
    expect(nonzero.reason).toBe("nonzero_exit");
    expect(nonzero.detail).toContain("exit 3");
    expect(nonzero.detail).toContain("boom");

    const timedOut = await runCommandCheck({
      command: 'node -e "setTimeout(function(){}, 5000)"',
      cwd,
      timeoutMs: 50,
    });
    expect(timedOut.classification).toBe("failed");
    expect(timedOut.passed).toBe(false);
    expect(timedOut.reason).toBe("timeout");
    expect(timedOut.detail).toContain("timed out after 50ms");
  });

  it("truncates output keeping both head and tail so tails survive", async () => {
    const command =
      "node -e \"console.log('HEADMARK' + 'x'.repeat(6000) + 'TAILMARK Tests 2 skipped (2)')\"";
    const result = await runCommandCheck({ command, cwd });
    expect(result.classification).toBe("vacuous");
    expect(result.passed).toBe(false);
    expect(result.output).toContain("HEADMARK");
    expect(result.output).toContain("Tests 2 skipped (2)");
    expect(result.output).toContain("… [truncated] …");
    expect((result.output ?? "").length).toBeLessThanOrEqual(4000);
  });

  it("respects a custom output limit and bounds maxBuffer", async () => {
    const outputLimited = await runCommandCheck({
      command: "node -e \"console.log('A'.repeat(300) + 'B'.repeat(300))\"",
      cwd,
      outputLimit: 120,
    });
    expect(outputLimited.classification).toBe("passed");
    expect((outputLimited.output ?? "").length).toBeLessThanOrEqual(120);
    expect(outputLimited.output).toContain("… [truncated] …");

    const overBuffer = await runCommandCheck({
      command: "node -e \"console.log('C'.repeat(2000))\"",
      cwd,
      maxBuffer: 64,
    });
    expect(overBuffer.classification).toBe("failed");
    expect(overBuffer.passed).toBe(false);
  });

  it("bounds tiny output limits without negative slices or marker overflow", async () => {
    const command = "node -e \"console.log('HEAD-' + 'x'.repeat(200) + '-TAIL')\"";
    for (const outputLimit of [0, 5, 15, 16]) {
      const result = await runCommandCheck({ command, cwd, outputLimit });
      expect(result.classification).toBe("passed");
      expect((result.output ?? "").length).toBeLessThanOrEqual(outputLimit);
    }
    const five = await runCommandCheck({ command, cwd, outputLimit: 5 });
    expect(five.output).toBe("HEAD-");
  });
});
