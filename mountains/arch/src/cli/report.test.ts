import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CORE_TREE, manifest } from "../arch/arch.js";
import {
  buildFixtureGraph,
  type EngineLanguageAdapter,
  summarizeGraph,
} from "../arch/engine/engine.js";
import {
  buildScorecard,
  buildTreeScorecard,
  FIXTURE_MANIFEST,
  measurePlacement,
  runRules,
} from "../arch/rules/rules.js";
import { findRepoRoot } from "../repo/repo.js";
import { type ArchReport, renderReport, runArchReport, writeScorecard } from "./report.js";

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
    const text = renderReport(report, ".trailstep/arch/architecture-scorecard.json");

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
    expect(text).toContain("Scorecard: .trailstep/arch/architecture-scorecard.json");
  });

  it("aggregates independent trees: counts add, strict findings sum", () => {
    const clean = fixtureReport(CLEAN_TREE, "clean");
    const reachIn = fixtureReport(REACH_IN_TREE, "reach-in");
    const report: ArchReport = {
      trees: [clean, reachIn],
      packages: { diagnostics: [] },
      scorecard: buildScorecard(FIXTURE_MANIFEST, [clean.scorecard, reachIn.scorecard]),
    };

    const text = renderReport(report, "scorecard.json");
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

  it("prints the amendment §6 placement counters as a report block", () => {
    const report = reportFor(CLEAN_TREE);
    const text = renderReport(report, "scorecard.json");

    // The block is the sum over the analyzed trees: CLEAN_TREE has four doors
    // (json, contracts, owner, authoring) and seven directly exported names.
    expect(text).toContain("Placement counters (amendment §6; report-only):");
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

  it("analyzes every tree and pins the S0 core delta, the clean factory gate and the S3 package trees", () => {
    const report = runArchReport({ repoRoot: REPO_ROOT, trees: manifest.trees });
    expect(report.trees.map((tree) => tree.tree.id)).toEqual([
      "core",
      "factory-arch",
      "authoring",
      "cli",
      "flows",
      "dashboard",
      "mcp",
      "provider-claude",
      "provider-codex",
      "provider-gemini",
      "provider-pi",
      "sub-agents",
      "trailtest",
      "create-flows",
    ]);
    expect(report.trees.map((tree) => tree.tree.layer)).toEqual([
      "runtime",
      "mountains",
      "surfaces",
      "products",
      "mountains",
      "products",
      "transport",
      "surfaces",
      "surfaces",
      "surfaces",
      "surfaces",
      "mountains",
      "surfaces",
      "legacy",
    ]);
    expect(report.scorecard.trees.map((tree) => tree.layer)).toEqual(
      report.trees.map((tree) => tree.tree.layer),
    );
    expect(report.trees.map((tree) => tree.tree.gate)).toEqual([
      "block",
      "block",
      // Per-tree promotion: authoring had strict 0 with no recorded blocker.
      "block",
      // cli package-shape migration C7 promotes cli: strict 0 across all 19
      // rules, 0 resolution errors, and the seeded M-6 probe fails both
      // `--check` and `--changed` under block while staying exit 0 under report
      // in a scratch mirror. The gate, not the rule table, decides.
      "block",
      // PF12 promotes create-flows: the ten `?raw` prompt fragments are
      // recorded markdown-raw assets, so the tree reports 0 resolution errors.
      "block",
      "block",
      // S4 promotes mcp after its front-door fix.
      "block",
      // The three provider adapters had strict 0 with no recorded blocker.
      "block",
      "block",
      "block",
      // Per-tree migration 1 promotes provider-pi once its sessions/ front door
      // clears V-4/V-6; the gate, not the rule table, changed here.
      "block",
      // Per-tree migration 3 promotes sub-agents once its delegate/ and
      // delegate-parallel/ front doors clear G8, V-6 and G4.
      "block",
      // Per-tree promotion: trailtest had strict 0 with no recorded blocker.
      "block",
      // The deprecated @trailstep/create-flows alias package is a blocking tree.
      "block",
    ]);

    // create-flows A6 declares the first dispatcher: the story router, whose
    // eight returning steps are the one measured hub. PF5 adds the second:
    // `planning-checkpoint`, which now mediates the five-folder strategy loop
    // (the failed-review retry re-enters the planner through it). The
    // declarations are reviewed literals, like the gate array. Because A6
    // ranks `story` and `review` as separate groups in one layer, G1's two
    // views each accept the same 9-folder cycle once: the group view reports
    // its 2 groups and the per-group owner view reports the 7 folders under
    // `story`. Together the spokes are the slice's 9; a 0 anywhere would mean
    // a stale declaration. The strategy loop gets one owner-view entry: the 5
    // folders of the `strategy` group, and no group-view entry because the
    // whole loop sits inside that one group.
    const storyDispatcher = "mountains/flows/src/feature-implementation/steps/story/story-router";
    const planningCheckpointDispatcher =
      "mountains/flows/src/feature-implementation/steps/strategy/planning-checkpoint";
    expect(report.trees.map((tree) => tree.scorecard.dispatchers)).toEqual([
      [],
      [],
      [],
      [],
      [storyDispatcher, planningCheckpointDispatcher],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
    ]);
    for (const tree of report.scorecard.trees) {
      const expected =
        tree.id === "flows"
          ? [
              { dispatcher: storyDispatcher, spokes: 2 },
              { dispatcher: storyDispatcher, spokes: 7 },
              { dispatcher: planningCheckpointDispatcher, spokes: 5 },
            ]
          : [];
      expect(tree.metrics.dispatcherCycles, tree.id).toEqual(expected);
    }
    expect(report.scorecard.metrics.dispatcherCycles).toEqual([
      { dispatcher: storyDispatcher, spokes: 2 },
      { dispatcher: storyDispatcher, spokes: 7 },
      { dispatcher: planningCheckpointDispatcher, spokes: 5 },
    ]);

    const core = report.trees[0]?.scorecard;
    const factory = report.trees[1]?.scorecard;
    expect(core).toBeDefined();
    expect(factory).toBeDefined();
    if (core === undefined || factory === undefined) {
      return;
    }

    // S0 acceptance anchor: 371 -> 380 files (the nine `engine/core/test`
    // files enter via include) and 1389 -> 1427 edges (their 38 test edges).
    // Production stays 271/1142 and core stays clean. pb1 adds one test edge
    // (the wait-events import in run-workflow.test.ts), so the total is 1428.
    // PB5 re-anchors 1428 -> 1430: the spawn primitive moves into the
    // agent-process family (one value edge replaced by two: the new module's own
    // spawn/termination imports and the door's edge to it) and
    // contracts/run-context now imports the one Event contract and the one
    // working-agent process contract instead of restating them (two type
    // edges). `scorecard.test.ts` pins the same production delta.
    // PD2 batch 2 (commit bcb5782) re-anchors 1430 -> 1426: four redundant
    // `export ... from` lines left `internal/authoring/authoring.ts` (three
    // type, one value). No file, declaration or runtime import moved.
    // PB8 (commit 36b8e78) adds a colocated test and two type edges: 1426 -> 1432
    // and 380/109 -> 381/110 files.
    // PB11 batch 4 removes one dead production type edge from the evidence door
    // (`internal/evidence/evidence.ts` no longer re-exports the contract type
    // block), so the total is 1431; 381/110/271 files are unchanged.
    // PB14 batch 5 removes eight dead production edges from six core doors plus
    // `contracts/agents/agent-adapter.types.ts` (642 value / 490 type), so the
    // total is 1423; 381/110/271 files and the 291 test edges are unchanged.
    // PB16 (commit 287322e) deletes the dead `cli-runtime/catalog` door and its
    // `provider-adapter.types.ts` and adds `providers/manifests/model-discovery.ts`
    // for the live discovery types: 381/271 -> 380/270 files and 1423 -> 1416;
    // that slice verified only `--check`.
    // PB17 batch 6 re-anchors 1416 -> 1409: seven dead core re-export edges
    // leave the `manifest-provider` door, `envelopes/envelopes.ts` and
    // `run-continuation/wait/wait.ts`. Files and the 291 test edges are
    // unchanged.
    // PB18 batch 8 re-anchors 1409 -> 1406: three dead core re-export edges
    // leave `custom-provider/custom-provider.ts` (its
    // `build-working-agent-args.js` edge), `run-store/lifecycle/lifecycle.ts`
    // (its `contracts/trailstep/trailstep.js` edge) and
    // `run-continuation/run-continuation.types.ts` (its duplicate type edge to
    // `step/step.js`). Files and the 291 test edges are unchanged.
    // W2-A (run-state consolidation) re-anchors 380/270/110 -> 386/275/111
    // files (the new contracts/run-state contract, internal/run-store/run-state
    // modules and one colocated test, minus the removed attempt-history.ts) and
    // 1406 -> 1453 edges (39 production plus 8 test edges from the new family).
    // W3-B (P1-B: scheduler truth / branch identity / wait-answer / lock-recheck)
    // re-anchors 1453 -> 1457 edges: one production value edge and three type
    // edges in the core run-state/replay family; files stay 386/275/111.
    // W4-B (P1-C: track.json/branches snapshots and their readers deleted;
    // run-state/tail module added) re-anchors 386/275/111 -> 389/276/113 files
    // and 1457 -> 1471 edges (seven production plus seven test edges).
    // W6-A (wait-artifacts seam + wait request writer) and W6-B (single
    // inventory reader / test kit) re-anchor 389/276/113 -> 392/277/115 files
    // and 1471 -> 1482 edges (nine production plus two test edges).
    // W8-A (CLI command helpers) and W8-B (T-3 strict promotion + T-3 test
    // repairs + N-5 fact declarations) re-anchor 1482 -> 1483 edges (one
    // production value edge; files stay 392/277/115).
    // FX1 (R1 run-state review fixes) re-anchors 1483 -> 1481 total edges
    // (three production edges removed; files stay 392/277/115).
    // Drain waves D1..D6 re-anchor 1481 -> 1482 total edges (one production
    // value edge: D4 core waits/agent retry/provider lookup imports
    // TRANSIENT_FAILURE_CODES for transient failure classification; files stay
    // 392/277/115).
    // FX4 (R5 review fixes: stale-reclaim retry + retry arithmetic) re-anchors
    // 1482 -> 1483 (one production edge; files stay 392/277/115).
    // Drain2 fix-now batch C1..C9 re-anchors files 392/277/115 ->
    // 393/277/116 (new `json/ajv-schema.test.ts`) and edges 1483 -> 1495 (one
    // production value edge plus test edges from the new and modified tests).
    // FX6/FX7 review fixes (D2 events-file containment edge) re-anchor 1495 ->
    // 1496 (one production value edge: `event-log.ts` imports
    // `resolveContainedRunArtifactPath`); files hold at 393/277/116.
    // DRAIN3 D1..D5 re-anchor 393/277/116 -> 394/277/117 files (D5 adds the
    // `manifest-working-output.test.ts` hook-extraction test) and 1496 -> 1501
    // edges (five production edges from D5's shared `writePromptRecord` /
    // `writeStepOutput` seams in `step-artifacts.ts`, plus D1's provider/config
    // import changes); test edges hold at 321.
    // DRAIN3 D7 (timing-test conversions) re-anchors 1501 -> 1502: the produced
    // parallel-track fixture moved to core/test and now imports the real event
    // constructor/append helper through `src/index.js` (+1 test import edge).
    // A17 PS-C1 (D13 surface lock) re-anchors 1502 -> 1521: core/src/api/authoring.ts
    // adds five production edges (two value, three type) behind the core-root
    // `authoring` namespace seam, and the consumer/test import rewrites add
    // fourteen test edges; files hold at 394/277/117.
    // A17 PS-R1/PS-R2 (step-phase walker, completed-history walk, the single
    // wait request/answer/event seam, and the PS-R2 review-fix containment
    // imports) re-anchor core files 394/277/117 -> 400/280/120 (+3 production
    // and +3 test files) and total edges 1521 -> 1576 (+55: production
    // 1181 -> 1223 including the three test-support files in the report tree's
    // analysis, test edges 340 -> 353).
    // A17 PS-R3 (single continuation-result shaping and prompt dispatch-mode
    // ownership) re-anchors core files 400/280/120 -> 403/281/122 (one new
    // production module `run-continuation/step/result-shaping.ts` plus two
    // colocated test files) and total edges 1576 -> 1589 (+10 production, +3
    // test: the shaping helper, dispatch selector, and replay-identity wiring);
    // the replay-matching unit test adds two more test edges, so the total is
    // 1591 (+10 production, +5 test).
    // A17 PS-R4 (single runtime-options carrier + root Workflow.retry)
    // re-anchors total edges 1591 -> 1587 (-4: seven production type imports
    // collapse onto the shared carrier type, offset by three test edges);
    // files hold at 403/281/122.
    // A17 PS-R5 (single run lifecycle/wait-state fold) re-anchors core files
    // 403/281/122 -> 405/283/122 (two production helper modules) and total
    // edges 1587 -> 1601 (+11 production: five value, six type, plus three
    // test-support/fixture-tree edges in the report analysis).
    // A17 PS-R5 review-fix re-anchors core total edges 1601 -> 1602 (+1 value:
    // wait-state imports the shared payloadString helper from branch-state);
    // files hold at 405/283/122. A17 PS-R6 consolidates the archive manifest
    // parser/path builders in artifacts/paths and delegates evidence/lifecycle/
    // summaries to them: total edges 1602 -> 1612 (+10 production: nine value,
    // one type); files hold at 405/283/122. A17 PS-R7 consolidates the event-line
    // guard in run-store/event-line.ts: files 405/283/122 ->
    // 407/284/123 (one production, one test file) and total edges 1612 -> 1618
    // (+five production, +one test edge). A17 PS-R8 deletes the duplicate core
    // manifest.ts front door: files 407/284/123 -> 406/283/123; total edges hold
    // at 1618 (one production value edge removed, one test edge added for the
    // failure-error import). A17 PS-R8 review-fix adds three test edges for the
    // abort/cancellation regression imports (working-agent and manifest-provider
    // test files): total edges 1618 -> 1621; files hold at 406/283/123. A17
    // PS-R9 imports the shared policy checks into config parsing and flattened-
    // config detection: total edges 1621 -> 1625 (+4 production value edges);
    // files hold at 406/283/123.
    // A17 PS-R10 adds the shared provider-hygiene vocabulary module plus its
    // colocated proof test and rewires four consumers: files 406/283/123 ->
    // 408/284/124 and total edges 1625 -> 1639 (+14: seven production and
    // seven test edges).
    // A17 PS-C6 adds the shared workflow-reference and watch-observation
    // modules plus their colocated tests, and reroutes MCP/CLI consumers:
    // files 408/284/124 -> 412/286/126 and total edges 1639 -> 1654. The A17
    // post-review fix shares the run-context branch-state scope helper between
    // branch-runner and the single-continuation handoff: total edges 1654 ->
    // 1656 (+2 production value edges; files hold).
    // Re-anchor deliberately when a later slice changes the tree; do not widen
    // silently.
    expect(core.files).toEqual({ total: 412, production: 286, tests: 126, components: 0 });
    expect(core.edges.total).toBe(1656);
    expect(core.strictViolations).toBe(0);
    expect(core.gate).toBe("block");

    // S2 gives the checker's own tree the same structural guarantees as core:
    // it is now a blocking tree and its strict set must stay at zero. Re-anchor
    // deliberately when a later slice changes the tree; do not widen silently.
    // S4 adds the repo-level G9 model under `arch/rules/rule-structure/package`
    // (five production files plus its unit test), the CLI verdict helper, and
    // one engine door export, so the checker's own tree grows by seven files
    // while staying strict-clean. S5 adds the dependency-ladder pin: one test
    // file and one test edge. D2 splits `arch/trees.ts` into the `arch/trees/`
    // band (door plus six owner files), so the tree gains six production files
    // and the band's internal edges; the count is the split, not new behavior.
    // PF2 adds the policy content pin as one colocated test file and its two
    // test edges (to `manifest.ts` and the `trees.ts` door): 104/72/32 ->
    // 105/72/33 and 282 -> 284. PF3 adds the ratchet module and its table
    // test: 105/72/33 -> 107/73/34 and 284 -> 293 (four production edges from
    // the new module and its dispatch, two from `verdicts.ts` taking the
    // check-mode diagnostic renderer to stay under the file-length cap — the
    // rules door and the report type — plus the test's three). PF4 wires the
    // manifest validator into CLI startup: 293 -> 294 (the validation door
    // edge) and adds the repo-shape guard test and its two edges (arch door
    // and repo): 107/73/34 -> 108/73/35 and 294 -> 296. PF8 widens the guards
    // to take module specifiers from the canonical engine collector, so the
    // same guard test gains one edge (repo -> engine door): 296 -> 297. No
    // analyzed file is added; strict stays 0.
    // PF9 S2 adds the component parser module (`engine/graph/component-parser.ts`)
    // and the coverage guard's `treeManifest` door import: 108/73/35 ->
    // 109/74/35 and 297 -> 301 (the parser's two imports, its one importer, and
    // the coverage edge). PA1 adds V-6b's detector (`arch/rules/rule-declaration/
    // rule-door.ts`) and its door export: 109/74/35 -> 110/75/35 and 301 -> 305
    // (three engine/manifest/kernel imports plus the declaration door's
    // re-export). PA3 adds the public-surface capability
    // (`dead-code/public-surface/` with its door, discovery and closure) plus
    // its colocated test, and V-6b's declaration-level chain walk
    // (`rule-declaration/door-chain/`): 123/82/41 -> 128/86/42 and 338 -> 348
    // (the new capability's internal edges, `run.ts` importing the door, the
    // chain walk, and both test files' imports). Strict stays 0; components
    // stay 0 (no `.svelte` in the checker). PA5 adds N-3: the concept roster
    // (`arch/trees/concept-roster.ts`), the rule
    // (`arch/rules/rule-declaration/rule-concept.ts`) and its colocated test,
    // so 128/86/42 -> 131/88/43 and 348 -> 357 (the roster's type import, its
    // re-export through the trees door, core-trees' import, the rule's three
    // engine/manifest/kernel imports, and the test's two). PA6 adds N-4: the
    // lexicon lives inside `concept-roster.ts` and the rule inside
    // `rule-naming.ts` (the `trees/` and `rule-declaration/` folders are both at
    // their G5 width gate), plus the validation module, the lexicon fixtures
    // module and two colocated tests: 131/88/43 -> 135/90/45 and 357 -> 371 (the
    // fixtures/validation imports, `manifest-tree-validation`'s validator edge,
    // the door re-exports, the two new tests' imports, and the roster test's
    // `FolderLexicon` type import). PD1 adds the placement counters inside
    // `arch/rules/pipeline/`: 135/90/45 -> 136/91/45 and 371 -> 377 (the module's
    // six imports: typescript, the engine door, the manifest, the kernel door,
    // the declaration door, and the pipeline's read seam) and its colocated
    // test: 136/91/45 -> 137/91/46 and 377 -> 381 (the test's four imports:
    // the engine door, the manifest type, the shared fixture door and the
    // module under test).
    // PB9 (commit 40c1aa5, a sibling slice that landed mid-PB10) adds the
    // create-flows routing module and its test to the aggregate only; this
    // tree's pin is unaffected by it.
    // PB10 adds the repo-shape violation record (`repo/shape-violation.ts`) and
    // its two type imports from the tsconfig and export-surface guards, plus the
    // package rule's import of the engine's `CollectedSpecifier`: 137/91/46 ->
    // 138/92/46 and 381 -> 384.
    // PB21 adds the public-surface supplement table (`supplements.ts`) and the
    // module-shape helper (`closure/module-shape.ts`) for the dead-code lane:
    // files 138/92/46 -> 140/94/46 and edges 382 -> 387 (the two new modules'
    // imports plus the supplement table's test import).
    // W1-A adds the T-3/T-4 rule module, its colocated test, and the fixture
    // pair module the shared fixture table spreads in (the existing table was
    // at the file-line budget): files 140/94/46 -> 143/96/47 and edges 387 ->
    // 395 (the rule's five imports — path, typescript, the engine door, the
    // manifest type and the kernel door — its test's three, the fixture
    // module's one type import plus the table's import of it, and the
    // rule-tests door's re-export).
    // W3-C (charter P3-D) adds N-5's rule module, its fixtures module
    // (`rule-declaration/rule-facts.ts`, `shared/facts-fixtures.ts`), the fact
    // validator (`validation/fact-validation.ts`) and one colocated test:
    // files 143/96/47 -> 147/99/48.
    // W6-B (single inventory reader / test kit) re-anchors 147/99/48 ->
    // 148/99/49 files (one net test file) and its edges.
    expect(factory.files).toEqual({ total: 148, production: 99, tests: 49, components: 0 });
    // PB13 lands the type-distinction rosters: the three tree bodies import
    // their roster from `concept-roster.ts` (cli-tree, create-flows-tree,
    // report-trees) and `resolve-specifiers.ts` projects `AdapterSpec` from
    // the engine's `EngineLanguageAdapter`, so 384 -> 388 (four production
    // edges: three value roster imports and one type projection). Files stay
    // 138, tests stay 46, strict stays 0.
    // PB19 batch 9 re-anchors 388 -> 386: removing the dead `CLI_TREE` and
    // concept-roster re-export blocks from the `trees/trees.ts` door drops its
    // edges to `cli-tree.ts` and `concept-roster.ts`. Files stay 138, tests
    // stay 46, strict stays 0.
    // PB19 batch 10 re-anchors 386 -> 382: removing dead re-export specifiers
    // empties the fixture-harness and summarize type blocks in
    // `engine/engine.ts`, and the lexicon and tree-validation blocks in
    // `validation/validation.ts`, dropping four edges (two per door). Files
    // stay 138, tests stay 46, strict stays 0.
    // W3-C adds eleven edges for the new rule/validator modules and fixture
    // table imports: 395 -> 406.
    // W6-B (single inventory reader / test kit) re-anchors 406 -> 407.
    // Drain waves D1..D6 re-anchor 407 -> 408 (one test edge: D3 arch checker
    // ratchet/G1 test coverage imports the manifest/G1 policy helpers).
    // Drain2 fix-now batch C3 (arch checker) re-anchors 408 -> 410 (two edges
    // from the checker's modified modules and tests); files hold at 148/99/49.
    // A17 PS-C7 (workspace layout single source) re-anchors 410 -> 423: the
    // factory-arch tree now consumes the shared workspace-layout reader from
    // coverage, report trees, ratchet, manifest policy paths, dead-code
    // discovery and the repo guards; files hold at 148/99/49, strict stays 0.
    expect(factory.edges.total).toBe(423);
    expect(factory.strictViolations).toBe(0);
    expect(factory.gate).toBe("block");

    // S3 anchor: the generated package trees started as report trees; PF12
    // promotes the last of them, so every tree is blocking now. The counts are
    // the measured tree sizes; strict findings are visible debt, never a
    // failure.
    // Re-anchor deliberately when a later slice changes a package tree. The
    // first per-tree migration (provider-pi) already ran: its sessions/ front
    // door took the tree to strict 0 and promoted it to block, so the next
    // slice re-anchors these numbers rather than "fixing" them.
    //
    // Per-tree migration 2 (dashboard) adds the events/ and server/ front doors
    // and reroutes the reach-ins through them: files 17 -> 19 (two doors) and
    // edges 15 -> 20 (each door's re-export edges) while strict 4 -> 0. PF12
    // promotes dashboard: PF9 S2 made the `.svelte` SFC a declared component
    // node, so `src/main.ts` -> `./App.svelte` is a recorded component import
    // and the tree reports 0 resolution errors. The language-adapter slice the
    // old `report` hold waited on has landed, so the tree joins the blocking
    // gate at strict 0.
    //
    // Per-tree migration 3 (sub-agents) adds the delegate/ and
    // delegate-parallel/ front doors and reroutes the six reach-ins through
    // them: files 12 -> 14 (two doors) and edges 20 -> 24 (each door's re-export
    // edges) while strict 9 -> 0, so the tree joins the blocking gate. Its
    // report has 0 resolution errors, so no recorded non-TS edge keeps it in
    // report; dashboard's SFC import held it back only until its adapter
    // landed, and PF12 promoted it on the same evidence.
    // cli package-shape migration C1: `internals/` becomes the `internal/`
    // capability-band tree and the command framework splits into a rank-0
    // `command-contract/` and the composition-only `commands/registry/`, so the
    // single owner-folder cycle disappears (G1 1 -> 0) and the contract is a
    // leaf. Two contract-owned type families move in beside it (files 229 ->
    // 231, edges 655 -> 661) and M-6 becomes live on the renamed folder with its
    // five ambient reads threaded out (M-6 5 -> 0). Strict 309 -> 204: the old
    // contract reach-ins collapse while new V-6 findings appear on folders whose
    // doors are slice C2's job. Re-anchor deliberately; do not widen silently.
    //
    // cli package-shape migration C2a: the six over-wide command/capability
    // folders split on their decision seams, the three `record-utils.ts` copies
    // collapse into one `internal/project/config/records.ts`, and the shared run
    // input/observation helpers move to their nearest common ancestor (files
    // 231 -> 229: one new owner file replaces three copies; edges 661 -> 660).
    // G5 4 -> 0 and V-4 1 -> 0 are the slice's wins. Strict 204 -> 244 is the
    // new C2b door debt (V-6 33 -> 39, G8 156 -> 186, G4 10 -> 14) plus five new
    // G1 parent <-> child cycles. Doors cannot clear those cycles: each nested
    // folder imports parent implementations while the parent imports the child's
    // shared shapes or composition, so C2b must move the shared shape down (or
    // accept the debt); rerouting alone cannot break an owner-folder cycle.
    // Re-anchor deliberately; do not widen silently.
    // cli package-shape migration C2b: the five parent <-> child cycles C2a
    // introduced are removed by de-nesting each owner folder into a band of
    // leaf folders, moving the shared shapes DOWN into the leaf that owns them
    // (the MCP launch/spawn shapes into invocation, the two run-input shapes
    // into input/, the agent-entry and provider-package domain shapes with
    // their capabilities, the add source/registration shapes with their
    // leaves). G1 5 -> 0 is the slice's headline, and it holds because no
    // folder's direct files import its own sub-folders. Every new leaf gets its
    // `<leaf>.ts` door derived from its actual outside callers, so the reach-in
    // debt falls as well: V-6 39 -> 29, G8 186 -> 146, G4 14 -> 9. Strict
    // 244 -> 184; files 229 -> 248 and edges 660 -> 681 are the fourteen new
    // doors plus the split `.types.ts` files. Re-anchor deliberately; do not
    // widen silently.
    // cli package-shape migration C2a+C2b blocking-fix pass: the duplicate
    // `ProviderReferrer` private copy is removed, the dead `AddRegistryTarget`
    // re-export and the MCP registration door's test-only exports are deleted,
    // and the providers scope guard is shared through the listing door. Four
    // re-export edges go and two imports arrive (the guard and the colocated
    // test's direct type import): edges 681 -> 679; files 248 and strict 184
    // hold. Re-anchor deliberately; do not widen silently.
    // cli package-shape migration C3: every owner folder with direct
    // production files now has its `<folder>.ts` front door (28 doors plus
    // `test-support.ts`; five
    // of the six pre-existing doors extended, the sixth — workflows/registry —
    // already exported every name its callers need) and all 146 cross-folder
    // production reach-ins are rerouted through them: V-6 29 -> 0 and G8 146 ->
    // 0, which also clears the
    // four door-clearable G4 containers (command-contract, observe,
    // workflows/reference, workflows/registry), so G4 9 -> 5. The five
    // remaining G4s are band containers (agents, packages, project, workflows,
    // commands/integrations) whose children are the real owners; they clear in
    // the rank slice when those containers become declared rank groups, not by
    // adding a parent barrel. The same slice removes the three contract-owned
    // shape re-exports that still gave `TrailStepDeprecationEntry`,
    // `SkillsCliResolver` and `SkillsCliProcessRunner` a second public path
    // (S-7). Strict 184 -> 5; files 248 -> 277 is the 29 new doors and edges
    // 679 -> 707 is their re-export surface. Re-anchor deliberately; do not
    // widen silently.
    // cli package-shape migration C4: `src/index.ts` becomes a table of contents
    // (shebang, one import, one export clause per api seam, `void runIfMain()`), the public
    // surface moves to eight `api/<owner>.ts` seams, and the executable entry
    // moves to the `invocation/` composition root with `ambient.ts` as its one
    // ambient boundary. Files 277 -> 289 and edges 707 -> 731 are those twelve
    // files and their re-export edges. Strict 5 -> 6 is one NEW finding, and it
    // is structural, not a regression the slice could avoid: `api/` and
    // `invocation/` are now two direct children of `src` that import into
    // `internal/` (before, only `index.ts` did), so G4 flags `internal` itself
    // as a private-helper shared by two sibling areas. No pre-existing
    // diagnostic changed: the five band G4s (agents, commands/integrations,
    // packages, project, workflows) keep their exact counts and membership.
    // Clearing the sixth needs the same treatment as the other five — a
    // declared rank group in the rank slice — or a parent `internal/` barrel,
    // which C3 already rejected. Re-anchor deliberately; do not widen silently.
    // cli package-shape migration C5: the capability bands become declared rank
    // groups (`command-contract` 0 through `registry` 6, plus the unranked
    // `input`/`observe`/`test-support` leaves), so every container the six G4s
    // named moves out of G4's scope: G4 6 -> 0. Files 289 and edges 731 do not
    // move — ranks are manifest data, not source. Strict 6 -> 5 is those six
    // cleared against three group-level findings the single `src` group could
    // not express: G1 1 is the measured `packages`/`workflows` cycle (providers
    // reads `WorkflowRegistryScope` from `workflows/registry`; `workflows/packages`
    // installs through `packages/installer`), G2 2 is that same pair pointing
    // upward inside rank 2's docGroup order, and T-2 2 are colocated tests that
    // now span two groups. A shared rank is not a legal peer edge in this
    // engine, so none of the three is fixable by manifest data: the next slice
    // breaks the cycle and moves the two tests, and strict 0 is its target.
    // Re-anchor deliberately; do not widen silently.
    // cli package-shape migration C6: the rank findings C5 surfaced are closed by
    // moving shape, not by re-ranking. The registry's five-name vocabulary module
    // (a leaf that declares types and imports nothing) becomes the rank-0
    // `workflow-vocabulary` capability with its own door, the registry door stops
    // re-exporting those names, and 35 consumers import them from the vocabulary
    // door instead. That removes `packages → workflows` entirely: G1 1 -> 0 (the
    // `packages`/`workflows` group SCC is gone), G2 2 -> 0 (no upward edge left),
    // G4 stays 0, and the ladder becomes the eight layers the slice names
    // (`packages` 2, `workflows` 3, the vocabulary sharing rank 0 with
    // `command-contract`). The two cross-cutting tests move to
    // `engine/cli/test/` (T-2 2 -> 0), which is why the tree gains
    // `include: ["test/**/*.ts"]`: the analyzed set must keep them. Strict 5 -> 0
    // is the acceptance criterion.
    // Files 289 -> 290 is the new vocabulary door (the moved type module is a
    // rename, the two tests are moves; neither changes the count). Edges
    // 731 -> 748 is structural, not drift — a statement counts once per import, so
    // the vocabulary reroute is: removed 20 statements (18 that pointed at the
    // registry door for a vocabulary type — 17 whole `import type` statements plus
    // `resolution.ts`'s — and the registry door's own two statements to the moved
    // type module), added 37 (36 to the vocabulary door: the 35 consumers plus
    // `registry.ts`, and the door's own statement to its type module).
    // 731 - 20 + 37 = 748. The two test moves remove and re-add the same eight
    // statements, so they contribute nothing. No rule fires on any of it.
    // Re-anchor deliberately; do not widen silently.
    // create-flows A1 (architecture-charter shape ownership): the eight step
    // folders were one owner-folder SCC because every closing edge was either a
    // step importing the *next* step's input shape or the 523-line catch-all
    // `inventory/types.ts`. The slice moves the thirteen pipeline I/O shapes to
    // `shared/step-io.types.ts` and splits `inventory/types.ts` by question
    // (`inventory/inventory.ts` for the inventory itself, `shared/coverage.ts`
    // for the denominator, `shared/render.ts` for its two renderers). Files
    // 136 -> 138 is the split minus the deleted catch-all: +`shared/coverage.ts`,
    // +`shared/step-io.types.ts`, +`inventory/inventory.ts`, -`inventory/types.ts`,
    // and the coverage test follows its unit to `shared/coverage.test.ts`.
    // Edges 406 -> 408: the same statements rerouted to the three new owners.
    // Strict 258 -> 250 is G1 3 -> 2 (the charter SCC is gone; the two
    // feature-implementation cycles stay for A2), G4 20 -> 14, N-1 2 -> 1
    // (`inventory/types.ts` deleted; `src/shared/constants.ts` stays for A2),
    // V-6 35 -> 34 (`inventory/` now carries its own `inventory.ts` door), all
    // against G8 194 -> 195: the two new `shared/` modules have no `shared.ts`
    // door yet, which is A3's bill and is expected to rise, not drift.
    // Re-anchor deliberately; do not widen silently.
    // create-flows A2 (the misplaced helper, the catch-all constants, the
    // repeated prefix): three mechanical path moves. `commit-reviewed-story/
    // run-git.ts` becomes `feature-implementation/shared/git.ts`; the four
    // sibling importers now point at their common ancestor, which also clears
    // S-9 because `shared/` holds a file instead of only `story/`. The
    // catch-all `src/shared/constants.ts` splits by question into
    // `story-format.ts` and `review-limits.ts` (N-1), and the six
    // `story-router/router-*.ts` drop the prefix the folder already states
    // (V-4; the type module keeps the family suffix as `router.types.ts`).
    // Files 138 -> 139 is the constants split's net +1; edges stay 408 because
    // each importer's single statement reroutes to the new owner. Strict
    // 250 -> 248 is V-4 1 -> 0, S-9 1 -> 0, N-1 1 -> 0, G4 14 -> 13
    // (`commit-reviewed-story` stops being a four-sibling helper), V-6 34 -> 35
    // (`feature-implementation/shared` now holds a file, so it needs a door of
    // its own until A3; `shared/story` keeps its own door bill) and
    // T-1 0 -> 1 (`architecture-charter/shared/replay.test.ts` now resolves by
    // basename to the renamed `story-router/replay.ts`; a gate collision for A3
    // to rule on, not a colocated-test defect introduced here). G1 stays 2: the
    // two feature-implementation retry-loop cycles are deliberately A3's.
    // Re-anchor deliberately; do not widen silently.
    // create-flows A3 (the story pipeline's cross-step output shapes, and A2's
    // basename collision): the four `<X>Output` shapes that later `prompt.ts`
    // files imported move to `shared/step-io.types.ts`, with the
    // `ValidationCommandResult` that `ValidateStoryOutput` carries. Files
    // 139 -> 140 is the new module. Edges 408 -> 409 is the reroute: 13
    // cross-folder type statements removed, 14 statements added to the shared
    // module, and no `prompt.ts` loses the statement that still carries its
    // `jsonSchema` value. Strict 248 -> 247 is T-1 1 -> 0
    // (`architecture-charter/shared/replay.test.ts` becomes
    // `recorded-fixtures.test.ts`, named for the recorded payloads it replays)
    // and G4 13 -> 12 (`explore-story` stops being a shared private helper)
    // against G8 195 -> 196: the new family module has no `shared.ts` door, so
    // its 14 outside importers replace the 13 that `explore-story`,
    // `write-red-tests`, `implement-green` and `validate-story` used to collect.
    // G1 stays 2: the dispatcher cycle shrinks from 10 owner folders to 9 (the
    // 10 minus `explore-story`, which points at `story-router` without a return
    // path), and the 7 `await import("../story-router/step.js")` sites inside it
    // are the next slice's declared-dispatcher allowance, not this slice's edge
    // to remove. V-6 35 and G5 2 are untouched.
    // Re-anchor deliberately; do not widen silently.
    // create-flows A4 (both systems banded to the width gate): structure only —
    // folders move one level deeper and every relative specifier is recomputed,
    // but no file gains or loses a statement. `architecture-charter/` becomes
    // `workflow.ts + steps/{approval,discover,draft,inventory,recon,render,
    // research,review} + shared/` (10 -> 3 logical children) and
    // `feature-implementation/` becomes `steps/{bootstrap,strategy,story,
    // review} + prompts/ + shared/` (21 -> 2 counted children, 3 on disk: the
    // `prompts/` folder holds only Markdown, so it is not a graph node). Files
    // stay 140 and edges stay 409 — a move is not a module. Strict 247 -> 244 is
    // G5 2 -> 0 (both systems now fit the 8-child owner gate; the widest
    // remaining create-flows folder is `architecture-charter/shared` at 8) and
    // G4 12 -> 11: `research` clears because its two importers were `recon` and
    // the composition root, which are no longer direct children of the same
    // parent once `steps/` is that parent, while the new band folders
    // `steps/review` and `steps/story` collect sibling reach-ins of their own.
    // G1 stays 2 (the same two owner-folder cycles, new paths) until the
    // declared-dispatcher allowance lands; G8 196 and V-6 35 are unchanged
    // because a band folder holds no direct production files and no importer
    // changed count.
    // Re-anchor deliberately; do not widen silently.
    // create-flows A5 (front doors and reroutes): 31 folder doors (30 new plus
    // the extended `architecture-charter/steps/inventory` door) and the three
    // workflow front doors renamed from `workflow.ts` to `<system>.ts`, with
    // every production reach-in rerouted through its owner's door. Files
    // 140 -> 170 is the 30 new doors. Edges 409 -> 430: the doors add their
    // re-export statements (split by type/value), while the import organiser
    // coalesces an importer's old sibling specifiers into one statement once
    // they all resolve to the same door. Strict 244 -> 7 came in two steps: the
    // door reroutes took it to 8, then `shared/fixtures.ts` moved to
    // `mountains/flows/test/fixtures/architecture-charter/fixtures.ts` (recorded test data is not rank-0
    // vocabulary, so moving it out of the vocabulary folder was the remedy
    // rather than a manifest or width change) and `architecture-charter/shared`
    // fell back from 9 to its 8 logical children, clearing that G5. The move
    // exposed a G8 reach-in from the new location into `shared/schemas.ts`; that
    // type now comes through the `shared.ts` door, which re-exports it. The
    // residue is reported, not widened: G1 2 (the declared-dispatcher owner-folder
    // cycles, unchanged), G4 3 (the `feature-implementation` container and its
    // `steps/{review,story}` bands, where a parent barrel is not the remedy), and
    // V-6 2 (`explore-story` and `implement-story` are dead step factories with
    // no consumer, so a padding door is refused pending a wire-or-delete
    // decision). Re-anchor deliberately; do not widen silently.
    // create-flows A6 (declared story dispatcher and the five-layer rank ladder):
    // manifest data only. Declaring `story-router` turns the 9-folder story
    // cycle into an accepted construct, and the eight rank groups at
    // `shared` 0, `story`+`review` 1, `strategy` 2, `bootstrap` 3 and the three
    // systems 4 move the three band containers out of G4's scope because
    // `feature-implementation` stays a plain folder (its parent `src` is outside
    // every group). Files 170 and edges 430 do not move. Strict 7 -> 3 is
    // G1 2 -> 1 (the residual strategy loop, five folders) and G4 3 -> 0, with
    // V-6 2 untouched (`explore-story`, `implement-story`). The dispatcher
    // metric splits the accepted cycle by G1's two views: 2 group spokes plus 7
    // owner spokes = the 9 folders the declaration covers.
    // Re-anchor deliberately; do not widen silently.
    const packageCounts = report.trees.slice(2).map((tree) => ({
      id: tree.tree.id,
      files: tree.scorecard.files.total,
      edges: tree.scorecard.edges.total,
      strict: tree.scorecard.strictViolations,
    }));
    // create-flows PF5 adds `planning-checkpoint/route-failed-review.ts` and
    // its behaviour test (files 170 -> 172, edges 430 -> 444: seven production
    // import statements and seven test ones), reroutes the review step's retry
    // through the checkpoint door, and declares the second dispatcher. G1 1 ->
    // 0 leaves strict 3 -> 2 (the two dead-step V-6s). PF6 removes the dead
    // steps: commit 1 deletes `implement-story` (files 172 -> 170, production
    // 130 -> 128; edges 444 -> 436 for its two source modules) and moves its
    // contract test to `shared/story/`, so the test count stays 42. V-6 2 -> 1
    // leaves create-flows strict 2 -> 1. Commit 2 deletes `explore-story`
    // (files 170 -> 167, production 128 -> 126, tests 42 -> 41; edges 436 ->
    // 424 for its prompt, step and prompt test), and V-6 1 -> 0 leaves
    // create-flows strict 1 -> 0. The V-6 residue is now empty by deletion, not
    // by a padding door: no front door was added for either removed factory.
    // PB9 (commit 40c1aa5) declares and proves create-flows' workflow routing
    // after this pin was last anchored: files 167 -> 169 (the `workflows`
    // manifest and its routing test) and edges 424 -> 429 (the test's imports),
    // so the tree is re-anchored here rather than in a second commit.
    // PB11 batch 4 re-anchors 429 -> 428: the dead `refs` re-export block left
    // `shared/architecture-context/architecture-context.ts`, collapsing the
    // door's last edge to `refs.ts`; every live name still comes from that
    // sibling directly. Files stay 169.
    // W4-C (config transaction) adds `project/config/scopes.ts`,
    // `project/config/transaction.ts` and `transaction.test.ts`: cli files
    // 290 -> 293 and edges 749 -> 765.
    // W6-A/W6-B plus the concurrent working-tree CLI scope changes re-anchor
    // cli 293/765 -> 291/797 (two files removed, one production and one test
    // file; 32 edges added).
    // W8-A (CLI command helpers: shared flag parser and atomic writer, dead
    // wait-run helper deletion) and its command-registry placement test
    // re-anchor cli 291/797 -> 291/821 (24 import edges added; files stay).
    // FX1 re-anchors the cli package alongside the concurrent CLI working-tree
    // changes: 821 -> 824 edges (three import edges; files stay 291).
    // Drain waves D1..D6 re-anchor cli 824 -> 825 (D6 CLI open/update adds one
    // import edge; files stay 291).
    // Drain2 fix-now batch C2/C5 (CLI parts A/B) re-anchor cli 825 -> 830 (five
    // import edges; files stay 291, strict stays 0). FX6/FX7 review fixes (CLI
    // update/agents/storage fixes) re-anchor cli 830 -> 832 (two import edges;
    // files stay 291, strict stays 0). DRAIN3 D2 (CLI sweep fixes, dead package
    // manifest parser removed) re-anchors cli 832 -> 831; files stay 291.
    // FX8 (R9 review fixes: entrypoint fallback unified, registration env merge)
    // re-anchors cli 831 -> 832; files stay 291. A17 PS-R8 deletes the CLI's
    // duplicate partial legacy manifest parser: files 291 -> 290 and edges
    // 832 -> 828 (its imports plus the local parser edge and duplicate core
    // parser shape wiring removed, new core registration seam import added).
    // A17 PS-C2 adds the shared project-scope location helper import and two
    // CLI tests (project-scope source guard + generated-skill-warning): files
    // 290 -> 292 and edges 828 -> 841 (13 repo import edges).
    // A17 PS-C3 adds the command-contract catalog module and routes command
    // consumers through the command-contract front door: files 292 -> 293 and
    // edges 841 -> 815 (direct catalog reach-throughs collapse into existing
    // front-door edges; strict stays 0).
    // A17 PS-C4 adds shared recommended-config/record-helper imports and the
    // recommended-config test: files 293 -> 294 and edges 815 -> 828; strict
    // stays 0. A17 PS-C5 moves the package-install kernel helpers (root,
    // listing, snapshot/rollback, installed-package path) into the installer
    // owner folder and reroutes callers: files stay 294, edges 828 -> 830;
    // strict stays 0. The PS-C5 review-fix propagates homeDir through the add
    // precheck, routes installed-package path joins through the kernel helper,
    // adds kernel package-name listing and provider/init install rollback; no
    // new import edges, so files hold at 294 and edges hold at 830. The PS-C5
    // second review-fix routes config-writes package.json joins through the
    // installed-package path helper, adding one CLI import edge: files hold at
    // 294 and edges 830 -> 831; strict stays 0.
    expect(packageCounts).toEqual([
      { id: "authoring", files: 7, edges: 10, strict: 0 },
      { id: "cli", files: 293, edges: 830, strict: 0 },
      // PB13 aliases the publish step's result to the shared workflow-output
      // contract, so `steps/approval/publish.ts` imports the shared door:
      // 428 -> 429. Files stay 169.
      // W0-B adds the review-schema test for the new `testAudit` contract:
      // files 169 -> 170 and edges 429 -> 430 (its import of the review schema).
      // W3-C (charter facts/ruleHomes) adds two test imports in create-flows
      // (coverage.test.ts and references.test.ts): edges 430 -> 432; files stay 170.
      // Drain waves D1..D6 re-anchor create-flows: D2 charter replay+publish
      // and D5 feature flows blocked-story recovery + validation + PR step add
      // the PR-step test file and eight test/production edges: 170/432 ->
      // 171/440. FX5 (R6 review fixes) adds two test edges: 440 -> 442.
      // Drain2 fix-now batch C6/C7 (create-flows) deletes
      // `shared/story/story-contract.test.ts` and adjusts imports: files
      // 171 -> 170, edges 442 -> 443; strict stays 0. DRAIN3 D4 deletes the
      // unused inventory `discover.ts` production module and its test:
      // 170/443 -> 168/441; strict stays 0; phase 5 moved the tree to `flows`.
      { id: "flows", files: 168, edges: 441, strict: 0 },
      // PF9 S2 makes the dashboard's `.svelte` SFC a component node: files
      // 19 -> 20 (one component) and edges 20 -> 23 (main.ts -> App.svelte,
      // App.svelte -> events/events, App.svelte -> server/server). Production
      // and test counts do not move; the component is its own collection.
      // PB14 batch 5 re-anchors dashboard 23 -> 22: the dead `./events`
      // re-export block left `server/server.ts`, so the door no longer reaches
      // `server/events.ts`; `./runs` (DashboardRunSummary) and `./vite-plugin`
      // (trailstepDashboardPlugin) stay.
      { id: "dashboard", files: 20, edges: 22, strict: 0 },
      // pb2 adds the MCP input-transport test: files 19 -> 20 and edges
      // 27 -> 28 (its import of the run-workflow tool). FX6/FX7 review fixes
      // (MCP reserved-name constants) re-anchor mcp 28 -> 29 (one production
      // import edge; files stay 20, strict stays 0).
      { id: "mcp", files: 20, edges: 37, strict: 0 },
      { id: "provider-claude", files: 2, edges: 1, strict: 0 },
      { id: "provider-codex", files: 2, edges: 1, strict: 0 },
      { id: "provider-gemini", files: 2, edges: 1, strict: 0 },
      { id: "provider-pi", files: 10, edges: 19, strict: 0 },
      // PB7 declares routing: files 14 -> 16 (the manifest and its colocated
      // test) and edges 24 -> 28 (the test's four imports).
      // PB17 batch 6 re-anchors 28 -> 26: the dead type re-export blocks left
      // `delegate/workflow.ts` and `delegate-parallel/workflow.ts`, so neither
      // door reaches `schema.ts` for those types any more; every removed name is
      // still declared in `schema.ts` and imported there by its real consumer.
      // Files stay 16.
      { id: "sub-agents", files: 16, edges: 26, strict: 0 },
      // A17 PS-C1 adds the trailtest export-surface test and its one import
      // edge to the package index: edges 8 -> 9; files hold at 7.
      // A17 PS-R11 adds the shared provider contract helper
      // (`src/provider-contract.ts`) plus its `@trailstep/core` import edge:
      // files 7 -> 8, edges 9 -> 10; strict stays 0. A17 PS-R13 adds the
      // shared step-id scanner module and its seeded test: files 8 -> 10,
      // edges 10 -> 13; strict stays 0.
      { id: "trailtest", files: 10, edges: 13, strict: 0 },
      // Phase 5 adds the deprecated @trailstep/create-flows alias package
      // tree (one production re-export module, one colocated test, one test import).
      { id: "create-flows", files: 2, edges: 1, strict: 0 },
    ]);

    // The analyzed set per tree, literal and measured at this commit. Each
    // column catches a different widening: `total` catches `include`,
    // `sourceOutOfScope` and `exclude` narrowing plus whole-file moves; the
    // `production`/`tests` split catches a reclassification (counting a test as
    // production would hide T-1/T-2 evidence); `resolutionErrors` catches a
    // resolver change that stops seeing an edge, which silently removes the
    // rules' evidence for that import. Re-anchor deliberately, never by
    // shrinking a tree.
    const analyzedSet = report.trees.map((tree) => ({
      id: tree.tree.id,
      files: tree.scorecard.files,
      recordedImports: tree.scorecard.recordedImports,
      parseErrors: tree.scorecard.parseErrors,
      resolutionErrors: tree.scorecard.resolutionErrors,
    }));
    expect(analyzedSet).toEqual([
      {
        // W4-B (P1-C: track.json/branches snapshots and their readers deleted;
        // run-state/tail module added): 386/275/111 -> 389/276/113 files.
        // W6-A/W6-B add two production files and two tests: 392/277/115.
        // Drain2 fix-now batch C1..C9 adds `json/ajv-schema.test.ts`:
        // 393/277/116 files. DRAIN3 D5 adds `manifest-working-output.test.ts`:
        // 394/277/117 files. A17 PS-R1/PS-R2 re-anchor 394/277/117 ->
        // 400/280/120 files (three production + three test files). A17 PS-R3
        // re-anchors 400/280/120 -> 403/281/122 files (one production
        // result-shaping module + two colocated test files). A17 PS-R5
        // re-anchors 403/281/122 -> 405/283/122 files (wait-state and
        // branch-state helper modules). A17 PS-R7 adds the shared event-line
        // guard module and its colocated test: 407/284/123 files. A17 PS-R8
        // deletes the duplicate core manifest.ts front door: 406/283/123 files.
        // A17 PS-R10 adds the shared provider-hygiene vocabulary module and
        // its colocated proof test: 408/284/124 files. A17 PS-C6 adds the
        // shared workflow-reference and watch-observation modules plus their
        // colocated tests: 412/286/126 files.
        id: "core",
        files: { total: 412, production: 286, tests: 126, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "factory-arch",
        files: { total: 148, production: 99, tests: 49, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "authoring",
        files: { total: 7, production: 2, tests: 5, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        // W4-C (config transaction) adds scopes.ts, transaction.ts and
        // transaction.test.ts: 290/209/81 -> 293/211/82 files.
        // W6-A/W6-B plus the concurrent working-tree CLI scope changes re-anchor
        // 293/211/82 -> 291/210/81 files. A17 PS-R8 deletes the duplicate
        // partial legacy manifest parser: 290/209/81 files. A17 PS-C2 adds two
        // CLI tests: 290/209/81 -> 292/209/83 files. A17 PS-C3 adds one
        // production command-catalog module: 292/209/83 -> 293/210/83 files.
        // A17 PS-C4 adds the shared recommended-config diff/helper tests:
        // 293/210/83 -> 294/210/84 files. A17 PS-C6 routes direct-ref
        // detection through core and deletes the CLI leaf: 293/209/84 files.
        id: "cli",
        files: { total: 293, production: 209, tests: 84, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        // Drain waves D2/D5 add the PR-step test file: 170/127/43 ->
        // 171/127/44 files.
        // Drain2 fix-now batch C6/C7 deletes `story-contract.test.ts`:
        // 170/127/43 files. DRAIN3 D4 deletes the inventory `discover.ts` and
        // `discover.test.ts` pair: 168/126/42 files.
        id: "flows",
        files: { total: 168, production: 126, tests: 42, components: 0 },
        recordedImports: { total: 10, asset: 10, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "dashboard",
        files: { total: 20, production: 11, tests: 8, components: 1 },
        recordedImports: { total: 1, asset: 0, component: 1 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "mcp",
        files: { total: 20, production: 11, tests: 9, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "provider-claude",
        files: { total: 2, production: 1, tests: 1, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "provider-codex",
        files: { total: 2, production: 1, tests: 1, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "provider-gemini",
        files: { total: 2, production: 1, tests: 1, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "provider-pi",
        files: { total: 10, production: 8, tests: 2, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "sub-agents",
        files: { total: 16, production: 10, tests: 6, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        // A17 PS-R13 adds the shared step-id scanner module and its seeded
        // test: 8/6/2 -> 10/7/3 files.
        id: "trailtest",
        files: { total: 10, production: 7, tests: 3, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
      {
        id: "create-flows",
        files: { total: 2, production: 1, tests: 1, components: 0 },
        recordedImports: { total: 0, asset: 0, component: 0 },
        parseErrors: 0,
        resolutionErrors: 0,
      },
    ]);

    const createFlows = report.trees.find((tree) => tree.tree.id === "flows");
    expect(createFlows).toBeDefined();
    const recordedImports = createFlows?.graph.recordedImports ?? [];
    expect(recordedImports).toHaveLength(10);
    expect(
      recordedImports.every(
        (entry) => entry.adapterId === "markdown-raw" && entry.role === "asset",
      ),
    ).toBe(true);
    expect(recordedImports.every((entry) => entry.target.endsWith(".md"))).toBe(true);
    const recordedOrder = recordedImports.map(
      (entry) => `${entry.from}:${entry.line}:${entry.specifier}`,
    );
    expect(recordedOrder).toContain(
      "mountains/flows/src/feature-implementation/steps/strategy/create-or-improve-implementation-strategy/prompt.ts:9:../../../prompts/feature-methodology.md?raw",
    );
    const repeated =
      createFlows === undefined
        ? undefined
        : runArchReport({ repoRoot: REPO_ROOT, trees: [createFlows.tree] }).trees[0];
    expect(JSON.stringify(repeated?.graph.recordedImports)).toBe(JSON.stringify(recordedImports));
    // PF9 S2: the dashboard's `.svelte` surface is a real node with parsed
    // script imports, and the one recorded import is the component reference
    // from `main.ts`. The SFC's own imports are component edges, not records.
    const dashboard = report.trees.find((tree) => tree.tree.id === "dashboard");
    expect(dashboard?.graph.components).toEqual([
      {
        path: "engine/dashboard/src/App.svelte",
        group: "src",
        rank: null,
        layerIndex: null,
        targetGroup: "src",
        adapterId: "svelte",
      },
    ]);
    expect(
      dashboard?.graph.componentEdges.map((edge) => [
        edge.from,
        edge.to,
        edge.kind,
        edge.line,
        edge.column,
        edge.fromGroup,
        edge.toGroup,
      ]),
    ).toEqual([
      [
        "engine/dashboard/src/App.svelte",
        "engine/dashboard/src/events/events.ts",
        "value",
        3,
        1,
        "src",
        "src",
      ],
      [
        "engine/dashboard/src/App.svelte",
        "engine/dashboard/src/server/server.ts",
        "type",
        4,
        1,
        "src",
        "src",
      ],
      [
        "engine/dashboard/src/main.ts",
        "engine/dashboard/src/App.svelte",
        "value",
        3,
        1,
        "src",
        "src",
      ],
    ]);
    expect(dashboard?.graph.recordedImports).toEqual([
      {
        from: "engine/dashboard/src/main.ts",
        specifier: "./App.svelte",
        target: "engine/dashboard/src/App.svelte",
        adapterId: "svelte",
        role: "component",
        kind: "value",
        line: 3,
        column: 1,
      },
    ]);
    expect(dashboard?.scorecard.files).toEqual({
      total: 20,
      production: 11,
      tests: 8,
      components: 1,
    });
    expect(dashboard?.scorecard.edges.component).toEqual({ total: 3, value: 2, type: 1 });
    expect(dashboard?.scorecard.parseErrors).toBe(0);
    expect(dashboard?.scorecard.resolutionErrors).toBe(0);
    // The dashboard's own rule diagnostics are unchanged: component edges are
    // not in `graph.edges`, so no rule body sees them.
    expect(dashboard?.scorecard.strictViolations).toBe(0);

    expect(report.scorecard.recordedImports).toEqual({ total: 11, asset: 10, component: 1 });
    expect(report.scorecard.parseErrors).toBe(0);
    expect(report.scorecard.resolutionErrors).toBe(0);

    const sum = (pick: (tree: (typeof report.trees)[number]) => number): number =>
      report.trees.reduce((total, tree) => total + pick(tree), 0);
    expect(report.scorecard.files.total).toBe(sum((tree) => tree.scorecard.files.total));
    expect(report.scorecard.edges.total).toBe(sum((tree) => tree.scorecard.edges.total));
    expect(report.scorecard.strictViolations).toBe(sum((tree) => tree.scorecard.strictViolations));
    // D2 re-anchors the aggregate too: the tree-registry split adds six
    // production files and their band edges inside `factory-arch`, while every
    // per-tree count above stays put. A split that adds no analyzer-visible
    // file would not meet the one-level band remedy. PF2 adds one test file
    // and two test edges inside `factory-arch` (1026 -> 1027 files, 2998 ->
    // 3000 edges); no production number moves. PF3 adds the ratchet module,
    // its table test, the `cli.ts` dispatch edge and the check-diagnostic
    // renderer's move into `verdicts.ts` (1027 -> 1029 files, 3000 -> 3009
    // edges): production 72 -> 73 and tests 33 -> 34 in `factory-arch`, no
    // other tree moves, strict stays 0 in every tree. PF4 adds the CLI's
    // validation-door edge (3009 -> 3010) and the repo-shape guard test with
    // its two edges (1029 -> 1030 files, 3010 -> 3012 edges).
    // PF5 adds the route-failed-review step and its test to `create-flows`
    // (1030 -> 1032 files, 3012 -> 3026 edges); no other tree moves. PF6
    // commit 1 deletes `implement-story` (1032 -> 1030 files, 3026 -> 3018
    // edges); the moved contract test keeps the test count. Commit 2 deletes
    // `explore-story` (1030 -> 1027 files, 3018 -> 3006 edges) and its prompt
    // test (300 -> 299 tests). PF8 adds one test edge from the widened
    // repo-shape guard to the engine door (3006 -> 3007); no file moves.
    // PF9 S2 moves the aggregate by the dashboard component plus the checker's
    // own new parser module: 1027 -> 1029 files (one component, one production
    // file) and 3007 -> 3014 edges (three component edges from the dashboard;
    // the parser's two imports and its one importer plus the coverage guard's
    // door import in the factory tree). The work order's 1028/3010 estimate
    // counted the dashboard delta only; the measured numbers include the
    // slice's own source and are re-anchored deliberately. PA1 adds V-6b's
    // detector and its door export to `factory-arch`: 1029 -> 1030 files
    // (production 74 -> 75) and 3014 -> 3018 edges (the detector's three
    // imports plus the declaration door's re-export). PA2 adds the dead-code
    // lane (V-10): seven production modules, six colocated tests and the CLI's
    // door import move the aggregate 1030 -> 1043 files and 3018 -> 3051 edges;
    // factory-arch 110/75/35 -> 123/82/41, strict stays 0 in every tree. Three
    // later changes re-anchor the aggregate: pb1 adds one core test edge
    // (1427 -> 1428), pb2 adds one MCP test file and its edge
    // (mcp 19/27 -> 20/28), and PA3 adds the public-surface capability plus its
    // colocated test and V-6b's chain walk (factory-arch 123/82/41 ->
    // 128/86/42). Aggregate 1043 -> 1049 files and 3051 -> 3063 edges. PA5
    // adds the N-3 roster, rule and rule test: 1049 -> 1052 files and 3063 ->
    // 3072 edges; every other tree and every strict count stays put. PB5 moves
    // the spawn primitive instead of adding it: same file count, two more core
    // edges (see the per-tree pin above), so 3072 -> 3074. PA6 adds N-4's two
    // production modules and two tests inside `factory-arch` only:
    // 1052 -> 1056 files and 3074 -> 3088 edges.
    // PD2 batch 2 (commit bcb5782) drops four core production edges (three type,
    // one value) when four redundant `export ... from` lines leave
    // `internal/authoring/authoring.ts`, so 3088 -> 3084 with no file change.
    // PD1 adds the placement-counters module and its six imports (typescript,
    // the engine door, the manifest, the kernel door, the declaration door, and
    // the pipeline's read seam) and its colocated test: 1056 -> 1058 files and
    // 3084 -> 3094 edges. PB7 and PB8 add three colocated tests and two core
    // type edges: 1058 -> 1061 files and 3094 -> 3105 edges.
    // PB9 (commit 40c1aa5, a sibling slice that landed mid-PB10) adds
    // create-flows' `workflows.ts`, its routing test and five edges without
    // re-anchoring this pin: 1061 -> 1063 files and 3105 -> 3110 edges.
    // PB10 then adds the repo-shape violation record (`repo/shape-violation.ts`), its
    // two type imports from the tsconfig and export-surface guards, and the
    // package rule's alias of the engine's `CollectedSpecifier`: 1063 -> 1064
    // files and 3110 -> 3113 edges, with no test file added. The N-3 roster
    // entry needs no edge of its own (it is data through the existing trees
    // door), and the three tier-bag aliases import `PolicyTierBag` through the
    // `contracts/agents` door each policy module already imports from.
    // PB11 batch 4 drops two production edges when four dead door re-export
    // blocks leave core and create-flows (one type edge in
    // `internal/evidence/evidence.ts`, one edge in
    // `shared/architecture-context/architecture-context.ts`): 3113 -> 3111,
    // with no file change.
    // PB14 batch 5 drops nine production edges when dead door re-export blocks
    // leave six core doors (eight edges: five value statements and two type
    // copies) and `dashboard/src/server/server.ts` (one edge): 3111 -> 3102,
    // with no file change.
    // PB13 adds four production edges in the checker's tree (three roster
    // imports and the `AdapterSpec` projection) and one in create-flows (the
    // publish step's alias of the shared output contract): 3102 -> 3107, with
    // no file change.
    // PB16 (commit 287322e) deletes the dead `cli-runtime/catalog` folder (two
    // production modules) and adds `providers/manifests/model-discovery.ts`, so
    // the aggregate is 1064 -> 1063 files and 3107 -> 3100 edges; that slice
    // verified only `--check`.
    // PB17 batch 6 drops nine production edges with no file change: seven in
    // core (the `manifest-provider` door, `envelopes/envelopes.ts`,
    // `run-continuation/wait/wait.ts`) and two in sub-agents (the two
    // `workflow.ts` doors' dead type re-export blocks), so 3100 -> 3091.
    // PB18 batch 8 drops three core production edges (two value, one type) when
    // three dead re-export lines leave `custom-provider/custom-provider.ts`,
    // `run-store/lifecycle/lifecycle.ts` and
    // `run-continuation/run-continuation.types.ts`: 3091 -> 3088, with no file
    // change.
    // PB19 batch 9 drops two factory-arch production edges when the dead
    // `CLI_TREE` and concept-roster re-export blocks leave the
    // `arch/trees/trees.ts` door: 3088 -> 3086, with no file change.
    // PB19 batch 10 drops four factory-arch production edges when four dead
    // re-export blocks leave `engine/engine.ts` and `validation/validation.ts`:
    // 3086 -> 3082, with no file change.
    // PB21 adds two production files to `factory-arch` and three edges in its
    // dead-code classification lane: 1063 -> 1065 files and 3082 -> 3087 edges.
    // W0-B + W1-A add `review-schema.test.ts` (create-flows), the T-3/T-4 rule
    // module, its fixture set and its test (factory-arch): 1065 -> 1069 files
    // and 3087 -> 3096 edges.
    // W2-A adds the core run-state family (five net production files, one test
    // file, 39 production edges and 8 test edges): 1069 -> 1075 files and
    // 3096 -> 3143 edges.
    // W3-C adds the four factory-arch files above: 1075 -> 1079 files and
    // 3143 -> 3154 edges (the core edge pin remains the concurrent run-state
    // slice's measurement, outside this change).
    // W3-B (P1-B: scheduler truth / branch identity / wait-answer / lock-recheck)
    // adds four core edges and W3-C (charter facts/ruleHomes) adds two
    // create-flows test edges: 3154 -> 3160; files stay 1079.
    // W4-B (P1-C: track.json/branches snapshots and their readers deleted;
    // run-state/tail module added) adds three core files and fourteen core
    // edges; W4-C (config transaction) adds three cli files and sixteen cli
    // edges: 1079 -> 1085 files and 3160 -> 3190 edges.
    // W6-A/W6-B (wait-artifacts seam + wait request writer; single inventory
    // reader / test kit) re-anchor the aggregate 1085/3190 -> 1087/3234 files
    // and edges (two files and forty-four edges).
    // W8-A (CLI command helpers and command-registry placement test) adds 24
    // cli edges and W8-B (T-3 strict promotion + T-3 test repairs + N-5 fact
    // declarations) adds one core value edge: aggregate 3234 -> 3259 with no
    // file change.
    // FX1 (R1 run-state review fixes) moves core total edges 1483 -> 1481
    // (three production edges removed, one test edge added) while the
    // concurrent CLI working-tree changes add three cli edges: aggregate
    // 3259 -> 3260 with no file change.
    // Drain waves D1..D6 re-anchor aggregate 1087/3260 -> 1088/3271 files and
    // edges (D5/D2 add the create-flows PR-step test file and eight edges;
    // D4/D3/D6 add one core, one factory-arch and one cli edge; FX4 adds one
    // core edge and FX5 adds two create-flows edges: 3271 -> 3274).
    // Drain2 fix-now batch C1..C9 re-anchors aggregate edges 3274 -> 3294
    // (core +12, factory-arch +2, cli +5, create-flows +1) while files hold at
    // 1088 (core +1 testfile, create-flows -1 test file). FX6/FX7 review fixes
    // (D2 events-file containment edge, MCP reserved-name constants, CLI
    // update/agents/storage fixes) re-anchor aggregate edges 3294 -> 3298
    // (core +1, cli +2, mcp +1); files hold at 1088.
    // DRAIN3 D1..D5 re-anchor aggregate files 1088 -> 1087 (core +1 test file
    // from D5, create-flows -2 files from D4's inventory `discover` pair
    // deletion) and edges 3298 -> 3300 (core +5 from D5's writer seams and
    // D1's provider/config imports, cli -1 from D2, create-flows -2 from D4).
    // DRAIN3 D7 (timing-test conversions) re-anchors aggregate edges 3300 ->
    // 3301 (core +1 test import edge from the moved parallel-track fixture).
    // FX8/FX9 (R9/R10 review fixes) re-anchor aggregate edges 3301 -> 3302.
    // A17 PS-C7 (workspace layout single source) re-anchors aggregate edges
    // 3302 -> 3315 (factory-arch +13: shared layout-reader imports from
    // coverage, report trees, ratchet, manifest policy paths, dead-code
    // discovery and repo guards); files hold at 1087 and strict stays 0.
    // A17 PS-C1 re-anchors aggregate edges 3315 -> 3335: core +19 (five
    // production edges behind the api/authoring.ts seam plus fourteen test
    // edges) and trailtest +1 (its export-surface test); files hold at 1087.
    // A17 PS-R1/PS-R2 and the PS-R2 review-fix re-anchor aggregate files
    // 1087 -> 1093 (core +3 production, +3 test) and edges 3335 -> 3390
    // (core +55); strict stays 0.
    // A17 PS-R3 re-anchors aggregate files 1093 -> 1096 (+1 production, +2 test)
    // and edges 3390 -> 3405 (core +15: ten production, five test); strict
    // stays 0.
    // A17 PS-R4 re-anchors aggregate edges 3405 -> 3401 (core -4: seven
    // production carrier type imports removed, three test edges added); files
    // hold at 1096 and strict stays 0.
    // A17 PS-R5 re-anchors aggregate files 1096 -> 1098 (core +2 production
    // helper modules) and edges 3401 -> 3415 (core +14 in the report analysis,
    // including the three fixture-tree edges); strict stays 0.
    // A17 PS-R5 review-fix re-anchors aggregate edges 3415 -> 3416 (core +1
    // value for the shared payloadString import); files hold at 1098.
    // A17 PS-R6 re-anchors aggregate edges 3416 -> 3426 (core +10 production
    // edges for the single archive manifest/path owner); files hold at 1098.
    // A17 PS-R7 re-anchors aggregate files 1098 -> 1100 (core +1 production,
    // +1 test file) and edges 3426 -> 3432 (core +5 production, +1 test edge).
    // A17 PS-R8 deletes duplicate manifest.ts front doors in core and CLI:
    // aggregate files 1100 -> 1098 and edges 3432 -> 3428 (core -1 production
    // edge +1 test edge; CLI -2 imports and -1 relative parser import, plus
    // the new core seam import). A17 PS-R8 review-fix adds three core test
    // edges for abort/cancellation regression tests: aggregate edges
    // 3428 -> 3431; files hold at 1098. A17 PS-R9 imports the shared policy
    // checks into config parsing and flattened-config detection: aggregate
    // edges 3431 -> 3435 (+4 core production value edges); files hold at 1098.
    // A17 PS-R10 adds the shared provider-hygiene vocabulary module and its
    // colocated proof test: aggregate files 1098 -> 1100 and edges
    // 3435 -> 3449 (core +14: seven production and seven test edges).
    // A17 PS-R11 adds the shared provider contract helper module to trailtest:
    // aggregate files 1100 -> 1101 and edges 3449 -> 3450. A17 PS-C2 adds two
    // CLI tests plus the project-scope location helper edge: aggregate files
    // 1101 -> 1103 and edges 3450 -> 3463. A17 PS-C3 adds the CLI command
    // catalog module and routes consumers through the command-contract front
    // door: aggregate files 1103 -> 1104 and edges 3463 -> 3437 (CLI -26:
    // direct catalog reach-throughs collapse into existing front-door edges).
    // A17 PS-C4 adds one CLI test file and shared helper/diff imports:
    // aggregate files 1104 -> 1105 and edges 3437 -> 3450. A17 PS-C5 moves the
    // package-install kernel helpers within CLI and reroutes callers: files
    // hold at 1105 and edges 3450 -> 3452. The PS-C5 review-fix adds no
    // import edges, so files hold at 1105 and edges hold at 3452. The PS-C5
    // second review-fix adds one CLI import edge, so files hold at 1105 and
    // edges 3452 -> 3453. A17 PS-C6 adds core workflow-reference and
    // watch-observation modules/tests, deletes the CLI direct-file-reference
    // leaf, and adds MCP contract/resolver/shared-tool wiring: aggregate files
    // 1105 -> 1108 and edges 3453 -> 3475. A17 PS-R13 adds the shared
    // trailtest step-id scanner module and its seeded test: aggregate files
    // 1108 -> 1110 and edges 3475 -> 3478. The A17 post-review fix adds two
    // core branch-state scope edges: aggregate edges 3478 -> 3480.
    expect(report.scorecard.files.total).toBe(1112);
    expect(report.scorecard.edges.total).toBe(3481);
    // Repo-level G9 is clean on the committed tree; the aggregate strict total
    // is the sum of every tree's strict count plus G9's zero. PF5 re-anchors
    // create-flows 3 -> 2: G1 1 -> 0 once `planning-checkpoint` is the second
    // declared dispatcher, with the two dead-step V-6s untouched. PF6 commit 1
    // deletes `implement-story`, so V-6 2 -> 1; commit 2 deletes `explore-story`
    // and leaves V-6 empty by deletion, so aggregate strict 1 -> 0.
    expect(report.scorecard.rules.G9.violations).toBe(0);
    expect(report.packages.diagnostics).toEqual([]);
    expect(report.scorecard.strictViolations).toBe(0);
  }, 120_000);
});
