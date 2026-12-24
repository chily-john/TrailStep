import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_DOC_URI,
  DEFAULT_PLACEMENT_COUNTERS,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  MANIFEST_SCHEMA_VERSION,
  SEVERITY_PRESETS,
  SUPPORTED_MANIFEST_SCHEMA_VERSIONS,
} from "../index.js";

describe("generic default rule pack", () => {
  it("defines every built-in rule once with usable metadata", () => {
    for (const [id, spec] of Object.entries(DEFAULT_RULE_PACK)) {
      expect(spec.anchor.trim(), id).not.toBe("");
      expect(spec.fix.trim(), id).not.toBe("");
      expect(spec.fix.includes("\n"), id).toBe(false);
      expect(["strict", "report", "review"]).toContain(spec.severity);
    }
    expect(Object.keys(DEFAULT_RULE_PACK).sort()).toEqual(
      [
        "G1",
        "G2",
        "G3",
        "G4",
        "G5",
        "G6",
        "G8",
        "G9",
        "S-3",
        "S-5",
        "S-6",
        "S-9",
        "V-4",
        "V-6",
        "V-6b",
        "N-1",
        "N-3",
        "N-4",
        "N-5",
        "M-2",
        "M-6",
        "M-7",
        "T-1",
        "T-2",
        "T-3",
      ].sort(),
    );
  });

  it("ships repository-neutral defaults", () => {
    const serialized = JSON.stringify({ DEFAULT_RULE_PACK, DEFAULT_TREE_CONVENTIONS });
    expect(serialized.toLowerCase()).not.toContain("trailstep");
    expect(serialized).not.toContain("engine/");
    expect(serialized).not.toContain("mountain/");
  });

  it("publishes neutral minimal-profile defaults and schema version 1", () => {
    expect(MANIFEST_SCHEMA_VERSION).toBe(1);
    expect(SUPPORTED_MANIFEST_SCHEMA_VERSIONS).toEqual([1]);
    expect(DEFAULT_DOC_URI).toBe("mountain://architecture");
    expect(DEFAULT_PLACEMENT_COUNTERS.omitted).toEqual([]);
    const serialized = JSON.stringify({ DEFAULT_DOC_URI, DEFAULT_PLACEMENT_COUNTERS });
    expect(serialized.toLowerCase()).not.toContain("trailstep");
    expect(serialized).not.toContain("engine/");
    expect(serialized).not.toContain("mountain/");
  });

  it("provides severity presets and safe default budgets", () => {
    expect(SEVERITY_PRESETS).toEqual({ strict: "strict", report: "report", review: "review" });
    expect(DEFAULT_BUDGETS.folderWidth.owner.gate).toBeGreaterThan(0);
    expect(DEFAULT_BUDGETS.folderWidth.bandRoot.gate).toBeGreaterThanOrEqual(
      DEFAULT_BUDGETS.folderWidth.owner.gate,
    );
    expect(DEFAULT_DEMOTION_PROTOCOL.minimumNoiseCount).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_DEMOTION_PROTOCOL.requiresReviewedCommit).toBe(true);
    expect(DEFAULT_BUDGETS.fileLines).toEqual({
      limit: 600,
      owner: "biome",
      rule: "style/noExcessiveLinesPerFile",
    });
  });
});
