import { describe, expect, it } from "vitest";
import { baseProposal } from "../../../../test/fixtures/architecture-charter/fixtures.js";
import { fixtureInventory } from "../../../../test/fixtures/architecture-charter/inventory-fixtures.js";
import { buildInitialCoverage, mergeCoverage } from "../../shared/coverage.js";
import type { ArchitectureProposal } from "../../shared/schemas.js";
import {
  findRuleRestatements,
  findUncitedCoveredCells,
  findUnlistedCoverage,
  findUnownedFacts,
  findUnscopedGateClaims,
  hasZeroCoveredCells,
  validateCoverageReferences,
} from "./references.js";

const inventory = fixtureInventory();

function proposalWith(
  mutate: (proposal: ArchitectureProposal) => ArchitectureProposal,
): ArchitectureProposal {
  return mutate(structuredClone(baseProposal()));
}

describe("coverage and rule references", () => {
  it("resolves manifest rule ids, doc rule ids and manifest groups", () => {
    const proposal = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        ruleRefs: ["G7", "G-1", "C-4"],
      })),
      charter: {
        ...proposal.charter,
        boundaries: proposal.charter.boundaries.map((boundary) => ({
          ...boundary,
          manifestGroups: ["evidence", "run-store", "providers"],
        })),
      },
    }));

    expect(validateCoverageReferences(proposal, inventory)).toMatchObject({
      valid: true,
      invalidRuleRefs: [],
      invalidManifestGroups: [],
    });
  });

  it("reports an unresolved rule id and manifest group", () => {
    const proposal = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({ ...decision, ruleRefs: ["G99"] })),
      charter: {
        ...proposal.charter,
        boundaries: proposal.charter.boundaries.map((boundary) => ({
          ...boundary,
          manifestGroups: ["not-a-group"],
        })),
      },
    }));

    const validation = validateCoverageReferences(proposal, inventory);
    expect(validation.valid).toBe(false);
    expect(validation.invalidRuleRefs).toEqual(["G99"]);
    expect(validation.invalidManifestGroups).toEqual(["not-a-group"]);
  });

  it("finds a decision that reproduces a rule anchor verbatim without citing it", () => {
    const proposal = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        decision: "G2 | Upward imports must never happen.",
      })),
    }));

    expect(findRuleRestatements(proposal, inventory)).toEqual([
      { decisionId: "ARCH-001", ruleId: "G2", anchor: "G2 | Upward imports" },
    ]);

    const g7Restated = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        decision: "G7 | Unbacked public exports are not allowed.",
      })),
    }));
    expect(findRuleRestatements(g7Restated, inventory)).toEqual([
      { decisionId: "ARCH-001", ruleId: "G7", anchor: "G7 | Unbacked public exports" },
    ]);

    const cited = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        decision: "G2 | Upward imports must never happen.",
        ruleRefs: ["G2"],
      })),
    }));
    expect(findRuleRestatements(cited, inventory)).toEqual([]);
  });

  it("finds a covered cell the proposal never uses, but exempts source cells", () => {
    const cells = mergeCoverage(
      buildInitialCoverage(inventory, { inventoryRef: "scripts/arch-inventory.ts" }),
      [{ source: "group", subject: "evidence", status: "covered", ref: "docs/architecture.md" }],
    ).cells;

    const uncited = findUncitedCoveredCells(baseProposal(), cells);
    expect(uncited.map((cell) => `${cell.source}/${cell.subject}`)).toEqual(["group/evidence"]);

    const usesGroup = proposalWith((proposal) => ({
      ...proposal,
      charter: {
        ...proposal.charter,
        boundaries: proposal.charter.boundaries.map((boundary) => ({
          ...boundary,
          manifestGroups: ["evidence"],
        })),
      },
    }));
    expect(findUncitedCoveredCells(usesGroup, cells)).toEqual([]);
  });

  it("finds unlisted cells and an empty ledger", () => {
    const initial = buildInitialCoverage(inventory, {
      inventoryRef: "scripts/arch-inventory.ts",
    });
    const merged = mergeCoverage(initial, []);
    expect(findUnlistedCoverage(merged.cells)).toHaveLength(
      initial.filter((cell) => cell.source !== "source").length,
    );
    expect(hasZeroCoveredCells(inventory, merged.cells)).toBe(true);

    const allUnchecked = mergeCoverage(
      initial,
      initial.map((cell) => ({ ...cell, status: "unchecked" as const, reason: "not read" })),
    );
    expect(findUnlistedCoverage(allUnchecked.cells)).toEqual([]);
    expect(hasZeroCoveredCells(inventory, allUnchecked.cells)).toBe(true);
  });

  it.each([
    "The change passes the architecture gate.",
    "The gate is green.",
    "There are no violations.",
    "This release has a clean gate.",
    "The architecture check passes.",
  ])("flags the unscoped gate paraphrase %j", (claim) => {
    const proposal = proposalWith((proposal) => ({
      ...proposal,
      charter: { ...proposal.charter, guarantees: [claim] },
    }));

    expect(findUnscopedGateClaims(proposal)).toEqual([
      { location: "charter.guarantees[0]", text: claim },
    ]);
  });

  it.each([
    "The analyzed tree passes the architecture gate.",
    "The gate is green for the analyzed roots.",
    "There are no violations in packages/core/src.",
    "The analyzed scope has a clean gate.",
    "The architecture check passes on the analyzed tree.",
  ])("accepts the scoped gate paraphrase %j", (claim) => {
    const proposal = proposalWith((proposal) => ({
      ...proposal,
      charter: { ...proposal.charter, guarantees: [claim] },
    }));

    expect(findUnscopedGateClaims(proposal)).toEqual([]);
  });

  it("accepts a foreign repo's analyzed root instead of TrailStep's literal", () => {
    const foreign = {
      ...fixtureInventory(),
      analyzedRoots: ["apps/web/src"],
    };
    const proposal = proposalWith((value) => ({
      ...value,
      charter: {
        ...value.charter,
        guarantees: ["There are no violations in apps/web/src."],
      },
    }));

    expect(findUnscopedGateClaims(proposal, foreign)).toEqual([]);
  });

  it("finds a cleanliness claim with no analyzed-tree scope", () => {
    const proposal = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        rationale: "The tree is currently clean (0 strict violations).",
      })),
    }));
    expect(findUnscopedGateClaims(proposal)).toHaveLength(1);

    const scoped = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        rationale:
          "The analyzed tree packages/core/src is currently clean (0 strict violations); every other package is unchecked.",
      })),
    }));
    expect(findUnscopedGateClaims(scoped)).toEqual([]);
  });

  it("flags a covered fact or rule-home cell no decision mentions, and accepts prose ownership", () => {
    const withFacts = {
      ...inventory,
      facts: [
        {
          name: "run events",
          artifact: "events.jsonl",
          writers: ["packages/core/src/internal/run-store/artifacts/event-log.ts"],
          readers: ["packages/core/src/internal/run-store/artifacts/event-log.ts"],
        },
      ],
      ruleHomes: [
        {
          rule: "path-resolution" as const,
          home: "packages/core/src/internal/run-store/artifacts/paths.ts",
        },
      ],
    };
    const initial = buildInitialCoverage(withFacts, {
      inventoryRef: "scripts/arch-inventory.ts",
    });
    const cells = mergeCoverage(initial, [
      {
        source: "fact",
        subject: "run events",
        status: "covered",
        ref: "packages/core/src/internal/run-store/artifacts/event-log.ts",
      },
      {
        source: "rule-home",
        subject: "path-resolution",
        status: "covered",
        ref: "packages/core/src/internal/run-store/artifacts/paths.ts",
      },
    ]).cells;

    expect(findUnownedFacts(baseProposal(), withFacts, cells).map((cell) => cell.subject)).toEqual([
      "run events",
      "path-resolution",
    ]);

    // Prose ownership is explicitly what this check proves: naming the fact
    // and rule in a decision field satisfies it without a structured id.
    const ownedByProse = proposalWith((proposal) => ({
      ...proposal,
      decisions: proposal.decisions.map((decision) => ({
        ...decision,
        decision: "The run events trail is the source of truth; path-resolution has one home.",
      })),
    }));
    expect(findUnownedFacts(ownedByProse, withFacts, cells)).toEqual([]);

    const aspectOwned = proposalWith((proposal) => ({
      ...proposal,
      charter: {
        ...proposal.charter,
        aspects: [
          {
            aspect: "durable-state",
            name: "run events",
            owner: "packages/core/src/internal/run-store/artifacts/event-log.ts",
            relatedDecisionIds: ["ARCH-001"],
          },
          {
            aspect: "cross-cutting-rule",
            name: "path-resolution",
            owner: "packages/core/src/internal/run-store/artifacts/paths.ts",
            relatedDecisionIds: ["ARCH-001"],
          },
        ],
      },
    }));
    expect(findUnownedFacts(aspectOwned, withFacts, cells)).toEqual([]);

    const unownedProposal = proposalWith((proposal) => ({
      ...proposal,
      charter: {
        ...proposal.charter,
        aspects: [
          {
            aspect: "durable-state",
            name: "run events",
            owner: "packages/core/src/internal/run-store/artifacts/event-log.ts",
            relatedDecisionIds: [],
          },
        ],
      },
    }));
    expect(
      findUnownedFacts(unownedProposal, withFacts, cells).map((cell) => cell.subject),
    ).toContain("run events");
  });
});
