import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { buildGraph, findRepoRoot, summarizeGraph } from "@mountain/arch";
import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";

const REPO_ROOT = findRepoRoot();
const CORE_TSCONFIG = join(REPO_ROOT, "engine", "core", "tsconfig.json");

/**
 * Parent Appendix A (re-measured 2026-11-17 on the same tree): 171 files, 860
 * edges (472 value / 388 type), 0 unresolved. The tolerances are the story's;
 * landing outside them is a stop-and-report, never a calibrated threshold.
 *
 * RE-ANCHORED at W6 E1 (commit 81b3111, ambient-environment seam): 264 files,
 * 1124 edges (633 value / 491 type). Strict reaches 0.
 *
 * RE-ANCHORED at W6 S1a+S1b (merge, `internal/` tree + `api/` surface + merged
 * execution band): 263 files, 1118 edges (630 value / 488 type); every SCC is 0.
 *
 * RE-ANCHORED at W6 B1+B3 (merge, agent-execution doors + evidence query flows):
 * 252 files, 1090 edges (619 value / 471 type).
 *
 * RE-ANCHORED at W6 B2 (commit 43d42f3, run-workflow split by decision +
 * scheduler/step/wait folders + continuation/resume doors + owner-cycle break):
 * 228 files, 1031 edges (569 value / 462 type).
 *
 * RE-ANCHORED at W6 A1+A3 (merge 41ea191, provider-band doors + contracts
 * config shapes + run-store consolidation): 206 files, 920 edges (521 value /
 * 399 type).
 *
 * RE-ANCHORED at W6 A2 (commits a177e1c..e9f89fa, policies into authoring +
 * built-in-steps move + shape/step/workflow doors + authoring owner-cycle break):
 * 184 files, 894 edges (484 value / 410 type).
 *
 * RE-ANCHORED at W6 F1b (commit 4bca29b, contract family renames + doors +
 * `agents` runtime split): 177 files, 881 edges (470 value / 411 type).
 *
 * RE-ANCHORED at W6 F1a (commit c6a08cd, `json` front door + `PlainObject`
 * moved to rank 0 + MCP serialization trio moved to `mcp/` + neutral AJV
 * primitive): 173 files, 877 edges (469 value / 408 type). The deltas are
 * unchanged; only the anchor moved, because the migration legitimately adds and
 * removes production files. A later phase that moves outside these windows must
 * stop and re-measure rather than widen them.
 *
 * Divergence from the parent probe, documented deliberately: the probe did not
 * visit `import("…").T` / `typeof import("…")`, which are type-only module
 * references. Story 104's engine classifies them as `type` edges, and each
 * specifier occurrence is an edge, so the tree yields four more: the same file
 * already imports `run-continuation.js` (value, line 23) and
 * `run-workflow.types.js` (`import type`, line 10) and now repeats those two
 * module references three times via `import("…")`, plus one previously
 * invisible pair (`run-continuation/step-attempt.ts` → `workflow-invocation.ts`).
 * Hence +4 edges / +4 type, measured exactly below and still inside the story
 * tolerance windows.
 *
 * RE-ANCHORED at the architecture-charter publication seam: 265 files, 1126
 * edges (635 value / 491 type). `built-in-steps/project-directory.ts` is one new
 * production file plus two value edges (the family door re-export and its
 * run-context import); no existing edge moved.
 *
 * RE-ANCHORED at the provider rate-limit repair: 266 files, 1132 edges
 * (642 value / 490 type). `working-agent/failures/provider-rate-limit.ts` is
 * one new production file plus five value edges (the failures front door and
 * three dispatch call sites), and one pair flips from type to value because
 * `manifest-working-two-phase.ts` now imports both the `SpawnRetryPolicy` type
 * and `sleep`/`spawnRetryDelayMs` values from the targeting module.
 *
 * RE-ANCHORED at the post-join wait resume fix: 266 files, 1134 edges
 * (643 value / 491 type). The resumed-branch wait identity/metadata plumbing
 * adds one value edge (`persistBranchWait` through the track-state door) and
 * one type edge (`ResumeWaitOptions.branchId`); the new post-join test file is
 * a test edge and does not change the production file count.
 *
 * RE-ANCHORED at W1 G5 logical children (2026-12-09): 271 files, 1142 edges
 * (650 value / 492 type). The three approved owner-folder splits add five front
 * doors — `parse-trailstep-config/{agent-mappings,config-sections,provider-registrations}`,
 * `agents/agent-process`, and `run-continuation/step/step-phases` — so the
 * delta is door files plus the import edges that now point at them; no module
 * behavior moved with them.
 *
 * RE-ANCHORED at PB17 batch 6: the tolerance window follows the measurement
 * instead of trailing it, so 271/1142/650/492 -> 270/1118/636/482. The file
 * count is PB16's catalog deletion and PB17's seven dead re-export edges are
 * recorded against `MEASURED` below; the window keeps its original widths.
 */
