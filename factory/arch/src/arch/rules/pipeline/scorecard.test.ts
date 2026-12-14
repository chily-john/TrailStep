import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findRepoRoot } from "../../../repo/root.js";
import { buildFixtureGraph, buildGraph } from "../../engine/engine.js";
import { manifest, treeManifest } from "../../manifest.js";
import { CORE_TREE } from "../../trees/trees.js";
import { FIXTURE_MANIFEST, RULE_FIXTURES } from "../shared/shared.js";
import { buildRuleGraph } from "./build-rule-graph.js";
import { runRules } from "./run-rules.js";
import { buildScorecard, buildTreeScorecard, scorecardJson } from "./scorecard.js";

const REPO_ROOT = findRepoRoot();
const CORE_TSCONFIG = join(REPO_ROOT, "packages", "core", "tsconfig.json");
const CORE_POLICY = treeManifest(manifest, CORE_TREE);
const CORE_INFO = { id: "core", layer: "runtime", gate: "report", root: "packages/core" } as const;

function buildCoreGraph(includeTests: boolean) {
  return buildGraph({
    projectRoot: REPO_ROOT,
    tsconfig: CORE_TSCONFIG,
    manifest: CORE_POLICY,
    includeTests,
  });
}

function buildCoreTreeScorecard(includeTests: boolean) {
  const graph = buildCoreGraph(includeTests);
  const diagnostics = runRules(graph, CORE_POLICY);
  return {
    graph,
    diagnostics,
    scorecard: buildTreeScorecard(graph, CORE_POLICY, diagnostics, CORE_INFO),
  };
}

/**
 * The evidence table (parent §8.5, re-measured 2026-11-17): 7 groups in one
 * value-edge SCC, 9 groups when type-only edges count, 36 pre-exemption NCA
 * candidates, and `runtime/run-workflow` as the widest folder at 28 direct
 * children. Tests are included for the folder-width and NCA-candidate
 * measurements, exactly like the parent probe's raw tree.
 *
 * RE-ANCHORED at W1 G5 logical children (2026-12-09): 271 production files,
 * 1142 production edges (650 value / 492 type). Five new owner front doors
 * carry the file delta (three config-section doors, `agent-process`, and
 * `step-phases`); the G5 width metric is split into the owner class (gate 8)
 * and the band-root class (gate 12). Colocated tests never add a child, so the
 * owner tail is empty at max 8 and the separate test-child counts are 89 owner
 * / 11 band root. Every other strict rule is 0.
 *
 * RE-ANCHORED at the architecture-charter publication seam: 265 production
 * files, 1126 production edges (635 value / 491 type). One new
 * `built-in-steps` file (`project-directory.ts`) and the family-door re-export
 * carry the delta; nothing else moved.
 *
 * RE-ANCHORED at the provider rate-limit repair: 266 production files, 1132
 * production edges (642 value / 490 type). One new
 * `working-agent/failures` file (`provider-rate-limit.ts`) plus its dispatch
 * call sites carry the delta, and one targeting import pair flips from type to
 * value (the two-phase runner now imports retry-delay helpers as values).
 *
 * RE-ANCHORED at the post-join wait resume fix: 266 production files, 1134
 * production edges (643 value / 491 type). The resumed-branch wait
 * identity/metadata plumbing adds one value edge (`persistBranchWait` through
 * the track-state door) and one type edge (`ResumeWaitOptions.branchId`); the
 * new post-join test file is a test edge and does not change production files.
 *
 * RE-ANCHORED at W6 E1 (commit 81b3111): 264 production files, 1124 production
 * edges (633 value / 491 type). Every rule is 0; this is the migrated tree.
 *
 * RE-ANCHORED at W6 S1a+S1b (merge): 263 production files, 1118 production edges
 * (630 value / 488 type). Every SCC is empty — cross-group 0/0 and owner-folder
 * 0/0 — and the only strict debt is the four `process.env` rows the env-seam
 * order closes.
 *
 * RE-ANCHORED at W6 B1+B3 (merge): 252 production files, 1090 production edges
 * (619 value / 471 type); every G4 private-helper row is gone (NCA violations 0)
 * and the only strict debt left is S1: the agent-execution group cycle, the
 * package-root width, six G8 rows, the deprecations door and the T-2 moves.
 *
 * RE-ANCHORED at W6 B2 (commit 43d42f3): 228 production files, 1031 production
 * edges (569 value / 462 type); the `runtime` owner-folder SCC reaches 0/0 and the
 * remaining group cycle is only `agent-execution ↔ runtime` (B1/S1).
 *
 * RE-ANCHORED at W6 A1+A3 (merge 41ea191): 206 production files, 920 production
 * edges (521 value / 399 type). `G2` reaches 0 and the cross-group SCC is down to
 * 2 groups (`agent-execution`, `runtime`); owner components 1/3 value and 1/7 all.
 *
 * RE-ANCHORED at W6 A2 (commits a177e1c..e9f89fa): 184 production files, 894
 * production edges (484 value / 410 type). The cross-group SCC loses `authoring`
 * on value edges (6 -> 5 groups) and the all-edge owner components drop 2/10 ->
 * 1/8: the `authoring/step <-> authoring/workflow` owner cycle is gone.
 *
 * RE-ANCHORED at W6 F1b (commit 4bca29b): 177 production files, 881 production
 * edges (470 value / 411 type), NCA violations 23 -> 22 (the pre-existing
 * `contracts/shapes` G4 is gone once its importers use the family door). The
 * cross-group SCC stays at 6 value / 8 all groups and the per-group owner SCCs
 * are unchanged.
 *
 * RE-ANCHORED at W6 F1a (commit c6a08cd): 173 production files, 877 production
 * edges (469 value / 408 type), and the cross-group SCC loses `json` — 6 groups
 * on value edges and 8 when type-only edges count — because `json` no longer
 * imports `contracts`, so the `json <-> contracts` cycle is gone. The
 * per-group owner SCCs and the NCA candidate count are unchanged.
 *
 * Owner-folder SCCs (G-2a) are per-group telemetry: 1 value-edge component /
 * 3 folders and 2 all-edge components / 10 folders on this tree (authoring 2,
 * runtime 8). The cross-group cycle never appears as an owner component.
 */
