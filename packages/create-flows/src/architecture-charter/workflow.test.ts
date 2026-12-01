import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runWorkflow } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { baseProposal } from "./shared/fixtures.js";
import type {
  ArchitectureCharterOutput,
  ArchitectureProposal,
  ArchitectureReviewFinding,
  DraftOpenQuestion,
} from "./shared/schemas.js";
import { architectureCharter } from "./workflow.js";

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

type ScriptedWorkingKind = "draft" | "review";

interface ScriptedWorking {
  readonly kind: ScriptedWorkingKind;
  readonly output: Record<string, unknown>;
}

type WorkflowResult = Awaited<ReturnType<typeof runWorkflow>>;
type WaitingResult = Extract<WorkflowResult, { readonly status: "waiting" }>;

function question(id: string, overrides: Partial<DraftOpenQuestion> = {}): DraftOpenQuestion {
  return {
    id,
    kind: "question",
    text: `Question ${id}?`,
    consequence: `Consequence ${id}.`,
    blocksAcceptance: true,
    relatedDecisionIds: [],
    ...overrides,
  };
}

function proposalWithQuestions(questions: readonly DraftOpenQuestion[]): ArchitectureProposal {
  return { ...baseProposal(), openQuestions: questions };
}

function proposalWithPurpose(purpose: string): ArchitectureProposal {
  const base = baseProposal();
  return { ...base, charter: { ...base.charter, purpose } };
}

function discovery(
  transcript: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    terminalRoute: "completed",
    transcript,
    observations: [],
    openQuestions: [],
    ...overrides,
  };
}

function revision(
  proposal: ArchitectureProposal,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    proposal,
    needsUserInput: false,
    blockingQuestionIds: [],
    ...overrides,
  };
}

function review(
  passed: boolean,
  summary: string,
  requiredImprovements: readonly ArchitectureReviewFinding[] = [],
  verification: readonly Record<string, unknown>[] = [],
): Record<string, unknown> {
  return { passed, summary, requiredImprovements, verification };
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

function workingKind(prompt: string): ScriptedWorkingKind {
  return prompt.includes("independent architecture reviewer") ? "review" : "draft";
}

/**
 * The three-review escape cycle from REVIEW3: review 1 raises two blocking
 * findings at ``charter.boundaries`` and ``charter.guarantees``, review 2 marks
 * both addressed and raises only a new blocking finding at ``charter.decisions``,
 * and review 3 records the supplied verification entries without re-raising the
 * earlier findings. The first location was blocking in review 1 only, so it is
 * absent from review 2's blocking set.
 */
function threeReviewCycle(
  finalVerification: readonly Record<string, unknown>[],
): Parameters<typeof runHarness>[0] {
  const ownership = finding(
    "poor-ownership",
    "charter.boundaries",
    "Recovery has no named owner.",
    "Name the recovery owner.",
  );
  const evidence = finding(
    "unsupported-evidence",
    "charter.guarantees",
    "The durability claim has no evidence path.",
    "Cite the durability evidence.",
  );
  const decision = finding(
    "missing-decision",
    "charter.decisions",
    "The storage decision is missing.",
    "Add the storage decision.",
  );

  return {
    discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
    workingOutputs: [
      { kind: "draft", output: revision(baseProposal()) },
      { kind: "review", output: review(false, "First rejection.", [ownership, evidence]) },
      {
        kind: "draft",
        output: revision(proposalWithPurpose("Second attempt at the task log.")),
      },
      {
        kind: "review",
        output: review(
          false,
          "Second rejection.",
          [decision],
          [
            { location: "charter.boundaries", status: "addressed" },
            { location: "charter.guarantees", status: "addressed" },
          ],
        ),
      },
      {
        kind: "draft",
        output: revision(proposalWithPurpose("Third attempt at the task log.")),
      },
      { kind: "review", output: review(true, "Third review.", [], finalVerification) },
    ],
    checkpointAnswers: [{ action: "accept" }],
  };
}

async function runHarness(options: {
  readonly discoveryOutputs: readonly Record<string, unknown>[];
  readonly workingOutputs: readonly ScriptedWorking[];
  readonly checkpointAnswers?: readonly unknown[];
  readonly mode?: "greenfield" | "brownfield";
  readonly beforeAnswer?: (waiting: WaitingResult) => Promise<void>;
}): Promise<{
  readonly result: WorkflowResult;
  readonly cwd: string;
  readonly discoveryPrompts: readonly string[];
  readonly draftPrompts: readonly string[];
  readonly reviewPrompts: readonly string[];
  readonly waits: readonly { readonly waitId: string; readonly message: string }[];
}> {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-architecture-charter-"));
  const discoveryOutputs = [...options.discoveryOutputs];
  const workingOutputs = [...options.workingOutputs];
  const checkpointAnswers = [...(options.checkpointAnswers ?? [])];
  const discoveryPrompts: string[] = [];
  const draftPrompts: string[] = [];
  const reviewPrompts: string[] = [];
  const waits: { waitId: string; message: string }[] = [];

  const processRunner = async (call: {
    readonly env?: Readonly<Record<string, string | undefined>>;
  }) => {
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
  };

  const workingAgentProcessRunner = async (request: {
    readonly promptFile: string;
    readonly outputFile: string;
  }) => {
    const prompt = await readFile(request.promptFile, "utf8");
    const kind = workingKind(prompt);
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
  };

  const runOnce = async (continueRunDir?: string): Promise<WorkflowResult> =>
    continueRunDir === undefined
      ? await runWorkflow({
          workflow: architectureCharter,
          input: {
            mode: options.mode ?? "greenfield",
            projectName: "Task Log",
            context: "A durable task log for a small team.",
          },
          runName: "architecture-charter-run",
          cwd,
          trailstepConfig,
          processRunner,
          workingAgentProcessRunner,
        })
      : await runWorkflow({
          workflow: architectureCharter,
          continue: { runDir: continueRunDir },
          cwd,
          trailstepConfig,
          processRunner,
          workingAgentProcessRunner,
        });

  let result = await runOnce();
  while (result.status === "waiting") {
    waits.push({ waitId: result.wait.waitId, message: result.wait.message });
    if (options.beforeAnswer) {
      await options.beforeAnswer(result);
    }

    const answer = checkpointAnswers.shift();
    if (answer === undefined) {
      break;
    }

    await writeFile(
      join(result.runDir, result.wait.artifactPaths.answerFile),
      `${JSON.stringify(answer, null, 2)}\n`,
      "utf8",
    );
    result = await runOnce(result.runDir);
  }

  return {
    result,
    cwd,
    discoveryPrompts,
    draftPrompts,
    reviewPrompts,
    waits,
  };
}

async function readRunState(runDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(runDir, "state.json"), "utf8")) as Record<string, unknown>;
}

