import { describe, expect, it } from "vitest";

import { fixtureInventory } from "../../../test/fixtures/architecture-charter/inventory-fixtures.js";
import { buildInitialCoverage, coverageKey, mergeCoverage, summarizeCoverage } from "./coverage.js";
import { renderCoverageMatrix, renderUnchecked } from "./render.js";

const inventory = fixtureInventory();
const inventoryCells = buildInitialCoverage(inventory, {
  inventoryRef: "scripts/arch-inventory.ts",
});

function find(source: string, subject: string) {
  return inventoryCells.find((cell) => cell.source === source && cell.subject === subject);
}

describe("deterministic coverage matrix", () => {
  it("lists every package, group, forbidden peer, strict rule, artifact and anchor", () => {
    for (const pkg of inventory.packages) {
      expect(find("package", pkg.name)).toBeDefined();
    }
    for (const rank of inventory.manifest.ranks) {
      for (const group of rank.groups) {
        expect(find("group", group.name)).toBeDefined();
        expect(find("group", group.targetGroup)).toBeDefined();
      }
      for (const peer of rank.forbiddenPeers) {
        expect(find("peer", `${peer.from}\u2194${peer.to}`)).toBeDefined();
      }
    }
    // `evidence` is a rank-3 target group with no current folder. The 2026-12-01
    // charter silently dropped it; the denominator must not.
    expect(find("group", "evidence")).toBeDefined();
    expect(find("group", "deprecations")).toBeDefined();

    for (const rule of inventory.rules.filter((entry) => entry.severity === "strict")) {
      expect(find("rule", rule.id)).toBeDefined();
    }
    for (const artifact of inventory.durableArtifacts) {
      expect(find("artifact", artifact.name)).toBeDefined();
    }
    for (const anchor of inventory.docAnchors) {
      expect(find("anchor", anchor)).toBeDefined();
    }
  });

  it("sources fact and rule-home cells from the inventory (charter P3-D)", () => {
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
    const cells = buildInitialCoverage(withFacts, { inventoryRef: "scripts/arch-inventory.ts" });
    expect(
      cells.find((cell) => cell.source === "fact" && cell.subject === "run events"),
    ).toMatchObject({ status: "unchecked", reason: "awaiting discovery evidence" });
    expect(
      cells.find((cell) => cell.source === "rule-home" && cell.subject === "path-resolution"),
    ).toMatchObject({ status: "unchecked", reason: "awaiting discovery evidence" });
  });

  it("shows G7 as an unchecked delegated rule even though the manifest omits it", () => {
    const g7 = find("rule", "G7");
    expect(g7).toMatchObject({ status: "unchecked" });
    expect(g7?.reason).toContain("no checker implementation");
    expect(inventory.rules.find((rule) => rule.id === "G7")).toMatchObject({
      owner: "knip",
      implemented: false,
      source: "delegated",
    });
  });

  it("records a missing optional source as unchecked: source-unavailable, never out-of-scope", () => {
    const withMissing = fixtureInventory();
    const cells = buildInitialCoverage(
      {
        ...withMissing,
        wiring: {
          ...withMissing.wiring,
          knip: { present: false, path: "knip.jsonc", wired: false },
        },
      },
      { inventoryRef: "scripts/arch-inventory.ts" },
    );
    const knip = cells.find((cell) => cell.source === "source" && cell.subject === "knip.jsonc");
    expect(knip).toMatchObject({ status: "unchecked", reason: "source-unavailable" });
    expect(knip?.status).not.toBe("out-of-scope");
  });

  it("recomputes analyzed roots and marks an outside package unchecked", () => {
    expect(inventory.analyzedRoots).toEqual(["packages/core/src"]);
    expect(find("package", "@fx/core")?.reason).toBe("awaiting discovery evidence");
    expect(find("package", "@fx/cli")?.status).toBe("unchecked");
    expect(find("package", "@fx/cli")?.reason).toContain("outside analyzed roots");
  });

  it("sorts cells by their closed key, so the same inventory renders identically", () => {
    const keys = inventoryCells.map(coverageKey);
    expect(keys).toEqual([...keys].sort((left, right) => left.localeCompare(right)));
    expect(renderCoverageMatrix(inventoryCells)).toBe(renderCoverageMatrix(inventoryCells));
  });

  it("downgrades a covered claim with no citation and keeps omitted cells unlisted", () => {
    const claimed = find("group", "evidence");
    expect(claimed).toBeDefined();
    if (claimed === undefined) {
      throw new Error("expected an evidence group cell");
    }

    const merged = mergeCoverage(inventoryCells, [
      { source: "group", subject: "evidence", status: "covered", reason: "I read it" },
      {
        source: "rule",
        subject: "G7",
        status: "covered",
        ref: "knip.jsonc",
      },
      { source: "invented", subject: "new-topic", status: "covered", ref: "README.md" },
    ]);

    expect(
      merged.cells.find((cell) => cell.source === "group" && cell.subject === "evidence"),
    ).toMatchObject({
      status: "unchecked",
      reason: "covered claim had no citation; downgraded to unchecked",
    });
    expect(
      merged.cells.find((cell) => cell.source === "rule" && cell.subject === "G7"),
    ).toMatchObject({
      status: "covered",
      ref: "knip.jsonc",
    });
    expect(merged.cells.find((cell) => cell.source === "invented")).toMatchObject({
      status: "unchecked",
      reason: "subject is not part of the deterministic inventory",
    });
    expect(merged.unlisted.length).toBe(
      inventoryCells.filter((cell) => cell.source !== "source").length - 2,
    );
    expect(merged.unlisted.every((cell) => cell.reason === "not covered by discovery")).toBe(true);
  });

  it("summarizes and renders unchecked cells from the ledger only", () => {
    const summary = summarizeCoverage(inventoryCells);
    expect(summary.total).toBe(inventoryCells.length);
    expect(summary.covered).toBeGreaterThan(0);

    const unchecked = renderUnchecked(inventoryCells);
    expect(unchecked).toContain("`rule/G7`");
    expect(unchecked).toContain("no checker implementation");
    expect(renderUnchecked([])).toContain("No unchecked cells");
  });
});
