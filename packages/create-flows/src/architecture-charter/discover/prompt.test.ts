import { describe, expect, it } from "vitest";

import { discoveryPrompt } from "./prompt.js";
import type { DiscoveryStepInput } from "./step.js";

function input(overrides: Partial<DiscoveryStepInput> = {}): DiscoveryStepInput {
  return {
    mode: "greenfield",
    projectName: "Task Log",
    context: "A small durable task log for a two-person team.",
    blockingQuestions: [],
    followUpNumber: 0,
    ...overrides,
  };
}

describe("architecture discovery prompt", () => {
  it("is product-focused and derives internal seams instead of asking the user to choose them", () => {
    const prompt = discoveryPrompt({ input: input() });

    expect(prompt).toContain("You derive internal capability boundaries");
    expect(prompt).toContain("Do not ask the user to choose an internal seam");
    expect(prompt).toContain(
      "Ask product questions only when the answer changes an externally meaningful tradeoff",
    );
    expect(prompt).toContain("There is no fixed questionnaire and no required question count");
    expect(prompt).toContain("Do not walk through a checklist of architectural topics");
    expect(prompt).toContain("A vague product idea is valid input");
  });

  it("tells greenfield discovery not to fabricate repository observations", () => {
    const prompt = discoveryPrompt({ input: input({ mode: "greenfield" }) });

    expect(prompt).toContain("Mode: greenfield");
    expect(prompt).toContain("The user's product direction is authoritative");
    expect(prompt).toContain("Existing files in the run directory are NOT product evidence");
    expect(prompt).toContain("Do not invent repository observations");
    expect(prompt).toContain("Do not emit observations for greenfield discovery");
    expect(prompt).toContain("brownfield mode is the appropriate invocation");
  });

  it("requires source evidence and observed-vs-desired separation in brownfield discovery", () => {
    const prompt = discoveryPrompt({ input: input({ mode: "brownfield" }) });

    expect(prompt).toContain("Mode: brownfield");
    expect(prompt).toContain("Inspect actual consumers and entrypoints");
    expect(prompt).toContain("Inspect durable formats and public contracts where relevant");
    expect(prompt).toContain("Inspect recovery and concurrency behavior");
    expect(prompt).toContain("Every substantive observation must carry source evidence");
    expect(prompt).toContain("Do not treat current behavior as a user-approved guarantee");
    expect(prompt).toContain("Do not infer product requirements from the current implementation");
    expect(prompt).toContain("Keep observed behavior and desired guarantees separate");
  });

  it("opens initial discovery with the product, not a menu of internal architecture choices", () => {
    const prompt = discoveryPrompt({ input: input() });

    expect(prompt).toContain("Open by asking the user about the product");
    expect(prompt).toContain("Do not open with a menu of internal architecture choices");
    expect(prompt).toContain("Do not force the user through every internal decision");
  });

  it("carries the complete prior transcript and complete latest review into a follow-up", () => {
    const priorTranscript = "User: We need durable tasks.\nArchitect: What must survive a restart?";
    const review = {
      passed: false,
      summary: "Durability is asserted without an owner.",
      requiredImprovements: [
        {
          severity: "blocking" as const,
          category: "missing-decision" as const,
          location: "charter.determinismAndDurability",
          finding: "No decision owns the write-before-acknowledge guarantee.",
          requiredChange: "Add a consequential decision or an explicit open question.",
        },
      ],
      verification: [],
    };
    const blockingQuestions = [
      {
        id: "ARCH-Q-001",
        kind: "question" as const,
        text: "Must a task survive a host restart?",
        consequence: "Changes the durability guarantee.",
        blocksAcceptance: true,
        relatedDecisionIds: [],
      },
      {
        id: "ARCH-Q-002",
        kind: "assumption" as const,
        text: "One process owns the task file.",
        consequence: "Changes the concurrency boundary.",
        blocksAcceptance: true,
        relatedDecisionIds: [],
      },
    ];
    const prompt = discoveryPrompt({
      input: input({
        mode: "brownfield",
        followUpNumber: 1,
        priorTranscript,
        priorObservations: [
          {
            claim: "The CLI writes tasks before printing success.",
            evidence: [{ path: "src/cli.ts", locator: "runTask" }],
          },
        ],
        priorOpenQuestions: blockingQuestions,
        latestReview: review,
        blockingQuestions,
      }),
    });

    expect(prompt).toContain("Follow-up discovery 1 of at most 2");
    expect(prompt).toContain(priorTranscript);
    expect(prompt).toContain("Complete latest independent review");
    expect(prompt).toContain(JSON.stringify(review, null, 2));
    expect(prompt).toContain("Durability is asserted without an owner.");
    expect(prompt).toContain("Prior structured observations");
    expect(prompt).toContain("The CLI writes tasks before printing success.");
    expect(prompt).toContain("Prior open questions and assumptions");
    expect(prompt).toContain("All currently blocking questions");
    expect(prompt).toContain(JSON.stringify(blockingQuestions, null, 2));
    expect(prompt).toContain("Return the complete current observations and open questions");
    expect(prompt).toContain("Do not drop prior evidence");
    expect(prompt).toContain("Batch ALL currently blocking questions");
    expect(prompt).toContain("Do not surface them one at a time");
    expect(prompt).toContain("Do not reintroduce a resolved question id");
    expect(prompt).toContain("At most two discovery follow-ups are allowed per run");
  });

  it("offers an explicit abort route that preserves evidence", () => {
    const prompt = discoveryPrompt({ input: input() });

    expect(prompt).toContain("Set terminalRoute to aborted when the user stops discovery");
    expect(prompt).toContain("architecture_charter_discovery_aborted");
    expect(prompt).toContain("preserves the evidence you captured");
  });

  it("never asks the agent to mutate the target project", () => {
    for (const mode of ["greenfield", "brownfield"] as const) {
      const prompt = discoveryPrompt({ input: input({ mode }) });

      expect(prompt).toContain("Inspect the target project read-only");
      expect(prompt).toContain("Do not edit, create, delete, or move files in the target project");
      expect(prompt).toContain("Do not write canonical project documentation");
    }
  });
});
