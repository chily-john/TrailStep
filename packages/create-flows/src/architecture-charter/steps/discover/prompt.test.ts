import { describe, expect, it } from "vitest";
import { buildInitialCoverage } from "../../shared/coverage.js";
import type { DiscoveryStepInput } from "../../shared/step-io.types.js";
import { fixtureInventory } from "../inventory/fixtures.js";
import { discoveryPrompt } from "./prompt.js";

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

  it("makes the first action a human question and waits for the reply", () => {
    const prompt = discoveryPrompt({ input: input() });

    expect(prompt).toContain("How to run this session");
    expect(prompt).toContain("The first action in this session is to ask the user");
    expect(prompt).toContain("Do not open with a repository tour, a plan, or a draft");
    expect(prompt).toContain("wait for their reply");
    expect(prompt).toContain("until at least one human turn has occurred");
    expect(prompt).toContain("record it as an observation and drop the question");
    expect(prompt).toContain("do not ask the user to choose them");
  });

  it("does not let the agent enumerate non-compliance or decide the future from the current code", () => {
    const prompt = discoveryPrompt({ input: input() });

    expect(prompt).toContain("use that to inform the target");
    expect(prompt).toContain("Do not enumerate non-compliance");
    expect(prompt).toContain("produce a rework list");
    expect(prompt).toContain("Infer purpose, intended patterns, and future expansion");
    expect(prompt).toContain("Label inferences as inferences");
    expect(prompt).toContain("do not present them as approved product requirements");
  });

  it("asks the user to confirm the product frame when the repository answers everything", () => {
    const prompt = discoveryPrompt({ input: input() });

    expect(prompt).toContain("ask the user to confirm the product frame and scope");
    expect(prompt).toContain("That confirmation is a legitimate human turn");
    expect(prompt).toContain("do not self-approve");
    expect(prompt).toContain("--human-turns <n>");
    expect(prompt).toContain("Finish discovery only after the user has answered");
    expect(prompt).not.toContain("When you have enough for a bounded first proposal");
  });

  it("makes follow-up discovery ask only new human-only questions", () => {
    const prompt = discoveryPrompt({
      input: input({
        followUpNumber: 1,
        priorTranscript: "User: durable tasks.\nArchitect: What must survive?",
        blockingQuestions: [
          {
            id: "ARCH-Q-001",
            kind: "question" as const,
            text: "Must a task survive a host restart?",
            consequence: "Changes the durability guarantee.",
            blocksAcceptance: true,
            relatedDecisionIds: [],
          },
        ],
      }),
    });

    expect(prompt).toContain("Ask only new human-only questions");
    expect(prompt).toContain("Do not repeat or re-ask a question the user already answered");
    expect(prompt).toContain("Do not self-answer a question to pass review");
    expect(prompt).toContain("ask the user to confirm the resolution");
    expect(prompt).toContain("humanTurns: the actual number of human turns");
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

  it("requires a status per source and a citation for every covered cell", () => {
    const inventory = fixtureInventory();
    const coverage = buildInitialCoverage(inventory, {
      inventoryRef: ".trailstep/arch/architecture-inventory.json",
    });
    const prompt = discoveryPrompt({
      input: input({ mode: "brownfield", inventory, coverage }),
    });

    expect(prompt).toContain("Source coverage (required)");
    expect(prompt).toContain("§1.2");
    expect(prompt).toContain("§2.2");
    expect(prompt).toContain("§8.1");
    expect(prompt).toContain("§9");
    expect(prompt).toContain("§11.2 C-4");
    expect(prompt).toContain("§13");
    expect(prompt).toContain("knip.jsonc");
    expect(prompt).toContain("ci.yml");
    expect(prompt).toContain("contracts/events/events.types.ts");
    expect(prompt).toContain("durable-artifact");
    expect(prompt).toContain("source-unavailable");
    expect(prompt).toContain("never out-of-scope");
    expect(prompt).toContain("group/evidence");
    expect(prompt).toContain("rule/G7");
    expect(prompt).toContain("cite its id");
    expect(prompt).toContain("restating its semantics");
  });

  it("renders doc anchors from the inventory instead of a hardcoded copy", () => {
    const inventory = { ...fixtureInventory(), docAnchors: ["§4.1", "§7"] };
    const prompt = discoveryPrompt({ input: input({ mode: "brownfield", inventory }) });

    expect(prompt).toContain("`codebase-architecture.md` anchors: `§4.1`, `§7`.");
    expect(prompt).not.toContain("§1.2");
  });

  it("does not invent doc anchors when the inventory records none", () => {
    const prompt = discoveryPrompt({ input: input({ mode: "brownfield" }) });

    expect(prompt).toContain("none are recorded in the inventory");
    expect(prompt).not.toContain("§1.2");
  });

  it("tells greenfield discovery that no repository ledger exists", () => {
    const prompt = discoveryPrompt({ input: input({ mode: "greenfield" }) });
    expect(prompt).toContain("Greenfield discovery has no repository coverage ledger");
    expect(prompt).toContain("Return coverage as an empty list");
  });
});

