import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot } from "./root.js";

const repoRoot = findRepoRoot();
const LAUNCHER = "mountain/trailstep-policy/launch.mjs";
const GENERIC_LAUNCHER = "mountain/arch/launch.mjs";
const LOADER = "mountain/arch/typescript-loader.mjs";

const cleanup: string[] = [];

afterEach(() => {
  for (const directory of cleanup.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function rootScripts(): Record<string, string> {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  return manifest.scripts ?? {};
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "trailstep-arch-cli-"));
  cleanup.push(directory);
  return directory;
}

function runFrom(directory: string, launcher: string): string {
  return execFileSync(process.execPath, [launcher, "--help"], {
    cwd: directory,
    encoding: "utf8",
    timeout: 30_000,
  });
}

/* These entrypoint checks spawn the launcher (one builds the full consumer
 * graph); explicit 60/120s opt-ins cover the process time over the 10s default. */
describe("portable architecture CLI entry", () => {
  it("points the root arch scripts at the committed launcher", () => {
    const scripts = rootScripts();

    expect(scripts["arch:check"]).toBe(`node ${LAUNCHER}`);
    expect(scripts["arch:explain"]).toBe(`node ${LAUNCHER} --explain`);
    expect(scripts["check:dead-code:report"]).toBe(`node ${LAUNCHER} --dead-code`);
    expect(scripts["check:dead-code:gate"]).toBe(
      `node ${LAUNCHER} --dead-code --gate --fail-on-unallowlisted`,
    );

    for (const name of ["verify", "verify:quick"]) {
      expect(scripts[name]).toContain("pnpm arch:check");
      expect(scripts[name]).not.toContain("mountain/arch/dist");
    }
    expect(scripts.verify).toContain("pnpm check:dead-code:gate");
    expect(scripts["verify:quick"]).not.toContain("check:dead-code");
  });

  it("exposes the command-ladder aliases and orders verify cheap checks first", () => {
    const scripts = rootScripts();

    expect(scripts["test:fast"]).toBe("turbo run test:fast");
    expect(scripts["test:e2e"]).toBe("turbo run test:e2e");
    expect(scripts["test:changed"]).toBe("node scripts/changed-lane.ts test:fast");
    expect(scripts["typecheck:changed"]).toBe("node scripts/changed-lane.ts typecheck");
    expect(scripts["verify:quick"]).toBe("pnpm lint:changed && pnpm arch:check --changed");
    expect(scripts.preflight).toBe("node scripts/changed-lane.ts preflight");
    expect(scripts["verify:full"]).toBe("pnpm preflight");
    expect(scripts["smoke:surface"]).toBe("pnpm build && node scripts/smoke-surface.ts");

    const verify = scripts.verify ?? "";
    const ordered = [
      "pnpm check:lockfile-sync",
      "pnpm check:public-packages",
      "node scripts/check-local-artifact-ignore.ts",
      "pnpm lint",
      "pnpm typecheck",
      "pnpm arch:check --check",
      "pnpm check:dead-code:gate",
      "pnpm exec turbo run test:fast",
    ];
    let cursor = -1;
    for (const step of ordered) {
      const index = verify.indexOf(step, cursor + 1);
      expect(index, `${step} must appear in verify in cheap-first order`).toBeGreaterThan(cursor);
      cursor = index;
    }
  });

  it("bounds packed-consumer child processes with explicit timeouts and failure reporting", () => {
    const script = readFileSync(join(repoRoot, "scripts", "check-packed-consumer.ts"), "utf8");

    expect(script).toMatch(/spawnSync\([\s\S]*?timeout: CLI_TIMEOUT_MS/u);
    expect(script).toMatch(/exceeded the \$\{CLI_TIMEOUT_MS\}ms timeout/u);
    expect(script).toMatch(/execFileSync\("pnpm", \["install"[\s\S]*?timeout: INSTALL_TIMEOUT_MS/u);
    expect(script).toMatch(
      /execFileSync\(process\.execPath, \[scriptPath\][\s\S]*?timeout: CLI_TIMEOUT_MS/u,
    );
  });

  it("wires the strict V-10 gate into CI", () => {
    const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");

    expect(workflow).toContain("check:dead-code:gate");
    expect(rootScripts()["check:dead-code:gate"]).toContain("--fail-on-unallowlisted");
  });

  it("keeps the launcher and loader in source control", () => {
    expect(existsSync(join(repoRoot, LAUNCHER))).toBe(true);
    expect(existsSync(join(repoRoot, GENERIC_LAUNCHER))).toBe(true);
    expect(existsSync(join(repoRoot, LOADER))).toBe(true);
  });

  it("runs the generic launcher against the consumer manifest with declared rule modules", () => {
    const directory = temporaryDirectory();
    const scorecard = join(directory, "scorecard.json");
    const stdout = execFileSync(
      process.execPath,
      [join(repoRoot, GENERIC_LAUNCHER), "--check", "--json", "--out", scorecard],
      { cwd: repoRoot, encoding: "utf8", timeout: 120_000 },
    );
    const parsed = JSON.parse(stdout) as { scorecard: { strictViolations: number } };
    expect(parsed.scorecard.strictViolations).toBe(0);
    const written = JSON.parse(readFileSync(scorecard, "utf8")) as {
      trees: unknown[];
      files: { total: number };
      edges: { total: number };
      strictViolations: number;
    };
    expect(written.trees).toHaveLength(15);
    // Slice D measured evidence: +1 production file and +2 edges over the
    // Slice C baseline 1141/3446 (watch cursor/log/result modules and their
    // imports in the CLI tree). Slice D fix round 1 adds +1 CLI test edge
    // (markProjectRoot import in watch-command.test.ts) -> 1142/3449.
    // Residual cleanup adds the defining/shared-resolver validation edges
    // (core defineWorkflow -> shape, MCP tools re-export seam): 1142/3449 ->
    // 1142/3452. The S1a storage lifecycle config/defaults slice adds the core
    // state/lock persistence module and its re-exports plus its test: 1142/3452
    // -> 1145/3461.
    // S1b storage archive tar.gz swap removes six core production value edges
    // (lifecycle path helpers fold into artifacts/paths): 3461 -> 3455.
    // S2 storage lifecycle expansion adds the shared contract homes, storage
    // primitives and cleanup action/test modules while deleting the CLI
    // watch-cursor module: 1145/3455 -> 1160/3508. S2 fix round 1 adds the
    // shared directory-guard module and its door re-exports (plus one core
    // test import edge): 1160/3508 -> 1161/3516. S3+S4 add the CLI storage
    // lifecycle trigger module and four tests: 1161/3516 -> 1167/3541.
    // S3+S4 fix round 1 adds one core value edge for the shared isPidAlive
    // owner: 3541 -> 3542. S6 adds the policy repo hygiene test file and its
    // root facade import edge: 1167/3542 -> 1168/3543. Work order B adds two
    // CLI test edges (storage-command.test.ts imports the storage door and
    // the command-contract error type for the direct lock-error pin):
    // 1168/3543 -> 1168/3545.
    // Work order A (rank-0 contract purity refactor) adds one production core
    // file (`internal/run-store/artifacts/project-state-store.ts`) and its two
    // production value edges (artifacts front-door re-export and the
    // contracts/trailstep import), plus six test edges: cleanup.test.ts and
    // sessions.test.ts import the artifacts door, project-state-store.test.ts
    // imports the owner module and the trailstep contract helpers, and
    // index.test.ts adds two root type-reference edges. Re-anchored
    // 1168/3545 -> 1170/3553. S1 generic CLI config discovery drops the
    // source-mode workspace-root import from mountain/arch/src/cli/cli.ts:
    // 3553 -> 3552 edges (one production value edge); files stay 1170.
    // S2 adds the policy manifest-profile module (+1 production file, +4
    // production value edges) and the minimal-profile checker test (+1 test
    // file, +1 test edge): 1170/3552 -> 1172/3557.
    // S2 fix adds the policy shape-validation module (+1 production file,
    // +1 value edge, +1 type edge) and its shape test (+1 test file, +1 test
    // edge): 1172/3557 -> 1174/3560.
    // S3 adds the declarative package-model validation module (+1 production
    // file, +1 value edge, +1 type edge) and drops two production value edges
    // from the generic checker's workspace-layout imports: 1174/3560 ->
    // 1175/3560 (value 1746 -> 1745, type 946 -> 947). The S3 fix adds its
    // package-model validation test file and index import edge: 1175/3560 ->
    // 1176/3561.
    // S4 adapter registry/path-only support adds only imports inside existing
    // arch sources/tests (no new files in the TrailStep gate): +3 production
    // edges (1 value, 2 type) and +1 test edge, 1176/3561 -> 1176/3565.
    // The S4 fix adds one test import (`runRules` in placement-counters.test):
    // 1176/3565 -> 1176/3566. S5 adds the custom-rule-module and dead-code
    // runner test files (one test edge each): 1176/3566 -> 1178/3568.
    // Post-rename tree baseline (HS8-1 validation replay and the flows
    // reliability test) measured 1172 files / 3567 edges; HS3-4/AQ4-3
    // hot-evidence containment adds three core production value edges:
    // 1172/3567 -> 1172/3570. OI-010 fail-fast cancellation adds one core
    // test file and sixteen core edges (ten production value, six test):
    // 1172/3570 -> 1173/3586.
    // OI-017 WO-1a/1b adds the CLI scope-layout owner and its test file,
    // re-anchoring the branch graph to 1175/3610 (the core test-edge delta
    // 415 -> 417 from the prior core cancellation commit is measured there too).
    // Merging main's S1-S5 architecture/policy graph with the branch's
    // HS8-1/HS3-4/OI-010/OI-017 graph re-anchors the combined measured graph
    // to 1183 files / 3625 edges.
    // Structured --json errors + .ts rule-module loading add arch
    // errors.ts/help.ts and errors.test.ts plus policy manifest-error (with
    // path-utils folded into tree-policy and manifest-profile renamed to
    // profile), re-anchoring to 1186 files / 3630 edges. Slice 2 orchestrator
    // adds workflow modules/tests and ref helpers: 1206 files / 3681 edges.
    // Slice 2 fix3 adds branch-replay-events plus the shared branch settlement
    // wiring across scheduler, retry-plan and replay: 1207 files / 3693 edges.
    // Slice 3 retires the removed delegate package: 1207 -> 1191 files and
    // 3693 -> 3667 edges (16 files / 26 edges removed).
    // Live-validation defect fixes add the json schema-example modules, move
    // json guards/schema into owner folders, add the bounded events head reader
    // and its tests, and add two CLI test files: 1191 -> 1200 files and
    // 3667 -> 3690 edges. Verification-loop slices 1-3 add 22 flows files and
    // 66 flows edges: 1200 -> 1222 files and 3690 -> 3756 edges.
    // Review/retro work-order slice 1 adds the authoring evidence digest helper
    // and its test: 1222 -> 1224 files and 3756 -> 3759 edges.
    // Review/retro work-order slice 2 adds the projectReview workflow and
    // shared project-context modules (9 production files, 8 tests) plus the
    // routing manifest move into shared, and its blocking-placement fix adds
    // the owned reviews band door and colocated test: 1224 -> 1243 files and
    // 3759 -> 3798 edges.
    // Review/retro work-order slice 3 adds the retro workflow files under the
    // existing reviews band root: 1243 -> 1253 files and 3798 -> 3830 edges.
    // Review/retro work-order slice 4 adds the schedule command folder (7
    // production files, 7 test files) and the shared input-validation failure
    // helper: 1253 -> 1267 files and 3830 -> 3867 edges.
    // Rebasing feedback-loops onto that base merges the Phase A/B work with the
    // review/retro/schedule work: 1267 -> 1325 files and 3867 -> 4062 edges.
    // Final Phase C implementation-loop slice: 1325 -> 1334 files and 4062 ->
    // 4102 edges.
    // Slice 1A (bounded @trailstep/core invocation-frame replay): 1334 -> 1337
    // files and 4102 -> 4133 edges. Slice 1B (saved-flow store/descriptor/
    // mapping/composition runtime core): 1337 -> 1350 files and 4133 -> 4168
    // edges. Slice 2 (resolver/catalog/MCP integration + pipe/--save CLI):
    // 1350 -> 1360 files and 4168 -> 4215 edges. Saved-flow dead-code cleanup
    // drops the door's unused mapping re-export edge pair: 4215 -> 4213.
    // Feedback-loops coherence Slice 1 unifies project contracts (nested
    // project-contracts resolver/validator/renderer plus tests; surface-contract
    // moved under shared/project-context; old parent project-context
    // loader/renderer/types removed): 1360 -> 1362 files and 4213 -> 4227 edges.
    // Feedback-loops coherence Slice 2 adds the shared deterministic verify
    // executor and its test and switches the shared command runner to the
    // managed process primitive: 1362 -> 1364 files and 4227 -> 4233 edges.
    // Feedback-loops coherence Slice 3 changes only repo-local scripts/
    // (smoke-surface/sandbox real-surface fixtures and managed cleanup), outside
    // the analyzed tree: files/edges stay 1364 / 4233.
    // The fleet-view merge adds CLI `ps` files/tests and MCP `trst_list_runs`
    // tests (+5 files, +13 edges). Slice 1B (storage cleaner contracts, runName
    // payload, cleaner envelope) adds core production/tests and authoring test
    // edges (+8 files, +55 edges): combined 1364 -> 1377 files and 4233 -> 4301
    // edges. The integrated Slice 2/3 re-anchor (CLI cleaner
    // resolution/runner/machine JSON and flows worktree cleaner + group move)
    // adds 17 files and 37 edges: 1377 -> 1394 files and 4301 -> 4338 edges;
    // trees stay 15 and strict violations stay 0.
    expect(written.files.total).toBe(1394);
    expect(written.edges.total).toBe(4338);
    expect(written.strictViolations).toBe(0);
  }, 120_000);

  it("runs from an unrelated working directory without a dist build", () => {
    const output = runFrom(temporaryDirectory(), join(repoRoot, LAUNCHER));

    expect(output).toContain("Usage:");
  }, 60_000);

  it.skipIf(process.platform === "win32")("runs through a symlinked launcher", () => {
    const directory = temporaryDirectory();
    const link = join(directory, "arch-launch.mjs");
    symlinkSync(join(repoRoot, LAUNCHER), link);

    const output = runFrom(directory, link);

    expect(output).toContain("Usage:");
  });
});
