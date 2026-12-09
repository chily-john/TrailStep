import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CORE_TREE, manifest } from "../arch/arch.js";
import { buildFixtureGraph } from "../arch/engine/engine.js";
import {
  buildScorecard,
  buildTreeScorecard,
  FIXTURE_MANIFEST,
  runRules,
} from "../arch/rules/rules.js";
import { findRepoRoot } from "../repo/repo.js";
import { type ArchReport, renderReport, runArchReport, writeScorecard } from "./report.js";

const CLEAN_TREE = {
  "src/json/json.ts": "export const json = 1;\n",
  "src/contracts/contracts.ts": "export const contracts = 1;\n",
  "src/contracts/owner/owner.ts": "export const owner = 1;\n",
  "src/contracts/owner/private.ts": "export const privateValue = 1;\n",
  "src/authoring/authoring.ts": "export const authoring = 1;\n",
  "src/authoring/consumer.ts":
    'import { owner } from "../contracts/owner/owner.js";\nexport const consumer = owner;\n',
} as const;

const REACH_IN_TREE = {
  ...CLEAN_TREE,
  "src/authoring/consumer.ts":
    'import { privateValue } from "../contracts/owner/private.js";\nexport const consumer = privateValue;\n',
} as const;

const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const dispose of cleanup.splice(0)) {
    dispose();
  }
});

function fixtureReport(
  files: Readonly<Record<string, string>>,
  id: string,
): ArchReport["trees"][number] {
  const fixture = buildFixtureGraph({ files }, FIXTURE_MANIFEST);
  cleanup.push(fixture.cleanup);
  const diagnostics = runRules(fixture.graph, FIXTURE_MANIFEST);
  const info = { id, gate: "report" as const, root: "." };
  return {
    tree: { ...CORE_TREE, ...info },
    graph: fixture.graph,
    diagnostics,
    scorecard: buildTreeScorecard(fixture.graph, FIXTURE_MANIFEST, diagnostics, info),
  };
}

function reportFor(files: Readonly<Record<string, string>>): ArchReport {
  const tree = fixtureReport(files, "clean");
  return {
    trees: [tree],
    scorecard: buildScorecard(FIXTURE_MANIFEST, [tree.scorecard]),
  };
}

describe("report mode", () => {
  it("renders every rule and the measured per-tree and aggregate totals", () => {
    const report = reportFor(CLEAN_TREE);
    const text = renderReport(report, ".trailstep/arch/architecture-scorecard.json");

    expect(text).toContain("Architecture scorecard — 1 tree");
    expect(text).toContain("Mode: report (never blocks; exit 0)");
    expect(text).toContain("Aggregate");
    expect(text).toContain("Tree clean (gate: report) — .");
    expect(text).toContain("Files: 6 (6 production, 0 test)");
    expect(text).toContain("Resolution errors: 0");
    expect(text).toContain("  G8   strict    0 violations /   0 files");
    expect(text).toContain("Total strict violations: 0");
    expect(text).toContain("Scorecard: .trailstep/arch/architecture-scorecard.json");
  });

  it("aggregates independent trees: counts add, strict findings sum", () => {
    const clean = fixtureReport(CLEAN_TREE, "clean");
    const reachIn = fixtureReport(REACH_IN_TREE, "reach-in");
    const report: ArchReport = {
      trees: [clean, reachIn],
      scorecard: buildScorecard(FIXTURE_MANIFEST, [clean.scorecard, reachIn.scorecard]),
    };

    const text = renderReport(report, "scorecard.json");
    expect(text).toContain("Architecture scorecard — 2 trees");
    expect(text).toContain("Tree reach-in (gate: report) — .");
    expect(report.scorecard.files.total).toBe(12);
    expect(report.scorecard.edges.total).toBe(
      clean.scorecard.edges.total + reachIn.scorecard.edges.total,
    );
    expect(report.scorecard.strictViolations).toBe(1);
    expect(report.scorecard.trees.map((tree) => tree.id)).toEqual(["clean", "reach-in"]);
    expect(text).toContain("Total strict violations: 1");
  });

  it("renders byte-identical text across runs", () => {
    const report = reportFor(REACH_IN_TREE);
    const first = renderReport(report, "scorecard.json");
    expect(renderReport(report, "scorecard.json")).toBe(first);
    expect(renderReport(report, "scorecard.json", { blocking: true })).toBe(
      renderReport(report, "scorecard.json", { blocking: true }),
    );
  });

  it("labels the blocking check mode without changing the measurements", () => {
    const report = reportFor(CLEAN_TREE);
    const text = renderReport(report, "scorecard.json", { blocking: true });

    expect(text).toContain("Mode: check (blocking; exit 1 on a strict violation)");
    expect(text).toContain("Total strict violations: 0");
    expect(text).toContain("SCC: groups value");
    expect(text).toContain("SCC: owner folders value");
  });

  it("writes the schema-v2 scorecard JSON to the requested path", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "arch-report-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const report = reportFor(CLEAN_TREE);
    const target = path.join(directory, "nested", "architecture-scorecard.json");

    writeScorecard(report.scorecard, target);

    const written = JSON.parse(readFileSync(target, "utf8")) as {
      schemaVersion: number;
      trees: { id: string; gate: string; diagnostics: unknown[] }[];
      files: { total: number };
    };
    expect(written.schemaVersion).toBe(2);
    expect(written.trees).toHaveLength(1);
    expect(written.trees[0]).toMatchObject({ id: "clean", gate: "report" });
    expect(written.trees[0]?.diagnostics).toEqual([]);
    expect(written.files.total).toBe(6);
    expect(written).toEqual(report.scorecard);
  });
});

describe("real registry", () => {
  const REPO_ROOT = findRepoRoot();

  it("analyzes every tree and pins the S0 core delta plus the clean factory gate", () => {
    const report = runArchReport({ repoRoot: REPO_ROOT, trees: manifest.trees });
    expect(report.trees.map((tree) => tree.tree.id)).toEqual(["core", "factory-arch"]);

    const core = report.trees[0]?.scorecard;
    const factory = report.trees[1]?.scorecard;
    expect(core).toBeDefined();
    expect(factory).toBeDefined();
    if (core === undefined || factory === undefined) {
      return;
    }

    // S0 acceptance anchor: 371 -> 380 files (the nine `packages/core/test`
    // files enter via include) and 1389 -> 1427 edges (their 38 test edges).
    // Production stays 271/1142 and core stays clean. Re-anchor deliberately
    // when a later slice changes the tree; do not widen silently.
    expect(core.files).toEqual({ total: 380, production: 271, tests: 109 });
    expect(core.edges.total).toBe(1427);
    expect(core.strictViolations).toBe(0);
    expect(core.gate).toBe("block");

    // S2 gives the checker's own tree the same structural guarantees as core:
    // it is now a blocking tree and its strict set must stay at zero. Re-anchor
    // deliberately when a later slice changes the tree; do not widen silently.
    expect(factory.strictViolations).toBe(0);
    expect(factory.gate).toBe("block");
    expect(report.scorecard.files.total).toBe(core.files.total + factory.files.total);
    expect(report.scorecard.strictViolations).toBe(
      core.strictViolations + factory.strictViolations,
    );
  }, 30_000);
});