describe("architecture discovery prompt with evidence-first context", () => {
  it("asks only the remaining human questions and presents inference resolutions for confirmation", () => {
    const prompt = discoveryPrompt({
      input: input({
        mode: "brownfield",
        discoveryDecision: {
          route: "run",
          reason: "Human-only questions remain: ARCH-Q-002.",
        },
        recon: {
          observations: [
            {
              claim: "The task store rewrites the whole file.",
              evidence: [{ path: "src/task-store.ts", locator: "writeTaskFile" }],
            },
          ],
          questions: [
            {
              id: "ARCH-Q-001",
              text: "Must a task survive a restart?",
              consequence: "Changes the durability guarantee.",
              blocksAcceptance: true,
              answerability: "evidence",
              evidenceRefs: ["src/task-store.ts"],
            },
            {
              id: "ARCH-Q-002",
              text: "Is a hosted version intended?",
              consequence: "Changes the tenancy boundary.",
              blocksAcceptance: true,
              answerability: "human",
              evidenceGap: "Repository evidence cannot establish intended deployment scope.",
            },
          ],
          futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
        },
        compiledResearch: {
          resolutions: [
            {
              questionId: "ARCH-Q-001",
              proposedResolution: "A recorded task survives a restart.",
              resolutionBasis: "evidence",
              evidenceRefs: ["src/task-store.ts"],
            },
          ],
          contradictions: [],
          unresolvedQuestions: [
            {
              id: "ARCH-Q-002",
              text: "Is a hosted version intended?",
              consequence: "Changes the tenancy boundary.",
              blocksAcceptance: true,
              answerability: "human",
              evidenceGap: "Repository evidence cannot establish intended deployment scope.",
            },
          ],
          confirmationQuestions: [
            {
              id: "ARCH-Q-003",
              text: "Is a second writer in scope?",
              consequence: "Changes concurrency.",
              blocksAcceptance: true,
              answerability: "human",
              evidenceGap: "The inferred answer needs confirmation.",
              proposedResolution: "A second writer is probably out of scope.",
              resolutionBasis: "inference",
            },
          ],
          discoveryDecision: {
            route: "run",
            reason: "Human-only questions remain: ARCH-Q-002, ARCH-Q-003.",
          },
        },
        researchResolutions: [
          {
            questionId: "ARCH-Q-001",
            proposedResolution: "A recorded task survives a restart.",
            resolutionBasis: "evidence",
            evidenceRefs: ["src/task-store.ts"],
          },
        ],
      }),
    });

    expect(prompt).toContain("Why this session is running");
    expect(prompt).toContain("Human-only questions remain");
    expect(prompt).toContain("Reconnaissance findings");
    expect(prompt).toContain("Research ledger and resolutions");
    expect(prompt).toContain("Ask only the remaining human-only or non-evidence questions");
    expect(prompt).toContain("Present every inference-based research resolution");
    expect(prompt).toContain("A second writer is probably out of scope.");
    expect(prompt).toContain("confirmedInferences");
  });
});
