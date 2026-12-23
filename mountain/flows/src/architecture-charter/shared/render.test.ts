import { describe, expect, it } from "vitest";

import {
  baseDecision,
  baseProposal,
  baseProposalWithFutureExpansion,
} from "../../../test/fixtures/architecture-charter/fixtures.js";
import {
  renderCharter,
  renderDecision,
  renderDiscoveryReport,
  renderOpenQuestions,
  renderProposal,
} from "./render.js";
import type { ArchitectureProposal, DraftOpenQuestion } from "./schemas.js";

function question(id: string, overrides: Partial<DraftOpenQuestion> = {}): DraftOpenQuestion {
  return {
    id,
    kind: "question",
    text: `Question ${id}?`,
    consequence: `Consequence ${id}.`,
    blocksAcceptance: false,
    relatedDecisionIds: [],
    ...overrides,
  };
}

describe("deterministic architecture charter rendering", () => {
  it("renders the proposed charter byte-identically for the same structured input", () => {
    const proposal = baseProposal();
    const first = renderCharter(proposal, { projectName: "Task Log" });
    const second = renderCharter(proposal, { projectName: "Task Log" });

    expect(first).toBe(second);
    expect(first).toBe(
      [
        "# Task Log — Proposed Architecture Charter",
        "",
        "> Status: proposed. This is a recommendation awaiting independent review and human acceptance.",
        "",
        "## Product purpose",
        "",
        "Help a small team keep a durable, observable task log.",
        "",
        "## Important non-goals",
        "",
        "- Do not build a general-purpose project manager.",
        "",
        "## Critical product guarantees",
        "",
        "- A recorded task survives a process restart.",
        "",
        "## Named replaceable boundaries",
        "",
        "### task-store",
        "",
        "- Ownership: Owns durable task records and their read/write contract.",
        "- Dependency and change implications: Consumers depend on the store's interface, not its storage engine.",
        "- Related decisions: ARCH-001",
        "",
        "## Determinism and durability expectations",
        "",
        "- Writes are durable before acknowledgement.",
        "",
        "## Credible near-term axes of variation",
        "",
        "- Storage engine replacement behind the task-store boundary.",
        "",
        "## Related decision records",
        "",
        "- ARCH-001",
        "",
      ].join("\n"),
    );
  });

  it("renders an accepted charter with acceptance provenance language", () => {
    const charter = renderCharter(baseProposal(), { status: "accepted" });

    expect(charter).toContain("# Accepted Architecture Charter");
    expect(charter).toContain(
      "> Status: accepted as the working architecture. Acceptance does not claim the human originated every decision, and open questions remain unresolved unless separately answered.",
    );
  });

  it("sorts decisions and questions by id while preserving declared order elsewhere", () => {
    const proposal: ArchitectureProposal = {
      ...baseProposal(),
      decisions: [
        { ...baseDecision(), id: "ARCH-003", title: "Third" },
        { ...baseDecision(), id: "ARCH-001", title: "First" },
        { ...baseDecision(), id: "ARCH-002", title: "Second" },
      ],
      openQuestions: [question("ARCH-Q-003"), question("ARCH-Q-001"), question("ARCH-Q-002")],
    };

    const rendered = renderProposal(proposal);
    expect(rendered.decisions.map((decision) => decision.id)).toEqual([
      "ARCH-001",
      "ARCH-002",
      "ARCH-003",
    ]);

    const questions = renderOpenQuestions(proposal);
    const firstIndex = questions.indexOf("### ARCH-Q-001");
    const secondIndex = questions.indexOf("### ARCH-Q-002");
    const thirdIndex = questions.indexOf("### ARCH-Q-003");
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(firstIndex).toBeLessThan(secondIndex);
    expect(secondIndex).toBeLessThan(thirdIndex);
  });

  it("always renders an open-questions artifact, including when there are none", () => {
    const rendered = renderOpenQuestions(baseProposal());

    expect(rendered).toContain("# Proposed Open Questions and Assumptions");
    expect(rendered).toContain("_No open questions or assumptions were recorded._");
  });

  it("renders zero decision documents for an empty decision list", () => {
    const rendered = renderProposal({ ...baseProposal(), decisions: [] });

    expect(rendered.decisions).toEqual([]);
  });

  it("renders one decision document per decision with deterministic section order", () => {
    const decision = baseDecision();

    const rendered = renderDecision(decision);
    expect(rendered).toBe(
      [
        "# ARCH-001: Keep durable state behind a task-store boundary",
        "",
        "> Status: proposed decision record",
        "",
        "- Origin: architect-derived",
        "",
        "## Decision",
        "",
        "Introduce a task-store boundary that owns persistence.",
        "",
        "## Rationale",
        "",
        "The product requires durable tasks without coupling consumers to storage.",
        "",
        "## Rejected alternatives",
        "",
        "### Write JSON files directly from the HTTP layer",
        "",
        "It spreads durability and recovery policy across handlers.",
        "",
        "## Implementation consequences",
        "",
        "- Handlers call the task-store interface.",
        "",
        "## Migration consequences",
        "",
        "_None recorded._",
        "",
        "## Evidence",
        "",
        "- README.md",
        "",
        "## Related guarantees",
        "",
        "- A recorded task survives a process restart.",
        "",
      ].join("\n"),
    );
  });

  it("renders rule references and manifest groups as citations, not prose", () => {
    const decision = renderDecision({
      ...baseDecision(),
      ruleRefs: ["G7", "C-4"],
    });
    expect(decision).toContain("## Rule references");
    expect(decision).toContain("- G7");
    expect(decision).toContain("- C-4");

    const proposal: ArchitectureProposal = {
      ...baseProposal(),
      charter: {
        ...baseProposal().charter,
        boundaries: [
          {
            ...(baseProposal().charter.boundaries[0] ?? {
              name: "evidence",
              ownership: "Owns evidence queries.",
              dependencyImplications: "Execution never imports evidence.",
              relatedDecisionIds: [],
            }),
            manifestGroups: ["evidence", "execution"],
          },
        ],
      },
    };
    const charter = renderCharter(proposal);
    expect(charter).toContain("- Manifest groups: evidence, execution");
  });

  it("renders discovery evidence with paths, locators, and observed-vs-desired separation", () => {
    const report = renderDiscoveryReport({
      mode: "brownfield",
      projectName: "Task Log",
      context: "Keep the current CLI usable.",
      terminalRoute: "completed",
      observations: [
        {
          claim: "The CLI writes tasks before printing success.",
          evidence: [{ path: "src/cli.ts", locator: "runTask", note: "write call" }],
          consequence: "The existing behavior is durable, not merely in-memory.",
        },
      ],
      openQuestions: [question("ARCH-Q-001", { blocksAcceptance: true })],
      followUpNumber: 0,
    });

    expect(report).toBe(
      [
        "# Discovery Report",
        "",
        "- Mode: brownfield",
        "- Project: Task Log",
        "- Discovery: initial discovery",
        "- Terminal route: completed",
        "",
        "## Initial context",
        "",
        "Keep the current CLI usable.",
        "",
        "## Observations",
        "",
        "### Observation 1",
        "",
        "- Claim: The CLI writes tasks before printing success.",
        "- Consequence: The existing behavior is durable, not merely in-memory.",
        "- Evidence:",
        "  - `src/cli.ts` (runTask) — write call",
        "",
        "## Open questions and assumptions captured during discovery",
        "",
        "> The proposal's open-questions artifact is authoritative after drafting.",
        "",
        "### ARCH-Q-001 — Question ARCH-Q-001?",
        "",
        "- Kind: question",
        "- Blocking: yes",
        "- Consequence: Consequence ARCH-Q-001.",
        "- Related decisions: none",
        "",
      ].join("\n"),
    );
  });

  it("renders greenfield discovery without fabricated repository observations", () => {
    const report = renderDiscoveryReport({
      mode: "greenfield",
      terminalRoute: "completed",
      observations: [],
      openQuestions: [],
      followUpNumber: 0,
    });

    expect(report).toContain("_Greenfield discovery records no repository observations._");
    expect(report).not.toContain("`");
  });

  it("renders a follow-up discovery report with its batch number and abort reason", () => {
    const report = renderDiscoveryReport({
      mode: "brownfield",
      terminalRoute: "aborted",
      abortReason: "The user stopped the conversation.",
      observations: [],
      openQuestions: [],
      followUpNumber: 2,
    });

    expect(report).toContain("- Discovery: follow-up 2 of at most 2");
    expect(report).toContain("- Terminal route: aborted");
    expect(report).toContain("- Abort reason: The user stopped the conversation.");
  });

  it("adds acceptance provenance to every accepted artifact without changing proposal text", () => {
    const options = {
      status: "accepted" as const,
      acceptance: {
        checkpointId: "architecture-checkpoint-2",
        notes: "Approved for the task log v1.",
      },
    };

    const charter = renderCharter(baseProposal(), options);
    const questions = renderOpenQuestions(baseProposal(), options);
    const decision = renderDecision(baseDecision(), options);

    expect(charter).toContain(
      "> Acceptance: accepted at human checkpoint architecture-checkpoint-2.",
    );
    expect(charter).toContain(
      "> Acceptance notes (provenance only): Approved for the task log v1.",
    );
    expect(questions).toContain(
      "> Acceptance: accepted at human checkpoint architecture-checkpoint-2.",
    );
    expect(decision).toContain(
      "> Acceptance: accepted at human checkpoint architecture-checkpoint-2.",
    );

    expect(
      renderCharter(baseProposal(), { status: "proposed", ...options.acceptance }),
    ).not.toContain("> Acceptance:");
    expect(renderCharter(baseProposal(), { status: "accepted" })).not.toContain("> Acceptance:");
  });
});

