import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ArchReport,
  buildFixtureGraph,
  buildScorecard,
  buildTreeScorecard,
  createRuleRegistry,
  type EngineLanguageAdapter,
  FIXTURE_MANIFEST,
  findRepoRoot,
  measurePlacement,
  renderReport,
  runArchReport,
  runRules,
  summarizeGraph,
  writeScorecard,
} from "@mountain/arch";
import { afterEach, describe, expect, it } from "vitest";
import { TRAILSTEP_RULES } from "./rules/rules.js";
import { CORE_TREE, manifest } from "./trailstep-manifest.js";

const REPORT_MANIFEST = {
  ...FIXTURE_MANIFEST,
  placementCounters: manifest.placementCounters,
};

const CLEAN_TREE = {
  "src/json/json.ts": "export const json = 1;\n",
  "src/contracts/contracts.ts": "export const contracts = 1;\n",
  "src/contracts/owner/owner.ts":
    'import { writeFile } from "node:fs/promises";\nexport interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  void writeFile("owner.json", "{}");\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
  "src/contracts/owner/private.ts": "export const privateValue = 1;\n",
  "src/authoring/authoring.ts": "export const authoring = 1;\n",
  "src/authoring/consumer.ts":
    'import { createOwner } from "../contracts/owner/owner.js";\nexport const consumer = createOwner();\n',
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
  adapters?: readonly EngineLanguageAdapter[],
): ArchReport["trees"][number] {
  const fixture = buildFixtureGraph({ files, adapters }, FIXTURE_MANIFEST);
  cleanup.push(fixture.cleanup);
  const diagnostics = runRules(fixture.graph, FIXTURE_MANIFEST);
  const info = { id, layer: "fixture", gate: "report" as const, root: "." };
  return {
    tree: { ...CORE_TREE, ...info },
    graph: fixture.graph,
    diagnostics,
    scorecard: buildTreeScorecard(fixture.graph, FIXTURE_MANIFEST, diagnostics, info),
    placement: measurePlacement(fixture.graph, FIXTURE_MANIFEST),
  };
}

function reportFor(
  files: Readonly<Record<string, string>>,
  adapters?: readonly EngineLanguageAdapter[],
): ArchReport {
  const tree = fixtureReport(files, "clean", adapters);
  return {
    trees: [tree],
    packages: { diagnostics: [] },
    scorecard: buildScorecard(FIXTURE_MANIFEST, [tree.scorecard]),
  };
}

