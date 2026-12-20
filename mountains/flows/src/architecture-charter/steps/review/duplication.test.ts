import { describe, expect, it } from "vitest";

import {
  baseDecision,
  baseProposal,
} from "../../../../test/fixtures/architecture-charter/fixtures.js";
import type { ArchitectureProposal } from "../../shared/schemas.js";
import { synthesizeDuplicationFindings } from "./duplication.js";
import { normalizeReviewResult } from "./route.js";

const REQUIRED_CHANGE =
  "Single-home this claim in the owning decision and cite it with `Related decisions`; remove the restatement from the other section.";

const PROVIDER_CLAIM =
  "Adding a new provider changes only the provider registry and its adapter package, while every existing provider adapter and every consumer of the shared execution contract keeps working without modification.";

function withClaim(claim: string): ArchitectureProposal {
  const base = baseProposal();
  return {
    ...base,
    charter: {
      ...base.charter,
      guarantees: [claim],
      boundaries: base.charter.boundaries.map((boundary) => ({ ...boundary, ownership: claim })),
    },
    decisions: [{ ...baseDecision(), decision: claim }],
  };
}

describe("deterministic cross-field duplication check", () => {
  it("emits one blocking finding naming every field that repeats a long claim", () => {
    const findings = synthesizeDuplicationFindings(withClaim(PROVIDER_CLAIM));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: "blocking",
      category: "unnecessary-content",
      requiredChange: REQUIRED_CHANGE,
    });
    expect(findings[0]?.location).toContain("charter.guarantees[0]");
    expect(findings[0]?.location).toContain("charter.boundaries[0].ownership");
    expect(findings[0]?.location).toContain("decisions[0].decision");
    expect(findings[0]?.finding).toContain("charter.guarantees[0]");
    expect(findings[0]?.finding).toContain("decisions[0].decision");
    expect(findings[0]?.finding).toContain("Adding a new provider changes only");
  });

  it("blocks a reviewer pass that leaves the repeated claim in place", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [], verification: [] },
      withClaim(PROVIDER_CLAIM),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.inconsistency).toBe(false);
    const duplication = normalized.review.requiredImprovements.filter(
      (finding) => finding.category === "unnecessary-content",
    );
    expect(duplication).toHaveLength(1);
    expect(duplication[0]?.severity).toBe("blocking");
    expect(duplication[0]?.location).toContain("charter.guarantees[0]");
    expect(duplication[0]?.location).toContain("charter.boundaries[0].ownership");
    expect(duplication[0]?.location).toContain("decisions[0].decision");
  });

  it("does not flag a consequence that cites the owning decision", () => {
    const base = baseProposal();
    const proposal: ArchitectureProposal = {
      ...base,
      charter: {
        ...base.charter,
        guarantees: [
          "Operators keep the same execution contract when a provider is added, so no consumer code changes and no existing adapter is rewritten; the registry alone decides routing. Related decisions: ARCH-003.",
        ],
      },
      decisions: [
        {
          ...baseDecision(),
          id: "ARCH-003",
          decision: PROVIDER_CLAIM,
          rationale:
            "The provider registry is the only extension seam, so compatibility belongs to the registry decision rather than to each consumer.",
        },
      ],
    };

    expect(synthesizeDuplicationFindings(proposal)).toEqual([]);
  });

  it("does not flag a single long field against itself", () => {
    const base = baseProposal();
    const proposal: ArchitectureProposal = {
      ...base,
      charter: { ...base.charter, guarantees: [PROVIDER_CLAIM] },
    };

    expect(synthesizeDuplicationFindings(proposal)).toEqual([]);
  });

  it("flags a near-verbatim repeat whose wording differs slightly", () => {
    const base = baseProposal();
    const paraphrase = PROVIDER_CLAIM.replace("without modification", "with no changes");
    const proposal: ArchitectureProposal = {
      ...base,
      charter: {
        ...base.charter,
        guarantees: [paraphrase],
        boundaries: base.charter.boundaries.map((boundary) => ({
          ...boundary,
          ownership: PROVIDER_CLAIM,
        })),
      },
    };

    expect(synthesizeDuplicationFindings(proposal)).toHaveLength(1);
  });

  it("ignores a repeated inline doc anchor when the surrounding prose differs", () => {
    const base = baseProposal();
    const anchor =
      "`completed steps are never executed twice by the runtime after a resume because replay only reads the persisted event trail`";
    const proposal: ArchitectureProposal = {
      ...base,
      charter: {
        ...base.charter,
        boundaries: [
          {
            name: "replay",
            ownership: `The replay boundary applies ${anchor} to every consumer.`,
            dependencyImplications: `Consumers read the event trail; ${anchor} is the rule they rely on.`,
            relatedDecisionIds: ["ARCH-001"],
          },
        ],
      },
    };

    expect(synthesizeDuplicationFindings(proposal)).toEqual([]);
  });

  it("ignores short guarantees, shared generic terms, ruleRefs, and evidence blocks", () => {
    const base = baseProposal();
    const proposal: ArchitectureProposal = {
      ...base,
      charter: {
        ...base.charter,
        guarantees: [
          "A recorded task survives a process restart.",
          "A recorded task survives a process restart.",
        ],
        boundaries: [
          {
            name: "run-store",
            ownership:
              "The run store group owns persisted run artifacts and exposes the read contract used by the dashboard, while the archive keeps historical runs available for inspection without loading them into memory.",
            dependencyImplications:
              "Consumers of the run store depend on the read contract rather than the on-disk layout, so an architecture charter change that preserves that contract does not force dashboard or CLI edits.",
            relatedDecisionIds: ["ARCH-001"],
          },
        ],
      },
      decisions: [
        {
          ...baseDecision(),
          id: "ARCH-001",
          ruleRefs: ["G7"],
          evidence: ["docs/architecture.md"],
        },
        {
          ...baseDecision(),
          id: "ARCH-002",
          ruleRefs: ["G7"],
          evidence: ["docs/architecture.md"],
        },
      ],
    };

    expect(synthesizeDuplicationFindings(proposal)).toEqual([]);
  });
});
