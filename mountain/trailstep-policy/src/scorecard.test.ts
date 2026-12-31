import { join } from "node:path";
import {
  buildFixtureGraph,
  buildGraph,
  buildRuleGraph,
  buildScorecard,
  buildTreeScorecard,
  FIXTURE_MANIFEST,
  findRepoRoot,
  RULE_FIXTURES,
  runRules,
  scorecardJson,
  treeManifest,
} from "@mountain/arch";
import { describe, expect, it } from "vitest";
import { manifest } from "./manifest.js";
import { CORE_TREE } from "./trailstep-manifest.js";

const REPO_ROOT = findRepoRoot();
const CORE_TSCONFIG = join(REPO_ROOT, "engine", "core", "tsconfig.json");
const CORE_POLICY = treeManifest(manifest, CORE_TREE);
const CORE_INFO = { id: "core", layer: "runtime", gate: "report", root: "engine/core" } as const;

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
/* Full core graph + scorecard builds run several TypeScript programs; the
 * three golden cases opt in to 120s explicitly over the shared 10s default. */
describe("golden scorecard over engine/core/src", () => {
  it("reproduces the evidence table and serializes byte-for-byte identically", () => {
    const firstBuild = buildCoreTreeScorecard(true);
    const first = firstBuild.scorecard;
    const firstAggregate = buildScorecard(manifest, [first]);

    // W2-A (run-state consolidation) adds five net production files:
    // contracts/run-state/run-state.types.ts, the internal/run-store/run-state/
    // fold and writer family, and deletes attempt-history.ts; 270 -> 275.
    // W4-B (P1-C: track.json/branches snapshots and their readers deleted;
    // run-state/tail module added) re-anchors 275 -> 276 production files.
    // W6-A (wait-artifacts seam + wait request writer) adds one production
    // file: 276 -> 277. DRAIN3 D6 (test infra) moves the three core fixture
    // modules out of src into test/fixtures: 277 -> 274 production files.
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
    // W2-A (run-state consolidation) re-anchors 1115 -> 1154 edges
    // (634 -> 657 value / 481 -> 497 type): the new run-state contract, fold,
    // reducer, writer, attempts and branch-identity modules add their imports
    // while the removed attempt-history.ts drops its edges.
    // W3-B (P1-B: scheduler truth / branch identity / wait-answer / lock-recheck)
    // re-anchors 1154 -> 1158 edges (657 -> 658 value / 497 -> 500 type): one
    // value and three type edges added in the core run-state/replay family; no
    // file move.
    // W4-B (P1-C: track.json/branches snapshots and their readers deleted;
    // run-state/tail module added) re-anchors 1158 -> 1165 edges (658 -> 662
    // value / 500 -> 503 type).
    // W6-A (wait-artifacts seam + wait request writer) re-anchors
    // 1165/662/503 -> 1174/669/505 production edges (seven value, two type).
    // W8-A (CLI command helpers) and W8-B (T-3 strict promotion + T-3 test
    // repairs + N-5 fact declarations) re-anchor 1174/669/505 ->
    // 1175/670/505 production edges (one value edge).
    // FX1 (R1 run-state review fixes) re-anchors 1175/670/505 ->
    // 1172/668/504 production edges (two value, one type removed when the
    // dead commitBranch/readRunStateEventTail imports went away).
    // Drain waves D1..D6 re-anchor 1172/668/504 -> 1173/669/504 production
    // edges: D4 core waits/agent retry/provider lookup adds one value import
    // (TRANSIENT_FAILURE_CODES) for transient failure classification.
    // Drain2 fix-now batch C1..C9 re-anchors 1173/669/504 -> 1174/670/504
    // production edges (one value edge). Drain2 run-store containment hardening
    // re-anchors 1174/670/504 -> 1175/671/504: event-log.ts imports
    // resolveContainedRunArtifactPath. DRAIN3 D1..D5 re-anchors 1175/671/504 ->
    // 1180/677/503: D5's shared `writePromptRecord`/`writeStepOutput` seams in
    // `step-artifacts.ts` plus D1's core provider/config imports. DRAIN3 D6
    // (test infra) moves the fixture modules out of src, dropping four type
    // edges: 1180/677/503 -> 1176/677/499. A17 PS-C1 (D13 surface lock)
    // re-anchors 1176/677/499 -> 1181/679/502: core/src/api/authoring.ts
    // re-exports the contracts and execution seam (two value, three type
    // edges); files stay 274.
    // A17 PS-R1/PS-R2 (single step-phase walker, completed-history walk, and
    // the single wait request/answer/event seam; wait/artifacts.ts removed)
    // re-anchor 274/1181/679/502 -> 277/1219/700/519 with the PS-R2
    // review-fix containment imports: three net production files and
    // thirty-eight edges (twenty-one value, seventeen type) in the core
    // execution and run-store families. A17 PS-R3 adds the result-shaping
    // module plus dispatch-mode selector/schema/replay-identity wiring:
    // 277/1219/700/519 -> 278/1229/705/524. A17 PS-R4 consolidates the
    // runtime options carrier, removing seven redundant type imports:
    // 278/1229/705/524 -> 278/1222/705/517. A17 PS-R5 splits the fold into
    // wait-state and branch-state helpers (two production files, five value
    // and six type edges): 278/1222/705/517 -> 280/1233/710/523.
    // A17 PS-R5 review-fix adds one value edge for the shared payloadString
    // import (wait-state -> branch-state): 280/1233/710/523 ->
    // 280/1234/711/523. A17 PS-R6 consolidates the archive manifest parser and
    // path builders in artifacts/paths (consumed by evidence, lifecycle and
    // summaries): 280/1234/711/523 -> 280/1244/720/524 (nine value, one type).
    // A17 PS-R7 adds the shared run-store/event-line.ts guard:
    // 280/1244/720/524 -> 281/1249/724/525 (one production file, four value and
    // one type edge). A17 PS-R8 deletes the duplicate providers/manifests/
    // manifest.ts front door: 281/1249/724/525 -> 280/1248/723/525. A17 PS-R9
    // shares the pure policy checks with config parsing and flattened-config
    // detection: 280/1248/723/525 -> 280/1252/727/525 (four production value
    // edges; files and type edges hold). A17 PS-R10 adds the shared provider
    // hygiene vocabulary module with five value and two type production
    // edges: 280/1252/727/525 -> 281/1259/732/527. A17 PS-C6 adds the shared
    // workflow-reference and watch-observation modules and their colocated
    // tests: 281/1259/732/527 -> 283/1270/738/532. The A17 post-review fix
    // shares the run-context branch-state scope helper between branch-runner
    // and the single-continuation handoff: 283/1270/738/532 ->
    // 283/1272/740/532 (two production value edges). Slice B adds the shared
    // workflow-tag normalization module: 283/1273/741/532 -> 284/1275/743/532.
    // Residual cleanup adds the defineWorkflow -> shape front-door validation
    // edge: 284/1275/743/532 -> 284/1276/744/532.
    // S1a storage lifecycle config/defaults adds the core state/lock persistence
    // module plus its front-door/public re-exports: 284/1276/744/532 ->
    // 285/1283/749/534 (one production file, five value and two type edges).
    // S1b storage archive tar.gz swap adds the lifecycle/archive codec module
    // and moves lifecycle path helpers into artifacts/paths (removing
    // lifecycle/paths.ts and its duplicate imports): files stay 285 and edges
    // 1283/749/534 -> 1277/743/534 (six value edges removed).
    // S2 storage lifecycle expansion adds the shared trailstep contract homes
    // (storage-layout, watch-cursor, session-record), the lifecycle/storage
    // primitives family and the lifecycle/cleanup action modules while moving
    // mutations into storage: 285/1277/743/534 -> 296/1316/769/547 (eleven net
    // production files, twenty value and fifteen type edges; CLI watch-cursor
    // deletion is outside the core tree). S2 fix round 1 adds the shared
    // directory-guard module and its door re-exports: 296/1316/769/547 ->
    // 297/1323/775/548 (one production file, six value and one type edge).
    // S3+S4 add the manifest child-env module and two core test files:
    // 297/1323/775/548 -> 298/1333/785/548. S3+S4 fix round 1 adds one value
    // edge for the shared isPidAlive owner: 1333/785 -> 1334/786.
    // Work order A (rank-0 contract purity refactor) adds one production file
    // (`internal/run-store/artifacts/project-state-store.ts`) and its two
    // production value edges (artifacts front-door re-export and the
    // contracts/trailstep import): 298/1334/786/548 ->
    // 299/1336/788/548.
    // HS3-4/AQ4-3 hot-evidence containment adds three production value edges
    // (retrieve/inspect/source-link import the run-store front-door containment
    // helpers): 299/1336/788/548 -> 299/1339/791/548.
    // OI-010 fail-fast cancellation adds internal cancellation/scheduler import
    // edges and one test file with six test import edges: production value
    // edges 791 -> 801, files unchanged; the golden test tree pins 299.
    // Slice 2 fix3 adds branch-replay-events.ts plus the shared branch
    // settlement helper and workflow-invocation replay wiring: production
    // files 299 -> 300, edges 1349/801/548 -> 1361/810/551.
    // Live-validation defect fixes add the shared json schema-example modules
    // (`json/schema/schema.ts`, `schema-example-pattern.ts`,
    // `schema-example-values.ts`), move the json guards/schema families into
    // owner folders, and add the bounded event head reader
    // (`internal/run-store/events/head.ts`): production files 300 -> 304,
    // edges 1361/810/551 -> 1375/820/555 (ten value and four type edges).
    // B3a managed process primitive adds `child-process/managed-command.ts`
    // and its door re-exports: production files 304 -> 305, edges
    // 1375/820/555 -> 1380/824/556 (four value, one type edge), plus two
    // colocated test files (owner test children 111 -> 113). Moving
    // runManagedCommand and its request/result contracts into the authoring
    // namespace re-anchors edges 1380/824/556 -> 1384/826/558 (two value, two
    // type edges). B4a prompt execution override adds a runtime `isPlainObject`
    // import in dispatch-agent-step (one type edge becomes a value edge):
    // edges 1384/826/558 -> 1384/827/557.
    // Slice 1A (bounded @trailstep/core invocation-frame replay) adds the
    // invocation-frame replay state machine and target-branch helper while
    // folding the invocation context types into step.types (deleting
    // run-continuation.types): production files 305 -> 306, edges 1384/827/557
    // -> 1407/845/562.
    // Slice 1B (storage cleaner contracts, runName payload, cleaner envelope)
    // adds the storage cleaner contract family, inventory and cleaner-envelope
    // modules with their front-door/API re-exports: production files 306 ->
    // 311, edges 1407/845/562 -> 1438/861/577; one new owner folder
    // (contracts/trailstep/storage) and three colocated tests move owner
    // folders 88 -> 89 and owner test children 115 -> 118.
    expect(first.files.production).toBe(311);
    expect(first.edges.production).toEqual({ total: 1438, value: 861, type: 577 });
    expect(first.edges.component).toEqual({ total: 0, value: 0, type: 0 });
    expect(first.recordedImports).toEqual({ total: 0, asset: 0, component: 0 });
    expect(first.parseErrors).toBe(0);
    expect(first.metrics.scc.value).toEqual({ count: 0, groups: 0 });
    expect(first.metrics.scc.all).toEqual({ count: 0, groups: 0 });
    expect(first.metrics.scc.owners.value).toEqual({ count: 0, folders: 0 });
    expect(first.metrics.scc.owners.all).toEqual({ count: 0, folders: 0 });
    // W2-A adds two candidate folders (contracts/run-state and the new
    // run-store/run-state modules), so 11 -> 13. DRAIN3 D6 (test infra) moves
    // the fixture modules out of src, pruning one candidate folder: 13 -> 12.
    // The live-validation json guards/schema owner-folder split adds one
    // candidate folder: 12 -> 13.
    expect(first.metrics.nca.candidates).toBe(13);
    // The per-class folder counts are the drift guard: a future manifest edit
    // that declares a new group root silently moves owner folders into the
    // looser band-root class, and these two pins catch that without waiting
    // for a width violation.
    expect(first.metrics.folderWidth.owner.gate).toBe(8);
    // PB16 (287322e) deletes the dead `providers/cli-runtime/catalog` folder, so
    // the owner class is 82 -> 81 folders; its two modules carried no tests, so
    // the test-children split is unchanged.
    // W2-A moves attempt-history.ts into the run-store/run-state folder family,
    // adding two owner folders (contracts/run-state and run-store/run-state):
    // 81 -> 83 folders. The one new run-state test file is a test child, so the
    // owner test-children count moves 90 -> 91.
    // W4-B (P1-C: track.json/branches snapshots and their readers deleted;
    // run-state/tail module added) adds one owner test child (events/tail.test.ts):
    // 91 -> 92, and one band-root test child: 11 -> 12.
    // W6-A/W6-B add two owner test children (wait-artifacts.test.ts and
    // project-scope.test.ts): 92 -> 94.
    // Drain2 C1..C9 adds `json/ajv-schema.test.ts` as one band-root test child:
    // 12 -> 13 (owner test children stay 94). DRAIN3 D5 adds the colocated
    // `manifest-working-output.test.ts` as one owner test child: 94 -> 95.
    // DRAIN3 D6 (test infra) moves `find-answered-parallel-branches.test.ts`
    // out of src to the cross-cutting test/ folder: 95 -> 94 owner test children.
    // A17 PS-R3 adds two colocated test files (result-shaping.test.ts and
    // dispatch-agent-step.test.ts): 94 -> 96 owner test children.
    // A17 PS-R7 adds event-line.test.ts at the run-store band root: bandRoot
    // test children 13 -> 14 (owner test children stay 96). A17 PS-R10 adds
    // hygiene-vocabulary.test.ts under providers/manifests as a band-root test
    // child: bandRoot test children 14 -> 15 (owner test children stay 96).
    // A17 PS-C6 adds workflow-reference.test.ts (provider targeting owner child)
    // and watch-observation.test.ts (run-store summaries band-root child):
    // owner test children 96 -> 97, bandRoot test children 15 -> 16.
    // S1a storage lifecycle config/defaults adds state.test.ts under the
    // run-store lifecycle owner folder: owner test children 97 -> 98.
    // S1b adds the lifecycle/archive codec owner folder: 83 -> 84 folders.
    // archive.test.ts stays in the lifecycle folder, so owner test children
    // hold at 98.
    // S2 adds the lifecycle/storage and lifecycle/cleanup owner folders:
    // 84 -> 86 folders, and five new cleanup test files (tmp, reclaim, mcp,
    // sessions, cleanup) alongside the moved archive/eligibility/mutations
    // tests: owner test children 98 -> 103. S3+S4 add initialization.test.ts as
    // one owner test child: 103 -> 104. Work order A adds the colocated
    // project-state-store.test.ts under run-store/artifacts as one owner test
    // child (not a width child, even though the owner folder is now 8/8):
    // 104 -> 105. OI-010 adds the fail-fast cancellation test file under
    // run-workflow: owner test children 105 -> 106.
    // The live-validation json guards/schema owner-folder split adds two owner
    // folders (json/guards and json/schema): 86 -> 88. Their three colocated
    // json tests move under owner folders (plus the new schema.test.ts), and
    // head.test.ts and lifecycle-cycle.test.ts join the run-store folders:
    // owner test children 106 -> 111 while the two json band-root test children
    // leave that class, bandRoot test children 16 -> 14.
    expect(first.metrics.folderWidth.owner.folders).toBe(89);
    expect(first.metrics.folderWidth.owner.max).toBe(8);
    expect(first.metrics.folderWidth.owner.maxFolder).toBe("engine/core/src/api");
    expect(first.metrics.folderWidth.owner.overGate).toEqual([]);
    expect(first.metrics.folderWidth.owner.testChildren).toBe(118);
    expect(first.metrics.folderWidth.bandRoot.gate).toBe(12);
    expect(first.metrics.folderWidth.bandRoot.folders).toBe(11);
    expect(first.metrics.folderWidth.bandRoot.max).toBe(12);
    expect(first.metrics.folderWidth.bandRoot.maxFolder).toBe("engine/core/src/internal/execution");
    expect(first.metrics.folderWidth.bandRoot.overGate).toEqual([]);
    expect(first.metrics.folderWidth.bandRoot.testChildren).toBe(14);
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
  }, 120_000);

  it("buildRuleGraph includes tests so T-1/T-2 and G5 can see them", () => {
    const graph = buildRuleGraph({
      projectRoot: REPO_ROOT,
      tsconfig: CORE_TSCONFIG,
      manifest,
    });
    expect(graph.files.some((file) => file.path.endsWith(".test.ts"))).toBe(true);
    expect(graph.stats.files).toBeGreaterThan(264);
  }, 120_000);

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
  }, 120_000);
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
    expect(first.rules.G8?.violations).toBe(
      (clean.rules.G8?.violations ?? 0) + (red.rules.G8?.violations ?? 0),
    );
    expect(first.rules.G8?.violations).toBeGreaterThan(0);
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