describe("golden scorecard over packages/core/src", () => {
  it("reproduces the evidence table and serializes byte-for-byte identically", () => {
    const firstBuild = buildCoreTreeScorecard(true);
    const first = firstBuild.scorecard;
    const firstAggregate = buildScorecard(manifest, [first]);

    expect(first.files.production).toBe(270);
    expect(first.files.components).toBe(0);
    // PD2 batch 2 (commit bcb5782) removed four redundant `export ... from`
    // lines from `internal/authoring/authoring.ts` (three type, one value):
    // 1143 -> 1139 production edges. No declaration or runtime import moved.
    // PB8 (commit 36b8e78) adds the shared wait record and spawn outcome:
    // 1139 -> 1141 / 491 -> 493 type edges.
    // PB11 batch 4 re-anchors 1141 -> 1140 / 493 -> 492 type edges: the dead
    // type re-export block left `internal/evidence/evidence.ts` (twelve
    // contract type names imported directly from `contracts/evidence/evidence.js`
    // by their real consumers), so its last cross-module type edge is gone.
    // PB14 batch 5 re-anchors 1140 -> 1132 / 648 -> 642 / 492 -> 490: six dead
    // door re-export blocks leave `internal/execution/agents/agents.ts`,
    // `internal/execution/agents/agent-process/agent-process.ts`,
    // `internal/execution/sub-prompts/sub-prompts.ts`,
    // `internal/run-store/artifacts/artifacts.ts`,
    // `internal/execution/failures/failures.ts` and
    // `internal/authoring/step/step.ts`, plus the dead type copies at
    // `contracts/agents/agent-adapter.types.ts`; no declaration or runtime
    // import moved.
    // PB16 (commit 287322e) deletes the dead `cli-runtime/catalog` folder (two
    // production modules) and adds `providers/manifests/model-discovery.ts` for
    // the live discovery types: 271 -> 270 files and 1132 -> 1125 edges; that
    // slice verified only `--check`.
    // PB17 batch 6 re-anchors 1125 -> 1118 / 642 -> 636 / 490 -> 482: seven dead
    // core re-export edges leave the `manifest-provider` door (five: the argv,
    // output, prompts, spawn and two-phase modules), `envelopes/envelopes.ts`
    // (one type edge) and `run-continuation/wait/wait.ts` (one value edge).
    // Every removed name is still declared where it lives and still imported
    // there by its real consumer; no file or runtime import moved.
    // PB18 batch 8 re-anchors 1118 -> 1115 / 636 -> 634 / 482 -> 481: three dead
    // core re-export edges leave `custom-provider/custom-provider.ts` (its
    // `build-working-agent-args.js` edge), `run-store/lifecycle/lifecycle.ts`
    // (its `contracts/trailstep/trailstep.js` edge) and
    // `run-continuation/run-continuation.types.ts` (its duplicate type edge to
    // `step/step.js`). Every removed name is still declared where it lives and
    // still imported there by its real consumer; files stay 270.
    expect(first.edges.production).toEqual({ total: 1115, value: 634, type: 481 });
    expect(first.edges.component).toEqual({ total: 0, value: 0, type: 0 });
    expect(first.recordedImports).toEqual({ total: 0, asset: 0, component: 0 });
    expect(first.parseErrors).toBe(0);
    expect(first.metrics.scc.value).toEqual({ count: 0, groups: 0 });
    expect(first.metrics.scc.all).toEqual({ count: 0, groups: 0 });
    expect(first.metrics.scc.owners.value).toEqual({ count: 0, folders: 0 });
    expect(first.metrics.scc.owners.all).toEqual({ count: 0, folders: 0 });
    expect(first.metrics.nca.candidates).toBe(11);
    // The per-class folder counts are the drift guard: a future manifest edit
    // that declares a new group root silently moves owner folders into the
    // looser band-root class, and these two pins catch that without waiting
    // for a width violation.
    expect(first.metrics.folderWidth.owner.gate).toBe(8);
    // PB16 (287322e) deletes the dead `providers/cli-runtime/catalog` folder, so
    // the owner class is 82 -> 81 folders; its two modules carried no tests, so
    // the test-children split is unchanged.
    expect(first.metrics.folderWidth.owner.folders).toBe(81);
    expect(first.metrics.folderWidth.owner.max).toBe(8);
    expect(first.metrics.folderWidth.owner.maxFolder).toBe("packages/core/src/api");
    expect(first.metrics.folderWidth.owner.overGate).toEqual([]);
    expect(first.metrics.folderWidth.owner.testChildren).toBe(90);
    expect(first.metrics.folderWidth.bandRoot.gate).toBe(12);
    expect(first.metrics.folderWidth.bandRoot.folders).toBe(11);
    expect(first.metrics.folderWidth.bandRoot.max).toBe(12);
    expect(first.metrics.folderWidth.bandRoot.maxFolder).toBe(
      "packages/core/src/internal/execution",
    );
    expect(first.metrics.folderWidth.bandRoot.overGate).toEqual([]);
    expect(first.metrics.folderWidth.bandRoot.testChildren).toBe(11);
    expect(
      first.metrics.folderWidth.owner.testChildren +
        first.metrics.folderWidth.bandRoot.testChildren,
    ).toBe(first.files.tests);

    // Schema v3: the top level aggregates the tree entries; with one tree the
    // aggregate must equal that tree's measurements exactly.
    expect(firstAggregate.schemaVersion).toBe(3);
    expect(firstAggregate.trees).toHaveLength(1);
    expect(firstAggregate.trees[0]).toBe(first);
    expect(firstAggregate.files).toEqual(first.files);
    expect(firstAggregate.edges).toEqual(first.edges);
    // The aggregate adds repo-level G9; every per-tree rule matches exactly.
    for (const ruleId of manifest.ruleOrder) {
      if (ruleId === "G9") {
        continue;
      }
      expect(firstAggregate.rules[ruleId]).toEqual(first.rules[ruleId]);
    }
    expect(first.rules.G9).toBeUndefined();
    expect(firstAggregate.metrics).toEqual(first.metrics);
    expect(firstAggregate.strictViolations).toBe(0);

    const second = buildCoreTreeScorecard(true).scorecard;
    expect(scorecardJson(buildScorecard(manifest, [second]))).toBe(scorecardJson(firstAggregate));

    console.log(
      `golden scorecard: scc value=${first.metrics.scc.value.groups} ` +
        `all=${first.metrics.scc.all.groups} ` +
        `nca candidates=${first.metrics.nca.candidates} ` +
        `nca violations=${first.metrics.nca.violations} ` +
        `width owner=${first.metrics.folderWidth.owner.max} ` +
        `band=${first.metrics.folderWidth.bandRoot.max} ` +
        `test children=${first.metrics.folderWidth.owner.testChildren + first.metrics.folderWidth.bandRoot.testChildren} ` +
        `cross-group pairs=${first.metrics.crossGroup.pairs}`,
    );
  }, 30_000);

  it("buildRuleGraph includes tests so T-1/T-2 and G5 can see them", () => {
    const graph = buildRuleGraph({
      projectRoot: REPO_ROOT,
      tsconfig: CORE_TSCONFIG,
      manifest,
    });
    expect(graph.files.some((file) => file.path.endsWith(".test.ts"))).toBe(true);
    expect(graph.stats.files).toBeGreaterThan(264);
  }, 30_000);

  it("is red on the current tree by design, with the W6 input counts", () => {
    const graph = buildCoreGraph(true);
    // Every implemented per-tree rule is hard since PB18 promoted N-3 and N-4;
    // the filter keeps the "every strict rule is 0" claim independent of any
    // future report-severity checker.
    const diagnostics = runRules(graph, manifest).filter((diagnostic) => diagnostic.set === "hard");
    const counts = new Map<string, number>();
    for (const diagnostic of diagnostics) {
      counts.set(diagnostic.rule, (counts.get(diagnostic.rule) ?? 0) + 1);
    }

    expect(diagnostics).toEqual([]);
    // One cross-group SCC plus two per-group owner SCCs (authoring, runtime).
    // The cross-group cycle is not repeated as an owner-folder diagnostic. The
    // group count inside that SCC shrank 9 -> 8 at F1a when `json` left it.
    expect(counts.get("G1") ?? 0).toBe(0);
    expect(counts.get("G2") ?? 0).toBe(0);
    // 37 before the fix round, 32 after the intra-owner guard (which removes
    // deprecations and four nested false positives), then 23 after excluding
    // the remaining 9 top-level-group cases. The review's "22" assumed all 10
    // top-level cases survived the intra-owner guard; deprecations did not.
    expect(counts.get("G4") ?? 0).toBe(0);
    expect(counts.get("G5") ?? 0).toBe(0);
    expect(counts.get("G8") ?? 0).toBe(0);
    // The migrated tree: every strict rule is 0 and stays there.
    expect(counts.size).toBe(0);

    const snapshot = manifest.ruleOrder
      .filter((ruleId) => counts.has(ruleId))
      .map((ruleId) => `${ruleId}=${counts.get(ruleId) ?? 0}`)
      .join(" ");
    console.log(`real-tree diagnostics (W6 inputs): ${snapshot}`);
  }, 30_000);
});

