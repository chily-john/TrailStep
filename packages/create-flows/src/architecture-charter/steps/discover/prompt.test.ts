import { describe, expect, it } from "vitest";
import { fixtureInventory } from "../../../../test/fixtures/architecture-charter/inventory-fixtures.js";
import { buildInitialCoverage } from "../../shared/coverage.js";
import type { DiscoveryStepInput } from "../../shared/step-io.types.js";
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

function section(prompt: string, heading: string): string | undefined {
  const entries = [...prompt.matchAll(/^## (?!#)(.+)$/gmu)];
  const index = entries.findIndex((match) => match[1]?.trim() === heading);
  if (index === -1) {
    return undefined;
  }
  const match = entries[index];
  const start = (match?.index ?? 0) + (match?.[0].length ?? 0);
  const next = entries[index + 1];
  return prompt.slice(start, next?.index ?? prompt.length).trim();
}

function headings(prompt: string): string[] {
  return [...prompt.matchAll(/^## (?!#)(.+)$/gmu)].map((match) => match[1]?.trim() ?? "");
}

function sourceCoverage(prompt: string): string {
  const start = prompt.indexOf("## Source coverage (required)");
  expect(start).toBeGreaterThanOrEqual(0);
  const next = prompt.indexOf("\n## Initial discovery", start);
  const followUp = prompt.indexOf("\n## Follow-up discovery", start);
  const candidates = [next, followUp].filter((index) => index !== -1);
  const end = candidates.length === 0 ? prompt.length : Math.min(...candidates);
  return prompt.slice(start, end);
}

describe("architecture discovery prompt", () => {
  it("renders the base session sections and switches mode guidance", () => {
    const greenfield = discoveryPrompt({ input: input({ mode: "greenfield" }) });
    const brownfield = discoveryPrompt({ input: input({ mode: "brownfield" }) });

    for (const heading of [
      "Role",
      "How to run this session",
      "Product-first responsibility",
      "Source coverage (required)",
      "Initial discovery",
      "Terminal route",
      "Output",
      "No source mutation",
    ]) {
      expect(headings(greenfield), `greenfield ${heading}`).toContain(heading);
    }
    expect(headings(greenfield)).toContain("Mode: greenfield");
    expect(headings(greenfield)).toContain("Greenfield rules");
    expect(headings(greenfield)).not.toContain("Brownfield rules");
    expect(section(greenfield, "Greenfield rules")).toBeDefined();
    expect(section(brownfield, "Mode: brownfield")).toBeDefined();
    expect(section(brownfield, "Brownfield rules")).toBeDefined();
    expect(section(brownfield, "Greenfield rules")).toBeUndefined();
  });

  it("runs an interactive session and owns internal seams instead of asking the user (wording pins: first-action/human-turn/abort contract)", () => {
    const prompt = discoveryPrompt({ input: input() });
    const session = section(prompt, "How to run this session") ?? "";
    const product = section(prompt, "Product-first responsibility") ?? "";

    expect(session).toContain("The first action in this session is to ask the user");
    expect(session).toContain("wait for their reply");
    expect(session).toContain("--human-turns <n>");
    expect(product).toContain("Do not ask the user to choose an internal seam");
    expect(product).toContain("A vague product idea is valid input");
    expect(prompt).toContain("architecture_charter_discovery_aborted");
  });

  it("pins the discovery output contract fields (wording pin: output fields and terminal route values are the schema contract)", () => {
    const prompt = discoveryPrompt({ input: input() });
    const output = section(prompt, "Output") ?? "";

    for (const field of [
      "transcript",
      "observations",
      "openQuestions",
      "coverage",
      "terminalRoute",
      "abortReason",
      "humanTurns",
      "confirmedInferences",
    ]) {
      expect(output).toContain(field);
    }
    expect(section(prompt, "Terminal route")).toContain("architecture_charter_discovery_aborted");
  });

  it("omits follow-up sections on initial discovery and renders them with inputs on follow-up", () => {
    const initial = discoveryPrompt({ input: input() });
    expect(headings(initial)).toContain("Initial discovery");
    expect(headings(initial)).not.toContain("Follow-up discovery 1 of at most 2");
    expect(headings(initial)).not.toContain("Prior transcript");
    expect(headings(initial)).not.toContain("Complete latest independent review");

    const priorTranscript = "User: We need durable tasks.\nArchitect: What must survive?";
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
    ];
    const followUp = discoveryPrompt({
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

    expect(headings(followUp)).toContain("Follow-up discovery 1 of at most 2");
    expect(headings(followUp)).not.toContain("Initial discovery");
    expect(section(followUp, "Prior transcript")).toContain(priorTranscript);
    expect(section(followUp, "Prior structured observations")).toContain(
      "The CLI writes tasks before printing success.",
    );
    expect(section(followUp, "Prior open questions and assumptions")).toContain(
      JSON.stringify(blockingQuestions, null, 2),
    );
    expect(section(followUp, "Complete latest independent review")).toContain(
      JSON.stringify(review, null, 2),
    );
    expect(section(followUp, "All currently blocking questions")).toContain(
      JSON.stringify(blockingQuestions, null, 2),
    );
    expect(section(followUp, "Follow-up discovery 1 of at most 2")).toContain(
      "At most two discovery follow-ups are allowed per run",
    );
  });

  it("renders recon, research, confirmation, and decision sections only when supplied", () => {
    const base = discoveryPrompt({ input: input() });
    expect(headings(base)).not.toContain("Why this session is running");
    expect(headings(base)).not.toContain("Reconnaissance findings");
    expect(headings(base)).not.toContain("Research ledger and resolutions");
    expect(headings(base)).not.toContain("Coverage ledger from reconnaissance");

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
          questions: [],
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
          unresolvedQuestions: [],
          confirmationQuestions: [],
          discoveryDecision: {
            route: "run",
            reason: "Human-only questions remain: ARCH-Q-002.",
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

    expect(section(prompt, "Why this session is running")).toContain(
      "Human-only questions remain: ARCH-Q-002.",
    );
    expect(section(prompt, "Reconnaissance findings")).toContain(
      "The task store rewrites the whole file.",
    );
    const research = section(prompt, "Research ledger and resolutions") ?? "";
    expect(research).toContain("A recorded task survives a restart.");
    expect(research).toContain(
      "Present the inference-based resolutions to the user for confirmation",
    );
    expect(headings(prompt)).not.toContain("Coverage ledger from reconnaissance");
  });

  it("renders greenfield coverage guidance without a repository ledger", () => {
    const prompt = discoveryPrompt({ input: input({ mode: "greenfield" }) });
    const coverage = sourceCoverage(prompt);

    expect(coverage).toContain("no repository coverage ledger");
    expect(coverage).toContain("Return coverage as an empty list");
    expect(coverage).not.toContain("knip.jsonc");
  });

  it("renders brownfield inventory summary, coverage cells, and doc anchors from inputs", () => {
    const inventory = fixtureInventory();
    const coverage = buildInitialCoverage(inventory, {
      inventoryRef: ".trailstep/arch/architecture-inventory.json",
    });
    const prompt = discoveryPrompt({
      input: input({ mode: "brownfield", inventory, coverage }),
    });

    const source = sourceCoverage(prompt);
    expect(source).toContain("manifestAvailable");
    expect(source).toContain("analyzedRoots");
    expect(source).toContain("source-unavailable");
    expect(source).toContain("group/evidence");
    expect(source).toContain("rule/G7");
    expect(source).toContain("§11.2");
    expect(source).toContain("## Coverage ledger cells");
    expect(source).toContain("`package/@fx/core` —");
    expect(source).toContain("`group/evidence` —");
  });

  it("renders doc anchors from the inventory instead of a hardcoded copy", () => {
    const inventory = { ...fixtureInventory(), docAnchors: ["§4.1", "§7"] };
    const prompt = discoveryPrompt({ input: input({ mode: "brownfield", inventory }) });

    expect(sourceCoverage(prompt)).toContain("`§4.1`, `§7`");
    expect(sourceCoverage(prompt)).not.toContain("§1.2");
  });

  it("does not invent doc anchors when the inventory records none", () => {
    const prompt = discoveryPrompt({ input: input({ mode: "brownfield" }) });

    expect(sourceCoverage(prompt)).toContain("none are recorded in the inventory");
    expect(prompt).not.toContain("§1.2");
  });

  it("keeps every mode read-only on the target project (wording pin: no source mutation contract)", () => {
    for (const mode of ["greenfield", "brownfield"] as const) {
      const prompt = discoveryPrompt({ input: input({ mode }) });
      const mutation = section(prompt, "No source mutation") ?? "";
      expect(mutation).toContain("Inspect the target project read-only");
      expect(mutation).toContain("Do not edit, create, delete, or move files");
      expect(mutation).toContain("Do not write canonical project documentation");
    }
  });
});
