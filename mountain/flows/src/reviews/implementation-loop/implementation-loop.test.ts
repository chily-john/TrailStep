import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { runWorkflow, stubProviderConfig, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";
import { implementationLoop } from "./implementation-loop.js";
import {
  IMPLEMENTATION_LOOP_LIMITS,
  IMPLEMENTATION_LOOP_STATE_KEYS,
  implementationLoopOutput,
} from "./schema.js";

type JsonObject = Record<string, unknown>;

type ScriptEntry =
  | JsonObject
  | ((context: { readonly cwd: string }) => JsonObject | Promise<JsonObject>);

interface RunnerScripts {
  readonly [stepId: string]: readonly ScriptEntry[];
}

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function writeVerificationContract(root: string, fullGate: string): Promise<void> {
  const pass = 'node -e "process.exit(0)"';
  await writeAt(
    root,
    ".mountain/verification.json",
    `${JSON.stringify(
      {
        schemaVersion: 1,
        commands: {
          edit: pass,
          focusedTests: pass,
          fullGate,
          realSurface: pass,
          generatedSync: pass,
        },
      },
      null,
      2,
    )}\n`,
  );
}

function createRunner(scripts: RunnerScripts, cwd: string) {
  const counts = new Map<string, number>();
  const prompts: Record<string, string[]> = {};
  const keys = Object.keys(scripts).sort((left, right) => right.length - left.length);
  const runner = async (request: { readonly outputFile: string; readonly promptFile: string }) => {
    const prompt = await readFile(request.promptFile, "utf8");
    const match = request.outputFile.match(/\/steps\/\d+-([^/]+)\//);
    const stepId = match?.[1] ?? keys.find((key) => request.outputFile.includes(key));
    if (stepId === undefined) {
      throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
    }
    const queue = scripts[stepId];
    if (queue === undefined) {
      throw new Error(`No stub script for ${stepId}`);
    }
    const index = counts.get(stepId) ?? 0;
    counts.set(stepId, index + 1);
    const entry = queue[Math.min(index, queue.length - 1)];
    if (entry === undefined) {
      throw new Error(`No stub output for ${stepId}`);
    }
    prompts[stepId] = [...(prompts[stepId] ?? []), prompt];
    const output = typeof entry === "function" ? await entry({ cwd }) : entry;
    await mkdir(dirname(request.outputFile), { recursive: true });
    await writeFile(request.outputFile, JSON.stringify(output), "utf8");
    return { exitCode: 0 };
  };
  return { runner, prompts, counts };
}

function passingScripts(overrides: Partial<RunnerScripts> = {}): RunnerScripts {
  return {
    plan: [{ status: "completed", summary: "Plan ready.", plan: "1. Edit src/a.ts" }],
    "plan-review": [{ status: "completed", summary: "Plan approved.", findings: [] }],
    implement: [{ status: "completed", summary: "Implemented.", changedFiles: ["src/a.ts"] }],
    fix: [{ status: "completed", summary: "Fixed.", changedFiles: ["src/fix.ts"] }],
    review: [{ status: "completed", summary: "Looks good.", findings: [] }],
    ...overrides,
  };
}

function visitedStepIds(result: {
  readonly events: readonly { readonly type: string; readonly stepId?: string }[];
}): string[] {
  return result.events
    .filter((event) => event.type === "step.started" && event.stepId !== undefined)
    .map((event) => String(event.stepId));
}

function outputStepId(outputFile: string): string | undefined {
  const match = outputFile.match(/\/steps\/\d+-([^/]+)\//);
  return match?.[1];
}

async function replayWithGlobalStateEdit(options: {
  readonly name: string;
  readonly fullGate: string;
  readonly input: Parameters<typeof implementationLoop>[0];
  readonly setup?: (cwd: string) => Promise<void>;
  readonly edit: (globalState: JsonObject, runDir: string) => void | Promise<void>;
}) {
  const cwd = tmpProject(options.name);
  await writeVerificationContract(cwd, options.fullGate);
  await options.setup?.(cwd);
  const passing = createRunner(passingScripts(), cwd);
  const runName = `${options.name}-initial`;
  const failed = await runWorkflow({
    workflow: implementationLoop,
    input: options.input,
    runName,
    cwd,
    trailstepConfig: baseConfig,
    workingAgentProcessRunner: async (request) => {
      if (outputStepId(request.outputFile) === "review") {
        throw new Error("sabotage after validate");
      }
      return await passing.runner(request);
    },
  });
  expect(failed.status, `${options.name} initial run must fail after validate`).toBe("failure");
  if (failed.status !== "failure") throw new Error("initial run did not fail");
  const runDir = join(cwd, ".trailstep", "runs", runName);
  const globalStatePath = join(runDir, "global-state.json");
  const globalState = JSON.parse(await readFile(globalStatePath, "utf8")) as JsonObject;
  await options.edit(globalState, runDir);
  await writeFile(globalStatePath, `${JSON.stringify(globalState, null, 2)}\n`, "utf8");
  await rm(join(cwd, ".mountain"), { recursive: true, force: true });
  return await runWorkflow({
    workflow: implementationLoop,
    retry: { runDir: failed.runDir, kind: "manual" },
    cwd,
    trailstepConfig: baseConfig,
    workingAgentProcessRunner: createRunner(passingScripts(), cwd).runner,
  });
}

const baseConfig = stubProviderConfig();

describe("implementationLoop workflow", () => {
  it("runs the pass path with deterministic runner checks and prompt context wiring", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-pass-");
    await writeAt(cwd, "src/a.ts", "export const a = 1;\n");
    await writeAt(cwd, ".mountain/README.md", "# Charter index\nARCH_TOKEN\n");
    await writeAt(cwd, ".mountain/charter.md", "# Charter\nARCH_TOKEN\n");
    await writeAt(cwd, ".mountain/decisions/ARCH-001.md", "# Decision\n");
    await writeVerificationContract(cwd, "node -e \"console.log('GATE_OK')\"");
    await writeAt(
      cwd,
      ".mountain/validation.json",
      `${JSON.stringify({
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "play", command: [process.execPath, "-e", "process.exit(0)"] }],
          },
        },
      })}\n`,
    );
    const { runner, prompts } = createRunner(passingScripts(), cwd);

    const result = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Add REQUEST_TOKEN support.", context: "CONTEXT_TOKEN" },
      runName: "implementation-loop-pass",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(implementationLoopOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "completed",
      summary: "Looks good.",
      findings: [],
      changedFiles: ["src/a.ts"],
    });
    expect(result.output.checks).toHaveLength(1);
    expect(result.output.checks[0]).toMatchObject({ passed: true, provenance: "runner" });
    expect(visitedStepIds(result)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "implement",
      "validate",
      "review",
      "done",
    ]);

    const planPrompt = prompts.plan?.[0] ?? "";
    expect(planPrompt).toContain("REQUEST_TOKEN");
    expect(planPrompt).toContain("CONTEXT_TOKEN");
    expect(planPrompt).toContain("ARCH_TOKEN");
    expect(planPrompt).toContain("## Project verification contract");
    expect(planPrompt).toContain("## Project surface contract");
    expect(planPrompt).toContain("## Real-surface validation");

    const implementPrompt = prompts.implement?.[0] ?? "";
    expect(implementPrompt).toContain("1. Edit src/a.ts");
    expect(implementPrompt).toContain("ARCH_TOKEN");
    expect(implementPrompt).toContain("## Project verification contract");
    expect(implementPrompt).toContain("## Project surface contract");
    expect(implementPrompt).toContain("## Real-surface validation");
    expect(implementPrompt).toMatch(/Implementer focus/i);

    const reviewPrompt = prompts.review?.[0] ?? "";
    expect(reviewPrompt).toContain("src/a.ts");
    expect(reviewPrompt).toContain("GATE_OK");
    expect(reviewPrompt).toContain("## Real-surface validation");
    expect(reviewPrompt).toMatch(/Reviewer focus/i);
  });

  it("runs a portable fixture with no .mountain using package.json fallback", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-portable-");
    await writeAt(
      cwd,
      "package.json",
      `${JSON.stringify({
        name: "portable-fixture",
        private: true,
        scripts: { "test:fast": 'node -e "process.exit(0)"' },
      })}\n`,
    );
    expect(existsSync(join(cwd, ".mountain"))).toBe(false);
    const { runner } = createRunner(passingScripts(), cwd);

    const result = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Portable change.", verificationTier: "focused" },
      runName: "implementation-loop-portable",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.output.status).toBe("completed");
    expect(result.output.checks[0]).toMatchObject({
      command: "pnpm run test:fast",
      provenance: "runner",
      passed: true,
    });
  });

  it("routes a failed validation to the bounded fix loop and then passes", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-validation-fix-");
    await writeVerificationContract(
      cwd,
      "node -e \"process.exit(require('node:fs').existsSync('fixed.txt') ? 0 : 1)\"",
    );
    const { runner, prompts } = createRunner(
      passingScripts({
        fix: [
          async ({ cwd: projectCwd }) => {
            await writeAt(projectCwd, "fixed.txt", "fixed\n");
            return {
              status: "completed",
              summary: "Fixed validation failure.",
              changedFiles: ["fixed.txt"],
            };
          },
        ],
      }),
      cwd,
    );

    const result = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Fix validation failure." },
      runName: "implementation-loop-validation-fix",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.output.status).toBe("completed");
    expect(result.output.changedFiles).toEqual(["src/a.ts", "fixed.txt"]);
    expect(result.output.checks).toHaveLength(1);
    expect(result.output.checks[0]?.provenance).toBe("runner");
    expect(visitedStepIds(result)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "implement",
      "validate",
      "fix",
      "validate",
      "review",
      "done",
    ]);
    expect(prompts.fix?.[0]).toContain('Verification command "fullGate" failed');
  });

  it("routes blocking review findings to fix and re-review, then completes", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-review-fix-");
    await writeVerificationContract(cwd, 'node -e "process.exit(0)"');
    const { runner, prompts } = createRunner(
      passingScripts({
        review: [
          {
            status: "completed",
            summary: "Blocking issue found.",
            findings: [{ severity: "blocking", summary: "REVIEW_BLOCKER_TOKEN", file: "src/a.ts" }],
          },
          {
            status: "completed",
            summary: "Review passed with minor note.",
            findings: [{ severity: "advisory", summary: "ADVISORY_TOKEN" }],
          },
        ],
      }),
      cwd,
    );

    const result = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Address review blockers.", maxFixAttempts: 2 },
      runName: "implementation-loop-review-fix",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.output.status).toBe("completed");
    expect(result.output.findings).toEqual([{ severity: "advisory", summary: "ADVISORY_TOKEN" }]);
    expect(result.output.changedFiles).toEqual(["src/a.ts", "src/fix.ts"]);
    expect(visitedStepIds(result)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "implement",
      "validate",
      "review",
      "fix",
      "validate",
      "review",
      "done",
    ]);
    expect(prompts.fix?.[0]).toContain("REVIEW_BLOCKER_TOKEN");
  });

  it("stops blocked honestly when maxFixAttempts is exhausted or zero", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-blocked-");
    await writeVerificationContract(cwd, "node -e \"console.error('GATE_FAIL'); process.exit(1)\"");
    const { runner } = createRunner(passingScripts(), cwd);

    const exhausted = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Cannot pass gate.", maxFixAttempts: 1 },
      runName: "implementation-loop-exhausted",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: runner,
    });
    expect(exhausted.status).toBe("success");
    if (exhausted.status !== "success") return;
    expect(exhausted.output.status).toBe("blocked");
    expect(exhausted.output.checks[0]?.provenance).toBe("runner");
    expect(exhausted.output.checks[0]?.passed).toBe(false);
    expect(exhausted.output.findings.some((finding) => finding.severity === "blocking")).toBe(true);
    expect(exhausted.output.changedFiles).toEqual(["src/a.ts", "src/fix.ts"]);
    expect(visitedStepIds(exhausted)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "implement",
      "validate",
      "fix",
      "validate",
      "done",
    ]);

    const zeroFixes = tmpProject("trailstep-implementation-loop-zero-fix-");
    await writeVerificationContract(
      zeroFixes,
      "node -e \"console.error('GATE_FAIL'); process.exit(1)\"",
    );
    const { runner: zeroRunner } = createRunner(passingScripts(), zeroFixes);
    const noFix = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Cannot pass gate.", maxFixAttempts: 0 },
      runName: "implementation-loop-no-fix",
      cwd: zeroFixes,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: zeroRunner,
    });
    expect(noFix.status).toBe("success");
    if (noFix.status !== "success") return;
    expect(noFix.output.status).toBe("blocked");
    expect(visitedStepIds(noFix)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "implement",
      "validate",
      "done",
    ]);
  });

  it("routes blocking plan review back to plan once and blocks when still blocking", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-plan-revision-");
    await writeVerificationContract(cwd, 'node -e "process.exit(0)"');
    const { runner, prompts } = createRunner(
      passingScripts({
        plan: [
          { status: "completed", summary: "First plan.", plan: "FIRST_PLAN" },
          { status: "completed", summary: "Revised plan.", plan: "SECOND_PLAN" },
        ],
        "plan-review": [
          {
            status: "completed",
            summary: "Needs revision.",
            findings: [{ severity: "blocking", summary: "PLAN_BLOCKER_TOKEN" }],
          },
          { status: "completed", summary: "Plan approved.", findings: [] },
        ],
      }),
      cwd,
    );

    const result = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Revise plan once." },
      runName: "implementation-loop-plan-revision",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.output.status).toBe("completed");
    expect(visitedStepIds(result)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "plan",
      "plan-review",
      "implement",
      "validate",
      "review",
      "done",
    ]);
    expect(prompts.plan?.[1]).toContain("PLAN_BLOCKER_TOKEN");

    const blockedCwd = tmpProject("trailstep-implementation-loop-plan-blocked-");
    await writeVerificationContract(blockedCwd, 'node -e "process.exit(0)"');
    const { runner: blockedRunner } = createRunner(
      passingScripts({
        "plan-review": [
          {
            status: "completed",
            summary: "Still blocking.",
            findings: [{ severity: "blocking", summary: "STILL_BLOCKED" }],
          },
        ],
      }),
      blockedCwd,
    );
    const blocked = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Never approve plan." },
      runName: "implementation-loop-plan-blocked",
      cwd: blockedCwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: blockedRunner,
    });
    expect(blocked.status).toBe("success");
    if (blocked.status !== "success") return;
    expect(blocked.output.status).toBe("blocked");
    expect(blocked.output.findings.some((finding) => finding.summary === "STILL_BLOCKED")).toBe(
      true,
    );
    expect(visitedStepIds(blocked)).toEqual([
      "prepare-loop",
      "plan",
      "plan-review",
      "plan",
      "plan-review",
      "done",
    ]);
  });

  it("replays persisted validation without re-reading .mountain and fails closed when the result is missing", async () => {
    const cwd = tmpProject("trailstep-implementation-loop-replay-");
    await writeVerificationContract(cwd, "node -e \"console.log('PERSISTED_VALIDATION')\"");
    const first = createRunner(passingScripts(), cwd);

    const runName = "implementation-loop-replay";
    const failed = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Replay validated work." },
      runName,
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: async (request) => {
        if (outputStepId(request.outputFile) === "review") {
          throw new Error("sabotage after validate");
        }
        return await first.runner(request);
      },
    });
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") return;
    await rm(join(cwd, ".mountain"), { recursive: true, force: true });

    const resumed = await runWorkflow({
      workflow: implementationLoop,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: createRunner(passingScripts(), cwd).runner,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") return;
    expect(resumed.output.status).toBe("completed");
    expect(resumed.output.checks[0]).toMatchObject({
      provenance: "runner",
      passed: true,
    });

    const missingCwd = tmpProject("trailstep-implementation-loop-replay-missing-");
    await writeVerificationContract(missingCwd, 'node -e "process.exit(0)"');
    const missingRunName = "implementation-loop-replay-missing";
    const missingPassing = createRunner(passingScripts(), missingCwd);
    const failedMissing = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Replay missing validation result.", maxFixAttempts: 0 },
      runName: missingRunName,
      cwd: missingCwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: async (request) => {
        if (outputStepId(request.outputFile) === "review") {
          throw new Error("sabotage after validate");
        }
        return await missingPassing.runner(request);
      },
    });
    expect(failedMissing.status).toBe("failure");
    if (failedMissing.status !== "failure") return;
    const missingRunDir = join(missingCwd, ".trailstep", "runs", missingRunName);
    const missingGlobalStatePath = join(missingRunDir, "global-state.json");
    const missingGlobalState = JSON.parse(
      await readFile(missingGlobalStatePath, "utf8"),
    ) as JsonObject;
    delete missingGlobalState[IMPLEMENTATION_LOOP_STATE_KEYS.validation(1)];
    await writeFile(
      missingGlobalStatePath,
      `${JSON.stringify(missingGlobalState, null, 2)}\n`,
      "utf8",
    );
    await rm(join(missingCwd, ".mountain"), { recursive: true, force: true });

    const missingResumed = await runWorkflow({
      workflow: implementationLoop,
      retry: { runDir: failedMissing.runDir, kind: "manual" },
      cwd: missingCwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: createRunner(passingScripts(), missingCwd).runner,
    });
    expect(missingResumed.status).toBe("success");
    if (missingResumed.status !== "success") return;
    expect(missingResumed.output.status).toBe("blocked");
    expect(missingResumed.output.checks).toEqual([]);
    expect(
      missingResumed.output.findings.some((finding) =>
        finding.summary.includes("implementation_loop_validation_replay_missing"),
      ),
    ).toBe(true);
  });

  it("fails closed as typed blocked replay when persisted validation checks are corrupt or non-runner", async () => {
    const scenarios: Array<{
      readonly label: string;
      readonly checks: readonly JsonObject[];
    }> = [
      {
        label: "corrupt-shape",
        checks: [{ command: "node -e ok", passed: "yes", provenance: "runner", extra: true }],
      },
      {
        label: "non-runner-provenance",
        checks: [{ command: 'node -e "process.exit(0)"', passed: true, provenance: "cell" }],
      },
      {
        label: "missing-command",
        checks: [{ passed: true, provenance: "runner" }],
      },
    ];

    for (const scenario of scenarios) {
      const resumed = await replayWithGlobalStateEdit({
        name: `trailstep-implementation-loop-replay-${scenario.label}-`,
        fullGate: 'node -e "process.exit(0)"',
        input: { request: "Replay corrupted persisted validation." },
        edit: (globalState) => {
          const entry = globalState[IMPLEMENTATION_LOOP_STATE_KEYS.validation(1)] as
            | Record<string, unknown>
            | undefined;
          if (entry === undefined) throw new Error("persisted validation result missing");
          entry.checks = scenario.checks;
        },
      });
      const failureMessage = resumed.status === "failure" ? `: ${resumed.failure.message}` : "";
      expect(resumed.status, `${scenario.label}${failureMessage}`).toBe("success");
      if (resumed.status !== "success") continue;
      expect(resumed.output.status, scenario.label).toBe("blocked");
      expect(resumed.output.checks, scenario.label).toEqual([]);
      expect(
        resumed.output.findings.some((finding) =>
          finding.summary.includes("implementation_loop_validation_replay_missing"),
        ),
        scenario.label,
      ).toBe(true);
    }
  });

  it("clips an oversized valid surface section before persisting and replays it", async () => {
    const longArg = "a".repeat(4_000);
    const surfaceContract = {
      schemaVersion: 1,
      surfaces: {
        cli: {
          kind: "cli",
          cwd: ".",
          drive: Array.from({ length: 8 }, (_, index) => ({
            id: `drive-${index}`,
            command: [process.execPath, "-e", longArg],
          })),
        },
      },
    };
    let persistedSurfaceSection = "";
    const resumed = await replayWithGlobalStateEdit({
      name: "trailstep-implementation-loop-surface-bound-",
      fullGate: 'node -e "process.exit(0)"',
      input: { request: "Replay oversized valid surface contract." },
      setup: async (cwd) => {
        await writeAt(cwd, ".mountain/validation.json", `${JSON.stringify(surfaceContract)}\n`);
      },
      edit: (globalState) => {
        const prepared = globalState[IMPLEMENTATION_LOOP_STATE_KEYS.prepared] as
          | { readonly contracts?: { readonly sections?: { readonly surface?: unknown } } }
          | undefined;
        persistedSurfaceSection =
          typeof prepared?.contracts?.sections?.surface === "string"
            ? prepared.contracts.sections.surface
            : "";
      },
    });
    expect(persistedSurfaceSection.length).toBeGreaterThan(0);
    expect(persistedSurfaceSection.length).toBeLessThanOrEqual(
      IMPLEMENTATION_LOOP_LIMITS.maxValidationSectionLength,
    );
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") return;
    expect(resumed.output.status).toBe("completed");
  });

  it("fails fast on malformed verification, empty contracts, missing tier commands and malformed surfaces without agent calls", async () => {
    type Scenario = {
      readonly name: string;
      readonly input?: Parameters<typeof implementationLoop>[0];
      readonly setup: (cwd: string) => Promise<void>;
      readonly expected: string;
    };
    const scenarios: readonly Scenario[] = [
      {
        name: "trailstep-loop-contract-malformed-verification-",
        setup: async (cwd) => {
          await writeAt(cwd, ".mountain/verification.json", "{ not json");
        },
        expected: "verification_contract_invalid",
      },
      {
        name: "trailstep-loop-contract-empty-",
        setup: async () => {},
        expected: "validation_contract_empty",
      },
      {
        name: "trailstep-loop-contract-missing-tier-",
        setup: async (cwd) => {
          await writeAt(
            cwd,
            "package.json",
            JSON.stringify({ name: "fixture", scripts: { lint: "eslint ." } }),
          );
        },
        expected: "validation_command_unavailable",
      },
      {
        name: "trailstep-loop-contract-malformed-surface-",
        setup: async (cwd) => {
          await writeVerificationContract(cwd, 'node -e "process.exit(0)"');
          await writeAt(cwd, ".mountain/validation.json", "{ not json");
        },
        expected: "surface_contract_invalid",
      },
    ];
    for (const scenario of scenarios) {
      const cwd = tmpProject(scenario.name);
      await scenario.setup(cwd);
      const canary = join(cwd, "agent-canary.txt");
      let agentCalled = false;
      const runner = async () => {
        agentCalled = true;
        await writeFile(canary, "called", "utf8");
        return { exitCode: 0 };
      };
      const result = await runWorkflow({
        workflow: implementationLoop,
        input: scenario.input ?? { request: "Do the bounded work." },
        runName: `${scenario.name}run`,
        cwd,
        trailstepConfig: baseConfig,
        workingAgentProcessRunner: runner,
      });
      expect(result.status, scenario.name).toBe("success");
      if (result.status !== "success") continue;
      expect(result.output.status, scenario.name).toBe("blocked");
      expect(result.output.checks, scenario.name).toEqual([]);
      expect(result.output.changedFiles, scenario.name).toEqual([]);
      const summaries = result.output.findings.map((finding) => finding.summary).join("\n");
      expect(summaries, scenario.name).toContain(scenario.expected);
      expect(visitedStepIds(result), scenario.name).toEqual(["prepare-loop", "done"]);
      expect(
        result.events.some(
          (event) =>
            event.type === "step.started" &&
            (event.stepId === "plan" || event.stepId === "implement" || event.stepId === "fix"),
        ),
        scenario.name,
      ).toBe(false);
      expect(agentCalled, scenario.name).toBe(false);
      expect(existsSync(canary), scenario.name).toBe(false);
    }
  });

  it("replays a blocked prepare-loop directly to blocked done without re-reading disk or calling agents", async () => {
    const cwd = tmpProject("trailstep-loop-contract-replay-blocked-");
    await writeAt(cwd, ".mountain/verification.json", "{ not json");
    let agentCalled = false;
    const failed = await runWorkflow({
      workflow: implementationLoop,
      input: { request: "Replay blocked prepare." },
      runName: "implementation-loop-blocked-prepare-initial",
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: async () => {
        agentCalled = true;
        return { exitCode: 0 };
      },
      eventSink: async (event) => {
        if (event.type !== "step.completed" || event.stepId !== "prepare-loop") return;
        const runDir = join(cwd, ".trailstep", "runs", event.runId);
        const statePath = join(runDir, "state.json");
        await rm(statePath, { force: true });
        await mkdir(statePath, { recursive: true });
      },
    });
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") return;
    await rm(join(failed.runDir, "state.json"), { recursive: true, force: true });
    await rm(join(cwd, ".mountain"), { recursive: true, force: true });
    await writeAt(
      cwd,
      ".mountain/verification.json",
      JSON.stringify({
        schemaVersion: 1,
        commands: {
          edit: 'node -e "process.exit(0)"',
          focusedTests: 'node -e "process.exit(0)"',
          fullGate: 'node -e "process.exit(0)"',
          realSurface: 'node -e "process.exit(0)"',
          generatedSync: 'node -e "process.exit(0)"',
        },
      }),
    );

    const resumed = await runWorkflow({
      workflow: implementationLoop,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      trailstepConfig: baseConfig,
      workingAgentProcessRunner: async () => {
        agentCalled = true;
        return { exitCode: 0 };
      },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") return;
    expect(resumed.output.status).toBe("blocked");
    const summaries = resumed.output.findings.map((finding) => finding.summary).join("\n");
    expect(summaries).toContain("verification_contract_invalid");
    expect(agentCalled).toBe(false);
    expect(
      resumed.events.some(
        (event) =>
          event.type === "step.started" &&
          (event.stepId === "plan" || event.stepId === "implement" || event.stepId === "fix"),
      ),
    ).toBe(false);
  });
});