async function listStepDirs(runDir: string, stepId: string): Promise<readonly string[]> {
  const steps = await readdir(join(runDir, "steps"));
  return steps.filter((step) => step.endsWith(`-${stepId}`)).sort();
}

async function readStepDocuments(
  runDir: string,
  step: string,
): Promise<readonly { readonly name: string; readonly path: string; readonly content: string }[]> {
  const dir = join(runDir, "steps", step);
  const files = (await readdir(dir)).filter((file) => file.endsWith(".md")).sort();
  return await Promise.all(
    files.map(async (name) => ({
      name,
      path: join(dir, name),
      content: await readFile(join(dir, name), "utf8"),
    })),
  );
}

async function readLatestStepDocuments(
  runDir: string,
  stepId: string,
): Promise<readonly { readonly name: string; readonly path: string; readonly content: string }[]> {
  const step = (await listStepDirs(runDir, stepId)).at(-1);
  return step === undefined ? [] : await readStepDocuments(runDir, step);
}

async function readAllStepDocuments(
  runDir: string,
  stepId: string,
): Promise<
  readonly {
    readonly step: string;
    readonly documents: readonly {
      readonly name: string;
      readonly path: string;
      readonly content: string;
    }[];
  }[]
> {
  return await Promise.all(
    (await listStepDirs(runDir, stepId)).map(async (step) => ({
      step,
      documents: await readStepDocuments(runDir, step),
    })),
  );
}

function textOf(documents: readonly { readonly content: string }[]): string {
  return documents.map((document) => document.content).join("\n");
}

/**
 * Removes only the status/provenance differences between a proposed artifact
 * and its accepted rendering, so the remaining body must be byte-identical.
 */