// W3-B (P1-B: scheduler truth / branch identity / wait-answer / lock-recheck)
// moves the measurement to 1158 edges (658 value / 500 type); the tolerance
// windows keep their original widths and follow the measurement.
// W4-B (P1-C: track.json/branches snapshots and their readers deleted;
// run-state/tail module added) re-anchors 275/1158/658/500 ->
// 276/1165/662/503; windows keep their original widths.
// W6-A (wait-artifacts seam + wait request writer) re-anchors
// 276/1165/662/503 -> 277/1174/669/505: one new production file and nine
// edges (seven value, two type).
// W8-A (CLI command helpers) and W8-B (T-3 strict promotion + T-3 test
// repairs + N-5 fact declarations) re-anchor 277/1174/669/505 ->
// 277/1175/670/505: one production value edge; no file move.
// FX1 (R1 run-state review fixes) re-anchors 277/1175/670/505 ->
// 277/1172/668/504: run-state writer/test-support imports removed and the
// continue-retry recovery helper adds no new module edges; no file move.
// DRAIN3 D6 (test infra, described below) had already reduced production
// files 277 -> 274 and edges to 1176/677/499; A17 PS-C1 (D13 surface lock)
// locks the authoring surface behind core/src/api/authoring.ts, adding five
// production edges (two value, three type): 274/1176/677/499 ->
// 274/1181/679/502. The tolerance windows keep their original widths and
// follow the measurement.
// A17 PS-R1/PS-R2 (single step-phase walker, completed-history walk, and the
// single wait request/answer/event seam; wait/artifacts.ts removed) plus the
// PS-R2 review-fix wait path-containment imports re-anchor
// 274/1181/679/502 -> 277/1219/700/519: three net production files and
// thirty-eight edges (twenty-one value, seventeen type) in the core
// execution/run-store families. The tolerance widths stay unchanged and
// follow the measurement.
// A17 PS-R3 (single continuation-result shaping and prompt dispatch-mode
// ownership) adds `run-continuation/step/result-shaping.ts` plus its imports
// and the dispatch-mode selector/schema/replay-identity wiring:
// 277/1219/700/519 -> 278/1229/705/524 (one production file, five value and
// five type production edges). The tolerance widths stay unchanged and follow
// the measurement.
// A17 PS-R4 (single runtime-options carrier + root Workflow.retry) collapses
// the per-boundary carrier type imports onto `RunRuntimeOptions` (run-context)
// without changing files or value edges: 278/1229/705/524 ->
// 278/1222/705/517 (seven type edges removed). The tolerance widths stay
// unchanged and follow the measurement.
// A17 PS-R5 splits the single event-fold derivation into `run-state/wait-state.ts`
// and `run-state/branch-state.ts` (two production files and eleven edges: five
// value, six type): 278/1222/705/517 -> 280/1233/710/523.
// A17 PS-R5 review-fix dedupes `payloadString` by importing the branch-state
// helper from wait-state (one value edge): 280/1233/710/523 -> 280/1234/711/523.
// A17 PS-R6 (single archive manifest/parser/path owner in artifacts/paths plus
// evidence/summaries delegation) re-anchors 280/1234/711/523 ->
// 280/1244/720/524 (ten production edges: nine value, one type).
// A17 post-review fix re-anchors 283/1270/738/532 -> 283/1272/740/532: the
// shared branch-state scope helper in run-store/run-context replaces the inline
// branch state wiring in branch-runner and is imported by the single-
// continuation handoff (two production value edges).
// S2 storage lifecycle expansion adds the shared schema homes (storage-layout,
// watch-cursor, session-record) and the lifecycle storage/cleanup families
// while deleting the CLI watch-cursor module: 285/1277/743/534 ->
// 296/1316/769/547. S2 fix round 1 adds the shared directory-guard module and
// its door re-exports: 296/1316/769/547 -> 297/1323/775/548. The tolerance
// windows keep their widths and follow the new measurement.
// S3+S4 fix round 1 adds one core value edge as lifecycle/state.ts reuses the
// single isPidAlive owner from run-lock: 1333/785 -> 1334/786.
// Work order A (rank-0 contract purity refactor) adds one production file
// (`internal/run-store/artifacts/project-state-store.ts`) and two production
// value edges (the artifacts front-door re-export and the owner module's import
// of contracts/trailstep/trailstep): 1334/786 -> 1336/788, files 298 -> 299,
// type edges hold at 548.
// HS3-4/AQ4-3 hot-evidence containment adds three production value edges
// (retrieve/inspect/source-link import the run-store front-door containment
// helpers): 299/1336/788/548 -> 299/1339/791/548.
// OI-010 fail-fast cancellation adds internal cancellation/scheduler import
// edges while keeping production files at 299: 1339/791 -> 1349/801.
// Slice 2 fix3 adds branch-replay-events.ts plus the shared branch settlement
// helper and workflow-invocation replay wiring: 299/1349/801/548 ->
// 300/1361/810/551.
// Live-validation defect fixes add three json schema-example modules and the
// bounded events head reader while moving the json guards/schema families into
// owner folders: 300/1361/810/551 -> 304/1375/820/555.
// B3a managed command primitive plus the move of runManagedCommand and its
// request/result contracts into the authoring namespace re-anchor
// 304/1375/820/555 -> 305/1384/826/558, keeping the tolerance widths.
// B4a prompt execution override adds the runtime `isPlainObject` import in
// dispatch-agent-step (one type edge becomes a value edge): 305/1384/826/558
// -> 305/1384/827/557.
// Slice 1A (bounded @trailstep/core invocation-frame replay): 305/1384/827/557
// -> 306/1407/845/562 (invocation-frame replay state machine and target-branch
// helper added; run-continuation.types folded into step.types). Tolerance
// windows keep their original widths.
// Slice 1B (storage cleaner contracts, runName payload, cleaner envelope):
// 306/1407/845/562 -> 311/1438/861/577 (storage cleaner contract family,
// inventory and cleaner-envelope modules plus their front-door/API re-exports
// and the runName/config edges; tolerance widths stay 5/15/10/10).
const GOLDEN = {
  files: { expected: 311, delta: 5 },
  edges: { expected: 1438, delta: 15 },
  valueEdges: { expected: 861, delta: 10 },
  typeEdges: { expected: 577, delta: 10 },
} as const;

