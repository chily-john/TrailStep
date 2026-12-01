import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";

import { runWorkflow, TRAILSTEP_GITIGNORE_BODY } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { baseDecision, baseProposal } from "./shared/fixtures.js";
import type {
  ArchitectureCharterOutput,
  ArchitectureProposal,
  ArchitectureReviewFinding,
  DiscoveryResult,
  DraftOpenQuestion,
} from "./shared/schemas.js";
import { architectureCharter } from "./workflow.js";

const execFileAsync = promisify(execFile);

const trailstepConfig = {
  version: 1,
  customProviders: {
    architect: {
      binary: "architect-agent",
      args: ["{{promptFile}}"],
      interactiveArgs: ["{{promptFile}}"],
    },
  },
  agents: {
    large: [{ provider: "architect" }],
  },
  workflows: {
    "architecture-charter": {
      agents: {
        architect: [{ provider: "architect" }],
        architectureReviewer: [{ provider: "architect" }],
      },
    },
  },
} as const;

type ArchitectureMode = "greenfield" | "brownfield";
type ScriptedWorkingKind = "draft" | "review";
type WorkflowResult = Awaited<ReturnType<typeof runWorkflow>>;
type WaitingResult = Extract<WorkflowResult, { readonly status: "waiting" }>;

interface ScriptedWorking {
  readonly kind: ScriptedWorkingKind;
  readonly output: Record<string, unknown>;
}

interface ScriptedRuntime {
  readonly processRunner: (call: {
    readonly env?: Readonly<Record<string, string | undefined>>;
  }) => Promise<{ readonly exitCode: number }>;
  readonly workingAgentProcessRunner: (request: {
    readonly promptFile: string;
    readonly outputFile: string;
  }) => Promise<{ readonly exitCode: number }>;
  readonly discoveryPrompts: readonly string[];
  readonly draftPrompts: readonly string[];
  readonly reviewPrompts: readonly string[];
}

interface ProjectSnapshot {
  readonly files: Readonly<Record<string, string>>;
  readonly gitStatus: string;
  readonly head: string;
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd });
  return stdout.trimEnd();
}

async function createProject(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-architecture-charter-e2e-"));
  await git(cwd, ["init"]);
  await git(cwd, ["config", "user.email", "trailstep@example.test"]);
  await git(cwd, ["config", "user.name", "TrailStep Test"]);

  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  await writeFile(join(cwd, ".trailstep", ".gitignore"), TRAILSTEP_GITIGNORE_BODY, "utf8");
  await mkdir(join(cwd, "src"), { recursive: true });
  await mkdir(join(cwd, "docs", "architecture"), { recursive: true });
  await writeFile(
    join(cwd, "README.md"),
    "# Task Log\n\nA durable task log for a small team.\n",
    "utf8",
  );
  await writeFile(
    join(cwd, "src", "task-store.ts"),
    [
      'import { readFile, writeFile } from "node:fs/promises";',
      "",
      "export async function writeTaskFile(path: string, tasks: readonly string[]): Promise<void> {",
      '  await writeFile(path, JSON.stringify(tasks), "utf8");',
      "}",
      "",
      "export async function readTaskFile(path: string): Promise<readonly string[]> {",
      '  return JSON.parse(await readFile(path, "utf8")) as readonly string[];',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(cwd, "docs", "architecture", "README.md"),
    "# Task Log Architecture\n\nThis canonical document must not be rewritten by the workflow.\n",
    "utf8",
  );

  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "initial project"]);
  return cwd;
}

async function hashProjectTree(
  root: string,
  current: string,
  files: Record<string, string>,
): Promise<void> {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    const relativePath = relative(root, path);
    if (relativePath === ".git" || relativePath === join(".trailstep", "runs")) {
      continue;
    }
    if (entry.isDirectory()) {
      await hashProjectTree(root, path, files);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const content = await readFile(path);
    files[relativePath] = createHash("sha256").update(content).digest("hex");
  }
}

async function snapshotProject(cwd: string): Promise<ProjectSnapshot> {
  const files: Record<string, string> = {};
  await hashProjectTree(cwd, cwd, files);
  return {
    files,
    gitStatus: await git(cwd, ["status", "--porcelain"]),
    head: await git(cwd, ["rev-parse", "HEAD"]),
  };
}

function expectProjectUntouched(before: ProjectSnapshot, after: ProjectSnapshot): void {
  expect(after.files).toEqual(before.files);
  expect(after.gitStatus).toBe("");
  expect(after.gitStatus).toBe(before.gitStatus);
  expect(after.head).toBe(before.head);
}

