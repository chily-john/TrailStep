import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { initGitRepoInto, runWorkflow, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import {
  architectureSection,
  loadArchitectureContext,
  ORCHESTRATOR_ARCHITECTURE_REFS,
  orchestratorArchitectureRefsForStep,
} from "../../shared/architecture-context/architecture-context.js";
import { workflows } from "../../shared/shared.js";
import { orchestrator } from "./orchestrator.js";
import {
  ORCHESTRATOR_FAILURE_CODES,
  ORCHESTRATOR_WAIT_ID,
  type OrchestratorAction,
} from "./schema.js";

const ACCEPTED_PROJECT = fileURLToPath(
  new URL("../../shared/architecture-context/fixtures/accepted", import.meta.url),
);
const ACCEPTED_MOUNTAIN = join(ACCEPTED_PROJECT, ".mountain");

const TEST_VERIFICATION_COMMAND = 'node -e "process.exit(0)"';
const TEST_VERIFICATION_COMMANDS = {
  edit: TEST_VERIFICATION_COMMAND,
  focusedTests: TEST_VERIFICATION_COMMAND,
  fullGate: TEST_VERIFICATION_COMMAND,
  realSurface: TEST_VERIFICATION_COMMAND,
  generatedSync: TEST_VERIFICATION_COMMAND,
} as const;

const REVIEW_PROOF_MARKER = "REVIEW_PROOF";
const reviewerProofTask = {
  id: "review-proof",
  profile: "reviewer" as const,
  task: `${REVIEW_PROOF_MARKER} independently review the completed work and report findings.`,
};
const reviewerProofAction: OrchestratorAction = {
  type: "dispatch",
  tasks: [reviewerProofTask],
};
const freshVerifyAction: OrchestratorAction = { type: "verify", keys: ["fullGate"] };
const reviewerProofOutput = {
  status: "completed" as const,
  summary: "Review completed with no blocking findings.",
  findings: [],
};

async function writeTestVerificationContract(
  cwd: string,
  commands: Partial<Record<keyof typeof TEST_VERIFICATION_COMMANDS, string>> = {},
): Promise<void> {
  await mkdir(join(cwd, ".mountain"), { recursive: true });
  await writeFile(
    join(cwd, ".mountain", "verification.json"),
    `${JSON.stringify(
      { schemaVersion: 1, commands: { ...TEST_VERIFICATION_COMMANDS, ...commands } },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

async function writeTestSurfaceContract(cwd: string, surfaceId = "cli"): Promise<void> {
  await mkdir(join(cwd, ".mountain"), { recursive: true });
  await writeFile(
    join(cwd, ".mountain", "validation.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        surfaces: {
          [surfaceId]: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "play", command: ["node", "-e", "process.exit(0)"] }],
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

const trailstepConfig = {
  version: 1,
  customProviders: { local: { binary: "local-agent" } },
  agents: { default: [{ provider: "local" }] },
} as const;

type RunnerRequest = {
  readonly promptFile: string;
  readonly outputFile: string;
  readonly cwd: string;
};

interface StubController {
  readonly actions: readonly OrchestratorAction[];
  decideCalls: number;
  readonly decidePrompts: string[];
  readonly cellPrompts: string[];
  readonly runner: (request: RunnerRequest) => Promise<{ readonly exitCode: number }>;
}

async function acceptedArchitecture(): Promise<string> {
  const loaded = await loadArchitectureContext({
    projectDirectory: ACCEPTED_PROJECT,
    stepId: "load-charter",
    refs: ORCHESTRATOR_ARCHITECTURE_REFS,
  });
  if (!loaded.ok) {
    throw new Error(loaded.failure.message);
  }
  return architectureSection(orchestratorArchitectureRefsForStep("decide"), loaded.context);
}

async function projectWithAcceptedCharter(
  prefix: string,
  options: { readonly git?: boolean; readonly verificationContract?: boolean } = {},
): Promise<{ readonly cwd: string; readonly architecture: string }> {
  const cwd = tmpProject(prefix);
  await cp(ACCEPTED_MOUNTAIN, join(cwd, ".mountain"), { recursive: true });
  if (options.verificationContract !== false) {
    await writeTestVerificationContract(cwd);
  }
  if (options.git === true) {
    initGitRepoInto(cwd, {
      initialBranch: "main",
      gitignore: true,
      readme: false,
      commitMessage: "initial",
    });
  }
  return { cwd, architecture: await acceptedArchitecture() };
}

function orchestratorOwnStepIds(): ReadonlySet<string> {
  return new Set(Object.values(workflows.orchestrator).flatMap((route) => [...route]));
}

function orchestratorVisitedStepIds(
  events: readonly { readonly type: string; readonly stepId?: string }[],
): string[] {
  const own = orchestratorOwnStepIds();
  return events.flatMap((event) =>
    event.type === "step.started" && event.stepId !== undefined && own.has(event.stepId)
      ? [event.stepId]
      : [],
  );
}

function createController(
  actions: readonly OrchestratorAction[],
  cellRespond: (prompt: string, request: RunnerRequest) => Promise<void> | void,
): StubController {
  const controller: StubController = {
    actions,
    decideCalls: 0,
    decidePrompts: [],
    cellPrompts: [],
    async runner(request: RunnerRequest) {
      const prompt = await readFile(request.promptFile, "utf8");
      if (prompt.includes("You are the orchestrator conductor")) {
        controller.decidePrompts.push(prompt);
        const action = controller.actions[controller.decideCalls];
        controller.decideCalls += 1;
        if (action === undefined) {
          throw new Error(`Unexpected orchestrator decision call ${controller.decideCalls}.`);
        }
        await writeFile(request.outputFile, JSON.stringify(action), "utf8");
        return { exitCode: 0 };
      }
      if (prompt.includes("You are a continued agent cell")) {
        controller.cellPrompts.push(prompt);
        await cellRespond(prompt, request);
        return { exitCode: 0 };
      }
      throw new Error(`Unexpected prompt in ${request.promptFile}`);
    },
  };
  return controller;
}

async function writeCellOutput(request: RunnerRequest, output: unknown): Promise<void> {
  await writeFile(request.outputFile, JSON.stringify(output), "utf8");
}

function renderedCellResult(prompt: string, taskId: string): string {
  const lines = prompt.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`- task ${taskId} `));
  if (start === -1) {
    throw new Error(`Rendered history has no result for task ${taskId}.`);
  }
  const block = [lines[start]];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.startsWith("  ")) {
      break;
    }
    block.push(line);
  }
  return block.join("\n");
}

const completedCellOutput = {
  status: "completed" as const,
  summary: "Implemented CSV export.",
  result: "Added exporter and tests.",
  changedFiles: ["src/export.ts"],
  artifacts: [
    {
      name: "Report",
      path: "artifacts/report.md",
      mediaType: "text/markdown",
    },
  ],
};

describe("orchestrator description", () => {
  it("references the resolvable architectureCharter workflow ref instead of a bare token", () => {
    expect(orchestrator.description).toContain("@mountain/flows#architectureCharter");
    expect(orchestrator.description).not.toMatch(/\barchitecture-charter\b/);
  });
});

describe("orchestrator S0 conductor", () => {
  it("runs load charter -> dispatch cell -> ask owner wait -> answer -> done with typed output", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter("trailstep-orchestrator-e2e-");
    const question = "Which output format should CSV export use?";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            {
              id: "implement-csv",
              profile: "implementer",
              task: "Implement CSV export for reports.",
              context: "Touch only the reporting module and tests.",
            },
          ],
        },
        { type: "ask_human", question },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "CSV export implemented and ready for owner use.",
          result: "CSV exporter and tests landed.",
        },
      ],
      async (prompt, request) => {
        expect(prompt).toContain(architecture);
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        await writeCellOutput(request, completedCellOutput);
      },
    );

    const runName = "orchestrator-e2e-run";
    let result = await runWorkflow({
      workflow: orchestrator,
      input: {
        request: "Owner request: add CSV export to report output.",
        context: "Owner context: keep the change small.",
      },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator run to park on the owner wait.");
    }
    expect(result.wait).toMatchObject({
      stepId: "ask-human",
      waitId: ORCHESTRATOR_WAIT_ID,
      message: question,
    });
    expect(
      result.events.some(
        (event) =>
          event.type === "wait.started" &&
          event.stepId === "ask-human" &&
          event.payload.waitId === ORCHESTRATOR_WAIT_ID,
      ),
    ).toBe(true);

    expect(controller.decideCalls).toBe(2);
    expect(controller.decidePrompts).toHaveLength(2);
    expect(controller.cellPrompts).toHaveLength(1);
    expect(controller.decidePrompts[0]).toContain(
      "Owner request: add CSV export to report output.",
    );
    expect(controller.decidePrompts[0]).toContain("Owner context: keep the change small.");
    expect(controller.decidePrompts[0]).toContain(architecture);
    expect(controller.decidePrompts[1]).toContain("Implemented CSV export.");
    expect(controller.decidePrompts[1]).toContain("src/export.ts");
    expect(controller.cellPrompts[0]).toContain(architecture);

    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Comma-separated with a header row." }),
      "utf8",
    );

    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "CSV export implemented and ready for owner use.",
      result: "CSV exporter and tests landed.",
      actionsTaken: 5,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });
    expect(controller.cellPrompts).toHaveLength(2);
    expect(controller.decideCalls).toBe(5);
    expect(controller.decidePrompts[2]).toContain(architecture);
    expect(controller.decidePrompts[2]).toContain(question);
    expect(controller.decidePrompts[2]).toContain("Comma-separated with a header row.");
    expect(controller.decidePrompts[4]).toContain("Done gate: satisfied (basis: reviewer_verify)");

    expect(orchestratorVisitedStepIds(result.events)).toEqual([
      "load-charter",
      "decide",
      "dispatch",
      "decide",
      "ask-human",
      "decide",
      "dispatch",
      "decide",
      "verify",
      "decide",
    ]);
    const completed = result.events.find((event) => event.type === "workflow.completed");
    expect(completed?.payload).toMatchObject({
      message: expect.stringContaining(
        "Orchestrator completed: CSV export implemented and ready for owner use.",
      ),
    });
    expect(completed?.payload).toMatchObject({
      message: expect.stringContaining("CSV exporter and tests landed."),
    });
  });

  it("resolves architecture first so architecture failures win over verification contract failures", async () => {
    const missingCwd = tmpProject("trailstep-orchestrator-precedence-missing-");
    await mkdir(join(missingCwd, ".mountain"), { recursive: true });
    await writeFile(join(missingCwd, ".mountain", "verification.json"), "{ not json", "utf8");
    let agentCalled = false;
    const noCharter = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the feature." },
      runName: "orchestrator-precedence-missing-run",
      cwd: missingCwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        agentCalled = true;
        throw new Error("no agent should run when the charter is missing");
      },
    });
    expect(noCharter.status).toBe("failure");
    if (noCharter.status === "failure") {
      expect(noCharter.failure.code).toBe("architecture_context_missing");
      expect(noCharter.failure.details).toMatchObject({ stepId: "load-charter" });
    }
    expect(agentCalled).toBe(false);

    const invalidCwd = tmpProject("trailstep-orchestrator-precedence-invalid-");
    await cp(ACCEPTED_MOUNTAIN, join(invalidCwd, ".mountain"), { recursive: true });
    await rm(join(invalidCwd, ".mountain", "charter.md"));
    await writeFile(
      join(invalidCwd, ".mountain", "verification.json"),
      JSON.stringify({ schemaVersion: 2, commands: TEST_VERIFICATION_COMMANDS }),
      "utf8",
    );
    const brokenArchitecture = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the feature." },
      runName: "orchestrator-precedence-invalid-run",
      cwd: invalidCwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        agentCalled = true;
        throw new Error("no agent should run when the charter is invalid");
      },
    });
    expect(brokenArchitecture.status).toBe("failure");
    if (brokenArchitecture.status === "failure") {
      expect(brokenArchitecture.failure.code).toBe("architecture_context_ref_unknown");
      expect(brokenArchitecture.failure.details).toMatchObject({ stepId: "load-charter" });
    }
    expect(agentCalled).toBe(false);
  });

  it("fails closed with typed failures for invalid and unsupported verification contracts", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-invalid-contract-");
    await writeFile(
      join(cwd, ".mountain", "verification.json"),
      JSON.stringify({ schemaVersion: 1, commands: { edit: "pnpm lint" } }),
      "utf8",
    );
    let agentCalled = false;
    const invalid = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the feature." },
      runName: "orchestrator-invalid-contract-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        agentCalled = true;
        throw new Error("no cell should run for an invalid verification contract");
      },
    });
    expect(invalid.status).toBe("failure");
    if (invalid.status === "failure") {
      expect(invalid.failure.code).toBe("verification_contract_invalid");
      expect(invalid.failure.details).toMatchObject({
        path: ".mountain/verification.json",
        stepId: "load-charter",
      });
      expect(invalid.failure.message).toContain(".mountain/verification.json");
    }
    expect(agentCalled).toBe(false);

    const unsupportedProject = await projectWithAcceptedCharter(
      "trailstep-orchestrator-unsupported-contract-",
    );
    await writeFile(
      join(unsupportedProject.cwd, ".mountain", "verification.json"),
      JSON.stringify({ schemaVersion: 2, commands: TEST_VERIFICATION_COMMANDS }),
      "utf8",
    );
    const unsupported = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the feature." },
      runName: "orchestrator-unsupported-contract-run",
      cwd: unsupportedProject.cwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        throw new Error("no cell should run for an unsupported verification contract");
      },
    });
    expect(unsupported.status).toBe("failure");
    if (unsupported.status === "failure") {
      expect(unsupported.failure.code).toBe("verification_contract_unsupported_version");
      expect(unsupported.failure.details).toMatchObject({
        path: ".mountain/verification.json",
        stepId: "load-charter",
        field: "schemaVersion",
        schemaVersion: 2,
        supportedVersions: [1],
      });
    }
  });

  it("falls back to root package.json scripts and forwards the rendered verification section through decisions and cells", async () => {
    const { cwd } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-verification-fallback-",
      { verificationContract: false },
    );
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        name: "target-project",
        scripts: {
          lint: "biome check .",
          "test:fast": "vitest run",
          verify: "pnpm lint",
          build: "tsup",
          "generated:check": "check-generated",
        },
      }),
      "utf8",
    );
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "IMPLEMENT the change." }],
        },
        { type: "ask_human", question: "Continue?", waiver: true },
        { type: "done", status: "completed", summary: "Change implemented." },
      ],
      async (prompt, request) => {
        expect(prompt).toContain("## Project verification contract");
        expect(prompt).toContain("Source: package_json_fallback (root package.json scripts)");
        expect(prompt).toContain("- edit: `pnpm run lint`");
        expect(prompt).toContain("- focusedTests: `pnpm run test:fast`");
        expect(prompt).toContain("- fullGate: `pnpm run verify`");
        expect(prompt).not.toContain("- realSurface:");
        expect(prompt).not.toContain("pnpm run build");
        expect(prompt).toContain("- generatedSync: `pnpm run generated:check`");
        await writeCellOutput(request, { status: "completed", summary: "Implemented." });
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Use the project verification contract." },
      runName: "orchestrator-verification-fallback-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator run to park on the owner wait.");
    }
    expect(controller.decidePrompts[0]).toContain("## Project verification contract");
    expect(controller.decidePrompts[0]).toContain(
      "Source: package_json_fallback (root package.json scripts)",
    );
    expect(controller.decidePrompts[0]).toContain("- fullGate: `pnpm run verify`");
    expect(controller.decidePrompts[0]).not.toContain("pnpm run pack:consumer:check");
    expect(controller.cellPrompts).toHaveLength(1);
    expect(controller.cellPrompts[0]).toContain("## Project verification contract");
    expect(controller.cellPrompts[0]).toContain("Source: package_json_fallback");

    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ approve: true, reason: "Owner accepts the fallback contract." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    expect(controller.decidePrompts[2]).toContain("## Project verification contract");
    expect(controller.decidePrompts[2]).toContain("- fullGate: `pnpm run verify`");
    expect(controller.decidePrompts[2]).toContain("Owner waiver answer after action 2");
    expect(controller.decidePrompts[2]).toContain("approve=true");
    expect(controller.decidePrompts[2]).toContain("Done gate: satisfied (basis: waiver)");
  });

  it("renders a no-commands verification section when neither the file nor matching scripts exist", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-verification-none-", {
      verificationContract: false,
    });
    const controller = createController(
      [{ type: "done", status: "blocked", summary: "Nothing to verify." }],
      async () => {
        throw new Error("no cell dispatch expected");
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Check fallback behavior." },
      runName: "orchestrator-verification-none-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    const prompt = controller.decidePrompts[0] ?? "";
    expect(prompt).toContain("## Project verification contract");
    expect(prompt).toContain("Source: none");
    expect(prompt).toContain("No verification commands are available for this project");
    expect(prompt).not.toContain("pnpm verify");
    expect(prompt).not.toContain("pnpm lint");
  });

  it("renders and forwards the optional surface contract to the conductor and cells", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-surface-present-");
    await writeTestSurfaceContract(cwd, "web-cli");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "IMPLEMENT the change." }],
        },
        { type: "done", status: "blocked", summary: "Stopped after dispatch." },
      ],
      async (prompt, request) => {
        expect(prompt).toContain("## Project surface contract");
        expect(prompt).toContain("Source: .mountain/validation.json");
        expect(prompt).toContain("### Surface `web-cli` (cli)");
        await writeCellOutput(request, { status: "completed", summary: "Implemented." });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Use the declared surface contract." },
      runName: "orchestrator-surface-present-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    expect(controller.decidePrompts[0]).toContain("## Project surface contract");
    expect(controller.decidePrompts[0]).toContain("Source: .mountain/validation.json");
    expect(controller.decidePrompts[0]).toContain("### Surface `web-cli` (cli)");
    expect(controller.decidePrompts[0]).toContain("require a validator dispatch");
    expect(controller.decidePrompts[0]).toContain("never accept an implementer summary");
    expect(controller.decidePrompts[0]).toContain("## Real-surface validation");
    expect(controller.cellPrompts[0]).toContain("## Project surface contract");
    expect(controller.cellPrompts[0]).toContain("### Surface `web-cli` (cli)");
  });

  it("renders the no-surfaces notice to the conductor and omits validation from cells when absent", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-surface-absent-");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "IMPLEMENT without surface." }],
        },
        { type: "done", status: "blocked", summary: "Stopped after dispatch." },
      ],
      async (prompt, request) => {
        expect(prompt).not.toContain("## Project surface contract");
        expect(prompt).toContain("## Real-surface validation");
        await writeCellOutput(request, { status: "completed", summary: "Implemented." });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Run without a declared surface contract." },
      runName: "orchestrator-surface-absent-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    expect(controller.decidePrompts[0]).toContain("## Project surface contract");
    expect(controller.decidePrompts[0]).toContain("Source: none");
    expect(controller.cellPrompts[0]).not.toContain("## Project surface contract");
  });

  it("fails closed with typed surface contract failures when validation.json is malformed", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-surface-malformed-");
    await writeFile(join(cwd, ".mountain", "validation.json"), "{ not json", "utf8");
    let agentCalled = false;
    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Reject malformed surface contract." },
      runName: "orchestrator-surface-malformed-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        agentCalled = true;
        throw new Error("no cell should run for a malformed surface contract");
      },
    });
    expect(result.status).toBe("failure");
    if (result.status === "failure") {
      expect(result.failure.code).toBe("surface_contract_invalid");
      expect(result.failure.details).toMatchObject({
        path: ".mountain/validation.json",
        stepId: "load-charter",
      });
      expect(result.failure.message).toContain(".mountain/validation.json");
    }
    expect(agentCalled).toBe(false);
  });

  it("replays the persisted surface contract without re-reading a changed validation.json", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-surface-replay-");
    await writeTestSurfaceContract(cwd, "original-surface");
    const controller = createController(
      [
        { type: "ask_human", question: "Proceed?" },
        { type: "done", status: "blocked", summary: "Stopped after answer." },
      ],
      async () => {
        throw new Error("no cell dispatch expected");
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Replay the surface contract." },
      runName: "orchestrator-surface-replay-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator run to park on the owner wait.");
    }
    expect(controller.decidePrompts[0]).toContain("### Surface `original-surface` (cli)");

    await writeTestSurfaceContract(cwd, "changed-surface");
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    const replayed = controller.decidePrompts[1] ?? "";
    expect(replayed).toContain("Source: .mountain/validation.json");
    expect(replayed).toContain("### Surface `original-surface` (cli)");
    expect(replayed).not.toContain("changed-surface");
  });

  it("replays the persisted verification contract without re-reading a changed verification.json", async () => {
    const { cwd } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-verification-replay-change-",
    );
    await writeTestVerificationContract(cwd, { edit: "pnpm lint" });
    const controller = createController(
      [
        { type: "ask_human", question: "Proceed?" },
        { type: "done", status: "blocked", summary: "Stopped after answer." },
      ],
      async () => {
        throw new Error("no cell dispatch expected");
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Replay the verification contract." },
      runName: "orchestrator-verification-replay-change-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator run to park on the owner wait.");
    }
    expect(controller.decidePrompts[0]).toContain("- edit: `pnpm lint`");

    await writeTestVerificationContract(cwd, { edit: "pnpm typecheck" });
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    const replayed = controller.decidePrompts[1] ?? "";
    expect(replayed).toContain("Source: file (.mountain/verification.json)");
    expect(replayed).toContain("- edit: `pnpm lint`");
    expect(replayed).not.toContain("- edit: `pnpm typecheck`");
  });

  it("fails closed with the loader failure when .mountain is missing", async () => {
    const cwd = tmpProject("trailstep-orchestrator-missing-charter-");
    let cellCalled = false;

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the feature." },
      runName: "orchestrator-missing-charter-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        cellCalled = true;
        throw new Error("no agent should run when the charter is missing");
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(cellCalled).toBe(false);
    expect(result.failure.code).toBe("architecture_context_missing");
    expect(result.failure.message).toContain(".mountain/README.md");
    expect(result.failure.message).toContain("architecture-charter");
    expect(result.failure.details).toMatchObject({ stepId: "load-charter" });
  });

  it("does not re-read .mountain on resume/replay", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-replay-",
    );
    await writeTestVerificationContract(cwd);
    const question = "Use strict or lenient parsing?";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "explore", profile: "explorer", task: "Map the parser entry points." }],
        },
        { type: "ask_human", question },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "Parser question answered and work complete.",
        },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        await writeCellOutput(request, {
          status: "completed",
          summary: "Mapped parser entry points.",
        });
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Inspect parser entry points." },
      runName: "orchestrator-replay-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator run to park on the owner wait.");
    }

    // If replay re-read the project architecture this would fail or observe
    // the changed tree; the persisted context must win.
    await rm(join(cwd, ".mountain"), { recursive: true, force: true });
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Strict." }),
      "utf8",
    );

    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({
      status: "completed",
      actionsTaken: 5,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });
    expect(controller.cellPrompts).toHaveLength(2);
    expect(controller.decidePrompts[2]).toContain(architecture);
    expect(controller.decidePrompts[2]).toContain("## Project verification contract");
    expect(controller.decidePrompts[2]).toContain("Source: file (.mountain/verification.json)");
    expect(controller.decidePrompts[2]).toContain('- fullGate: `node -e "process.exit(0)"`');
  });

  it("fails fast with orchestrator_action_budget_exhausted instead of looping", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-budget-");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
      ],
      async (_prompt, request) => {
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
        });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the change.", maxActions: 1 },
      runName: "orchestrator-budget-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.actionBudgetExhausted);
    expect(result.failure.details).toMatchObject({
      maxActions: 1,
      actionsTaken: 1,
      attemptedAction: "dispatch",
    });
    expect(controller.decideCalls).toBe(1);
    expect(controller.cellPrompts).toHaveLength(1);
  });

  it("uses all-settled parallel dispatch and feeds completed, blocked and failed cells back to decide", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-parallel-");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            { id: "task-a", profile: "implementer", task: "TASK_A implement part A." },
            { id: "task-b", profile: "reviewer", task: "TASK_B review part B." },
            { id: "task-c", profile: "validator", task: "TASK_C validate part C." },
          ],
        },
        {
          type: "done",
          status: "blocked",
          summary: "Part B is blocked and validation failed; owner attention needed.",
          result: "A completed; B blocked; C failed validation output.",
        },
      ],
      async (prompt, request) => {
        if (prompt.includes("TASK_A")) {
          await writeCellOutput(request, {
            status: "completed",
            summary: "A completed.",
            result: "A evidence.",
          });
          return;
        }
        if (prompt.includes("TASK_B")) {
          await writeCellOutput(request, {
            status: "blocked",
            summary: "B blocked on the missing fixture.",
          });
          return;
        }
        if (prompt.includes("TASK_C")) {
          await writeCellOutput(request, { status: "not-a-valid-status", summary: "bad" });
          return;
        }
        throw new Error("Unexpected cell task");
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Run three independent tasks." },
      runName: "orchestrator-parallel-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "blocked",
      summary: "Part B is blocked and validation failed; owner attention needed.",
      result: "A completed; B blocked; C failed validation output.",
      actionsTaken: 2,
      dispatchRounds: 1,
      dispatchedCells: 3,
    });
    expect(controller.decideCalls).toBe(2);
    expect(controller.cellPrompts.some((prompt) => prompt.includes("TASK_A"))).toBe(true);
    expect(controller.cellPrompts.some((prompt) => prompt.includes("TASK_B"))).toBe(true);
    expect(controller.cellPrompts.some((prompt) => prompt.includes("TASK_C"))).toBe(true);

    const decidePrompt = controller.decidePrompts[1] ?? "";
    expect(decidePrompt).toContain("status completed: A completed.");
    expect(decidePrompt).toContain("status blocked: B blocked on the missing fixture.");
    expect(decidePrompt).toContain("status failed:");
    expect(decidePrompt).toContain("Failure:");
  });

  it("isolates repeated cell invocations and assigns unique worktree paths/branches per dispatch+task", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-worktrees-", {
      git: true,
    });
    const turnCounts = new Map<string, number>();
    const firstTurnPrompts = new Map<string, string>();
    const secondTurnPrompts = new Map<string, string>();
    const markers = ["TASKID_ONE", "TASKID_TWO", "TASKID_THREE"] as const;

    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            {
              id: "task-one",
              profile: "implementer",
              task: "TASKID_ONE make change one.",
              worktree: true,
            },
            {
              id: "task-two",
              profile: "implementer",
              task: "TASKID_TWO make change two.",
              worktree: true,
            },
          ],
        },
        {
          type: "dispatch",
          tasks: [
            {
              id: "task-one",
              profile: "implementer",
              task: "TASKID_THREE make change three.",
              worktree: true,
            },
          ],
        },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "All three isolated cells completed.",
        },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        const marker = markers.find((candidate) => prompt.includes(candidate));
        if (marker === undefined) {
          throw new Error("Cell prompt did not include a task marker");
        }
        const count = (turnCounts.get(marker) ?? 0) + 1;
        turnCounts.set(marker, count);
        if (prompt.includes("Turn: 1 of")) {
          firstTurnPrompts.set(marker, prompt);
          await writeCellOutput(request, {
            status: "continue",
            summary: `First turn for ${marker}.`,
            memoryPatch: `MEMORY_${marker}`,
          });
          return;
        }
        secondTurnPrompts.set(marker, prompt);
        await writeCellOutput(request, {
          status: "completed",
          summary: `DONE_${marker}`,
        });
      },
    );

    const runName = "orchestrator-worktrees-run";
    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Make three changes in isolated worktrees." },
      runName,
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({
      status: "completed",
      actionsTaken: 5,
      dispatchRounds: 3,
      dispatchedCells: 4,
    });
    expect(turnCounts.get("TASKID_ONE")).toBe(2);
    expect(turnCounts.get("TASKID_TWO")).toBe(2);
    expect(turnCounts.get("TASKID_THREE")).toBe(2);

    const secondOne = secondTurnPrompts.get("TASKID_ONE") ?? "";
    const secondTwo = secondTurnPrompts.get("TASKID_TWO") ?? "";
    const secondThree = secondTurnPrompts.get("TASKID_THREE") ?? "";
    expect(secondOne).toContain("MEMORY_TASKID_ONE");
    expect(secondOne).not.toContain("MEMORY_TASKID_TWO");
    expect(secondOne).not.toContain("MEMORY_TASKID_THREE");
    expect(secondTwo).toContain("MEMORY_TASKID_TWO");
    expect(secondTwo).not.toContain("MEMORY_TASKID_ONE");
    expect(secondTwo).not.toContain("MEMORY_TASKID_THREE");
    expect(secondThree).toContain("MEMORY_TASKID_THREE");
    expect(secondThree).not.toContain("MEMORY_TASKID_ONE");
    expect(secondThree).not.toContain("MEMORY_TASKID_TWO");
    expect(firstTurnPrompts.get("TASKID_THREE")).toContain("No prior agent cell memory.");

    const executionPaths = [...firstTurnPrompts.values()].map((prompt) => {
      const match = /CWD\/worktree path: (.+)/u.exec(prompt);
      if (match?.[1] === undefined) {
        throw new Error("Cell prompt did not include an execution worktree path");
      }
      return match[1].trim();
    });
    expect(executionPaths).toHaveLength(3);
    expect(new Set(executionPaths).size).toBe(3);

    const finalDecidePrompt = controller.decidePrompts.at(-1) ?? "";
    const worktrees = Array.from(
      finalDecidePrompt.matchAll(/Worktree: (\S+) \(branch ([^)]+)\)/gu),
    ).map((match) => ({ path: String(match[1]), branch: String(match[2]) }));
    expect(worktrees).toHaveLength(3);
    expect(new Set(worktrees.map((entry) => entry.path)).size).toBe(3);
    expect(new Set(worktrees.map((entry) => entry.branch)).size).toBe(3);
    for (const worktree of worktrees) {
      expect(worktree.path).toContain(`.trailstep/worktrees/${runName}/dispatch-`);
      expect(worktree.branch).toContain(`trailstep/orchestrator/${runName}/dispatch-`);
    }
    expect(finalDecidePrompt).toContain("cleanup removed (auto)");
  });

  it("uses the durable run id so two runs with the same requested runName get distinct worktree identities", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-duplicate-run-name-", {
      git: true,
    });
    const requestedRunName = "orchestrator-duplicate-run-name";

    const runOnce = async () => {
      const controller = createController(
        [
          {
            type: "dispatch",
            tasks: [
              {
                id: "task-one",
                profile: "implementer",
                task: "Make a change in an isolated worktree.",
                worktree: true,
              },
            ],
          },
          reviewerProofAction,
          freshVerifyAction,
          { type: "done", status: "completed", summary: "Worktree cell completed." },
        ],
        async (prompt, request) => {
          if (prompt.includes(REVIEW_PROOF_MARKER)) {
            await writeCellOutput(request, reviewerProofOutput);
            return;
          }
          // A dirty worktree is kept on completion, so its branch remains in git
          // for the next run with the same requested run name.
          await writeFile(join(request.cwd, "dirty.txt"), "keep this worktree\n", "utf8");
          await writeCellOutput(request, {
            status: "completed",
            summary: "Worktree cell completed.",
          });
        },
      );
      const result = await runWorkflow({
        workflow: orchestrator,
        input: { request: "Make a change in an isolated worktree." },
        runName: requestedRunName,
        cwd,
        trailstepConfig,
        scheduler: { workers: 1 },
        workingAgentProcessRunner: controller.runner,
      });
      return { result, controller };
    };

    const first = await runOnce();
    expect(first.result.status).toBe("success");
    expect(first.result.runId).toBe(requestedRunName);

    const second = await runOnce();
    expect(second.result.status).toBe("success");
    expect(second.result.runId).toBe(`${requestedRunName}-2`);

    const worktrees = (controller: StubController) => {
      const decidePrompt = controller.decidePrompts[1] ?? "";
      return Array.from(decidePrompt.matchAll(/Worktree: (\S+) \(branch ([^)]+)\)/gu)).map(
        (match) => ({ path: String(match[1]), branch: String(match[2]) }),
      );
    };
    const firstWorktrees = worktrees(first.controller);
    const secondWorktrees = worktrees(second.controller);
    expect(firstWorktrees).toHaveLength(1);
    expect(secondWorktrees).toHaveLength(1);
    expect(firstWorktrees[0]?.path).not.toBe(secondWorktrees[0]?.path);
    expect(firstWorktrees[0]?.branch).not.toBe(secondWorktrees[0]?.branch);
    expect(firstWorktrees[0]?.path).toContain(`.trailstep/worktrees/${requestedRunName}/`);
    expect(firstWorktrees[0]?.branch).toContain(
      `trailstep/orchestrator/${requestedRunName}/dispatch-1/1-task-one`,
    );
    expect(secondWorktrees[0]?.path).toContain(`.trailstep/worktrees/${requestedRunName}-2/`);
    expect(secondWorktrees[0]?.branch).toContain(
      `trailstep/orchestrator/${requestedRunName}-2/dispatch-1/1-task-one`,
    );
    expect(first.controller.decidePrompts[1]).toContain("status completed");
    expect(second.controller.decidePrompts[1]).toContain("status completed");
  });

  it("resumes a dispatched cell after it asks its parent a question and finishes the conductor loop", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-cell-question-",
    );
    const cellQuestion = "Should the exporter use RFC 4180 quoting?";
    const parentAnswer = "Yes, use RFC 4180 quoting.";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            {
              id: "implement-csv",
              profile: "implementer",
              task: "CELL_TASK implement CSV export and ask before changing quoting.",
            },
          ],
        },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "Cell answered and CSV export finished.",
          result: "Exporter completed after the parent answer.",
        },
      ],
      async (prompt, request) => {
        expect(prompt).toContain(architecture);
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        if (!prompt.includes(parentAnswer)) {
          await writeCellOutput(request, {
            status: "question",
            question: cellQuestion,
            summary: "Need the parent's quoting decision.",
          });
          return;
        }
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented CSV export with RFC 4180 quoting.",
          result: "Exporter and tests landed.",
        });
      },
    );

    const first = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Add CSV export." },
      runName: "orchestrator-cell-question-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error(`expected the cell question wait, received ${first.status}`);
    }
    expect(first.wait).toMatchObject({
      stepId: "ask-parent",
      waitId: "parent-answer",
      message: cellQuestion,
    });
    expect(controller.cellPrompts).toHaveLength(1);
    expect(controller.decideCalls).toBe(1);

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: parentAnswer }),
      "utf8",
    );

    const second = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(`${second.failure.code}: ${second.failure.message}`);
    }
    expect(second.output).toEqual({
      status: "completed",
      summary: "Cell answered and CSV export finished.",
      result: "Exporter completed after the parent answer.",
      actionsTaken: 4,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });
    expect(controller.cellPrompts).toHaveLength(3);
    expect(controller.cellPrompts[1]).toContain(cellQuestion);
    expect(controller.cellPrompts[1]).toContain(parentAnswer);
    expect(controller.decideCalls).toBe(4);
    expect(controller.decidePrompts[1]).toContain("Implemented CSV export with RFC 4180 quoting.");
    expect(controller.decidePrompts[3]).toContain("Done gate: satisfied (basis: reviewer_verify)");
  });

  it("resumes a cell question asked in a later dispatch round after a previous join", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-later-cell-question-",
      { git: true },
    );
    const cellQuestion = "Should round two reuse the round one parser?";
    const parentAnswer = "Yes, reuse the parser.";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            {
              id: "round-one",
              profile: "implementer",
              task: "ROUND_ONE work",
              worktree: true,
            },
          ],
        },
        {
          type: "dispatch",
          tasks: [{ id: "round-two", profile: "implementer", task: "ROUND_TWO work" }],
        },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "Both dispatch rounds completed.",
          result: "Round two completed after the parent answer.",
        },
      ],
      async (prompt, request) => {
        expect(prompt).toContain(architecture);
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        if (prompt.includes("ROUND_ONE")) {
          await writeCellOutput(request, {
            status: "completed",
            summary: "Round one completed.",
            result: "Round one result.",
            changedFiles: ["src/round1.ts"],
            artifacts: [{ name: "round-one-artifact", path: "artifacts/round1.txt" }],
          });
          return;
        }
        if (prompt.includes("ROUND_TWO")) {
          if (prompt.includes(parentAnswer)) {
            await writeCellOutput(request, {
              status: "completed",
              summary: "Round two completed after parent answer.",
            });
            return;
          }
          await writeCellOutput(request, {
            status: "question",
            question: cellQuestion,
            summary: "Need the parent decision for round two.",
          });
          return;
        }
        throw new Error("Unexpected cell task");
      },
    );

    const first = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Run two ordered dispatch rounds." },
      runName: "orchestrator-later-cell-question-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error(`expected the later-round cell question wait, received ${first.status}`);
    }
    expect(first.wait).toMatchObject({
      stepId: "ask-parent",
      waitId: "parent-answer",
      message: cellQuestion,
    });
    expect(controller.decideCalls).toBe(2);
    expect(controller.cellPrompts).toHaveLength(2);
    const liveRoundOne = renderedCellResult(controller.decidePrompts[1] ?? "", "round-one");
    expect(liveRoundOne).toContain("status completed: Round one completed.");
    expect(liveRoundOne).toContain("Result: Round one result.");
    expect(liveRoundOne).toContain("Changed files: src/round1.ts");
    expect(liveRoundOne).toContain("Artifacts: round-one-artifact (artifacts/round1.txt)");
    expect(liveRoundOne).toMatch(/Worktree: .*\.trailstep\/worktrees\//u);
    expect(liveRoundOne).toContain("cleanup removed (auto)");
    expect(liveRoundOne).toContain("Turns: 1; questions asked: 0");

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: parentAnswer }),
      "utf8",
    );

    const second = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(`${second.failure.code}: ${second.failure.message}`);
    }
    expect(second.output).toEqual({
      status: "completed",
      summary: "Both dispatch rounds completed.",
      result: "Round two completed after the parent answer.",
      actionsTaken: 5,
      dispatchRounds: 3,
      dispatchedCells: 3,
    });
    expect(controller.decideCalls).toBe(5);
    expect(controller.cellPrompts).toHaveLength(4);
    expect(controller.cellPrompts[2]).toContain(cellQuestion);
    expect(controller.cellPrompts[2]).toContain(parentAnswer);
    expect(controller.decidePrompts[2]).toContain("Round two completed after parent answer.");
    expect(renderedCellResult(controller.decidePrompts[2] ?? "", "round-one")).toBe(liveRoundOne);
  });

  it("dispatches a cell after an ask_human-first owner wait is answered", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-owner-first-dispatch-",
    );
    const question = "Should I implement now?";
    const controller = createController(
      [
        { type: "ask_human", question },
        {
          type: "dispatch",
          tasks: [{ id: "after-owner", profile: "implementer", task: "TASK_AFTER_OWNER work" }],
        },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "Implemented after the owner answered.",
          result: "Cell completed.",
        },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        expect(prompt).toContain(architecture);
        expect(prompt).toContain("TASK_AFTER_OWNER");
        await writeCellOutput(request, {
          status: "completed",
          summary: "Owner-gated task completed.",
        });
      },
    );

    const first = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Ask the owner before implementing." },
      runName: "orchestrator-owner-first-dispatch-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error(`expected the owner wait, received ${first.status}`);
    }
    expect(first.wait).toMatchObject({
      stepId: "ask-human",
      waitId: ORCHESTRATOR_WAIT_ID,
      message: question,
    });
    expect(controller.decideCalls).toBe(1);
    expect(controller.cellPrompts).toHaveLength(0);

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes, implement it." }),
      "utf8",
    );

    const second = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(`${second.failure.code}: ${second.failure.message}`);
    }
    expect(second.output).toEqual({
      status: "completed",
      summary: "Implemented after the owner answered.",
      result: "Cell completed.",
      actionsTaken: 5,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });
    expect(controller.decideCalls).toBe(5);
    expect(controller.cellPrompts).toHaveLength(2);
    expect(controller.decidePrompts[2]).toContain("Owner-gated task completed.");
  });

  it("dispatches another cell after a dispatch -> ask_human -> answer sequence", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-owner-between-dispatch-",
      { git: true },
    );
    const question = "Should I continue with the second task?";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            {
              id: "before-owner",
              profile: "implementer",
              task: "TASK_BEFORE_OWNER work",
              worktree: true,
            },
          ],
        },
        { type: "ask_human", question },
        {
          type: "dispatch",
          tasks: [{ id: "after-owner", profile: "implementer", task: "TASK_AFTER_OWNER work" }],
        },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "Both cells completed around the owner wait.",
          result: "Second cell completed after the answer.",
        },
      ],
      async (prompt, request) => {
        expect(prompt).toContain(architecture);
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        if (prompt.includes("TASK_BEFORE_OWNER")) {
          if (prompt.includes("Turn: 1 of")) {
            await writeCellOutput(request, {
              status: "continue",
              summary: "First cell first turn.",
              memoryPatch: "Remember the first cell plan.",
            });
            return;
          }
          await writeCellOutput(request, {
            status: "completed",
            summary: "First cell completed.",
            result: "First cell result.",
            changedFiles: ["src/first.ts"],
            artifacts: [{ name: "first-artifact", path: "artifacts/first.txt" }],
          });
          return;
        }
        expect(prompt).toContain("TASK_AFTER_OWNER");
        await writeCellOutput(request, {
          status: "completed",
          summary: "Second cell completed.",
        });
      },
    );

    const first = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Dispatch, ask the owner, then dispatch again." },
      runName: "orchestrator-owner-between-dispatch-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error(`expected the owner wait after round one, received ${first.status}`);
    }
    expect(first.wait).toMatchObject({
      stepId: "ask-human",
      waitId: ORCHESTRATOR_WAIT_ID,
      message: question,
    });
    expect(controller.decideCalls).toBe(2);
    expect(controller.cellPrompts).toHaveLength(2);
    const liveBeforeOwner = renderedCellResult(controller.decidePrompts[1] ?? "", "before-owner");
    expect(liveBeforeOwner).toContain("status completed: First cell completed.");
    expect(liveBeforeOwner).toContain("Result: First cell result.");
    expect(liveBeforeOwner).toContain("Changed files: src/first.ts");
    expect(liveBeforeOwner).toContain("Artifacts: first-artifact (artifacts/first.txt)");
    expect(liveBeforeOwner).toMatch(/Worktree: .*\.trailstep\/worktrees\//u);
    expect(liveBeforeOwner).toContain("cleanup removed (auto)");
    expect(liveBeforeOwner).toContain("Turns: 2; questions asked: 0");

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes, continue." }),
      "utf8",
    );

    const second = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(`${second.failure.code}: ${second.failure.message}`);
    }
    expect(second.output).toEqual({
      status: "completed",
      summary: "Both cells completed around the owner wait.",
      result: "Second cell completed after the answer.",
      actionsTaken: 6,
      dispatchRounds: 3,
      dispatchedCells: 3,
    });
    expect(controller.decideCalls).toBe(6);
    expect(controller.cellPrompts).toHaveLength(4);
    expect(controller.decidePrompts[2]).toContain("First cell completed.");
    expect(controller.decidePrompts[3]).toContain("First cell completed.");
    expect(controller.decidePrompts[3]).toContain("Second cell completed.");
    expect(renderedCellResult(controller.decidePrompts[2] ?? "", "before-owner")).toBe(
      liveBeforeOwner,
    );
    expect(renderedCellResult(controller.decidePrompts[3] ?? "", "before-owner")).toBe(
      liveBeforeOwner,
    );
  });

  it("preserves failed and blocked cell settlements across a later-round question resume", async () => {
    const { cwd, architecture } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-resume-settlements-",
    );
    const cellQuestion = "Should round two proceed after the failed cell?";
    const parentAnswer = "Yes, proceed with round two.";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            { id: "bad", profile: "implementer", task: "TASK_BAD produce invalid output" },
            { id: "blocked", profile: "reviewer", task: "TASK_BLOCKED review with missing info" },
          ],
        },
        {
          type: "dispatch",
          tasks: [{ id: "round-two", profile: "implementer", task: "ROUND_TWO work" }],
        },
        {
          type: "done",
          status: "blocked",
          summary: "Finished after inspecting the failed and blocked cells.",
        },
      ],
      async (prompt, request) => {
        expect(prompt).toContain(architecture);
        if (prompt.includes("TASK_BAD")) {
          await writeCellOutput(request, { status: "not-a-valid-status", summary: "bad" });
          return;
        }
        if (prompt.includes("TASK_BLOCKED")) {
          await writeCellOutput(request, {
            status: "blocked",
            summary: "Blocked needing missing context.",
            result: "Blocked result.",
            changedFiles: ["src/blocked.ts"],
          });
          return;
        }
        if (prompt.includes("ROUND_TWO")) {
          if (prompt.includes(parentAnswer)) {
            await writeCellOutput(request, {
              status: "completed",
              summary: "Round two completed after the parent answer.",
            });
            return;
          }
          await writeCellOutput(request, {
            status: "question",
            question: cellQuestion,
            summary: "Need the parent decision for round two.",
          });
          return;
        }
        throw new Error("Unexpected cell task");
      },
    );

    const first = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Dispatch a failing cell and a blocked cell, then ask before round two." },
      runName: "orchestrator-resume-settlements-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error(`expected the later-round cell question wait, received ${first.status}`);
    }
    expect(controller.decideCalls).toBe(2);
    const liveBad = renderedCellResult(controller.decidePrompts[1] ?? "", "bad");
    const liveBlocked = renderedCellResult(controller.decidePrompts[1] ?? "", "blocked");
    expect(liveBad).toContain("status failed:");
    expect(liveBad).toContain("agent_target_exhausted");
    expect(liveBad).toContain("validation_failed");
    expect(liveBlocked).toContain("status blocked: Blocked needing missing context.");
    expect(liveBlocked).toContain("Result: Blocked result.");
    expect(liveBlocked).toContain("Changed files: src/blocked.ts");
    expect(liveBlocked).toContain("Turns: 1; questions asked: 0");

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: parentAnswer }),
      "utf8",
    );

    const second = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(`${second.failure.code}: ${second.failure.message}`);
    }
    expect(second.output).toEqual({
      status: "blocked",
      summary: "Finished after inspecting the failed and blocked cells.",
      actionsTaken: 3,
      dispatchRounds: 2,
      dispatchedCells: 3,
    });
    expect(controller.decideCalls).toBe(3);
    const resumed = controller.decidePrompts[2] ?? "";
    expect(renderedCellResult(resumed, "bad")).toBe(liveBad);
    expect(renderedCellResult(resumed, "blocked")).toBe(liveBlocked);
    expect(resumed).not.toContain("orchestrator_cell_output_invalid");
    expect(resumed).toContain("Round two completed after the parent answer.");
  });

  it("rejects a semantically invalid dispatch action without invoking cells", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-invalid-");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [
            { id: "same-id", profile: "implementer", task: "First task." },
            { id: "same-id", profile: "reviewer", task: "Second task." },
          ],
        },
      ],
      async () => {
        throw new Error("Cells must not run for an invalid dispatch action.");
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Do two tasks." },
      runName: "orchestrator-invalid-action-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.actionInvalid);
    expect(result.failure.message).toContain("duplicated");
    expect(controller.cellPrompts).toHaveLength(0);
    expect(controller.decideCalls).toBe(1);
  });
});

async function readGlobalState(runDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(runDir, "global-state.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

describe("orchestrator deterministic verify action and durable evidence", () => {
  it("executes selected contract commands deterministically, records runner checks and reports evidence", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-verify-run-");
    await writeTestVerificationContract(cwd, {
      edit: "node -e \"require('fs').appendFileSync('verify-order.txt','edit;')\"",
      focusedTests: "node -e \"require('fs').appendFileSync('verify-order.txt','focused;')\"",
    });
    const controller = createController(
      [
        { type: "verify", keys: ["edit", "focusedTests"] },
        { type: "done", status: "blocked", summary: "Verification evidence recorded." },
      ],
      async () => {
        throw new Error("verify must not dispatch a cell");
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Run deterministic verification." },
      runName: "orchestrator-verify-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "blocked",
      summary: "Verification evidence recorded.",
      actionsTaken: 2,
      dispatchRounds: 0,
      dispatchedCells: 0,
    });
    expect(await readFile(join(cwd, "verify-order.txt"), "utf8")).toBe("edit;focused;");
    expect(orchestratorVisitedStepIds(result.events)).toEqual(workflows.orchestrator.verify);
    expect(controller.cellPrompts).toHaveLength(0);

    const prompt = controller.decidePrompts[1] ?? "";
    expect(prompt).toContain(
      "Verify action 1 keys [edit, focusedTests]: allPassed=true; 2/2 check(s) passed.",
    );
    expect(prompt).toContain("Evidence entries recorded for this decision: 1.");
    expect(prompt).toContain("Last change action sequence: 0.");
    expect(prompt).toContain(
      "Runner verify evidence: passed (fresh verify actions: 1, latest allPassed: true, actions: 1).",
    );
    expect(prompt).toContain("Done gate: not satisfied; reasons: reviewer_missing.");

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      schemaVersion: number;
      entries: {
        kind: string;
        actionSequence: number;
        keys: string[];
        allPassed: boolean;
        checks: { command: string; passed: boolean; provenance: string }[];
      }[];
    };
    expect(evidence.schemaVersion).toBe(1);
    expect(evidence.entries).toHaveLength(1);
    expect(evidence.entries[0]).toMatchObject({
      kind: "verify",
      actionSequence: 1,
      keys: ["edit", "focusedTests"],
      allPassed: true,
    });
    expect(evidence.entries[0]?.checks).toHaveLength(2);
    for (const check of evidence.entries[0]?.checks ?? []) {
      expect(check.passed).toBe(true);
      expect(check.provenance).toBe("runner");
    }
  });

  it("treats failed and vacuous verification commands as not passed", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-verify-fail-");
    await writeTestVerificationContract(cwd, {
      edit: 'node -e "process.exit(1)"',
      focusedTests: "node -e \"console.log('No test files found')\"",
    });
    const controller = createController(
      [
        { type: "verify", keys: ["edit", "focusedTests"] },
        { type: "done", status: "blocked", summary: "Verification did not pass." },
      ],
      async () => {
        throw new Error("verify must not dispatch a cell");
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Run failing verification." },
      runName: "orchestrator-verify-fail-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    const prompt = controller.decidePrompts[1] ?? "";
    expect(prompt).toContain("allPassed=false; 0/2 check(s) passed.");
    expect(prompt).toContain("Runner verify evidence: not_passed");
    expect(prompt).toContain(
      "Done gate: not satisfied; reasons: reviewer_missing, verify_not_passed, verify_no_runner_check.",
    );
    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { allPassed: boolean; checks: { passed: boolean }[] }[];
    };
    expect(evidence.entries[0]?.allPassed).toBe(false);
    expect(evidence.entries[0]?.checks.every((check) => check.passed === false)).toBe(true);
  });

  it("rejects done when persisted legacy verify evidence includes an excluded writing key", async () => {
    const { cwd } = await projectWithAcceptedCharter(
      "trailstep-orchestrator-excluded-evidence-gate-",
    );
    const controller = createController(
      [
        reviewerProofAction,
        { type: "ask_human", question: "Pause before claiming done?" },
        { type: "done", status: "completed", summary: "Claimed with legacy excluded evidence." },
        { type: "done", status: "blocked", summary: "Rejected excluded evidence." },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        throw new Error("only the reviewer proof cell should run");
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Reject legacy excluded verify evidence." },
      runName: "orchestrator-excluded-evidence-gate-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error(`expected the owner wait, received ${result.status}`);
    }

    const statePath = join(result.runDir, "global-state.json");
    const state = JSON.parse(await readFile(statePath, "utf8")) as Record<string, unknown>;
    const existingEvidence = state["orchestrator.evidence"] as {
      schemaVersion: number;
      entries: unknown[];
    };
    expect(existingEvidence.entries).toHaveLength(1);
    state["orchestrator.evidence"] = {
      schemaVersion: 1,
      entries: [
        ...existingEvidence.entries,
        {
          kind: "verify",
          actionSequence: 2,
          keys: ["generatedSync"],
          checks: [{ command: "pnpm arch:sync", passed: true, provenance: "runner" }],
          allPassed: true,
        },
      ],
    };
    await writeFile(statePath, JSON.stringify(state), "utf8");
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Continue." }),
      "utf8",
    );

    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "blocked",
      summary: "Rejected excluded evidence.",
      actionsTaken: 4,
      dispatchRounds: 1,
      dispatchedCells: 1,
    });
    const beforeRejection = controller.decidePrompts[2] ?? "";
    expect(beforeRejection).toContain("Runner verify evidence: excluded_key");
    const afterRejection = controller.decidePrompts[3] ?? "";
    expect(afterRejection).toContain("Runner verify evidence: excluded_key");
    expect(afterRejection).toContain(
      "Done rejected after action 3: Rejected done completed: verify_excluded_key; last change sequence 0.",
    );

    const finalState = await readGlobalState(result.runDir);
    const finalEvidence = finalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; reasons?: string[] }[];
    };
    expect(finalEvidence.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "verify", actionSequence: 2 }),
        expect.objectContaining({
          kind: "gate_rejection",
          actionSequence: 3,
          reasons: ["verify_excluded_key"],
        }),
      ]),
    );
  });

  it("rejects invalid verify actions and a missing verification contract before executing", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-verify-invalid-");
    await writeTestVerificationContract(cwd);

    const cases: {
      readonly name: string;
      readonly action: OrchestratorAction;
      readonly code: string;
      readonly details: Record<string, unknown>;
    }[] = [
      {
        name: "unknown-key",
        action: { type: "verify", keys: ["missing"] },
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "unknown_verify_keys", missingKeys: ["missing"] },
      },
      {
        name: "empty-keys",
        action: { type: "verify", keys: [] },
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "empty_verify_keys" },
      },
      {
        name: "excluded-key",
        action: { type: "verify", keys: ["generatedSync"] },
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: {
          reason: "excluded_verify_keys",
          excludedKeys: ["generatedSync"],
          availableKeys: ["edit", "focusedTests", "fullGate", "realSurface"],
        },
      },
      {
        name: "blank-cwd",
        action: { type: "verify", keys: ["edit"], cwd: "   " },
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "blank_verify_cwd" },
      },
    ];
    for (const testCase of cases) {
      const controller = createController([testCase.action], async () => {
        throw new Error("invalid verify must not dispatch a cell");
      });
      const result = await runWorkflow({
        workflow: orchestrator,
        input: { request: `Verify invalid: ${testCase.name}` },
        runName: `orchestrator-verify-invalid-${testCase.name}`,
        cwd,
        trailstepConfig,
        workingAgentProcessRunner: controller.runner,
      });
      expect(result.status, testCase.name).toBe("failure");
      if (result.status === "failure") {
        expect(result.failure.code, testCase.name).toBe(testCase.code);
        expect(result.failure.details, testCase.name).toMatchObject(testCase.details);
      }
      expect(controller.cellPrompts).toHaveLength(0);
    }

    const noContract = await projectWithAcceptedCharter(
      "trailstep-orchestrator-verify-no-contract-",
      { verificationContract: false },
    );
    const noContractController = createController(
      [{ type: "verify", keys: ["edit"] }],
      async () => {
        throw new Error("unavailable contract must not dispatch a cell");
      },
    );
    const unavailable = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Verify without a contract." },
      runName: "orchestrator-verify-no-contract-run",
      cwd: noContract.cwd,
      trailstepConfig,
      workingAgentProcessRunner: noContractController.runner,
    });
    expect(unavailable.status).toBe("failure");
    if (unavailable.status === "failure") {
      expect(unavailable.failure.code).toBe(
        ORCHESTRATOR_FAILURE_CODES.verificationContractUnavailable,
      );
      expect(unavailable.failure.details).toMatchObject({ keys: ["edit"], availableKeys: [] });
    }
  });

  it("replays a completed verify without re-running commands or re-reading .mountain", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-verify-replay-");
    await writeTestVerificationContract(cwd, {
      edit: "node -e \"require('fs').appendFileSync('verify-runs.txt','x')\"",
    });
    const question = "Continue after verification?";
    const controller = createController(
      [
        { type: "verify", keys: ["edit"] },
        { type: "ask_human", question },
        { type: "done", status: "blocked", summary: "Resumed after verification." },
      ],
      async () => {
        throw new Error("verify replay must not dispatch a cell");
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Verify then wait." },
      runName: "orchestrator-verify-replay-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the owner wait after verify.");
    }
    expect(await readFile(join(cwd, "verify-runs.txt"), "utf8")).toBe("x");
    expect(controller.decidePrompts[1]).toContain(
      "Verify action 1 keys [edit]: allPassed=true; 1/1 check(s) passed.",
    );

    await rm(join(cwd, ".mountain"), { recursive: true, force: true });
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(await readFile(join(cwd, "verify-runs.txt"), "utf8")).toBe("x");
    expect(result.output).toMatchObject({
      status: "blocked",
      actionsTaken: 3,
      dispatchRounds: 0,
      dispatchedCells: 0,
    });
    const resumedPrompt = controller.decidePrompts[2] ?? "";
    expect(resumedPrompt).toContain("Verify action 1 keys [edit]: allPassed=true");
    expect(resumedPrompt).toContain("Evidence entries recorded for this decision: 1.");
    expect(resumedPrompt).toContain(
      "Runner verify evidence: passed (fresh verify actions: 1, latest allPassed: true, actions: 1).",
    );
    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as { entries: unknown[] };
    expect(evidence.entries).toHaveLength(1);
  });

  it("records dispatch evidence before a budget failure and exposes non-empty evidence summaries across owner answers", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-evidence-summary-");
    await writeTestVerificationContract(cwd);
    const budgetController = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
      ],
      async (_prompt, request) => {
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
          findings: [{ severity: "advisory", summary: "Consider naming." }],
          checks: [{ command: "pnpm lint", passed: true, provenance: "cell" }],
        });
      },
    );
    const budgetResult = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement the change.", maxActions: 1 },
      runName: "orchestrator-evidence-budget-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: budgetController.runner,
    });
    expect(budgetResult.status).toBe("failure");
    if (budgetResult.status === "failure") {
      expect(budgetResult.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.actionBudgetExhausted);
    }
    const budgetState = await readGlobalState(budgetResult.runDir);
    const budgetEvidence = budgetState["orchestrator.evidence"] as {
      entries: {
        kind: string;
        actionSequence: number;
        dispatchRound: number;
        cells: {
          taskId: string;
          profile: string;
          outcome: string;
          findings?: unknown[];
          checks?: unknown[];
          changedFiles: string[];
        }[];
      }[];
    };
    expect(budgetEvidence.entries).toHaveLength(1);
    expect(budgetEvidence.entries[0]).toMatchObject({
      kind: "dispatch_result",
      actionSequence: 1,
      dispatchRound: 1,
    });
    expect(budgetEvidence.entries[0]?.cells[0]).toMatchObject({
      taskId: "implement",
      profile: "implementer",
      outcome: "completed",
      changedFiles: ["src/change.ts"],
    });
    expect(budgetEvidence.entries[0]?.cells[0]?.findings).toHaveLength(1);
    expect(budgetEvidence.entries[0]?.cells[0]?.checks).toHaveLength(1);

    const question = "Proceed to finish?";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
        { type: "ask_human", question },
        { type: "done", status: "blocked", summary: "Finished after answer." },
      ],
      async (_prompt, request) => {
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
        });
      },
    );
    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement then ask the owner." },
      runName: "orchestrator-evidence-owner-answer-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the owner wait.");
    }
    const afterDispatch = controller.decidePrompts[1] ?? "";
    expect(afterDispatch).toContain("Evidence entries recorded for this decision: 1.");
    expect(afterDispatch).toContain("Last change action sequence: 1.");
    expect(afterDispatch).toContain("Runner verify evidence: missing");

    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    const afterAnswer = controller.decidePrompts[2] ?? "";
    expect(afterAnswer).toContain("Evidence entries recorded for this decision: 1.");
    expect(afterAnswer).toContain("Last change action sequence: 1.");
    expect(afterAnswer).toContain(question);
  });

  it("records verify evidence before a budget failure and resolves a relative verify cwd", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-verify-cwd-");
    await mkdir(join(cwd, "sub"), { recursive: true });
    await writeTestVerificationContract(cwd, {
      edit: "node -e \"require('fs').appendFileSync('marker.txt','m')\"",
    });
    const controller = createController(
      [{ type: "verify", keys: ["edit"], cwd: "sub" }],
      async () => {
        throw new Error("verify must not dispatch a cell");
      },
    );
    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Verify in a relative cwd.", maxActions: 1 },
      runName: "orchestrator-verify-cwd-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("failure");
    if (result.status === "failure") {
      expect(result.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.actionBudgetExhausted);
      expect(result.failure.details).toMatchObject({ attemptedAction: "verify" });
    }
    expect(await readFile(join(cwd, "sub", "marker.txt"), "utf8")).toBe("m");
    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { kind: string; cwd?: string }[];
    };
    expect(evidence.entries).toHaveLength(1);
    expect(evidence.entries[0]).toMatchObject({ kind: "verify", cwd: join(cwd, "sub") });
  });

  it("keeps the durable evidence summary non-empty after history clipping drops early dispatch entries", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-evidence-clip-");
    await writeTestVerificationContract(cwd);
    const dispatches: OrchestratorAction[] = [];
    for (let round = 1; round <= 7; round += 1) {
      dispatches.push({
        type: "dispatch",
        tasks: [
          {
            id: `task-${round}`,
            profile: round === 1 ? "implementer" : "explorer",
            task: `ROUND_${round} work`,
          },
        ],
      });
    }
    const controller = createController(
      [...dispatches, { type: "done", status: "blocked", summary: "Clipped history run done." }],
      async (prompt, request) => {
        if (prompt.includes("ROUND_1 ")) {
          await writeCellOutput(request, {
            status: "completed",
            summary: "Round 1 implemented.",
            changedFiles: ["src/change.ts"],
          });
          return;
        }
        await writeCellOutput(request, { status: "completed", summary: "Explored." });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Dispatch enough rounds to clip history." },
      runName: "orchestrator-evidence-clip-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    const finalPrompt = controller.decidePrompts.at(-1) ?? "";
    // 14 dispatch history entries are clipped to the last 12, dropping action 1.
    expect(finalPrompt).not.toContain("Action 1: dispatch");
    expect(finalPrompt).toContain("Evidence entries recorded for this decision: 7.");
    expect(finalPrompt).toContain("Last change action sequence: 1.");
    expect(finalPrompt).toContain("Reviewer evidence: missing");
    expect(finalPrompt).toContain("Runner verify evidence: missing");

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as { entries: unknown[] };
    expect(evidence.entries).toHaveLength(7);
  });
});

describe("orchestrator enforced done gate and typed owner waiver", () => {
  it("rejects unverified done completed, records a durable gate rejection and accepts after fresh reviewer and verify", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-gate-unverified-");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
        { type: "done", status: "completed", summary: "Claimed complete." },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "done",
          status: "completed",
          summary: "Verified and complete.",
          result: "Fresh reviewer and runner evidence accepted.",
        },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
        });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement and verify the change." },
      runName: "orchestrator-gate-unverified-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Verified and complete.",
      result: "Fresh reviewer and runner evidence accepted.",
      actionsTaken: 5,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });
    expect(controller.decideCalls).toBe(5);
    expect(controller.cellPrompts).toHaveLength(2);

    const afterRejection = controller.decidePrompts[2] ?? "";
    expect(afterRejection).toContain(
      "Done rejected after action 2: Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    );
    expect(afterRejection).toContain(
      "Done gate: not satisfied; reasons: reviewer_missing, verify_missing.",
    );
    expect(afterRejection).toContain("Last rejected done: action 2");
    expect(afterRejection).toContain("Evidence entries recorded for this decision: 2.");

    const finalPrompt = controller.decidePrompts[4] ?? "";
    expect(finalPrompt).toContain("Evidence entries recorded for this decision: 4.");
    expect(finalPrompt).toContain(
      "Reviewer evidence: passed (fresh reviewer results: 1, blocking findings: 0, advisory findings: 0, actions: 3).",
    );
    expect(finalPrompt).toContain(
      "Runner verify evidence: passed (fresh verify actions: 1, latest allPassed: true, actions: 4).",
    );
    expect(finalPrompt).toContain("Done gate: satisfied (basis: reviewer_verify).");

    expect(orchestratorVisitedStepIds(result.events)).toEqual([
      "load-charter",
      "decide",
      "dispatch",
      "decide",
      "decide",
      "dispatch",
      "decide",
      "verify",
      "decide",
    ]);

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: {
        kind: string;
        actionSequence: number;
        reasons?: string[];
        summary?: string;
        lastChangeSequence?: number;
      }[];
    };
    expect(evidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["gate_rejection", 2],
      ["dispatch_result", 3],
      ["verify", 4],
    ]);
    expect(evidence.entries[1]).toMatchObject({
      kind: "gate_rejection",
      actionSequence: 2,
      reasons: ["reviewer_missing", "verify_missing"],
      lastChangeSequence: 1,
      summary: "Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    });
  });

  it("records a granted typed owner waiver and accepts done completed without reviewer or verify", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-waiver-grant-");
    const question = "Ship without independent verification?";
    const reason = "Owner accepts shipping without full verification.";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
        { type: "ask_human", question, waiver: true },
        { type: "done", status: "completed", summary: "Waiver approved completion." },
      ],
      async (_prompt, request) => {
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
        });
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement with owner waiver." },
      runName: "orchestrator-waiver-grant-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator owner waiver wait.");
    }
    expect(result.wait).toMatchObject({
      stepId: "ask-human",
      waitId: ORCHESTRATOR_WAIT_ID,
      message: question,
    });
    const waitRequest = JSON.parse(
      await readFile(join(result.runDir, result.wait.artifactPaths.requestFile), "utf8"),
    ) as {
      outputSchema?: {
        required?: string[];
        properties?: Record<string, unknown>;
        additionalProperties?: boolean;
      };
    };
    expect(waitRequest.outputSchema?.required).toEqual(["approve", "reason"]);
    expect(Object.keys(waitRequest.outputSchema?.properties ?? {}).sort()).toEqual([
      "approve",
      "reason",
    ]);
    expect(waitRequest.outputSchema?.additionalProperties).toBe(false);

    await rm(join(cwd, ".mountain"), { recursive: true, force: true });
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ approve: true, reason }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Waiver approved completion.",
      actionsTaken: 3,
      dispatchRounds: 1,
      dispatchedCells: 1,
    });

    const prompt = controller.decidePrompts[2] ?? "";
    expect(prompt).toContain(
      "Action 2: ask_human (waiver): Ship without independent verification?",
    );
    expect(prompt).toContain(
      `Owner waiver answer after action 2: question "${question}" -> approve=true; reason "${reason}"`,
    );
    expect(prompt).toContain(`Owner waiver: granted at action 2 (${reason}).`);
    expect(prompt).toContain("Evidence entries recorded for this decision: 2.");
    expect(prompt).toContain("Done gate: satisfied (basis: waiver).");

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; approve?: boolean; reason?: string }[];
    };
    expect(evidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["waiver", 2],
    ]);
    expect(evidence.entries[1]).toMatchObject({ kind: "waiver", approve: true, reason });
  });

  it("records a denied waiver as owner guidance without waiving and rejects done until fresh reviewer and verify", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-waiver-deny-");
    const question = "Ship without verification?";
    const denyReason = "Run the full gate first.";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
        { type: "ask_human", question, waiver: true },
        { type: "done", status: "completed", summary: "Requires no verification." },
        reviewerProofAction,
        freshVerifyAction,
        { type: "done", status: "completed", summary: "Verified complete." },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
        });
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Implement, request waiver, then verify." },
      runName: "orchestrator-waiver-deny-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator owner waiver wait.");
    }
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ approve: false, reason: denyReason }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Verified complete.",
      actionsTaken: 6,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });

    const deniedPrompt = controller.decidePrompts[2] ?? "";
    expect(deniedPrompt).toContain(
      `Owner waiver answer after action 2: question "${question}" -> approve=false; reason "${denyReason}"`,
    );
    expect(deniedPrompt).toContain(`Owner waiver: denied at action 2 (${denyReason}).`);
    expect(deniedPrompt).toContain("Evidence entries recorded for this decision: 2.");

    const rejectedPrompt = controller.decidePrompts[3] ?? "";
    expect(rejectedPrompt).toContain(
      "Done rejected after action 3: Rejected done completed: reviewer_missing, verify_missing, waiver_denied; last change sequence 1.",
    );
    expect(rejectedPrompt).toContain("Evidence entries recorded for this decision: 3.");

    const finalPrompt = controller.decidePrompts[5] ?? "";
    expect(finalPrompt).toContain("Done gate: satisfied (basis: reviewer_verify).");

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; approve?: boolean; reason?: string }[];
    };
    expect(evidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["waiver", 2],
      ["gate_rejection", 3],
      ["dispatch_result", 4],
      ["verify", 5],
    ]);
    expect(evidence.entries[1]).toMatchObject({
      kind: "waiver",
      approve: false,
      reason: denyReason,
    });
  });

  it("fails closed with a typed owner waiver answer failure for blank reasons reaching .do and rejects wrong wait shapes earlier", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-waiver-invalid-");
    const question = "Ship without verification?";
    const actions: OrchestratorAction[] = [
      { type: "ask_human", question, waiver: true },
      { type: "done", status: "completed", summary: "Waived." },
    ];

    const blankController = createController(actions, async () => {
      throw new Error("no cell dispatch expected");
    });
    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Request a waiver with a blank reason." },
      runName: "orchestrator-waiver-blank-reason-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: blankController.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator owner waiver wait.");
    }
    const blankAnswer = { approve: true, reason: "   " };
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify(blankAnswer),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: blankController.runner,
    });
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.ownerWaiverAnswerInvalid);
    expect(result.failure.details).toMatchObject({
      actionSequence: 1,
      question,
      received: blankAnswer,
    });
    expect(blankController.decideCalls).toBe(1);
    const blankState = await readGlobalState(result.runDir);
    expect(blankState["orchestrator.evidence"]).toBeUndefined();

    const wrongShapeController = createController(actions, async () => {
      throw new Error("no cell dispatch expected");
    });
    result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Request a waiver with a missing reason." },
      runName: "orchestrator-waiver-missing-field-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: wrongShapeController.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the orchestrator owner waiver wait.");
    }
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ approve: true }),
      "utf8",
    );
    const continued = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: wrongShapeController.runner,
    });
    expect(continued.status).toBe("failure");
    if (continued.status !== "failure") {
      return;
    }
    expect(continued.failure.message).toMatch(/failed schema validation/u);
    expect(continued.failure.message).toContain("reason");
    expect(continued.failure.code).not.toBe(ORCHESTRATOR_FAILURE_CODES.ownerWaiverAnswerInvalid);
    expect(wrongShapeController.decideCalls).toBe(1);
  });

  it("replays rejected done as rejection on resume without re-running cells or verify commands or duplicating evidence", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-gate-replay-");
    await writeTestVerificationContract(cwd, {
      fullGate: "node -e \"require('fs').appendFileSync('verify-runs.txt','x')\"",
    });
    const question = "Ready to finish?";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
        { type: "done", status: "completed", summary: "Unverified claim." },
        reviewerProofAction,
        freshVerifyAction,
        { type: "ask_human", question },
        { type: "done", status: "completed", summary: "Verified and complete." },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
        });
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Claim done early, then verify." },
      runName: "orchestrator-gate-replay-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the owner wait after verify.");
    }
    expect(await readFile(join(cwd, "verify-runs.txt"), "utf8")).toBe("x");
    expect(controller.cellPrompts).toHaveLength(2);
    expect(controller.decideCalls).toBe(5);
    const firstVisited = orchestratorVisitedStepIds(result.events);
    expect(firstVisited).toEqual([
      "load-charter",
      "decide",
      "dispatch",
      "decide",
      "decide",
      "dispatch",
      "decide",
      "verify",
      "decide",
      "ask-human",
    ]);
    expect(controller.decidePrompts[2] ?? "").toContain(
      "Done rejected after action 2: Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    );
    const firstState = await readGlobalState(result.runDir);
    const firstEvidence = firstState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; summary?: string }[];
    };
    expect(firstEvidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["gate_rejection", 2],
      ["dispatch_result", 3],
      ["verify", 4],
    ]);

    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes, finish." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Verified and complete.",
      actionsTaken: 6,
      dispatchRounds: 2,
      dispatchedCells: 2,
    });
    expect(await readFile(join(cwd, "verify-runs.txt"), "utf8")).toBe("x");
    expect(controller.cellPrompts).toHaveLength(2);
    expect(controller.decideCalls).toBe(6);
    const resumedVisited = orchestratorVisitedStepIds(result.events);
    expect(resumedVisited.slice(0, firstVisited.length)).toEqual(firstVisited);
    expect(resumedVisited.at(-1)).toBe("decide");

    const replayedRejection = controller.decidePrompts.at(-1) ?? "";
    expect(replayedRejection).toContain(
      "Done rejected after action 2: Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    );
    expect(replayedRejection).toContain("Done gate: satisfied (basis: reviewer_verify).");

    const finalState = await readGlobalState(result.runDir);
    const finalEvidence = finalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; summary?: string }[];
    };
    expect(finalEvidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["gate_rejection", 2],
      ["dispatch_result", 3],
      ["verify", 4],
    ]);
    expect(finalEvidence.entries[1]?.summary).toBe(
      "Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    );
  });

  it("replays a completed waiver answer idempotently and preserves evidence without re-reading .mountain", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-waiver-replay-");
    const waiverQuestion = "Ship without verification?";
    const secondQuestion = "Continue with the waived finish?";
    const reason = "Owner accepts the residual risk.";
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "Implement the change." }],
        },
        { type: "ask_human", question: waiverQuestion, waiver: true },
        { type: "ask_human", question: secondQuestion },
        { type: "done", status: "completed", summary: "Waiver approved completion." },
      ],
      async (_prompt, request) => {
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented the change.",
          changedFiles: ["src/change.ts"],
        });
      },
    );

    let result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Waive, confirm, then finish." },
      runName: "orchestrator-waiver-replay-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the owner waiver wait.");
    }
    expect(result.wait).toMatchObject({ stepId: "ask-human", waitId: ORCHESTRATOR_WAIT_ID });
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ approve: true, reason }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected the second owner wait.");
    }
    expect(result.wait).toMatchObject({
      stepId: "ask-human",
      waitId: ORCHESTRATOR_WAIT_ID,
      message: secondQuestion,
    });
    expect(controller.cellPrompts).toHaveLength(1);
    expect(controller.decidePrompts[2] ?? "").toContain(
      `Owner waiver: granted at action 2 (${reason}).`,
    );

    await rm(join(cwd, ".mountain"), { recursive: true, force: true });
    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes." }),
      "utf8",
    );
    result = await runWorkflow({
      workflow: orchestrator,
      continue: { runDir: result.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Waiver approved completion.",
      actionsTaken: 4,
      dispatchRounds: 1,
      dispatchedCells: 1,
    });
    expect(controller.cellPrompts).toHaveLength(1);
    expect(controller.decideCalls).toBe(4);

    const finalPrompt = controller.decidePrompts[3] ?? "";
    expect(finalPrompt).toContain("Done gate: satisfied (basis: waiver).");
    expect(finalPrompt).toContain(`Owner waiver: granted at action 2 (${reason}).`);
    expect(finalPrompt).toContain(
      `Owner waiver answer after action 2: question "${waiverQuestion}" -> approve=true; reason "${reason}"`,
    );

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number }[];
    };
    expect(evidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["waiver", 2],
    ]);
  });

  it("rejects stale proof after a later change and accepts after re-review and re-verify", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-gate-stale-");
    const controller = createController(
      [
        {
          type: "dispatch",
          tasks: [{ id: "implement", profile: "implementer", task: "CHANGE_ONE implement." }],
        },
        reviewerProofAction,
        freshVerifyAction,
        {
          type: "dispatch",
          tasks: [{ id: "validate", profile: "validator", task: "VALIDATE_CHANGE touch a file." }],
        },
        { type: "done", status: "completed", summary: "Stale claim." },
        reviewerProofAction,
        freshVerifyAction,
        { type: "done", status: "completed", summary: "Re-verified complete." },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        if (prompt.includes("VALIDATE_CHANGE")) {
          await writeCellOutput(request, {
            status: "completed",
            summary: "Validator changed a file.",
            changedFiles: ["src/b.ts"],
          });
          return;
        }
        await writeCellOutput(request, {
          status: "completed",
          summary: "Implemented change one.",
          changedFiles: ["src/a.ts"],
        });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Continue changing after proof; re-verify before done." },
      runName: "orchestrator-gate-stale-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Re-verified complete.",
      actionsTaken: 8,
      dispatchRounds: 4,
      dispatchedCells: 4,
    });
    expect(controller.decidePrompts[5] ?? "").toContain(
      "Done rejected after action 5: Rejected done completed: reviewer_missing, verify_missing; last change sequence 4.",
    );
    expect(controller.decidePrompts.at(-1) ?? "").toContain(
      "Done gate: satisfied (basis: reviewer_verify).",
    );
    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; lastChangeSequence?: number }[];
    };
    expect(evidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["dispatch_result", 1],
      ["dispatch_result", 2],
      ["verify", 3],
      ["dispatch_result", 4],
      ["gate_rejection", 5],
      ["dispatch_result", 6],
      ["verify", 7],
    ]);
    expect(evidence.entries[4]).toMatchObject({
      kind: "gate_rejection",
      actionSequence: 5,
      lastChangeSequence: 4,
    });
  });

  it("fails the budget with attemptedAction done when a gate rejection happens at maxActions", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-gate-budget-");
    const controller = createController(
      [{ type: "done", status: "completed", summary: "Unverified at budget edge." }],
      async () => {
        throw new Error("no cell dispatch expected");
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Finish unverified at max budget.", maxActions: 1 },
      runName: "orchestrator-gate-budget-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.actionBudgetExhausted);
    expect(result.failure.details).toMatchObject({
      maxActions: 1,
      actionsTaken: 1,
      attemptedAction: "done",
    });
    expect(controller.decideCalls).toBe(1);
    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as {
      entries: { kind: string; actionSequence: number; reasons?: string[] }[];
    };
    expect(evidence.entries.map((entry) => [entry.kind, entry.actionSequence])).toEqual([
      ["gate_rejection", 1],
    ]);
    expect(evidence.entries[0]?.reasons).toEqual(["reviewer_missing", "verify_missing"]);
  });

  it("keeps the gate verdict and evidence summary intact after history clipping and accepts fresh proof", async () => {
    const { cwd } = await projectWithAcceptedCharter("trailstep-orchestrator-gate-clip-");
    const dispatches: OrchestratorAction[] = [];
    for (let round = 1; round <= 7; round += 1) {
      dispatches.push({
        type: "dispatch",
        tasks: [
          {
            id: `task-${round}`,
            profile: round === 1 ? "implementer" : "explorer",
            task: `ROUND_${round} work`,
          },
        ],
      });
    }
    const controller = createController(
      [
        ...dispatches,
        reviewerProofAction,
        freshVerifyAction,
        { type: "done", status: "completed", summary: "Clipped history gate accepted." },
      ],
      async (prompt, request) => {
        if (prompt.includes(REVIEW_PROOF_MARKER)) {
          await writeCellOutput(request, reviewerProofOutput);
          return;
        }
        if (prompt.includes("ROUND_1 ")) {
          await writeCellOutput(request, {
            status: "completed",
            summary: "Round 1 implemented.",
            changedFiles: ["src/change.ts"],
          });
          return;
        }
        await writeCellOutput(request, { status: "completed", summary: "Explored." });
      },
    );

    const result = await runWorkflow({
      workflow: orchestrator,
      input: { request: "Dispatch enough rounds to clip history, then verify and finish." },
      runName: "orchestrator-gate-clip-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: controller.runner,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Clipped history gate accepted.",
      actionsTaken: 10,
      dispatchRounds: 8,
      dispatchedCells: 8,
    });
    const finalPrompt = controller.decidePrompts.at(-1) ?? "";
    expect(finalPrompt).not.toContain("Action 1: dispatch");
    expect(finalPrompt).toContain("Evidence entries recorded for this decision: 9.");
    expect(finalPrompt).toContain("Last change action sequence: 1.");
    expect(finalPrompt).toContain("Reviewer evidence: passed");
    expect(finalPrompt).toContain("Runner verify evidence: passed");
    expect(finalPrompt).toContain("Done gate: satisfied (basis: reviewer_verify).");

    const globalState = await readGlobalState(result.runDir);
    const evidence = globalState["orchestrator.evidence"] as { entries: unknown[] };
    expect(evidence.entries).toHaveLength(9);
  });
});