/** Re-measured with `ImportTypeNode` collection on the same tree. */
// PB5 re-anchors the exact core baseline: the spawn primitive moves into the
// agent-process family (one value edge replaced by two) and
// contracts/run-context imports the one Event contract and the one
// working-agent process contract instead of restating them (two type edges), so
// 1142 -> 1143 / 650 -> 649 / 492 -> 494. No file moves.
// PD2 batch 2 (commit bcb5782) re-anchors 1143 -> 1139 / 649 -> 648 / 494 -> 491:
// four redundant `export ... from` lines left `internal/authoring/authoring.ts`
// (three type, one value), so the edges those specifiers carried are gone. No
// file, declaration or runtime import moved; PD1 only records the measurement.
// PB8 (commit 36b8e78) re-anchors 1139 -> 1141 / 648 -> 648 / 491 -> 493: the
// one wait record and one spawn outcome add two type edges inside
// `internal/execution/run-workflow` and `internal/command-contract`.
// PB11 batch 4 re-anchors 1141 -> 1140 / 493 -> 492: the dead type re-export
// block left `internal/evidence/evidence.ts` (twelve contract type names, all
// imported directly from `contracts/evidence/evidence.js` elsewhere), so the
// door's last cross-module type edge is gone. No file or runtime import moved.
// PB14 batch 5 re-anchors 1140 -> 1132 / 648 -> 642 / 492 -> 490: six dead
// door re-export blocks leave `internal/execution/agents/agents.ts`,
// `internal/execution/agents/agent-process/agent-process.ts`,
// `internal/execution/sub-prompts/sub-prompts.ts`,
// `internal/run-store/artifacts/artifacts.ts`,
// `internal/execution/failures/failures.ts` and
// `internal/authoring/step/step.ts`, plus the dead type copies at
// `contracts/agents/agent-adapter.types.ts`. Every removed name is still
// declared and still imported by its real consumer from the owning sibling; no
// file or runtime import moved.
// PB16 (commit 287322e) deletes the dead `cli-runtime/catalog` door and its
// `provider-adapter.types.ts` and adds `providers/manifests/model-discovery.ts`
// for the live discovery types, so the tree is 271 -> 270 files and 1132 ->
// 1125 edges; that slice verified only `--check` and left this pin one file and
// seven edges wide.
// PB17 batch 6 re-anchors 1125 -> 1118 / 642 -> 636 / 490 -> 482: seven dead
// re-export edges leave the `manifest-provider` door (five: the argv, output,
// prompts, spawn and two-phase modules), `envelopes/envelopes.ts` (one type
// edge) and `run-continuation/wait/wait.ts` (one value edge). Every removed
// name is still declared where it lives and still imported there by its real
// consumer; no file or runtime import moved.
// PB18 batch 8 re-anchors 1118 -> 1115 / 636 -> 634 / 482 -> 481: three dead
// re-export edges leave core. `custom-provider/custom-provider.ts` loses its
// `build-working-agent-args.js` edge (the runner imports the argv builder
// directly), `run-store/lifecycle/lifecycle.ts` loses its
// `contracts/trailstep/trailstep.js` edge (the contract's real consumers import
// it there), and `run-continuation/run-continuation.types.ts` loses its one
// duplicate type edge to `step/step.js` (the door still imports the handler
// type for `WorkflowInvocationFrame`). Files stay 270.
// W2-A (run-state consolidation) re-anchors 270/1115/634/481 ->
// 275/1154/657/497: the new `contracts/run-state` contract and the
// `internal/run-store/run-state/` fold, reducer, writer, attempts and
// branch-identity modules add five net production files and their import
// edges while the removed attempt-history.ts drops its edges. The GOLDEN
// tolerance windows keep their original widths and follow the measurement.
// W3-B (P1-B: scheduler truth / branch identity / wait-answer / lock-recheck)
// re-anchors 275/1154/657/497 -> 275/1158/658/500: one value and three type
// edges added in the core run-state/replay family; no file move.
// W4-B (P1-C: track.json/branches snapshots and their readers deleted;
// run-state/tail module added) re-anchors 275/1158/658/500 ->
// 276/1165/662/503: one net production file and seven edges (four value, three
// type) in the core run-state/tail family.
// W6-A (wait-artifacts seam + wait request writer) re-anchors
// 276/1165/662/503 -> 277/1174/669/505: one new production file and nine
// edges (seven value, two type).
// W8-A (CLI command helpers) and W8-B (T-3 strict promotion + T-3 test
// repairs + N-5 fact declarations) re-anchor 277/1174/669/505 ->
// 277/1175/670/505: one production value edge; no file move.
// FX1 (R1 run-state review fixes) re-anchors 277/1175/670/505 ->
// 277/1172/668/504: run-state writer/test-support imports removed and the
// continue-retry recovery helper adds no new module edges; no file move.
// Drain waves D1..D6 re-anchor 277/1172/668/504 -> 277/1173/669/504: D4 core
// waits/agent retry/provider lookup adds one production value import
// (TRANSIENT_FAILURE_CODES) for transient failure classification.
// Drain2 fix-now batch C1..C9 (core store/contracts, CLI part A, arch checker,
// core exec, CLI part B, create-flows, dashboard/MCP/provider-pi, delegated flows)
// re-anchors 277/1173/669/504 -> 277/1174/670/504: one production value edge.
// Drain2 run-store containment hardening re-anchors 277/1174/670/504 ->
// 277/1175/671/504: event-log.ts imports resolveContainedRunArtifactPath.
// DRAIN3 D1..D5 re-anchors 277/1175/671/504 -> 277/1180/677/503: five
// production edges (six value, one type removed) from D5's shared
// `writePromptRecord` / `writeStepOutput` seams in `step-artifacts.ts` and
// D1's core provider/config imports; no production file moved.
// DRAIN3 D6 (test infra) moves three fixture modules out of core/src into
// core/test/fixtures, so the production graph shrinks 277/1180/677/503 ->
// 274/1176/677/499 (four type edges leave with the moved fixture modules).
// A17 PS-C1 (D13 surface lock) re-anchors 274/1176/677/499 ->
// 274/1181/679/502 with the five authoring seam edges. A17 PS-R1/PS-R2 then
// re-anchor 274/1181/679/502 -> 277/1219/700/519: three net production files
// (step-phase walker, completed-history support/walk and replay-step-phases
// added; wait/artifacts.ts removed) and thirty-eight edges (twenty-one value,
// seventeen type) across the core execution and run-store families (the final
// two value edges are the wait-artifacts containment and failure-code imports
// in the PS-R2 review-fix).
// A17 PS-R3 adds one production file (`result-shaping.ts`) and five value plus
// five type production edges: 277/1219/700/519 -> 278/1229/705/524.
// A17 PS-R4 re-anchors 278/1229/705/524 -> 278/1222/705/517: the runtime
// options carrier is imported once per boundary instead of repeating the
// scattered agents/process/run-state contract type imports (seven type edges
// removed; files and value edges hold).
// A17 PS-R5 re-anchors 278/1222/705/517 -> 280/1233/710/523: the event fold
// gains the wait-state and branch-state helper modules and their imports.
// A17 PS-R5 review-fix re-anchors 280/1233/710/523 -> 280/1234/711/523: the
// shared payloadString helper adds one value edge from wait-state to
// branch-state; files and type edges hold.
// A17 PS-R6 re-anchors 280/1234/711/523 -> 280/1244/720/524: the archive
// manifest/path owner in artifacts/paths adds its JSON/run-identifier imports
// and the evidence/lifecycle consumers import the shared helpers.
// A17 PS-R7 consolidates event-line validation into run-store/event-line.ts:
// 280/1244/720/524 -> 281/1249/724/525 (one production file, four value and
// one type edge). A17 PS-R8 deletes the duplicate providers/manifests/
// manifest.ts front door: 281/1249/724/525 -> 280/1248/723/525 (one production
// file, one value edge). A17 PS-R9 shares the pure policy checks with config
// parsing and flattened-config detection: 280/1248/723/525 ->
// 280/1252/727/525 (four production value edges; files and type edges hold).
// A17 PS-R10 adds the shared provider-hygiene vocabulary module and consumer
// imports: 280/1252/727/525 -> 281/1259/732/527 (one production file, five
// value edges, two type edges).
// A17 PS-C6 adds the shared workflow-reference contract and watch-observation
// modules plus their colocated tests: 281/1259/732/527 ->
// 283/1270/738/532 (two production files, two test files, six value edges and
// five type edges). The A17 post-review fix shares the run-context branch-state
// scope helper between branch-runner and the single-continuation handoff:
// 283/1270/738/532 -> 283/1272/740/532 (two production value edges).
// Slice A fix round 1 exports coerceScalarStrings from the core api/execution
// seam: 283/1272/740/532 -> 283/1273/741/532 (one production value edge).
// Slice B adds the shared workflow-tag normalization module (`workflow-tags.ts`)
// imported by `define-workflow.ts` and the workflow door: 283/1273/741/532 ->
// 284/1275/743/532 (one production file, two production value edges).
// Residual cleanup adds the defineWorkflow -> shape front-door validation edge:
// 284/1275/743/532 -> 284/1276/744/532.
// S1a storage lifecycle config/defaults adds the core state/lock persistence
// module plus its front-door/public re-exports: 284/1276/744/532 ->
// 285/1283/749/534.
// S1b storage archive tar.gz swap adds the lifecycle/archive codec module and
// folds lifecycle path helpers into artifacts/paths: 285/1283/749/534 ->
// 285/1277/743/534 (six production value edges removed).
// S2 fix round 1 adds the shared directory-guard module and its door
// re-exports: 296/1316/769/547 -> 297/1323/775/548. S3+S4 add the manifest
// child-env module: 297/1323/775/548 -> 298/1333/785/548. S3+S4 fix round 1
// adds one value edge for the shared isPidAlive owner: 1333/785 -> 1334/786.
// Work order A (rank-0 contract purity refactor) moves watch-cursor and
// session-record fs persistence into
// `internal/run-store/artifacts/project-state-store.ts` and re-exports it
// through the artifacts front door: one production file and two value edges,
// 1334/786 -> 1336/788; type edges hold at 548.
// HS3-4/AQ4-3 hot-evidence containment: 299/1336/788/548 -> 299/1339/791/548.
// OI-010 fail-fast cancellation: 299/1339/791/548 -> 299/1349/801/548.
// Slice 2 fix3 (branch-replay-events + shared settlement/replay wiring):
// 299/1349/801/548 -> 300/1361/810/551.
// Live-validation defect fixes (json schema-example modules, json guard/schema
// owner-folder moves, events head reader): 300/1361/810/551 ->
// 304/1375/820/555.
// B3a managed command primitive plus the move into the authoring namespace:
// 304/1375/820/555 -> 305/1384/826/558. B4a prompt execution override adds the
// runtime `isPlainObject` import in dispatch-agent-step: one type edge becomes
// a value edge, 305/1384/826/558 -> 305/1384/827/557.
// Slice 1A (bounded @trailstep/core invocation-frame replay):
// 305/1384/827/557 -> 306/1407/845/562.
// Slice 1B (storage cleaner contracts, runName payload, cleaner envelope):
// 306/1407/845/562 -> 311/1438/861/577.
const MEASURED = {
  files: 311,
  edges: 1438,
  valueEdges: 861,
  typeEdges: 577,
} as const;

