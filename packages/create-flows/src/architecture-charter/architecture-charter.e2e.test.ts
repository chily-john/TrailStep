import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";

import { runWorkflow, TRAILSTEP_GITIGNORE_BODY } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";
import { architectureCharter } from "./architecture-charter.js";
import {
  baseDecision,
  baseFutureExpansion,
  baseProposal,
  baseProposalWithFutureExpansion,
} from "./fixtures.js";
import { buildInitialCoverage } from "./shared/coverage.js";
import type {
  ArchitectureCharterOutput,
  ArchitectureCharterPublishedOutput,
  ArchitectureProposal,
  ArchitectureReviewFinding,
  CoverageCell,
  DiscoveryResult,
  DraftOpenQuestion,
} from "./shared/schemas.js";
import type { ArchitectureInventory } from "./shared/step-io.types.js";
import { PUBLISHED_ARCHITECTURE_MARKER } from "./steps/approval/publish.js";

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
type ScriptedWorkingKind = "recon" | "research" | "draft" | "review";
type WorkflowResult = Awaited<ReturnType<typeof runWorkflow>>;
type WaitingResult = Extract<WorkflowResult, { readonly status: "waiting" }>;

interface ScriptedWorking {
  readonly kind: ScriptedWorkingKind;
  readonly questionId?: string;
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
  readonly reconPrompts: readonly string[];
  readonly researchPrompts: readonly string[];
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

const FIXTURE_INVENTORY: ArchitectureInventory = {
  schemaVersion: 1,
  packages: [
    {
      name: "@fx/core",
      path: "src",
      private: true,
      exports: ["."],
      workspaceDependencies: [],
    },
  ],
  manifest: {
    docUri: "viking://resources/trailstep/docs/architecture/codebase-architecture.md",
    ranks: [
      {
        rank: 0,
        docGroups: ["contracts"],
        forbiddenPeers: [],
        groups: [{ name: "contracts", root: "src/contracts", targetGroup: "contracts" }],
      },
      {
        rank: 3,
        docGroups: ["execution", "evidence"],
        forbiddenPeers: [{ from: "execution", to: "evidence" }],
        groups: [{ name: "execution", root: "src/execution", targetGroup: "execution" }],
      },
    ],
    unrankedGroups: [],
    typeOnlyFamilies: [],
  },
  rules: [
    {
      id: "G1",
      severity: "strict",
      owner: "checker",
      implemented: true,
      source: "manifest",
      anchor: "G1 | Group cycles",
    },
    {
      id: "G7",
      severity: "strict",
      owner: "knip",
      implemented: false,
      source: "delegated",
      anchor: "G7 | Unbacked public exports",
    },
  ],
  docRules: ["C-4"],
  scorecard: { present: false, path: ".trailstep/arch/architecture-scorecard.json" },
  analyzedRoots: ["src"],
  analyzedPackages: ["@fx/core"],
  durableArtifacts: [{ name: "events.jsonl", source: "run-store artifact paths" }],
  docAnchors: ["§8.1"],
  wiring: {
    ci: { present: false, path: ".github/workflows/ci.yml", archCheck: false },
    knip: { present: false, path: "knip.jsonc", wired: false },
    eventsContract: {
      present: false,
      path: "packages/core/src/contracts/events/events.types.ts",
    },
  },
};

function fixtureCoverage(): readonly CoverageCell[] {
  const cells = buildInitialCoverage(FIXTURE_INVENTORY, {
    inventoryRef: ".trailstep/arch/architecture-inventory.json",
  });
  return cells.map((cell) =>
    cell.source === "package" && cell.subject === "@fx/core"
      ? { ...cell, status: "covered", ref: "src/task-store.ts", reason: undefined }
      : cell.status === "covered"
        ? cell
        : { ...cell, status: "unchecked", reason: "kept unchecked by the e2e fixture" },
  );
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

  await mkdir(join(cwd, ".trailstep", "arch"), { recursive: true });
  await writeFile(
    join(cwd, ".trailstep", "arch", "architecture-inventory.json"),
    `${JSON.stringify(FIXTURE_INVENTORY, null, 2)}\n`,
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

function filesOutsideArchitecture(files: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files).filter(([path]) => !path.startsWith("architecture/")),
  );
}

/**
 * Acceptance is the one moment the workflow is allowed to write into the
 * target project, and only under `architecture/`: every other file must hash
 * identically, HEAD must not move, and the published file set must be exactly
 * the accepted documents plus the generated index.
 */
function expectOnlyArchitecturePublished(
  cwd: string,
  before: ProjectSnapshot,
  after: ProjectSnapshot,
  published: ArchitectureCharterPublishedOutput,
  limits: ArchitectureCharterOutput["limits"],
): void {
  expect(filesOutsideArchitecture(after.files)).toEqual(filesOutsideArchitecture(before.files));
  expect(after.head).toBe(before.head);
  expect(after.gitStatus).toBe("?? architecture/");

  expect(published.directory).toBe(join(cwd, "architecture"));

  const expectedPublishedFiles = [
    published.indexPath,
    published.charterPath,
    published.openQuestionsPath,
    ...(limits?.coveragePath === undefined ? [] : [join(published.directory, "coverage.md")]),
    ...(limits?.uncheckedPath === undefined ? [] : [join(published.directory, "unchecked.md")]),
    ...(limits?.advisoriesPath === undefined ? [] : [join(published.directory, "advisories.md")]),
    ...published.decisions.map((decision) => decision.path),
  ]
    .map((path) => relative(cwd, path))
    .sort();
  const publishedFiles = Object.keys(after.files)
    .filter((path) => path.startsWith("architecture/"))
    .sort();

  expect(publishedFiles).toEqual(expectedPublishedFiles);
  expect(published.created).toHaveLength(expectedPublishedFiles.length);
  expect(published.overwritten).toEqual([]);
}

async function expectAcceptedArchitecturePublished(
  cwd: string,
  before: ProjectSnapshot,
  output: ArchitectureCharterOutput,
): Promise<ArchitectureCharterPublishedOutput> {
  const published = output.architecture;
  expect(published).toBeDefined();
  if (published === undefined) {
    throw new Error("expected an accepted run to publish an architecture directory");
  }

  // The repository copy is the accepted artifact set, not a re-render of it.
  await expect(readFile(published.charterPath, "utf8")).resolves.toBe(
    await readFile(output.charterPath, "utf8"),
  );
  await expect(readFile(published.openQuestionsPath, "utf8")).resolves.toBe(
    await readFile(output.openQuestionsPath, "utf8"),
  );
  expect(published.decisions.map((decision) => decision.id)).toEqual(
    output.decisions.map((decision) => decision.id),
  );
  for (const [index, decision] of published.decisions.entries()) {
    const source = output.decisions[index];
    if (source === undefined) {
      throw new Error("published decisions outnumber the accepted ones");
    }
    await expect(readFile(decision.path, "utf8")).resolves.toBe(
      await readFile(source.path, "utf8"),
    );
  }

  const index = await readFile(published.indexPath, "utf8");
  expect(index).toContain(PUBLISHED_ARCHITECTURE_MARKER);
  expect(index).toContain("[`charter.md`](charter.md)");
  expect(index).toContain("[`open-questions.md`](open-questions.md)");
  for (const decision of published.decisions) {
    expect(index).toContain(`[\`decisions/${decision.id}.md\`](decisions/${decision.id}.md)`);
  }
  if (output.limits?.coveragePath !== undefined) {
    expect(index).toContain("[`coverage.md`](coverage.md)");
  }
  if (output.limits?.uncheckedPath !== undefined) {
    expect(index).toContain("[`unchecked.md`](unchecked.md)");
  }
  if (output.limits?.advisoriesPath !== undefined) {
    expect(index).toContain("[`advisories.md`](advisories.md)");
  }

  expectOnlyArchitecturePublished(
    cwd,
    before,
    await snapshotProject(cwd),
    published,
    output.limits,
  );
  return published;
}

function defaultReconOutput(): Record<string, unknown> {
  return {
    observations: [],
    questions: [],
    futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
  };
}

function researchQuestionId(prompt: string): string | undefined {
  return /Question id: (ARCH-Q-[0-9]{3,})/u.exec(prompt)?.[1];
}

function takeScriptedWorking(
  workingOutputs: ScriptedWorking[],
  kind: ScriptedWorkingKind,
  prompt: string,
): ScriptedWorking | undefined {
  if (kind === "recon") {
    const index = workingOutputs.findIndex((entry) => entry.kind === "recon");
    return index === -1 ? undefined : workingOutputs.splice(index, 1)[0];
  }
  if (kind === "research") {
    const questionId = researchQuestionId(prompt);
    const index = workingOutputs.findIndex(
      (entry) => entry.kind === "research" && entry.questionId === questionId,
    );
    return index === -1 ? undefined : workingOutputs.splice(index, 1)[0];
  }
  const index = workingOutputs.findIndex((entry) => entry.kind === kind);
  return index === -1 ? undefined : workingOutputs.splice(index, 1)[0];
}

function createScriptedRuntime(options: {
  readonly discoveryOutputs: readonly Record<string, unknown>[];
  readonly workingOutputs: readonly ScriptedWorking[];
}): ScriptedRuntime {
  const discoveryOutputs = [...options.discoveryOutputs];
  const workingOutputs = [...options.workingOutputs];
  const discoveryPrompts: string[] = [];
  const reconPrompts: string[] = [];
  const researchPrompts: string[] = [];
  const draftPrompts: string[] = [];
  const reviewPrompts: string[] = [];

  return {
    discoveryPrompts,
    reconPrompts,
    researchPrompts,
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
        `${JSON.stringify(
          {
            ...protocol,
            status: "completed",
            humanTurns: typeof output.humanTurns === "number" ? output.humanTurns : 1,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      return { exitCode: 0 };
    },
    workingAgentProcessRunner: async (request) => {
      const prompt = await readFile(request.promptFile, "utf8");
      const kind: ScriptedWorkingKind = prompt.includes("non-interactive reconnaissance architect")
        ? "recon"
        : prompt.includes("read-only evidence researcher")
          ? "research"
          : prompt.includes("independent architecture reviewer")
            ? "review"
            : "draft";
      if (kind === "review") {
        reviewPrompts.push(prompt);
      } else if (kind === "recon") {
        reconPrompts.push(prompt);
      } else if (kind === "research") {
        researchPrompts.push(prompt);
      } else {
        draftPrompts.push(prompt);
      }

      const scripted = takeScriptedWorking(workingOutputs, kind, prompt);
      const output =
        kind === "recon" ? (scripted?.output ?? defaultReconOutput()) : scripted?.output;
      if (output === undefined) {
        throw new Error(`Unexpected ${kind} invocation.`);
      }

      await writeFile(request.outputFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");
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
    interactiveAttached: true,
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
    interactiveAttached: true,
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
          humanTurns: 1,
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
      "inventory",
      "discover",
      "draft-proposal",
      "render-proposal",
      "review-proposal",
      "human-checkpoint",
      "render-accepted-artifacts",
      "publish-accepted-artifacts",
    ]);
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toHaveLength(1);
    // Publishing writes only into the target project, so it leaves no run-dir
    // step artifacts; its completion is the trail.
    expect(
      result.events
        .filter((event) => event.stepId === "publish-accepted-artifacts")
        .map((event) => event.type),
    ).toEqual(["step.started", "step.completed"]);

    await expectAcceptedArchitecturePublished(cwd, before, output);
  });

  it("skips interactive discovery on a fully evidenced brownfield run and publishes the charter", async () => {
    const cwd = await createProject();
    const before = await snapshotProject(cwd);
    const questionId = "ARCH-Q-001";
    const resolution = "A recorded task survives a process restart.";
    const coverage = fixtureCoverage().map((cell) =>
      cell.source === "package" ? { ...cell, ref: "README.md" } : cell,
    );
    const proposal: ArchitectureProposal = {
      ...baseProposalWithFutureExpansion(),
      openQuestions: [
        {
          id: questionId,
          kind: "question",
          text: "Must a recorded task survive a restart?",
          consequence: "Changes the durability guarantee.",
          blocksAcceptance: false,
          relatedDecisionIds: ["ARCH-001"],
          answerability: "evidence",
          resolution,
          resolutionBasis: "evidence",
          evidenceRefs: ["src/task-store.ts"],
        },
      ],
    };

    const runtime = createScriptedRuntime({
      discoveryOutputs: [],
      workingOutputs: [
        {
          kind: "recon",
          output: {
            observations: [
              {
                claim: "Every task update rewrites the whole JSON task file.",
                evidence: [{ path: "src/task-store.ts", locator: "writeTaskFile" }],
              },
            ],
            questions: [
              {
                id: questionId,
                text: "Must a recorded task survive a restart?",
                consequence: "Changes the durability guarantee.",
                blocksAcceptance: true,
                answerability: "evidence",
                evidenceRefs: ["src/task-store.ts"],
              },
            ],
            futureExpansion: baseFutureExpansion(),
            coverage,
          },
        },
        {
          kind: "research",
          questionId,
          output: {
            questionId,
            proposedResolution: resolution,
            resolutionBasis: "evidence",
            evidenceRefs: ["src/task-store.ts"],
          },
        },
        { kind: "draft", output: revision(proposal) },
        { kind: "review", output: review(true, "Evidence and future expansion are linked.") },
      ],
    });

    const { result, waits } = await runWithAnswers(cwd, runtime, "brownfield", {
      action: "accept",
      notes: "Accepted without an interactive session.",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(waits).toHaveLength(1);
    expect(runtime.discoveryPrompts).toHaveLength(0);
    expect(runtime.reconPrompts).toHaveLength(1);
    expect(runtime.researchPrompts).toHaveLength(1);
    expect(runtime.draftPrompts).toHaveLength(1);

    // The skip path is the load-bearing behavior: recon fanned out, compile
    // recorded `skip`, and draft/render/review ran before the checkpoint.
    const stepIds = result.events
      .filter((event) => event.type === "step.started")
      .map((event) => event.stepId);
    expect(stepIds).not.toContain("discover");
    expect(stepIds.indexOf("recon")).toBeLessThan(stepIds.indexOf("compile-research"));
    expect(stepIds.indexOf("compile-research")).toBeLessThan(stepIds.indexOf("draft-proposal"));
    expect(stepIds.indexOf("render-proposal")).toBeLessThan(stepIds.indexOf("review-proposal"));
    expect(stepIds.indexOf("review-proposal")).toBeLessThan(stepIds.indexOf("human-checkpoint"));
    const compileState = JSON.parse(
      await readFile(join(result.runDir, "branches", "compile-research-1.state.json"), "utf8"),
    ) as Record<string, { readonly route?: string; readonly reason?: string }>;
    expect(compileState["architectureCharter.discoveryDecision"]).toMatchObject({
      route: "skip",
      reason:
        "All blocking questions were resolved from repository evidence and a product context is present.",
    });

    const output = result.output as ArchitectureCharterOutput;
    const acceptedCharter = await readFile(output.charterPath, "utf8");
    expect(acceptedCharter).toContain("## Future expansion");
    expect(acceptedCharter).toContain("src/task-store.ts");
    const acceptedQuestions = await readFile(output.openQuestionsPath, "utf8");
    expect(acceptedQuestions).toContain(`- Resolution: ${resolution}`);
    expect(acceptedQuestions).toContain("- Resolution basis: evidence");
    const discoveryReport = await readFile(output.discoveryReportPath, "utf8");
    expect(discoveryReport).toContain("evidence-only reconnaissance");
    expect(discoveryReport).toContain("- Session reason:");

    await expectAcceptedArchitecturePublished(cwd, before, output);
  });

  it("refuses to publish over an architecture directory the project already owns", async () => {
    const cwd = await createProject();
    const foreignDirectory = join(cwd, "architecture");
    await mkdir(foreignDirectory, { recursive: true });
    await writeFile(join(foreignDirectory, "README.md"), "# Our own notes\n", "utf8");
    const before = await snapshotProject(cwd);

    const runtime = createScriptedRuntime({
      discoveryOutputs: [
        {
          terminalRoute: "completed",
          transcript: ["User: A durable task log.", "User: Single process is fine."].join("\n"),
          observations: [],
          openQuestions: [],
          humanTurns: 1,
        } satisfies DiscoveryResult,
      ],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(true, "The proposal passes review.") },
      ],
    });

    const { result } = await runWithAnswers(cwd, runtime, "greenfield", { action: "accept" });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected publication to refuse a project-owned directory");
    }
    expect(result.failure.code).toBe("architecture_charter_publish_conflict");
    expect(result.failure.message).toContain("Refusing to publish");
    expect(result.failure.details).toMatchObject({
      paths: [join(foreignDirectory, "README.md")],
    });

    // The accepted artifacts stay in the run directory, and the project keeps
    // exactly what it had: a refusal writes nothing at all.
    const after = await snapshotProject(cwd);
    expect(after.files).toEqual(before.files);
    expect(after.gitStatus).toBe(before.gitStatus);
    expect(after.head).toBe(before.head);
    expect(await readdir(foreignDirectory)).toEqual(["README.md"]);
  });

  it("revises brownfield evidence once, then accepts the reviewed charter, publishing only architecture/", async () => {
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
          coverage: fixtureCoverage(),
          humanTurns: 1,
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

    await expectAcceptedArchitecturePublished(cwd, before, output);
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
          humanTurns: 1,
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

    await expectAcceptedArchitecturePublished(cwd, before, output);
  });
});