describe("schema-v3 aggregate", () => {
  it("sums independent trees, merges widths, and serializes deterministically", () => {
    const build = () => {
      const trees = [
        {
          files: RULE_FIXTURES.G8.pass.files,
          info: { id: "clean", layer: "fixture", gate: "report" as const, root: "." },
        },
        {
          files: RULE_FIXTURES.G8.fail.files,
          info: { id: "red", layer: "fixture", gate: "report" as const, root: "." },
        },
      ].map(({ files, info }) => {
        const fixture = buildFixtureGraph({ files }, FIXTURE_MANIFEST);
        try {
          const diagnostics = runRules(fixture.graph, FIXTURE_MANIFEST);
          return buildTreeScorecard(fixture.graph, FIXTURE_MANIFEST, diagnostics, info);
        } finally {
          fixture.cleanup();
        }
      });
      return buildScorecard(FIXTURE_MANIFEST, trees);
    };

    const first = build();
    const [clean, red] = first.trees;
    expect(clean).toBeDefined();
    expect(red).toBeDefined();
    if (clean === undefined || red === undefined) {
      return;
    }

    expect(first.schemaVersion).toBe(3);
    expect(first.trees.map((tree) => tree.id)).toEqual(["clean", "red"]);
    expect(first.files.total).toBe(clean.files.total + red.files.total);
    expect(first.edges.total).toBe(clean.edges.total + red.edges.total);
    expect(first.rules.G8.violations).toBe(
      (clean.rules.G8?.violations ?? 0) + (red.rules.G8?.violations ?? 0),
    );
    expect(first.rules.G8.violations).toBeGreaterThan(0);
    // A repo-level rule is absent from each tree's table, not a fake zero.
    expect(clean.rules.G9).toBeUndefined();
    expect(red.rules.G9).toBeUndefined();
    expect(first.strictViolations).toBeGreaterThan(0);
    expect(first.metrics.nca.candidates).toBe(
      clean.metrics.nca.candidates + red.metrics.nca.candidates,
    );
    expect(first.metrics.folderWidth.owner.folders).toBe(
      clean.metrics.folderWidth.owner.folders + red.metrics.folderWidth.owner.folders,
    );
    expect(scorecardJson(build())).toBe(scorecardJson(first));
  });
});