function expectWithin(
  actual: number,
  target: { expected: number; delta: number },
  label: string,
): void {
  expect(
    actual,
    `${label}: ${actual} is outside ${target.expected}±${target.delta}`,
  ).toBeGreaterThanOrEqual(target.expected - target.delta);
  expect(
    actual,
    `${label}: ${actual} is outside ${target.expected}±${target.delta}`,
  ).toBeLessThanOrEqual(target.expected + target.delta);
}

describe("golden graph for the real tree", () => {
  it("reproduces Appendix A and serializes byte-for-byte identically across builds", () => {
    const first = buildGraph({
      projectRoot: REPO_ROOT,
      tsconfig: CORE_TSCONFIG,
      manifest,
    });
    const second = buildGraph({
      projectRoot: REPO_ROOT,
      tsconfig: CORE_TSCONFIG,
      manifest,
    });

    expectWithin(first.stats.files, GOLDEN.files, "files");
    expectWithin(first.stats.edges, GOLDEN.edges, "edges");
    expectWithin(first.stats.valueEdges, GOLDEN.valueEdges, "value edges");
    expectWithin(first.stats.typeEdges, GOLDEN.typeEdges, "type edges");
    expect(first.stats.resolutionErrors).toBe(0);

    // Exact, per the fix round: the four collected `ImportTypeNode` references
    // must be counted (not merely inside tolerance), and nothing else moved.
    expect({
      files: first.stats.files,
      edges: first.stats.edges,
      valueEdges: first.stats.valueEdges,
      typeEdges: first.stats.typeEdges,
    }).toEqual(MEASURED);

    const firstJson = JSON.stringify(summarizeGraph(first), null, 2);
    const secondJson = JSON.stringify(summarizeGraph(second), null, 2);
    expect(secondJson).toBe(firstJson);

    // Every edge has a source file, so the per-group totals plus the ungrouped
    // root bucket must account for all of them.
    const summary = summarizeGraph(first);
    const groupedEdges = summary.groups.reduce(
      (total, group) => total + group.valueEdgesOut + group.typeEdgesOut,
      0,
    );
    expect(groupedEdges + summary.ungroupedValueEdgesOut + summary.ungroupedTypeEdgesOut).toBe(
      summary.edges,
    );

    console.log(
      `golden core/src: files=${first.stats.files} edges=${first.stats.edges} ` +
        `value=${first.stats.valueEdges} type=${first.stats.typeEdges} ` +
        `unresolved=${first.stats.resolutionErrors}`,
    );
  }, 30_000);

  it("builds the full core/src graph within a load-tolerant CPU-time guard", () => {
    // DRAIN3 D6 shrank the production tree to 274 files / 1176 edges by moving
    // the fixture modules out of core/src. The regression guard measures
    // process CPU time (user+system) rather than wall clock: under a cold
    // parallel `pnpm verify --force` wall time was observed above 5 s from
    // scheduler contention alone, while the build's own CPU work stays near
    // the ~0.7 s unloaded baseline. Best-of-3 keeps a single GC/IO spike from
    // deciding the verdict. A generous wall-clock ceiling remains as a hang
    // guard; the 4 s CPU bound is ~5x the unloaded CPU work and still catches
    // a real regression without being host-load sensitive.
    const cpuSamples: number[] = [];
    const wallSamples: number[] = [];
    let graph: ReturnType<typeof buildGraph> | undefined;
    for (let sample = 0; sample < 3; sample += 1) {
      const cpuStartedAt = process.cpuUsage();
      const startedAt = performance.now();
      graph = buildGraph({
        projectRoot: REPO_ROOT,
        tsconfig: CORE_TSCONFIG,
        manifest,
      });
      wallSamples.push(performance.now() - startedAt);
      const cpu = process.cpuUsage(cpuStartedAt);
      cpuSamples.push((cpu.user + cpu.system) / 1_000);
    }
    const elapsedCpuMs = Math.min(...cpuSamples);
    const elapsedWallMs = Math.min(...wallSamples);

    expect(graph?.stats.files ?? 0).toBeGreaterThan(0);
    console.log(
      `core/src graph CPU time: best ${elapsedCpuMs.toFixed(0)} ms of ` +
        `[${cpuSamples.map((sample) => sample.toFixed(0)).join(", ")}] ms; ` +
        `wall best ${elapsedWallMs.toFixed(0)} ms of ` +
        `[${wallSamples.map((sample) => sample.toFixed(0)).join(", ")}] ms ` +
        `(${graph?.stats.files ?? 0} files, ${graph?.stats.edges ?? 0} edges)`,
    );
    expect(elapsedCpuMs).toBeLessThan(4_000);
    expect(elapsedWallMs).toBeLessThan(30_000);
  }, 60_000);
});