function createScriptedRuntime(options: {
  readonly discoveryOutputs: readonly Record<string, unknown>[];
  readonly workingOutputs: readonly ScriptedWorking[];
}): ScriptedRuntime {
  const discoveryOutputs = [...options.discoveryOutputs];
  const workingOutputs = [...options.workingOutputs];
  const discoveryPrompts: string[] = [];
  const draftPrompts: string[] = [];
  const reviewPrompts: string[] = [];

  return {
    discoveryPrompts,
    draftPrompts,
    reviewPrompts,
    processRunner: async (call) => {
      const interactiveFile = call.env?.TRAILSTEP_INTERACTIVE_FILE;
      if (!interactiveFile) {
        throw new Error("Expected TRAILSTEP_INTERACTIVE_FILE to be set.");
      }
      const protocol = JSON.parse(await readFile(interactiveFile, "utf8")) as {
        readonly promptFile: string;
        readonly outputFile: string;
      };
      discoveryPrompts.push(await readFile(protocol.promptFile, "utf8"));

      const output = discoveryOutputs.shift();
      if (!output) {
        throw new Error("Unexpected interactive discovery invocation.");
      }
      await writeFile(protocol.outputFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");
      await writeFile(
        interactiveFile,
        `${JSON.stringify({ ...protocol, status: "completed" }, null, 2)}\n`,
        "utf8",
      );
      return { exitCode: 0 };
    },
    workingAgentProcessRunner: async (request) => {
      const prompt = await readFile(request.promptFile, "utf8");
      const kind: ScriptedWorkingKind = prompt.includes("independent architecture reviewer")
        ? "review"
        : "draft";
      if (kind === "review") {
        reviewPrompts.push(prompt);
      } else {
        draftPrompts.push(prompt);
      }

      const scripted = workingOutputs.shift();
      if (!scripted) {
        throw new Error(`Unexpected ${kind} invocation.`);
      }
      if (scripted.kind !== kind) {
        throw new Error(
          `Expected a ${scripted.kind} invocation but the workflow dispatched a ${kind} invocation.`,
        );
      }

      await writeFile(request.outputFile, `${JSON.stringify(scripted.output, null, 2)}\n`, "utf8");
      return { exitCode: 0 };
    },
  };
}

async function startCharter(
  cwd: string,
  runtime: ScriptedRuntime,
  mode: ArchitectureMode,
): Promise<WorkflowResult> {
  return await runWorkflow({
    workflow: architectureCharter,
    input: {
      mode,
      projectName: "Task Log",
      context: "A durable task log for a small team.",
    },
    runName: "architecture-charter-e2e",
    cwd,
    trailstepConfig,
    processRunner: runtime.processRunner,
    workingAgentProcessRunner: runtime.workingAgentProcessRunner,
  });
}

async function continueCharter(
  cwd: string,
  runtime: ScriptedRuntime,
  runDir: string,
): Promise<WorkflowResult> {
  return await runWorkflow({
    workflow: architectureCharter,
    continue: { runDir },
    cwd,
    trailstepConfig,
    processRunner: runtime.processRunner,
    workingAgentProcessRunner: runtime.workingAgentProcessRunner,
  });
}

async function answerWait(waiting: WaitingResult, answer: unknown): Promise<void> {
  await writeFile(
    join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
    `${JSON.stringify(answer, null, 2)}\n`,
    "utf8",
  );
}

async function runWithAnswers(
  cwd: string,
  runtime: ScriptedRuntime,
  mode: ArchitectureMode,
  answer: unknown,
): Promise<{ readonly result: WorkflowResult; readonly waits: readonly WaitingResult[] }> {
  const waits: WaitingResult[] = [];
  let result = await startCharter(cwd, runtime, mode);
  while (result.status === "waiting") {
    waits.push(result);
    await answerWait(result, answer);
    result = await continueCharter(cwd, runtime, result.runDir);
  }
  return { result, waits };
}

async function listStepDirs(runDir: string, stepId: string): Promise<readonly string[]> {
  const steps = await readdir(join(runDir, "steps"));
  return steps.filter((step) => step.endsWith(`-${stepId}`)).sort();
}

async function hashStepDocuments(runDir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const steps = join(runDir, "steps");
  for (const step of (await readdir(steps)).sort()) {
    const entries = await readdir(join(steps, step), { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) {
        continue;
      }
      const content = await readFile(join(steps, step, entry.name));
      files[`${step}/${entry.name}`] = createHash("sha256").update(content).digest("hex");
    }
  }
  return files;
}

function assumption(id: string, text: string, consequence: string): DraftOpenQuestion {
  return {
    id,
    kind: "assumption",
    text,
    consequence,
    blocksAcceptance: false,
    relatedDecisionIds: ["ARCH-001"],
  };
}

function finding(
  category: ArchitectureReviewFinding["category"],
  location: string,
  text: string,
  requiredChange: string,
  severity: ArchitectureReviewFinding["severity"] = "blocking",
): ArchitectureReviewFinding {
  return { severity, category, location, finding: text, requiredChange };
}

function revision(proposal: ArchitectureProposal): Record<string, unknown> {
  return { proposal, needsUserInput: false, blockingQuestionIds: [] };
}

function review(
  passed: boolean,
  summary: string,
  requiredImprovements: readonly ArchitectureReviewFinding[] = [],
  verification: readonly Record<string, unknown>[] = [],
): Record<string, unknown> {
  return { passed, summary, requiredImprovements, verification };
}

function expectPathInsideRunDir(runDir: string, path: string): void {
  const relativePath = relative(runDir, path);
  expect(relativePath.startsWith("..")).toBe(false);
}

describe("architecture-charter end-to-end", () => {
  it("accepts a greenfield charter and leaves the target project untouched", async () => {
    const cwd = await createProject();
    const before = await snapshotProject(cwd);
    const openAssumption = assumption(
      "ARCH-Q-001",
      "The first release is single-user.",
      "Multi-user permissions can wait.",
    );
    const proposal: ArchitectureProposal = {
      ...baseProposal(),
      charter: {
        ...baseProposal().charter,
        purpose: "Help a small team keep a durable, observable task log.",
      },
      openQuestions: [openAssumption],
    };

    const runtime = createScriptedRuntime({
      discoveryOutputs: [
        {
          terminalRoute: "completed",
          transcript: [
            "User: I want a small task log for my team, but I only have a rough idea.",
            "Architect: What has to remain true when the process restarts?",
            "User: A recorded task must still be there. Everything else can evolve.",
          ].join("\n"),
          observations: [],
          openQuestions: [openAssumption],
        } satisfies DiscoveryResult,
      ],
      workingOutputs: [
        {
          kind: "draft",
          output: revision(proposal),
        },
        {
          kind: "review",
          output: review(
            true,
            "The charter is compact, product-focused, and links its only decision.",
          ),
        },
      ],
    });

    const { result, waits } = await runWithAnswers(cwd, runtime, "greenfield", {
      action: "accept",
      notes: "Approved for the first task log release.",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(waits).toHaveLength(1);
    expect(waits[0]?.wait.message).toContain(
      "Review the recommended working architecture before acceptance.",
    );
    expect(runtime.discoveryPrompts).toHaveLength(1);
    expect(runtime.discoveryPrompts[0]).toContain("Mode: greenfield");
    expect(runtime.draftPrompts).toHaveLength(1);
    expect(runtime.reviewPrompts).toHaveLength(1);

    const output = result.output as ArchitectureCharterOutput;
    expect(output).toMatchObject({
      status: "accepted",
      discoveryFollowUps: 0,
      reviewCycles: 1,
      humanRevisions: 0,
    });
    expect(output.decisions.map((decision) => decision.id)).toEqual(["ARCH-001"]);

    for (const path of [
      output.charterPath,
      output.openQuestionsPath,
      output.discoveryReportPath,
      output.transcriptPath,
      ...output.decisions.map((decision) => decision.path),
    ]) {
      expectPathInsideRunDir(result.runDir, path);
      await expect(readFile(path, "utf8")).resolves.toBeTruthy();
    }

    const acceptedCharter = await readFile(output.charterPath, "utf8");
    expect(acceptedCharter).toContain("# Task Log — Accepted Architecture Charter");
    expect(acceptedCharter).toContain("Help a small team keep a durable, observable task log.");
    expect(acceptedCharter).toContain(
      "> Acceptance notes (provenance only): Approved for the first task log release.",
    );
    expect(acceptedCharter).not.toContain("Proposed Architecture Charter");

    const acceptedQuestions = await readFile(output.openQuestionsPath, "utf8");
    expect(acceptedQuestions).toContain("ARCH-Q-001");
    expect(acceptedQuestions).toContain("Blocking: no");
    expect(acceptedQuestions).toContain("Open questions remain unresolved");

    const discoveryReport = await readFile(output.discoveryReportPath, "utf8");
    expect(discoveryReport).toContain("- Mode: greenfield");
    expect(discoveryReport).toContain("_Greenfield discovery records no repository observations._");
    await expect(readFile(output.transcriptPath, "utf8")).resolves.toContain(
      "A recorded task must still be there.",
    );

    const stepIds = result.events
      .filter((event) => event.type === "step.started")
      .map((event) => event.stepId);
    expect(stepIds).toEqual([
      "discover",
      "draft-proposal",
      "render-proposal",
      "review-proposal",
      "human-checkpoint",
      "render-accepted-artifacts",
    ]);
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toHaveLength(1);

    expectProjectUntouched(before, await snapshotProject(cwd));
  });

  it("revises brownfield evidence once, then accepts the reviewed charter without touching the project", async () => {
    const cwd = await createProject();
    const before = await snapshotProject(cwd);
    const observation = {
      claim: "Every task update rewrites the whole JSON task file.",
      evidence: [
        {
          path: "src/task-store.ts",
          locator: "writeTaskFile",
          note: "The function rewrites the entire file on each call.",
        },
      ],
      consequence: "A crash during the rewrite can lose tasks that were not part of the update.",
    };
    const openAssumption = assumption(
      "ARCH-Q-001",
      "The first release runs as a single process.",
      "Concurrent writers are out of scope until the assumption is challenged.",
    );
    const observedAsPolicy = "The current whole-file rewrite is the approved durability policy.";
    const desiredGuarantee = "A recorded task survives a process restart.";
    const firstProposal: ArchitectureProposal = {
      ...baseProposal(),
      charter: {
        ...baseProposal().charter,
        purpose: "Keep a small team's task log durable on the existing JSON file.",
        guarantees: [observedAsPolicy],
      },
      decisions: [
        {
          ...baseDecision(),
          evidence: ["src/task-store.ts"],
          relatedGuarantees: [desiredGuarantee],
        },
      ],
      openQuestions: [openAssumption],
    };
    const revisedProposal: ArchitectureProposal = {
      ...firstProposal,
      charter: {
        ...firstProposal.charter,
        guarantees: [desiredGuarantee],
      },
    };
    const observedAsPolicyFinding = finding(
      "unsupported-evidence",
      "charter.guarantees[0]",
      "Current whole-file rewrite behavior is presented as a desired product guarantee.",
      "Keep the observed behavior in the observations and state the desired durability guarantee separately.",
    );

    const runtime = createScriptedRuntime({
      discoveryOutputs: [
        {
          terminalRoute: "completed",
          transcript: [
            "User: We have an existing JSON task file and want to keep it durable.",
            "Architect (observed, current code): src/task-store.ts rewrites the whole file on every update.",
            "Architect (desired, user): a task must survive a restart, acknowledged only after a durable write.",
            "User: Yes. Do not turn the current single-process assumption into a product guarantee.",
          ].join("\n"),
          observations: [observation],
          openQuestions: [openAssumption],
        } satisfies DiscoveryResult,
      ],
      workingOutputs: [
        { kind: "draft", output: revision(firstProposal) },
        {
          kind: "review",
          output: review(false, "Observed behavior is presented as an approved guarantee.", [
            observedAsPolicyFinding,
          ]),
        },
        { kind: "draft", output: revision(revisedProposal) },
        {
          kind: "review",
          output: review(true, "Observed behavior and the desired guarantee are now separated."),
        },
      ],
    });

    const { result, waits } = await runWithAnswers(cwd, runtime, "brownfield", {
      action: "accept",
      notes: "Accepted with the single-process assumption still open.",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(runtime.discoveryPrompts).toHaveLength(1);
    expect(runtime.discoveryPrompts[0]).toContain("Mode: brownfield");
    expect(runtime.draftPrompts).toHaveLength(2);
    expect(runtime.reviewPrompts).toHaveLength(2);
    expect(runtime.reviewPrompts[0]).toContain(observation.claim);
    expect(runtime.reviewPrompts[0]).toContain("src/task-store.ts");
    expect(runtime.draftPrompts[1]).toContain("Complete latest independent review");
    expect(runtime.draftPrompts[1]).toContain(observedAsPolicyFinding.category);
    expect(runtime.draftPrompts[1]).toContain(observedAsPolicyFinding.finding);
    expect(runtime.reviewPrompts[1]).toContain("Draft attempt within this cycle: 2 of 3");

    expect(waits).toHaveLength(1);

    const output = result.output as ArchitectureCharterOutput;
    expect(output).toMatchObject({
      status: "accepted",
      discoveryFollowUps: 0,
      reviewCycles: 1,
      humanRevisions: 0,
    });

    const discoveryReport = await readFile(output.discoveryReportPath, "utf8");
    expect(discoveryReport).toContain("- Mode: brownfield");
    expect(discoveryReport).toContain(observation.claim);
    expect(discoveryReport).toContain("src/task-store.ts");
    expect(discoveryReport).toContain("writeTaskFile");
    await expect(readFile(output.transcriptPath, "utf8")).resolves.toContain(
      "Architect (desired, user)",
    );

    const acceptedCharter = await readFile(output.charterPath, "utf8");
    expect(acceptedCharter).toContain(desiredGuarantee);
    expect(acceptedCharter).not.toContain(observedAsPolicy);

    const acceptedQuestions = await readFile(output.openQuestionsPath, "utf8");
    expect(acceptedQuestions).toContain("ARCH-Q-001");
    expect(acceptedQuestions).toContain("Blocking: no");
    expect(acceptedQuestions).toContain("Open questions remain unresolved");

    expect(await listStepDirs(result.runDir, "draft-proposal")).toHaveLength(2);
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(2);

    expectProjectUntouched(before, await snapshotProject(cwd));
  });

  it("resumes after the checkpoint without repeating agent work or overwriting proposal artifacts", async () => {
    const cwd = await createProject();
    const before = await snapshotProject(cwd);
    const proposal: ArchitectureProposal = {
      ...baseProposal(),
      charter: {
        ...baseProposal().charter,
        purpose: "Keep a durable task log that a later agent can pick up.",
      },
    };

    const runtime = createScriptedRuntime({
      discoveryOutputs: [
        {
          terminalRoute: "completed",
          transcript: [
            "User: A durable task log, please.",
            "Architect: What must survive a restart?",
            "User: Every recorded task.",
          ].join("\n"),
          observations: [],
          openQuestions: [],
        } satisfies DiscoveryResult,
      ],
      workingOutputs: [
        { kind: "draft", output: revision(proposal) },
        { kind: "review", output: review(true, "The proposal passes review.") },
      ],
    });

    const started = await startCharter(cwd, runtime, "greenfield");
    expect(started.status).toBe("waiting");
    if (started.status !== "waiting") {
      throw new Error("expected the human checkpoint to wait");
    }

    const waitingStepCounts = {
      discover: (await listStepDirs(started.runDir, "discover")).length,
      "draft-proposal": (await listStepDirs(started.runDir, "draft-proposal")).length,
      "render-proposal": (await listStepDirs(started.runDir, "render-proposal")).length,
      "review-proposal": (await listStepDirs(started.runDir, "review-proposal")).length,
      "render-accepted-artifacts": (await listStepDirs(started.runDir, "render-accepted-artifacts"))
        .length,
    };
    expect(waitingStepCounts).toEqual({
      discover: 1,
      "draft-proposal": 1,
      "render-proposal": 1,
      "review-proposal": 1,
      "render-accepted-artifacts": 0,
    });
    const proposalArtifactsBefore = await hashStepDocuments(started.runDir);
    expect(runtime.discoveryPrompts).toHaveLength(1);
    expect(runtime.draftPrompts).toHaveLength(1);
    expect(runtime.reviewPrompts).toHaveLength(1);

    await answerWait(started, { action: "accept", notes: "Continue from the checkpoint." });
    const resumed = await continueCharter(cwd, runtime, started.runDir);

    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }

    expect(runtime.discoveryPrompts).toHaveLength(1);
    expect(runtime.draftPrompts).toHaveLength(1);
    expect(runtime.reviewPrompts).toHaveLength(1);
    expect(await listStepDirs(resumed.runDir, "discover")).toHaveLength(1);
    expect(await listStepDirs(resumed.runDir, "draft-proposal")).toHaveLength(1);
    expect(await listStepDirs(resumed.runDir, "render-proposal")).toHaveLength(1);
    expect(await listStepDirs(resumed.runDir, "review-proposal")).toHaveLength(1);
    expect(await listStepDirs(resumed.runDir, "render-accepted-artifacts")).toHaveLength(1);

    const proposalArtifactsAfter = await hashStepDocuments(resumed.runDir);
    for (const [path, hash] of Object.entries(proposalArtifactsBefore)) {
      expect(proposalArtifactsAfter[path]).toBe(hash);
    }

    const resumedEvents = resumed.events.filter((event) => event.type === "workflow.resumed");
    expect(resumedEvents).toHaveLength(1);

    const output = resumed.output as ArchitectureCharterOutput;
    expect(output).toMatchObject({
      status: "accepted",
      discoveryFollowUps: 0,
      reviewCycles: 1,
      humanRevisions: 0,
    });
    expectPathInsideRunDir(resumed.runDir, output.charterPath);

    expectProjectUntouched(before, await snapshotProject(cwd));
  });
});