function normalizeArtifactStatus(content: string): string {
  return content
    .split("\n")
    .filter((line) => !line.startsWith("> Status:") && !line.startsWith("> Acceptance"))
    .map((line) =>
      line.startsWith("# ")
        ? line.replace("Proposed", "STATUS").replace("Accepted", "STATUS")
        : line,
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

describe("architecture-charter workflow review, revision, and acceptance", () => {
  it("accepts a reviewed proposal and renders a separate accepted artifact set", async () => {
    const proposal = proposalWithQuestions([
      question("ARCH-Q-001", {
        kind: "assumption",
        text: "The first release is single-user.",
        consequence: "Multi-user permissions can wait.",
        blocksAcceptance: false,
      }),
    ]);

    const { result, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [
        discovery(
          "User: A durable task log for a small team.\nArchitect: What must survive a restart?",
        ),
      ],
      workingOutputs: [
        { kind: "draft", output: revision(proposal) },
        { kind: "review", output: review(true, "The proposal is evidence-linked and bounded.") },
      ],
      checkpointAnswers: [{ action: "accept", notes: "Approved for the task log v1." }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const output = result.output as ArchitectureCharterOutput;
    expect(output.status).toBe("accepted");
    expect(output.discoveryFollowUps).toBe(0);
    expect(output.reviewCycles).toBe(1);
    expect(output.humanRevisions).toBe(0);
    expect(output.decisions.map((decision) => decision.id)).toEqual(["ARCH-001"]);

    expect(draftPrompts).toHaveLength(1);
    expect(reviewPrompts).toHaveLength(1);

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

    expect(waits).toHaveLength(1);
    expect(waits[0]?.message).toContain("Product purpose");
    expect(waits[0]?.message).toContain("Recommended internal architecture");
    expect(waits[0]?.message).toContain("Blocking: none");
    expect(waits[0]?.message).toContain("ARCH-Q-001");
    expect(waits[0]?.message).toContain('{"action":"accept"}');

    const proposed = await readLatestStepDocuments(result.runDir, "render-proposal");
    expect(proposed).toHaveLength(3);
    expect(proposed[0]?.content).toContain("# Task Log — Proposed Architecture Charter");
    expect(textOf(proposed)).toContain("# Task Log — Proposed Architecture Charter");
    expect(textOf(proposed)).not.toContain("Acceptance: accepted at human checkpoint");

    const acceptedCharter = await readFile(output.charterPath, "utf8");
    expect(acceptedCharter).toContain("# Task Log — Accepted Architecture Charter");
    expect(acceptedCharter).toContain(
      "> Acceptance: accepted at human checkpoint architecture-checkpoint.",
    );
    expect(acceptedCharter).toContain(
      "> Acceptance notes (provenance only): Approved for the task log v1.",
    );

    const acceptedQuestions = await readFile(output.openQuestionsPath, "utf8");
    expect(acceptedQuestions).toContain("ARCH-Q-001");
    expect(acceptedQuestions).toContain("Blocking: no");
    expect(acceptedQuestions).toContain("Open questions remain unresolved");

    const proposedCharter = proposed.find((document) =>
      document.content.includes("Architecture Charter"),
    );
    const proposedQuestions = proposed.find((document) =>
      document.content.includes("Open Questions and Assumptions"),
    );
    const proposedDecision = proposed.find((document) => document.content.includes("# ARCH-001:"));
    if (!proposedCharter || !proposedQuestions || !proposedDecision) {
      throw new Error("Expected the proposed charter, open questions, and decision documents.");
    }
    expect(normalizeArtifactStatus(acceptedCharter)).toBe(
      normalizeArtifactStatus(proposedCharter.content),
    );
    expect(normalizeArtifactStatus(acceptedQuestions)).toBe(
      normalizeArtifactStatus(proposedQuestions.content),
    );
    const acceptedDecisionPath = output.decisions[0]?.path;
    if (!acceptedDecisionPath) {
      throw new Error("Expected an accepted decision artifact path.");
    }
    const acceptedDecision = await readFile(acceptedDecisionPath, "utf8");
    expect(normalizeArtifactStatus(acceptedDecision)).toBe(
      normalizeArtifactStatus(proposedDecision.content),
    );

    for (const decision of output.decisions) {
      const content = await readFile(decision.path, "utf8");
      expect(content).toContain(`# ${decision.id}:`);
      expect(content).toContain("accepted decision record");
      expect(content).toContain("> Acceptance: accepted at human checkpoint");
    }

    const discoveryDocuments = await readLatestStepDocuments(result.runDir, "discover");
    expect(discoveryDocuments).toHaveLength(2);
    expect(output.discoveryReportPath).toBe(discoveryDocuments[0]?.path);
    expect(output.transcriptPath).toBe(discoveryDocuments[1]?.path);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.reviewCycles"]).toBe(1);
    expect(state["architectureCharter.humanRevisions"] ?? 0).toBe(0);
    expect(state["architectureCharter.draftAttempt"]).toBe(1);
  });

  it("does not produce accepted artifacts before human acceptance", async () => {
    const { result } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(true, "Passes review.") },
      ],
      checkpointAnswers: [],
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("expected the human checkpoint to wait");
    }

    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toEqual([]);
    expect(await listStepDirs(result.runDir, "human-checkpoint")).toHaveLength(1);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.latestProposalArtifacts"]).toBeDefined();
    expect(state["architectureCharter.latestReview"]).toMatchObject({ passed: true });

    const proposed = await readLatestStepDocuments(result.runDir, "render-proposal");
    expect(textOf(proposed)).toContain("Proposed Architecture Charter");
  });

  it("routes reviewer findings through a bounded revision and a second independent review", async () => {
    const first = baseProposal();
    const second = proposalWithPurpose("Help a small team keep a durable, searchable task log.");
    const findings = [
      finding(
        "unsupported-evidence",
        "observations[0]",
        "The durability claim has no source path.",
        "Add evidence or remove the observation.",
      ),
      finding(
        "unnecessary-content",
        "decisions[1]",
        "This record describes an ordinary local choice.",
        "Remove the decision record.",
      ),
      finding(
        "poor-ownership",
        "charter.boundaries",
        "Recovery has no named owner.",
        "Name the recovery owner and its dependency direction.",
      ),
    ];

    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(first) },
        { kind: "review", output: review(false, "Three substantive problems.", findings) },
        { kind: "draft", output: revision(second) },
        {
          kind: "review",
          output: review(
            true,
            "Every finding is addressed.",
            [],
            [
              { location: "observations[0]", status: "addressed" },
              { location: "decisions[1]", status: "addressed" },
              { location: "charter.boundaries", status: "addressed" },
            ],
          ),
        },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(draftPrompts).toHaveLength(2);
    expect(reviewPrompts).toHaveLength(2);
    expect(draftPrompts[1]).toContain("Complete latest independent review");
    for (const item of findings) {
      expect(draftPrompts[1]).toContain(item.category);
      expect(draftPrompts[1]).toContain(item.finding);
    }
    expect(reviewPrompts[1]).toContain("Draft attempt within this cycle: 2 of 3");
    expect(reviewPrompts[1]).toContain("durable, searchable task log");
    expect(reviewPrompts[0]).not.toContain("Previous review(s)");
    expect(reviewPrompts[0]).not.toContain("Previous proposal (as reviewed last round)");
    expect(reviewPrompts[1]).toContain("Previous review(s)");
    expect(reviewPrompts[1]).toContain("Previous proposal (as reviewed last round)");
    expect(reviewPrompts[1]).toContain("The durability claim has no source path.");
    expect(reviewPrompts[1]).toContain(baseProposal().charter.purpose);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.draftAttempt"]).toBe(2);
    expect(state["architectureCharter.reviewCycles"]).toBe(1);
    expect(state["architectureCharter.humanRevisions"] ?? 0).toBe(0);

    expect(await listStepDirs(result.runDir, "draft-proposal")).toHaveLength(2);
    expect(await listStepDirs(result.runDir, "render-proposal")).toHaveLength(2);
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(2);

    const renderedAttempts = await readAllStepDocuments(result.runDir, "render-proposal");
    expect(renderedAttempts).toHaveLength(2);
    expect(textOf(renderedAttempts[0]?.documents ?? [])).toContain(
      "Help a small team keep a durable, observable task log.",
    );
    expect(textOf(renderedAttempts[1]?.documents ?? [])).toContain("durable, searchable task log");

    const acceptedCharter = await readFile(
      (result.output as ArchitectureCharterOutput).charterPath,
      "utf8",
    );
    expect(acceptedCharter).toContain("durable, searchable task log");
  });

  it("rejects an attempt-2 review that records a prior blocking finding as not-addressed without re-raising it", async () => {
    const ownership = finding(
      "poor-ownership",
      "charter.boundaries",
      "Recovery has no named owner.",
      "Name the recovery owner.",
    );

    const { result, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(false, "One ownership problem.", [ownership]) },
        {
          kind: "draft",
          output: revision(proposalWithPurpose("Second attempt at the task log.")),
        },
        {
          kind: "review",
          output: review(
            true,
            "The ownership finding is not addressed.",
            [],
            [{ location: "charter.boundaries", status: "not-addressed" }],
          ),
        },
        {
          kind: "draft",
          output: revision(proposalWithPurpose("Third attempt at the task log.")),
        },
        {
          kind: "review",
          output: review(
            true,
            "The ownership finding is now addressed.",
            [],
            [{ location: "charter.boundaries", status: "addressed" }],
          ),
        },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(draftPrompts).toHaveLength(3);
    expect(reviewPrompts).toHaveLength(3);
    expect(waits).toHaveLength(1);
    expect(draftPrompts[2]).toContain(
      "The reviewer recorded verification status not-addressed for the previously raised blocking finding at charter.boundaries, but no blocking finding re-raises it. An unfixed blocking finding cannot pass.",
    );
    expect(waits[0]?.message).toContain("The ownership finding is now addressed.");
  });

  it("parks a draft-cap review that records a prior blocking finding as regressed with the synthesized finding visible", async () => {
    const ownership = finding(
      "poor-ownership",
      "charter.boundaries",
      "Recovery has no named owner.",
      "Name the recovery owner.",
    );

    const { result, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(false, "First rejection.", [ownership]) },
        {
          kind: "draft",
          output: revision(proposalWithPurpose("Second attempt at the task log.")),
        },
        {
          kind: "review",
          output: review(
            true,
            "The ownership finding is not addressed.",
            [],
            [{ location: "charter.boundaries", status: "not-addressed" }],
          ),
        },
        {
          kind: "draft",
          output: revision(proposalWithPurpose("Third attempt at the task log.")),
        },
        {
          kind: "review",
          output: review(
            true,
            "The ownership boundary regressed.",
            [],
            [{ location: "charter.boundaries", status: "regressed" }],
          ),
        },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(draftPrompts).toHaveLength(3);
    expect(reviewPrompts).toHaveLength(3);
    expect(waits).toHaveLength(1);
    expect(waits[0]?.message).toContain("The ownership boundary regressed.");
    expect(waits[0]?.message).toContain(
      "- [contract] charter.boundaries — Re-raise the unresolved finding at charter.boundaries as a blocking finding, or verify it as addressed only after the revision actually fixes it.",
    );
    expect(waits[0]?.message).toContain(
      "The draft budget was exhausted after 3 draft attempt(s) in review cycle 1 with 1 blocking finding(s) still outstanding; acceptance is the human's call.",
    );

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.latestReview"]).toMatchObject({
      passed: false,
      summary: "The ownership boundary regressed.",
      requiredImprovements: [
        {
          severity: "blocking",
          category: "contract",
          location: "charter.boundaries",
          finding: expect.stringContaining("verification status regressed"),
        },
      ],
    });
  });

  it.each(["not-addressed", "regressed"] as const)(
    "rejects an attempt-3 review that records a review-1 blocking finding as %s without re-raising it",
    async (status) => {
      const { result, draftPrompts, reviewPrompts, waits } = await runHarness(
        threeReviewCycle([{ location: "charter.boundaries", status }]),
      );

      expect(result.status).toBe("success");
      if (result.status !== "success") {
        throw new Error(result.failure.message);
      }

      expect(draftPrompts).toHaveLength(3);
      expect(reviewPrompts).toHaveLength(3);
      expect(waits).toHaveLength(1);
      expect(waits[0]?.message).toContain("Third review.");
      expect(waits[0]?.message).toContain(
        "- [contract] charter.boundaries — Re-raise the unresolved finding at charter.boundaries as a blocking finding, or verify it as addressed only after the revision actually fixes it.",
      );
      expect(waits[0]?.message).toContain(
        "The draft budget was exhausted after 3 draft attempt(s) in review cycle 1 with 1 blocking finding(s) still outstanding; acceptance is the human's call.",
      );

      const state = await readRunState(result.runDir);
      expect(state["architectureCharter.latestReview"]).toMatchObject({
        passed: false,
        summary: "Third review.",
        requiredImprovements: [
          {
            severity: "blocking",
            category: "contract",
            location: "charter.boundaries",
            finding: expect.stringContaining(`verification status ${status}`),
          },
        ],
      });
    },
  );

  it("passes a non-addressed verification entry for a location that was never blocking", async () => {
    const { result, waits } = await runHarness(
      threeReviewCycle([{ location: "charter.context", status: "not-addressed" }]),
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    // The union only enforces locations that were blocking in an earlier review
    // of this cycle; an unknown location is ignored and the review passes.
    expect(waits).toHaveLength(1);
    expect(waits[0]?.message).toContain("Third review.");
    expect(waits[0]?.message).not.toContain(
      "The reviewer recorded verification status not-addressed",
    );
    expect(waits[0]?.message).not.toContain("The draft budget was exhausted");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.latestReview"]).toMatchObject({
      passed: true,
      summary: "Third review.",
      requiredImprovements: [],
    });
  });

  it("passes a claimed advisory-only rejection to the checkpoint and renders the advisories", async () => {
    const advisory = finding(
      "other",
      "charter.purpose",
      "The purpose sentence could be shorter.",
      "Tighten the purpose sentence.",
      "advisory",
    );

    const { result, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        {
          kind: "review",
          output: review(false, "No blocking findings; one polish note.", [advisory]),
        },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(waits).toHaveLength(1);
    expect(waits[0]?.message).toContain("No blocking findings; one polish note.");
    expect(waits[0]?.message).toContain(
      "- [other] charter.purpose — Tighten the purpose sentence.",
    );
    expect(waits[0]?.message).toContain("treated advisory-only findings as a pass");
    expect(await listStepDirs(result.runDir, "draft-proposal")).toHaveLength(1);
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(1);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.latestReview"]).toMatchObject({
      passed: true,
      requiredImprovements: [
        {
          severity: "advisory",
          category: "other",
          location: "charter.purpose",
        },
      ],
    });
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toHaveLength(1);
  });

  it("parks an exhausted review at the human checkpoint and restarts a fresh cycle on revise", async () => {
    const proposals = [
      baseProposal(),
      proposalWithPurpose("Second attempt at the task log."),
      proposalWithPurpose("Third attempt at the task log."),
      proposalWithPurpose("Human revision at the task log."),
    ];
    const findings = [
      finding("poor-ownership", "charter.boundaries", "Still no owner.", "Name the owner."),
    ];

    const { result, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(proposals[0] as ArchitectureProposal) },
        { kind: "review", output: review(false, "First rejection.", findings) },
        { kind: "draft", output: revision(proposals[1] as ArchitectureProposal) },
        { kind: "review", output: review(false, "Second rejection.", findings) },
        { kind: "draft", output: revision(proposals[2] as ArchitectureProposal) },
        { kind: "review", output: review(false, "Third rejection.", findings) },
        { kind: "draft", output: revision(proposals[3] as ArchitectureProposal) },
        {
          kind: "review",
          output: review(
            true,
            "The human revision resolves the ownership gap.",
            [],
            [{ location: "charter.boundaries", status: "addressed" }],
          ),
        },
      ],
      checkpointAnswers: [
        { action: "revise", notes: "Name the recovery owner and keep the new decision." },
        { action: "accept" },
      ],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(waits).toHaveLength(2);
    expect(waits[0]?.waitId).toBe("architecture-checkpoint");
    expect(waits[1]?.waitId).toBe("architecture-checkpoint-2");
    expect(waits[0]?.message).toContain("Third rejection.");
    expect(waits[0]?.message).toContain("Name the owner.");
    expect(waits[0]?.message).toContain(
      "The draft budget was exhausted after 3 draft attempt(s) in review cycle 1 with 1 blocking finding(s) still outstanding; acceptance is the human's call.",
    );
    expect(waits[0]?.message).not.toContain("architecture_charter_review_exhausted");

    expect(draftPrompts).toHaveLength(4);
    expect(reviewPrompts).toHaveLength(4);
    expect(draftPrompts[3]).toContain("This is a redraft after a human checkpoint revision");
    expect(draftPrompts[3]).toContain("Name the recovery owner and keep the new decision.");
    expect(await listStepDirs(result.runDir, "draft-proposal")).toHaveLength(4);
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(4);
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toHaveLength(1);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.draftAttempt"]).toBe(1);
    expect(state["architectureCharter.reviewCycles"]).toBe(2);
    expect(state["architectureCharter.humanRevisions"]).toBe(1);
    expect(state["architectureCharter.latestReview"]).toMatchObject({
      passed: true,
      summary: "The human revision resolves the ownership gap.",
    });

    const readme = await readFile(new URL("../../README.md", import.meta.url), "utf8");
    expect(readme).not.toContain("architecture_charter_review_exhausted");
  });

  it("fails with architecture_charter_ids_unstable when a retired decision id is reused", async () => {
    const base = baseProposal();
    const withoutDecisions: ArchitectureProposal = {
      ...base,
      charter: {
        ...base.charter,
        relatedDecisionIds: [],
        boundaries: base.charter.boundaries.map((boundary) => ({
          ...boundary,
          relatedDecisionIds: [],
        })),
      },
      decisions: [],
    };
    const rejection = finding(
      "missing-decision",
      "decisions",
      "The consequential storage decision has no record.",
      "Restore a consequential decision record.",
    );

    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(false, "First rejection.", [rejection]) },
        { kind: "draft", output: revision(withoutDecisions) },
        { kind: "review", output: review(false, "Second rejection.", [rejection]) },
        { kind: "draft", output: revision(baseProposal()) },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected the retired-id reuse to fail");
    }
    expect(result.failure.code).toBe("architecture_charter_ids_unstable");
    expect(JSON.stringify(result.failure.details)).toContain(
      "decision id ARCH-001 was removed in an earlier revision and cannot be reused",
    );
    expect(draftPrompts).toHaveLength(3);
    expect(reviewPrompts).toHaveLength(2);
    expect(await listStepDirs(result.runDir, "render-proposal")).toHaveLength(2);
  });

  it("treats passed:true with findings as a rejection and carries the inconsistency into revision", async () => {
    const inconsistencyFinding = finding(
      "poor-ownership",
      "charter.boundaries[0]",
      "The boundary has no named owner.",
      "Name the owner.",
    );

    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        {
          kind: "review",
          output: review(true, "Looks broadly fine.", [inconsistencyFinding]),
        },
        { kind: "draft", output: revision(proposalWithPurpose("A searchable task log.")) },
        { kind: "review", output: review(true, "Now consistent.") },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(draftPrompts).toHaveLength(2);
    expect(reviewPrompts).toHaveLength(2);
    expect(draftPrompts[1]).toContain("Workflow consistency note");
    expect(draftPrompts[1]).toContain("claimed passed:true");
    expect(draftPrompts[1]).toContain(inconsistencyFinding.finding);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.draftAttempt"]).toBe(2);
  });

  it("independently rejects a claimed pass over an unresolved blocker and parks at the checkpoint with evidence", async () => {
    const blocking = question("ARCH-Q-001", {
      text: "Must a task survive a host restart?",
      consequence: "Changes the durability guarantee.",
    });
    const workingOutputs: ScriptedWorking[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      workingOutputs.push({
        kind: "draft",
        output: revision({
          ...proposalWithPurpose(`Blocked draft ${attempt}.`),
          openQuestions: [blocking],
        }),
      });
      workingOutputs.push({ kind: "review", output: review(true, `Pass attempt ${attempt}.`) });
    }

    const { result, discoveryPrompts, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs,
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("expected the exhausted review to park at the checkpoint");
    }
    expect(discoveryPrompts).toHaveLength(1);
    expect(draftPrompts).toHaveLength(3);
    expect(reviewPrompts).toHaveLength(3);
    expect(reviewPrompts[0]).toContain("Open blocking questions");
    expect(reviewPrompts[0]).toContain("ARCH-Q-001");
    for (const draftPrompt of draftPrompts.slice(1)) {
      expect(draftPrompt).toContain("Workflow blocking-question note");
      expect(draftPrompt).toContain("still contains unresolved blocking question(s) ARCH-Q-001");
      expect(draftPrompt).toContain('"severity": "blocking"');
    }

    expect(waits).toHaveLength(1);
    expect(waits[0]?.message).toContain("Pass attempt 3.");
    expect(waits[0]?.message).toContain(
      "still contains unresolved blocking question(s) ARCH-Q-001",
    );
    expect(waits[0]?.message).toContain("Blocking: ARCH-Q-001");
    expect(waits[0]?.message).toContain(
      "The draft budget was exhausted after 3 draft attempt(s) in review cycle 1 with 1 blocking finding(s) still outstanding; acceptance is the human's call.",
    );

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.draftAttempt"]).toBe(3);
    expect(state["architectureCharter.latestReview"]).toMatchObject({
      passed: false,
      summary: expect.stringContaining("Pass attempt 3."),
    });
    const latestReview = state["architectureCharter.latestReview"] as {
      readonly requiredImprovements: readonly ArchitectureReviewFinding[];
    };
    expect(latestReview.requiredImprovements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "contract",
          location: "openQuestions",
          finding: expect.stringContaining("ARCH-Q-001"),
        }),
      ]),
    );

    const rendered = await readLatestStepDocuments(result.runDir, "render-proposal");
    expect(textOf(rendered)).toContain("Blocked draft 3.");
  });

  it("re-prompts an empty rejection once, then routes the retried findings through revision", async () => {
    const retriedFinding = finding(
      "poor-ownership",
      "charter.boundaries",
      "Recovery still has no owner.",
      "Name the recovery owner.",
    );

    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(false, "No actionable finding was returned.") },
        { kind: "review", output: review(false, "One actionable finding.", [retriedFinding]) },
        { kind: "draft", output: revision(proposalWithPurpose("A durable task log with owners.")) },
        { kind: "review", output: review(true, "The finding is addressed.") },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(reviewPrompts).toHaveLength(3);
    expect(draftPrompts).toHaveLength(2);
    expect(reviewPrompts[1]).toContain("Consistency re-prompt");
    expect(reviewPrompts[1]).toContain("No actionable finding was returned.");
    expect(draftPrompts[1]).toContain(retriedFinding.finding);
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(3);
  });

  it("synthesizes a contract finding after a repeated empty rejection and revises normally", async () => {
    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: What must survive?")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(false, "First empty rejection.") },
        { kind: "review", output: review(false, "Second empty rejection.") },
        { kind: "draft", output: revision(proposalWithPurpose("A revised task log.")) },
        { kind: "review", output: review(true, "Addressed.") },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(reviewPrompts).toHaveLength(3);
    expect(draftPrompts).toHaveLength(2);
    expect(draftPrompts[1]).toContain("empty rejection is not actionable");
    expect(draftPrompts[1]).toContain('"category": "contract"');
    expect(draftPrompts[1]).toContain("Return concrete, actionable findings");
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(3);
  });

  it("runs one bounded routing correction without consuming a draft or launching a follow-up", async () => {
    const blocking = question("ARCH-Q-001", {
      text: "Must a task survive a host restart?",
      consequence: "Changes the durability guarantee.",
    });
    const resolved = question("ARCH-Q-001", {
      text: "Must a task survive a host restart?",
      consequence: "Changes the durability guarantee.",
      blocksAcceptance: false,
      resolution: "The user confirmed durability across a host restart.",
    });

    const { result, draftPrompts, reviewPrompts, discoveryPrompts } = await runHarness({
      discoveryOutputs: [
        discovery("User: A durable task log.\nArchitect: What must survive a restart?"),
        discovery(
          "User: A durable task log.\nArchitect: What must survive a restart?\nUser: A task must survive a restart.",
          { openQuestions: [resolved] },
        ),
      ],
      workingOutputs: [
        {
          kind: "draft",
          output: revision(proposalWithQuestions([blocking]), {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-999"],
          }),
        },
        {
          kind: "draft",
          output: revision(proposalWithQuestions([blocking]), {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-001"],
          }),
        },
        {
          kind: "draft",
          output: revision(proposalWithQuestions([resolved])),
        },
        { kind: "review", output: review(true, "The blocking question is resolved.") },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(draftPrompts).toHaveLength(3);
    expect(reviewPrompts).toHaveLength(1);
    expect(discoveryPrompts).toHaveLength(2);
    expect(draftPrompts[1]).toContain("Routing correction required");
    expect(draftPrompts[1]).toContain("ARCH-Q-999");
    expect(draftPrompts[1]).toContain("Current unresolved blocking ids: ARCH-Q-001");

    const stepIds = result.events
      .filter((event) => event.type === "step.started")
      .map((event) => event.stepId);
    expect(stepIds.slice(0, 5)).toEqual([
      "discover",
      "draft-proposal",
      "draft-proposal",
      "render-proposal",
      "discover-follow-up",
    ]);

    expect(reviewPrompts[0]).toContain("Draft attempt within this cycle: 1 of 3");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.discoveryFollowUps"]).toBe(1);
    expect(state["architectureCharter.reviewCycles"]).toBe(2);
    expect(state["architectureCharter.draftAttempt"]).toBe(1);
  });

  it("fails with architecture_charter_revision_routing_invalid after one failed correction", async () => {
    const blocking = question("ARCH-Q-001");
    const invalid = revision(proposalWithQuestions([blocking]), {
      needsUserInput: true,
      blockingQuestionIds: ["ARCH-Q-999"],
    });

    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: invalid },
        { kind: "draft", output: invalid },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected routing-invariant failure");
    }
    expect(result.failure.code).toBe("architecture_charter_revision_routing_invalid");
    expect(draftPrompts).toHaveLength(2);
    expect(reviewPrompts).toEqual([]);
    expect(await listStepDirs(result.runDir, "render-proposal")).toEqual([]);
    expect(JSON.stringify(result.failure.details)).toContain("ARCH-Q-999");
  });

  it("launches one batched follow-up, preserves transcript and review context, and accepts the redraft", async () => {
    const initialTranscript =
      "User: We need a durable task log.\nArchitect: What must survive a restart?";
    const followUpTranscript = [
      initialTranscript,
      "User: Yes, a task must survive a restart, and one process owns the file.",
      "Architect: That resolves durability and concurrency.",
    ].join("\n");
    const firstProposal = proposalWithQuestions([
      question("ARCH-Q-001", {
        text: "Must a task survive a host restart?",
        consequence: "Changes the durability guarantee.",
      }),
      question("ARCH-Q-002", {
        text: "Does one process own the task file?",
        consequence: "Changes the concurrency boundary.",
      }),
    ]);
    const secondProposal = proposalWithQuestions([
      question("ARCH-Q-001", {
        text: "Must a task survive a host restart?",
        consequence: "Changes the durability guarantee.",
        blocksAcceptance: false,
        resolution: "The user confirmed durability across a host restart.",
      }),
      question("ARCH-Q-002", {
        text: "Does one process own the task file?",
        consequence: "Changes the concurrency boundary.",
        blocksAcceptance: false,
        resolution: "The user confirmed a single owning process.",
      }),
    ]);

    const { result, discoveryPrompts, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [
        discovery(initialTranscript),
        discovery(followUpTranscript, {
          openQuestions: [
            question("ARCH-Q-001", {
              blocksAcceptance: false,
              resolution: "The user confirmed durability across a host restart.",
            }),
            question("ARCH-Q-002", {
              blocksAcceptance: false,
              resolution: "The user confirmed a single owning process.",
            }),
          ],
        }),
      ],
      workingOutputs: [
        {
          kind: "draft",
          output: revision(firstProposal, {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-001", "ARCH-Q-002"],
          }),
        },
        { kind: "draft", output: revision(secondProposal) },
        { kind: "review", output: review(true, "The follow-up resolved every blocker.") },
      ],
      checkpointAnswers: [{ action: "accept" }],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(discoveryPrompts).toHaveLength(2);
    expect(draftPrompts).toHaveLength(2);
    expect(reviewPrompts).toHaveLength(1);
    expect(discoveryPrompts[1]).toContain(initialTranscript);
    expect(discoveryPrompts[1]).toContain("ARCH-Q-001");
    expect(discoveryPrompts[1]).toContain("ARCH-Q-002");
    expect(discoveryPrompts[1]).toContain("Batch ALL currently blocking questions");
    expect(draftPrompts[1]).toContain(followUpTranscript);
    expect(draftPrompts[1]).toContain("All currently known blocking questions");
    expect(draftPrompts[1]).toContain("ARCH-Q-001");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.discoveryFollowUps"]).toBe(1);
    expect(state["architectureCharter.reviewCycles"]).toBe(2);
    expect(state["architectureCharter.discoveryFollowUpLaunches"]).toEqual([1]);

    const stepIds = result.events
      .filter((event) => event.type === "step.started")
      .map((event) => event.stepId);
    expect(stepIds.slice(0, 4)).toEqual([
      "discover",
      "draft-proposal",
      "render-proposal",
      "discover-follow-up",
    ]);

    const documents = await readLatestStepDocuments(result.runDir, "render-proposal");
    expect(documents.length).toBeGreaterThanOrEqual(2);
    expect(documents[0]?.content).toContain("# Task Log — Proposed Architecture Charter");
    expect(documents[1]?.content).toContain("ARCH-Q-001");
    expect(documents[1]?.content).toContain("The user confirmed durability across a host restart.");
  });

  it("caps launched follow-ups at two and fails with preserved evidence", async () => {
    const transcripts = [
      "User: initial discovery.\nArchitect: continue.",
      "User: follow-up one.\nArchitect: continue.",
      "User: follow-up two.\nArchitect: continue.",
    ];

    const { result } = await runHarness({
      discoveryOutputs: transcripts.map((transcript) => discovery(transcript)),
      workingOutputs: [
        {
          kind: "draft",
          output: revision(proposalWithQuestions([question("ARCH-Q-001")]), {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-001"],
          }),
        },
        {
          kind: "draft",
          output: revision(
            proposalWithQuestions([
              question("ARCH-Q-001", {
                blocksAcceptance: false,
                resolution: "Resolved during follow-up one.",
              }),
              question("ARCH-Q-002"),
            ]),
            {
              needsUserInput: true,
              blockingQuestionIds: ["ARCH-Q-002"],
            },
          ),
        },
        {
          kind: "draft",
          output: revision(
            proposalWithQuestions([
              question("ARCH-Q-001", {
                blocksAcceptance: false,
                resolution: "Resolved during follow-up one.",
              }),
              question("ARCH-Q-002", {
                blocksAcceptance: false,
                resolution: "Resolved during follow-up two.",
              }),
              question("ARCH-Q-003"),
            ]),
            {
              needsUserInput: true,
              blockingQuestionIds: ["ARCH-Q-003"],
            },
          ),
        },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected follow-up exhaustion");
    }
    expect(result.failure.code).toBe("architecture_charter_discovery_followups_exhausted");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.discoveryFollowUps"]).toBe(2);
    expect(state["architectureCharter.reviewCycles"]).toBe(3);

    const followUpStarts = result.events.filter(
      (event) => event.type === "step.started" && event.stepId === "discover-follow-up",
    );
    expect(followUpStarts).toHaveLength(2);
  });

  it("rejects reintroducing a resolved blocking question to obtain another reset", async () => {
    const resolvedQuestion = question("ARCH-Q-001", {
      blocksAcceptance: false,
      resolution: "The user confirmed the durability answer.",
    });

    const { result, draftPrompts } = await runHarness({
      discoveryOutputs: [
        discovery("User: initial discovery.\nArchitect: continue."),
        discovery(
          "User: initial discovery.\nArchitect: continue.\nUser: resolved.\nArchitect: noted.",
          {
            openQuestions: [resolvedQuestion],
          },
        ),
      ],
      workingOutputs: [
        {
          kind: "draft",
          output: revision(proposalWithQuestions([question("ARCH-Q-001")]), {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-001"],
          }),
        },
        {
          kind: "draft",
          output: revision(
            proposalWithQuestions([question("ARCH-Q-001"), question("ARCH-Q-002")]),
            {
              needsUserInput: true,
              blockingQuestionIds: ["ARCH-Q-001", "ARCH-Q-002"],
            },
          ),
        },
        {
          kind: "draft",
          output: revision(
            proposalWithQuestions([question("ARCH-Q-001"), question("ARCH-Q-002")]),
            {
              needsUserInput: true,
              blockingQuestionIds: ["ARCH-Q-001", "ARCH-Q-002"],
            },
          ),
        },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected routing-invariant failure");
    }
    expect(result.failure.code).toBe("architecture_charter_revision_routing_invalid");
    expect(draftPrompts).toHaveLength(3);
    expect(draftPrompts[2]).toContain("Routing correction required");
    expect(JSON.stringify(result.failure.details)).toContain(
      "resolved question ARCH-Q-001 was reintroduced as blocking",
    );
  });

  it("rejects silently flipping a blocking question to non-blocking", async () => {
    const { result } = await runHarness({
      discoveryOutputs: [
        discovery("User: initial discovery.\nArchitect: continue."),
        discovery(
          "User: initial discovery.\nArchitect: continue.\nUser: not answered.\nArchitect: noted.",
        ),
      ],
      workingOutputs: [
        {
          kind: "draft",
          output: revision(proposalWithQuestions([question("ARCH-Q-001")]), {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-001"],
          }),
        },
        {
          kind: "draft",
          output: revision(
            proposalWithQuestions([question("ARCH-Q-001", { blocksAcceptance: false })]),
          ),
        },
        {
          kind: "draft",
          output: revision(
            proposalWithQuestions([question("ARCH-Q-001", { blocksAcceptance: false })]),
          ),
        },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected silent-flip failure");
    }
    expect(result.failure.code).toBe("architecture_charter_revision_routing_invalid");
    expect(JSON.stringify(result.failure.details)).toContain(
      "became non-blocking without a resolution explaining why",
    );
  });

  it("re-prompts empty revision notes twice, then fails with architecture_charter_revision_notes_required", async () => {
    const { result, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(true, "Passes review.") },
      ],
      checkpointAnswers: [
        { action: "revise" },
        { action: "revise", notes: "   " },
        { action: "revise", notes: "" },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected empty revision failure");
    }
    expect(result.failure.code).toBe("architecture_charter_revision_notes_required");
    expect(draftPrompts).toHaveLength(1);
    expect(reviewPrompts).toHaveLength(1);
    expect(waits).toHaveLength(3);
    expect(new Set(waits.map((wait) => wait.waitId)).size).toBe(3);
    expect(waits[0]?.waitId).toBe("architecture-checkpoint");
    expect(waits[1]?.message).toContain("Notes are required to revise");
    expect(waits[2]?.message).toContain("re-prompted 2 time(s)");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.humanRevisions"] ?? 0).toBe(0);
    expect(state["architectureCharter.reviewCycles"]).toBe(1);
    expect(state["architectureCharter.draftAttempt"]).toBe(1);
    expect(await listStepDirs(result.runDir, "draft-proposal")).toHaveLength(1);
  });

  it("starts a fresh review cycle after a human revision and accepts the reviewed result", async () => {
    const first = baseProposal();
    const second = proposalWithPurpose(
      "Keep the task-store boundary, with named recovery ownership.",
    );

    const { result, draftPrompts, reviewPrompts } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(first) },
        { kind: "review", output: review(true, "The first proposal passes.") },
        { kind: "draft", output: revision(second) },
        { kind: "review", output: review(true, "The human revision passes review.") },
      ],
      checkpointAnswers: [
        { action: "revise", notes: "Keep the task-store boundary but name the recovery owner." },
        { action: "accept" },
      ],
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(draftPrompts).toHaveLength(2);
    expect(reviewPrompts).toHaveLength(2);
    expect(draftPrompts[1]).toContain("This is a redraft after a human checkpoint revision");
    expect(draftPrompts[1]).toContain("name the recovery owner");
    expect(reviewPrompts[1]).toContain("Review cycle: 2");
    expect(reviewPrompts[1]).toContain("named recovery ownership");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.reviewCycles"]).toBe(2);
    expect(state["architectureCharter.humanRevisions"]).toBe(1);
    expect(state["architectureCharter.draftAttempt"]).toBe(1);

    const attempts = await readAllStepDocuments(result.runDir, "render-proposal");
    expect(attempts).toHaveLength(2);
    expect(textOf(attempts[0]?.documents ?? [])).toContain(
      "Help a small team keep a durable, observable task log.",
    );
    expect(textOf(attempts[1]?.documents ?? [])).toContain("named recovery ownership");

    const output = result.output as ArchitectureCharterOutput;
    expect(output.humanRevisions).toBe(1);
    expect(output.reviewCycles).toBe(2);
  });

  it("aborts from the checkpoint with architecture_charter_aborted and preserves the latest proposal", async () => {
    const { result } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(true, "Passes review.") },
      ],
      checkpointAnswers: [{ action: "abort", notes: "Stop; the product scope is wrong." }],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected checkpoint abort");
    }
    expect(result.failure.code).toBe("architecture_charter_aborted");
    expect(result.failure.message).toContain("the product scope is wrong");
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toEqual([]);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.latestProposal"]).toMatchObject({
      charter: { purpose: baseProposal().charter.purpose },
    });
    expect(state["architectureCharter.latestReview"]).toMatchObject({ passed: true });
  });

  it("honors an abort at the tenth checkpoint instead of consuming a stale answer", async () => {
    const workingOutputs: ScriptedWorking[] = [];
    for (let index = 1; index <= 10; index += 1) {
      workingOutputs.push({
        kind: "draft",
        output: revision(proposalWithPurpose(`Task log revision ${index}.`)),
      });
      workingOutputs.push({ kind: "review", output: review(true, `Revision ${index} passes.`) });
    }

    const checkpointAnswers = [
      ...Array.from({ length: 9 }, (_, index) => ({
        action: "revise",
        notes: `Apply human revision ${index + 1}.`,
      })),
      { action: "abort", notes: "Abort at the tenth checkpoint." },
    ];

    const { result, draftPrompts, reviewPrompts, waits } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs,
      checkpointAnswers,
    });

    expect(waits).toHaveLength(10);
    expect(waits.map((wait) => wait.waitId)).toEqual([
      "architecture-checkpoint",
      "architecture-checkpoint-2",
      "architecture-checkpoint-3",
      "architecture-checkpoint-4",
      "architecture-checkpoint-5",
      "architecture-checkpoint-6",
      "architecture-checkpoint-7",
      "architecture-checkpoint-8",
      "architecture-checkpoint-9",
      "architecture-checkpoint-10",
    ]);

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected the tenth checkpoint abort to be honored");
    }
    expect(result.failure.code).toBe("architecture_charter_aborted");
    expect(result.failure.message).toContain("Abort at the tenth checkpoint.");
    expect(result.failure.details).toMatchObject({ checkpointId: "architecture-checkpoint-10" });

    expect(draftPrompts).toHaveLength(10);
    expect(reviewPrompts).toHaveLength(10);
    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.humanRevisions"]).toBe(9);
    expect(state["architectureCharter.reviewCycles"]).toBe(10);
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toEqual([]);
  });

  it("fails a malformed checkpoint answer with architecture_charter_checkpoint_answer_invalid", async () => {
    const { result } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(true, "Passes review.") },
      ],
      checkpointAnswers: [{ action: "maybe" }],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected invalid checkpoint answer");
    }
    expect(result.failure.code).toBe("architecture_charter_checkpoint_answer_invalid");
    expect(JSON.stringify(result.failure.details)).toContain("maybe");
  });

  it("replays around the checkpoint without duplicating completed work or overwriting proposals", async () => {
    let proposedPath: string | undefined;
    let proposedContent: string | undefined;
    let beforeStepCounts: Record<string, number> | undefined;

    const { result } = await runHarness({
      discoveryOutputs: [discovery("User: A durable task log.\nArchitect: Continue.")],
      workingOutputs: [
        { kind: "draft", output: revision(baseProposal()) },
        { kind: "review", output: review(true, "Passes review.") },
      ],
      checkpointAnswers: [{ action: "accept" }],
      beforeAnswer: async (waiting) => {
        const stepIds = ["discover", "draft-proposal", "render-proposal", "review-proposal"];
        beforeStepCounts = Object.fromEntries(
          await Promise.all(
            stepIds.map(
              async (stepId) =>
                [stepId, (await listStepDirs(waiting.runDir, stepId)).length] as const,
            ),
          ),
        );
        const proposed = await readLatestStepDocuments(waiting.runDir, "render-proposal");
        proposedPath = proposed[0]?.path;
        proposedContent = proposed[0]?.content;
        expect(await listStepDirs(waiting.runDir, "render-accepted-artifacts")).toEqual([]);
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(beforeStepCounts).toEqual({
      discover: 1,
      "draft-proposal": 1,
      "render-proposal": 1,
      "review-proposal": 1,
    });
    expect(await listStepDirs(result.runDir, "draft-proposal")).toHaveLength(1);
    expect(await listStepDirs(result.runDir, "render-proposal")).toHaveLength(1);
    expect(await listStepDirs(result.runDir, "review-proposal")).toHaveLength(1);
    expect(await listStepDirs(result.runDir, "render-accepted-artifacts")).toHaveLength(1);

    expect(proposedPath).toBeDefined();
    expect(proposedContent).toContain("Proposed Architecture Charter");
    await expect(readFile(proposedPath as string, "utf8")).resolves.toBe(proposedContent);

    const resumedEvents = result.events.filter((event) => event.type === "workflow.resumed");
    expect(resumedEvents).toHaveLength(1);
  });

  it("counts an aborted discovery follow-up as launched without counting a completed cycle", async () => {
    const { result } = await runHarness({
      discoveryOutputs: [
        discovery("User: initial discovery.\nArchitect: continue."),
        discovery(
          "User: initial discovery.\nArchitect: continue.\nUser: Stop, I do not want to answer.",
          {
            terminalRoute: "aborted",
            abortReason: "The user stopped the follow-up.",
          },
        ),
      ],
      workingOutputs: [
        {
          kind: "draft",
          output: revision(proposalWithQuestions([question("ARCH-Q-001")]), {
            needsUserInput: true,
            blockingQuestionIds: ["ARCH-Q-001"],
          }),
        },
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected follow-up abort");
    }
    expect(result.failure.code).toBe("architecture_charter_discovery_aborted");

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.discoveryFollowUps"]).toBe(1);
    expect(state["architectureCharter.reviewCycles"]).toBe(1);
  });

  it("preserves discovery evidence and fails explicitly when the user aborts discovery", async () => {
    const transcript = "User: We need a task log.\nArchitect: Tell me more.\nUser: Stop for now.";

    const { result, draftPrompts } = await runHarness({
      discoveryOutputs: [
        discovery(transcript, {
          terminalRoute: "aborted",
          abortReason: "The user stopped the conversation.",
        }),
      ],
      workingOutputs: [],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected discovery abort");
    }
    expect(result.failure.code).toBe("architecture_charter_discovery_aborted");
    expect(draftPrompts).toEqual([]);

    const state = await readRunState(result.runDir);
    expect(state["architectureCharter.reviewCycles"] ?? 0).toBe(0);
    expect(state["architectureCharter.discoveryFollowUps"] ?? 0).toBe(0);

    const documents = await readLatestStepDocuments(result.runDir, "discover");
    expect(documents).toHaveLength(2);
    expect(documents[0]?.content).toContain("Terminal route: aborted");
    expect(documents[0]?.content).toContain("The user stopped the conversation.");
    expect(documents[1]?.content).toContain(transcript);
  });
});