describe("report mode", () => {
  it("renders every rule and the measured per-tree and aggregate totals", () => {
    const report = reportFor(CLEAN_TREE);
    const text = renderReport(report, ".mountain/arch/architecture-scorecard.json", {
      manifest: REPORT_MANIFEST,
    });

    expect(text).toContain("Architecture scorecard — 1 tree");
    expect(text).toContain("Mode: report (never blocks; exit 0)");
    expect(text).toContain("Aggregate");
    expect(text).toContain("Tree clean (layer: fixture, gate: report) — .");
    expect(text).toContain("Files: 6 (6 production, 0 test, 0 component)");
    expect(text).toContain("Recorded non-TS imports: 0 (0 asset, 0 component)");
    expect(text).toContain("Resolution errors: 0");
    expect(text).toContain("Parse errors: 0");
    expect(text).toContain("  G8   strict    0 violations /   0 files");
    expect(text).toContain("Total strict violations: 0");
    expect(text).toContain("Scorecard: .mountain/arch/architecture-scorecard.json");
  });

  it("aggregates independent trees: counts add, strict findings sum", () => {
    const clean = fixtureReport(CLEAN_TREE, "clean");
    const reachIn = fixtureReport(REACH_IN_TREE, "reach-in");
    const report: ArchReport = {
      trees: [clean, reachIn],
      packages: { diagnostics: [] },
      scorecard: buildScorecard(FIXTURE_MANIFEST, [clean.scorecard, reachIn.scorecard]),
    };

    const text = renderReport(report, "scorecard.json", { manifest: REPORT_MANIFEST });
    expect(text).toContain("Architecture scorecard — 2 trees");
    expect(text).toContain("Tree reach-in (layer: fixture, gate: report) — .");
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
    const first = renderReport(report, "scorecard.json", { manifest: REPORT_MANIFEST });
    expect(renderReport(report, "scorecard.json", { manifest: REPORT_MANIFEST })).toBe(first);
    expect(
      renderReport(report, "scorecard.json", { blocking: true, manifest: REPORT_MANIFEST }),
    ).toBe(renderReport(report, "scorecard.json", { blocking: true, manifest: REPORT_MANIFEST }));
  });

  it("labels the blocking check mode without changing the measurements", () => {
    const report = reportFor(CLEAN_TREE);
    const text = renderReport(report, "scorecard.json", {
      blocking: true,
      manifest: REPORT_MANIFEST,
    });

    expect(text).toContain("Mode: check (blocking; exit 1 on a strict violation)");
    expect(text).toContain("Total strict violations: 0");
    expect(text).toContain("SCC: groups value");
    expect(text).toContain("SCC: owner folders value");
  });

  it("prints the amendment §6 placement counters as a report block", () => {
    const report = reportFor(CLEAN_TREE);
    const text = renderReport(report, "scorecard.json", { manifest: REPORT_MANIFEST });

    // The block is the sum over the analyzed trees: CLEAN_TREE has four doors
    // (json, contracts, owner, authoring) and seven directly exported names.
    expect(text).toContain("Placement counters (report-only):");
    expect(text).toContain("Doors: 4 analyzed by V-6b; 7 exports; 57.1 doors per 100 exports");
    expect(text).toContain(`Exports counted as: ${manifest.placementCounters.exportsDenominator}`);
    expect(text).toContain("Single-file folders: 2");
    expect(text).toContain("Concept roster: 1 concept(s) — 1 aligned, 0 needs-move, 0 unowned");
    for (const omission of manifest.placementCounters.omitted) {
      expect(text).toContain(`Not counted: ${omission.counter} — ${omission.reason}`);
    }
    // Report-only by construction: the block is present and the verdict is not.
    expect(text).toContain("Total strict violations: 0");
  });

  it("produces byte-identical rule diagnostics with an unrelated asset declaration", () => {
    const withoutAdapter = reportFor(CLEAN_TREE);
    const withAdapter = reportFor(CLEAN_TREE, [
      { id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" },
    ]);

    expect(withAdapter.trees[0]?.graph.recordedImports).toEqual([]);
    expect(JSON.stringify(withAdapter.trees[0]?.diagnostics)).toBe(
      JSON.stringify(withoutAdapter.trees[0]?.diagnostics),
    );
  });

  it("produces byte-identical rule diagnostics and a golden summary with an unrelated component", () => {
    const componentAdapters: readonly EngineLanguageAdapter[] = [
      { id: "svelte", extension: ".svelte", role: "component", parser: "script-block" },
    ];
    const withComponent = reportFor(
      {
        ...CLEAN_TREE,
        "src/authoring/consumer.ts":
          'import { owner } from "../contracts/owner/owner.js";\nimport View from "./Consumer.svelte";\nexport const consumer = owner;\nvoid View;\n',
        "src/authoring/Consumer.svelte":
          '<script lang="ts">\nimport { owner } from "../contracts/owner/owner.js";\nvoid owner;\n</script>\n',
      },
      componentAdapters,
    );
    const withoutComponent = reportFor(CLEAN_TREE, componentAdapters);
    const componentGraph = withComponent.trees[0]?.graph;
    const plainGraph = withoutComponent.trees[0]?.graph;
    expect(componentGraph).toBeDefined();
    expect(plainGraph).toBeDefined();
    if (componentGraph === undefined || plainGraph === undefined) {
      return;
    }

    // The component and its two edges (in from consumer.ts, out to the owner
    // module) exist and are visible in the graph...
    expect(componentGraph.components.map((entry) => entry.path)).toEqual([
      "src/authoring/Consumer.svelte",
    ]);
    expect(componentGraph.componentEdges.map((edge) => [edge.from, edge.to, edge.kind])).toEqual([
      ["src/authoring/Consumer.svelte", "src/contracts/owner/owner.ts", "value"],
      ["src/authoring/consumer.ts", "src/authoring/Consumer.svelte", "value"],
    ]);
    // ...but no rule sees them, so the diagnostics and the golden summary are
    // byte-identical to the same tree without the component. This is the
    // invariance guard against a future reader treating components as source.
    expect(JSON.stringify(withComponent.trees[0]?.diagnostics)).toBe(
      JSON.stringify(withoutComponent.trees[0]?.diagnostics),
    );
    expect(JSON.stringify(summarizeGraph(componentGraph))).toBe(
      JSON.stringify(summarizeGraph(plainGraph)),
    );
    expect(withComponent.trees[0]?.scorecard.files).toEqual({
      total: 7,
      production: 6,
      tests: 0,
      components: 1,
    });
    expect(withComponent.trees[0]?.scorecard.edges.component).toEqual({
      total: 2,
      value: 2,
      type: 0,
    });
    expect(withComponent.trees[0]?.scorecard.parseErrors).toBe(0);
    expect(withComponent.trees[0]?.scorecard.resolutionErrors).toBe(0);
    expect(withComponent.trees[0]?.scorecard.strictViolations).toBe(0);
  });

  it("writes the schema-v3 scorecard JSON to the requested path", () => {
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
    expect(written.schemaVersion).toBe(3);
    expect(written.trees).toHaveLength(1);
    expect(written.trees[0]).toMatchObject({ id: "clean", gate: "report" });
    expect(written.trees[0]?.diagnostics).toEqual([]);
    expect(written.files.total).toBe(6);
    expect(written).toEqual(report.scorecard);
  });
});

describe("real registry", () => {
  const REPO_ROOT = findRepoRoot();
  const ruleRegistry = createRuleRegistry(TRAILSTEP_RULES);
  const report = runArchReport({
    repoRoot: REPO_ROOT,
    trees: manifest.trees,
    registry: manifest,
    ruleRegistry,
  });

  const PINNED_TREES = [
    {
      id: "core",
      layer: "runtime",
      gate: "block",
      files: {
        total: 463,
        production: 315,
        tests: 148,
        components: 0,
      },
      edges: {
        total: 1913,
        production: {
          total: 1442,
          value: 861,
          type: 581,
        },
        test: 471,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "arch",
      layer: "checker",
      gate: "block",
      files: {
        total: 115,
        production: 86,
        tests: 29,
        components: 0,
      },
      edges: {
        total: 294,
        production: {
          total: 232,
          value: 159,
          type: 73,
        },
        test: 62,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "authoring",
      layer: "surfaces",
      gate: "block",
      files: {
        total: 9,
        production: 3,
        tests: 6,
        components: 0,
      },
      edges: {
        total: 18,
        production: {
          total: 3,
          value: 2,
          type: 1,
        },
        test: 15,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "cli",
      layer: "products",
      gate: "block",
      files: {
        total: 360,
        production: 244,
        tests: 116,
        components: 0,
      },
      edges: {
        total: 1074,
        production: {
          total: 787,
          value: 582,
          type: 205,
        },
        test: 287,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "flows",
      layer: "mountain",
      gate: "block",
      files: {
        total: 288,
        production: 201,
        tests: 87,
        components: 0,
      },
      edges: {
        total: 798,
        production: {
          total: 559,
          value: 412,
          type: 147,
        },
        test: 239,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [
        "mountain/flows/src/feature-implementation/steps/story/story-router",
        "mountain/flows/src/feature-implementation/steps/strategy/planning-checkpoint",
      ],
    },
    {
      id: "dashboard",
      layer: "products",
      gate: "block",
      files: {
        total: 20,
        production: 11,
        tests: 8,
        components: 1,
      },
      edges: {
        total: 22,
        production: {
          total: 9,
          value: 6,
          type: 3,
        },
        test: 10,
        component: {
          total: 3,
          value: 2,
          type: 1,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "mcp",
      layer: "transport",
      gate: "block",
      files: {
        total: 24,
        production: 10,
        tests: 14,
        components: 0,
      },
      edges: {
        total: 50,
        production: {
          total: 27,
          value: 24,
          type: 3,
        },
        test: 23,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "provider-claude",
      layer: "surfaces",
      gate: "block",
      files: {
        total: 2,
        production: 1,
        tests: 1,
        components: 0,
      },
      edges: {
        total: 1,
        production: {
          total: 0,
          value: 0,
          type: 0,
        },
        test: 1,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "provider-codex",
      layer: "surfaces",
      gate: "block",
      files: {
        total: 2,
        production: 1,
        tests: 1,
        components: 0,
      },
      edges: {
        total: 1,
        production: {
          total: 0,
          value: 0,
          type: 0,
        },
        test: 1,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "provider-gemini",
      layer: "surfaces",
      gate: "block",
      files: {
        total: 2,
        production: 1,
        tests: 1,
        components: 0,
      },
      edges: {
        total: 1,
        production: {
          total: 0,
          value: 0,
          type: 0,
        },
        test: 1,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "provider-pi",
      layer: "surfaces",
      gate: "block",
      files: {
        total: 10,
        production: 8,
        tests: 2,
        components: 0,
      },
      edges: {
        total: 19,
        production: {
          total: 16,
          value: 12,
          type: 4,
        },
        test: 3,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "trailtest",
      layer: "surfaces",
      gate: "block",
      files: {
        total: 21,
        production: 12,
        tests: 9,
        components: 0,
      },
      edges: {
        total: 30,
        production: {
          total: 17,
          value: 16,
          type: 1,
        },
        test: 13,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "create-flows",
      layer: "legacy",
      gate: "block",
      files: {
        total: 2,
        production: 1,
        tests: 1,
        components: 0,
      },
      edges: {
        total: 1,
        production: {
          total: 0,
          value: 0,
          type: 0,
        },
        test: 1,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "policy",
      layer: "checker-policy",
      gate: "block",
      files: {
        total: 22,
        production: 16,
        tests: 6,
        components: 0,
      },
      edges: {
        total: 50,
        production: {
          total: 45,
          value: 22,
          type: 23,
        },
        test: 5,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
    {
      id: "trailstep-policy",
      layer: "policy",
      gate: "block",
      files: {
        total: 54,
        production: 20,
        tests: 34,
        components: 0,
      },
      edges: {
        total: 66,
        production: {
          total: 18,
          value: 13,
          type: 5,
        },
        test: 48,
        component: {
          total: 0,
          value: 0,
          type: 0,
        },
      },
      strictViolations: 0,
      resolutionErrors: 0,
      parseErrors: 0,
      dispatchers: [],
    },
  ];

  it("analyzes every tree with pinned identity, layers, gates, counts and dispatchers", () => {
    const measured = report.trees.map((tree) => ({
      id: tree.tree.id,
      layer: tree.tree.layer,
      gate: tree.tree.gate,
      files: tree.scorecard.files,
      edges: tree.scorecard.edges,
      strictViolations: tree.scorecard.strictViolations,
      resolutionErrors: tree.scorecard.resolutionErrors,
      parseErrors: tree.scorecard.parseErrors,
      dispatchers: tree.scorecard.dispatchers,
    }));
    expect(measured).toEqual(PINNED_TREES);
    expect(report.scorecard.trees.map((tree) => tree.layer)).toEqual(
      report.trees.map((tree) => tree.tree.layer),
    );
  });

  it("pins the aggregate scorecard shape and a clean blocking verdict", () => {
    expect(report.scorecard.schemaVersion).toBe(3);
    // Structured --json errors + .ts rule-module loading re-anchor: arch adds
    // errors.ts/help.ts (+2 production files, +2 value edges) and
    // errors.test.ts (+1 test file, +2 test edges); policy renames the schema
    // profile helper and folds path helpers into tree-policy with manifest-error
    // (+1 production value edge, no net file count). Files 1183 -> 1186,
    // edges 3625 -> 3630 (value 1779 -> 1782, test 892 -> 894).
    // Slice 2 orchestrator adds the orchestrator workflow modules and tests
    // (plus the orchestrator refs/test files and markdown declaration move):
    // files 1186 -> 1206, edges 3630 -> 3681 (production 2733 -> 2763,
    // value 1782 -> 1804, type 951 -> 959; test 894 -> 915).
    // Slice 2 fix3 adds branch-replay-events plus the shared branch settlement
    // wiring used by scheduler, retry-plan and completed-history replay:
    // files 1206 -> 1207, edges 3681 -> 3693 (production 2763 -> 2775,
    // value 1804 -> 1813, type 959 -> 962; test 915 holds).
    // Slice 3 retires the removed delegate package (16 files: 10 production, 6 tests;
    // 26 edges: 18 production (13 value, 5 type), 8 test):
    // files 1207 -> 1191, edges 3693 -> 3667 (production 2775 -> 2757,
    // value 1813 -> 1800, type 962 -> 957; test 915 -> 907).
    // Live-validation defect fixes add the json schema-example modules, move
    // json guards/schema into owner folders, add the bounded events head reader
    // and its tests, and add two CLI test files: files 1191 -> 1200
    // (production 817 -> 821, tests 373 -> 378), edges 3667 -> 3690
    // (production 2757 -> 2773: value 1800 -> 1812, type 957 -> 961;
    // test 907 -> 914).
    // Verification-loop slices 1-3 add 22 flows files (13 production, 9 tests)
    // and 66 flows edges (40 production: 33 value, 7 type; 26 test):
    // files 1200 -> 1222 (production 821 -> 834, tests 378 -> 387), edges
    // 3690 -> 3756 (production 2773 -> 2813: value 1812 -> 1845, type 961 ->
    // 968; test 914 -> 940).
    // Review/retro work-order slice 1 adds the authoring evidence digest helper
    // and its test (1 production file, 1 test file):
    // files 1222 -> 1224 (production 834 -> 835, tests 387 -> 388), edges
    // 3756 -> 3759 (production 2813 -> 2815: value 1845 -> 1846, type 968 ->
    // 969; test 940 -> 941).
    // Review/retro work-order slice 2 adds the projectReview workflow and
    // shared project-context helpers (9 production files, 8 test files) and
    // moves the routing manifest into shared: flows files 212 -> 229
    // (production 152 -> 161, tests 60 -> 68), edges 572 -> 608 (production
    // 386 -> 408: value 280 -> 296, type 106 -> 112; test 186 -> 200).
    // The slice 2 blocking-placement fix nests project-review under the
    // declared reviews band root with its owned reviews.ts door and colocated
    // reviews.test.ts: flows files 229 -> 231 (production 161 -> 162, tests
    // 68 -> 69), edges 608 -> 611 (production 408 -> 410: value 296 -> 298,
    // type 112; test 200 -> 201).
    // Aggregate files 1224 -> 1243 (production 835 -> 845, tests 388 -> 397),
    // edges 3759 -> 3798 (production 2815 -> 2839: value 1846 -> 1864,
    // type 969 -> 975; test 941 -> 956).
    // Review/retro work-order slice 3 adds the retro workflow files under the
    // existing reviews band root (6 production files, 4 test files) without a
    // manifest group change: flows files 231 -> 241 (production 162 -> 168,
    // tests 69 -> 73), edges 611 -> 643 (production 410 -> 431: value 298 ->
    // 315, type 112 -> 116; test 201 -> 212). Aggregate files 1243 -> 1253
    // (production 845 -> 851, tests 397 -> 401), edges 3798 -> 3830
    // (production 2839 -> 2860: value 1864 -> 1881, type 975 -> 979; test
    // 956 -> 967).
    // Review/retro work-order slice 4 adds the schedule command folder (7
    // production files, 7 test files) and the shared input-validation failure
    // helper without a manifest group change: cli files 304 -> 318
    // (production 213 -> 220, tests 91 -> 98), edges 870 -> 907 (production
    // 694 -> 715: value 501 -> 522, type 193; test 176 -> 192). The slice 3
    // advisory artifact-length bounds and per-section persisted-context limits
    // stay inside existing flows files and edges (flows 241/643 unchanged).
    // Aggregate files 1253 -> 1267 (production 851 -> 858, tests 401 -> 408),
    // edges 3830 -> 3867 (production 2860 -> 2881: value 1881 -> 1902, type
    // 979; test 967 -> 983).
    // Rebasing the feedback-loops branch onto that base merges Phase A/B
    // (changed lanes/CI/lane partition, arch sync/pin diagnostics, trailtest
    // harness/smoke/sandbox, managed command/tmpDir/execution resolver,
    // surface-contract + validation workflow, capability profiles/observation
    // guidance/surface forwarding) with the live main work above. Re-anchored
    // aggregate: files 1267 -> 1325 (production 858 -> 889, tests 408 -> 435),
    // edges 3867 -> 4062 (production 2881 -> 2971: value 1902 -> 1966, type
    // 979 -> 1005; test 983 -> 1088).
    // Final Phase C implementation-loop slice adds the implementation-loop
    // workflow modules under the existing reviews band root (6 production files
    // and 3 test files) plus prompt/role/registration routing coverage: flows
    // files 268 -> 277 (production 188 -> 194, tests 80 -> 83), edges 724 ->
    // 764 (production 499 -> 532: value 361 -> 387, type 138 -> 145; test 225
    // -> 232). Aggregate files 1325 -> 1334 (production 889 -> 895, tests 435
    // -> 438), edges 4062 -> 4102 (production 2971 -> 3004: value 1966 -> 1992,
    // type 1005 -> 1012; test 1088 -> 1095).
    // Final-review validation replay hardening converts the validation schema's
    // verification-contract type import into a value import (for the shared
    // command-key validator): flows production edges stay 532 but value 387 ->
    // 388 and type 145 -> 144; aggregate stays 4102 files/edges with production
    // value 1992 -> 1993 and type 1012 -> 1011.
    // Slice 1A (bounded @trailstep/core invocation-frame replay) adds the
    // invocation-frame replay state machine and target-branch extraction while
    // removing run-continuation.types: core files 452 -> 455 (production
    // 309 -> 310, tests 143 -> 145) and edges 1832 -> 1863 (production 1388 ->
    // 1411: value 827 -> 845, type 561 -> 566; test 444 -> 452). Aggregate files
    // 1334 -> 1337 (production 895 -> 896, tests 438 -> 440) and edges 4102 ->
    // 4133 (production 3004 -> 3027: value 1993 -> 2011, type 1011 -> 1016;
    // test 1095 -> 1103).
    // Slice 1B (saved-flow store, descriptor/mapping, composition runtime core)
    // adds seven CLI production files (saved-flow-types, descriptor, store,
    // mapping, composition, composition-failure, saved-flows door), six
    // colocated CLI test files, and the non-coercing boundary helper in input:
    // cli files 323 -> 336 (production 222 -> 229, tests 101 -> 107) and edges
    // 961 -> 996 (production 717 -> 737: value 524 -> 541, type 193 -> 196;
    // test 244 -> 259). Aggregate files 1337 -> 1350 (production 896 -> 903,
    // tests 440 -> 446) and edges 4133 -> 4168 (production 3027 -> 3047:
    // value 2011 -> 2028, type 1016 -> 1019; test 1103 -> 1118).
    // Slice 2 (resolver/catalog/MCP integration + pipe/--save CLI) adds saved-
    // flow resolver/type modules, the shared run-execution seam, the pipe
    // command folder, the continue machine-envelope helper, and their tests:
    // cli files 336 -> 346 (production 229 -> 236, tests 107 -> 110) and edges
    // 996 -> 1043 (production 737 -> 772: value 541 -> 568, type 196 -> 204;
    // test 259 -> 271). Aggregate files 1350 -> 1360 (production 903 -> 910,
    // tests 446 -> 449) and edges 4168 -> 4215 (production 3047 -> 3082:
    // value 2028 -> 2055, type 1019 -> 1027; test 1118 -> 1130).
    // Feedback-loops coherence Slice 1 unifies project contracts (adds the
    // nested project-contracts resolver/validator/renderer plus colocated tests,
    // moves surface-contract under shared/project-context, and removes the old
    // parent project-context loader/renderer/types): flows files 277 -> 279
    // (production 194 -> 195, tests 83 -> 84) and edges 764 -> 777 (production
    // 532 -> 542: value 388 -> 394, type 144 -> 148; test 232 -> 235).
    // Aggregate files 1360 -> 1362 (production 910 -> 911, tests 449 -> 450)
    // and edges 4213 -> 4227 (production 3080 -> 3090: value 2054 -> 2060,
    // type 1026 -> 1030; test 1130 -> 1134). The S1 4d0937f4 CLI resolver-test
    // isolation adds one CLI test edge (cli test 271 -> 272, total 1041 ->
    // 1042; aggregate test +1).
    // Feedback-loops coherence Slice 2 adds the shared deterministic verify
    // executor (`execute.ts`) plus its test and switches the shared command
    // runner to the managed process primitive: flows files 279 -> 281
    // (production 195 -> 196, tests 84 -> 85) and edges 777 -> 783 (production
    // 542 -> 547: value 394 -> 402, type 148 -> 145; test 235 -> 236).
    // Aggregate files 1362 -> 1364 (production 911 -> 912, tests 450 -> 451)
    // and edges 4227 -> 4233 (production 3090 -> 3095: value 2060 -> 2068,
    // type 1030 -> 1027; test 1134 -> 1135).
    // Feedback-loops coherence Slice 3 changes only repo-local scripts/
    // (smoke-surface/sandbox real-surface fixtures and managed cleanup), which
    // are outside the analyzed tree: files/edges stay 1364 / 4233.
    // The fleet-view merge adds CLI `ps` (ps-command/ps-fleet/ps production
    // files plus ps-command.test.ts) and MCP `trst_list_runs` tests: cli files
    // 346 -> 350 (production 236 -> 239, tests 110 -> 111) and edges 1042 ->
    // 1052 (production 770 -> 777: value 567 -> 572, type 203 -> 205; test
    // 272 -> 275); mcp files 23 -> 24 (tests 13 -> 14) and edges 47 -> 50
    // (test 20 -> 23).
    // Slice 1B (storage cleaner contracts, runName payload, cleaner envelope)
    // grows core files 455 -> 463 (production 310 -> 315, tests 145 -> 148)
    // and core edges 1863 -> 1913 (production 1411 -> 1442: value 845 -> 861,
    // type 566 -> 581; test 452 -> 471) and adds five authoring test edges
    // (authoring test 10 -> 15, total 13 -> 18).
    // Combined with the fleet-view CLI/MCP additions, aggregate files 1364 ->
    // 1377 (production 912 -> 920, tests 451 -> 456) and aggregate edges 4233
    // -> 4301 (production 3095 -> 3133: value 2068 -> 2089, type 1027 -> 1044;
    // test 1135 -> 1165).
    // Integrated Slice 2/3 re-anchor (CLI cleaner resolution/runner/machine
    // JSON and flows worktree cleaner + group move): cli files 350 -> 360
    // (production 239 -> 244, tests 111 -> 116) and edges 1052 -> 1074
    // (production 777 -> 787: value 572 -> 582, type 205; test 275 -> 287);
    // flows files 281 -> 288 (production 196 -> 201, tests 85 -> 87) and
    // edges 783 -> 798 (production 547 -> 559: value 402 -> 412, type 145 ->
    // 147; test 236 -> 239). Aggregate files 1377 -> 1394 (production 920 ->
    // 930, tests 456 -> 463) and edges 4301 -> 4338 (production 3133 -> 3155:
    // value 2089 -> 2109, type 1044 -> 1046; test 1165 -> 1180).
    expect(report.scorecard.files).toEqual({
      total: 1394,
      production: 930,
      tests: 463,
      components: 1,
    });
    expect(report.scorecard.edges).toEqual({
      total: 4338,
      production: { total: 3155, value: 2109, type: 1046 },
      test: 1180,
      component: { total: 3, value: 2, type: 1 },
    });
    expect(report.scorecard.recordedImports).toEqual({ total: 11, asset: 10, component: 1 });
    expect(report.scorecard.parseErrors).toBe(0);
    expect(report.scorecard.resolutionErrors).toBe(0);
    expect(report.scorecard.strictViolations).toBe(0);
    expect(report.packages.diagnostics).toEqual([]);
    expect(report.trees.every((tree) => tree.tree.gate === "block")).toBe(true);
  });

  it("runs the TrailStep policy-pack repo rules through the open rule registry", () => {
    const customRuleIds = [
      "R-package-exports",
      "R-package-tsconfig",
      "R-preinstall-scripts",
      "R-turbo-cache-inputs",
      "R-lint-entrypoint",
    ];
    for (const ruleId of customRuleIds) {
      expect(manifest.ruleOrder, ruleId).toContain(ruleId);
      expect(report.scorecard.rules[ruleId]?.violations, ruleId).toBe(0);
      expect(ruleRegistry.get(ruleId)?.appliesTo, ruleId).toBe("repo-level");
    }
  });
});