describe("future expansion and inference rendering", () => {
  it("renders future expansion deterministically with evidence, not a compliance list", () => {
    const proposal = baseProposalWithFutureExpansion();
    const first = renderCharter(proposal, { projectName: "Task Log" });
    const second = renderCharter(proposal, { projectName: "Task Log" });

    expect(first).toBe(second);
    expect(first).toContain("## Future expansion");
    expect(first).toContain("### Likely churn");
    expect(first).toContain("### Clear extension points");
    expect(first).toContain("### Expansion risks");
    expect(first).toContain("- The task file format will change as concurrent writers are added.");
    expect(first).toContain("  - Evidence: `src/task-store.ts` (writeTaskFile)");
    expect(first).toContain("  - Evidence: `README.md`");
    expect(first).not.toMatch(/non-compliance|rework ledger/i);
  });

  it("renders all-empty future expansion as an explicit empty section", () => {
    const proposal = baseProposalWithFutureExpansion();
    const rendered = renderCharter({
      ...proposal,
      charter: {
        ...proposal.charter,
        futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
      },
    });

    expect(rendered).toContain("## Future expansion");
    expect(rendered).toContain("_None recorded._");
  });

  it("renders inference basis and evidence on an open question", () => {
    const questions = renderOpenQuestions({
      ...baseProposal(),
      openQuestions: [
        question("ARCH-Q-001", {
          answerability: "human",
          evidenceGap: "Only the product owner can set concurrency scope.",
          resolution: "A second writer is out of scope.",
          resolutionBasis: "inference",
          evidenceRefs: ["src/task-store.ts"],
        }),
      ],
    });

    expect(questions).toContain("- Answerability: human");
    expect(questions).toContain(
      "- Evidence gap: Only the product owner can set concurrency scope.",
    );
    expect(questions).toContain("- Resolution: A second writer is out of scope.");
    expect(questions).toContain("- Resolution basis: inference");
    expect(questions).toContain("- Evidence: src/task-store.ts");
  });
});
