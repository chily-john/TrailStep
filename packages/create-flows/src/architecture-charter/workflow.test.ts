import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runWorkflow } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { baseProposal } from "./shared/fixtures.js";
import type { ArchitectureProposal, DraftOpenQuestion } from "./shared/schemas.js";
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
      },
    },
  },
} as const;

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

async function runHarness(options: {
  readonly discoveryOutputs: readonly Record<string, unknown>[];
  readonly draftOutputs: readonly Record<string, unknown>[];
  readonly mode?: "greenfield" | "brownfield";
}): Promise<{
  readonly result: Awaited<ReturnType<typeof runWorkflow>>;
  readonly cwd: string;
  readonly discoveryPrompts: readonly string[];
  readonly draftPrompts: readonly string[];
}> {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-architecture-charter-"));
  const discoveryOutputs = [...options.discoveryOutputs];
  const draftOutputs = [...options.draftOutputs];
  const discoveryPrompts: string[] = [];
  const draftPrompts: string[] = [];

  const result = await runWorkflow({
    workflow: architectureCharter,
    input: {
      mode: options.mode ?? "greenfield",
      projectName: "Task Log",
      context: "A durable task log for a small team.",
    },
    runName: "architecture-charter-run",
    cwd,
    trailstepConfig,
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
      draftPrompts.push(await readFile(request.promptFile, "utf8"));
      const output = draftOutputs.shift();
      if (!output) {
        throw new Error("Unexpected drafting invocation.");
      }
      await writeFile(request.outputFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");
      return { exitCode: 0 };
    },
  });

  return { result, cwd, discoveryPrompts, draftPrompts };
}

async function readRunState(runDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(runDir, "state.json"), "utf8")) as Record<string, unknown>;
}

async function readLatestStepDocuments(
  runDir: string,
  stepId: string,
): Promise<readonly { readonly name: string; readonly content: string }[]> {
  const steps = await readdir(join(runDir, "steps"));
  const matching = steps.filter((step) => step.includes(stepId)).sort();
  const step = matching.at(-1);
  if (!step) {
    return [];
  }

  const dir = join(runDir, "steps", step);
  const files = (await readdir(dir)).filter((file) => file.endsWith(".md")).sort();
  return await Promise.all(
    files.map(async (name) => ({
      name,
      content: await readFile(join(dir, name), "utf8"),
    })),
  );
}

describe("architecture-charter workflow discovery and drafting", () => {
  it("launches one batched follow-up, preserves transcript and review context, and redrafts", async () => {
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

    const { result, discoveryPrompts, draftPrompts } = await runHarness({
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
      draftOutputs: [
        revision(firstProposal, {
          needsUserInput: true,
          blockingQuestionIds: ["ARCH-Q-001"],
        }),
        revision(secondProposal),
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected a failure at the Story 3 review seam");
    }
    expect(result.failure.code).toBe("architecture_charter_review_pending");

    expect(discoveryPrompts).toHaveLength(2);
    expect(draftPrompts).toHaveLength(2);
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
    expect(stepIds).toEqual(["discover", "draft-proposal", "discover-follow-up", "draft-proposal"]);

    const documents = await readLatestStepDocuments(result.runDir, "draft-proposal");
    expect(documents.length).toBeGreaterThanOrEqual(3);
    expect(documents[0]?.content).toContain("# Task Log — Proposed Architecture Charter");
    expect(documents[1]?.content).toContain("ARCH-Q-001");
    expect(documents[1]?.content).toContain("The user confirmed durability across a host restart.");
    expect(documents[2]?.content).toContain("# ARCH-001:");
  });

  it("caps launched follow-ups at two and fails with preserved evidence", async () => {
    const transcripts = [
      "User: initial discovery.\nArchitect: continue.",
      "User: follow-up one.\nArchitect: continue.",
      "User: follow-up two.\nArchitect: continue.",
    ];

    const { result } = await runHarness({
      discoveryOutputs: transcripts.map((transcript) => discovery(transcript)),
      draftOutputs: [
        revision(proposalWithQuestions([question("ARCH-Q-001")]), {
          needsUserInput: true,
          blockingQuestionIds: ["ARCH-Q-001"],
        }),
        revision(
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
        revision(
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

    const { result } = await runHarness({
      discoveryOutputs: [
        discovery("User: initial discovery.\nArchitect: continue."),
        discovery(
          "User: initial discovery.\nArchitect: continue.\nUser: resolved.\nArchitect: noted.",
          {
            openQuestions: [resolvedQuestion],
          },
        ),
      ],
      draftOutputs: [
        revision(proposalWithQuestions([question("ARCH-Q-001")]), {
          needsUserInput: true,
          blockingQuestionIds: ["ARCH-Q-001"],
        }),
        revision(proposalWithQuestions([question("ARCH-Q-001"), question("ARCH-Q-002")]), {
          needsUserInput: true,
          blockingQuestionIds: ["ARCH-Q-001", "ARCH-Q-002"],
        }),
      ],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected routing-invariant failure");
    }
    expect(result.failure.code).toBe("architecture_charter_revision_routing_invalid");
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
      draftOutputs: [
        revision(proposalWithQuestions([question("ARCH-Q-001")]), {
          needsUserInput: true,
          blockingQuestionIds: ["ARCH-Q-001"],
        }),
        revision(proposalWithQuestions([question("ARCH-Q-001", { blocksAcceptance: false })])),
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

  it("preserves discovery evidence and fails explicitly when the user aborts", async () => {
    const transcript = "User: We need a task log.\nArchitect: Tell me more.\nUser: Stop for now.";

    const { result, draftPrompts } = await runHarness({
      discoveryOutputs: [
        discovery(transcript, {
          terminalRoute: "aborted",
          abortReason: "The user stopped the conversation.",
        }),
      ],
      draftOutputs: [],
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
