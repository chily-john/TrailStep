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
    expect(written.trees).toHaveLength(16);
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
    // 1168/3545 -> 1170/3553.
    // Post-rename tree baseline (HS8-1 validation replay and the flows
    // reliability test) measured 1172 files / 3567 edges; HS3-4/AQ4-3
    // hot-evidence containment adds three core production value edges:
    // 1172/3567 -> 1172/3570. OI-010 fail-fast cancellation adds one core
    // test file and sixteen core edges (ten production value, six test):
    // 1172/3570 -> 1173/3586.
    // OI-017 WO-1a/1b adds the CLI scope-layout owner and its test file,
    // re-anchoring the measured graph to 1175/3610 (the core test-edge delta
    // 415 -> 417 from the prior core cancellation commit is measured here too).
    expect(written.files.total).toBe(1175);
    expect(written.edges.total).toBe(3610);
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
