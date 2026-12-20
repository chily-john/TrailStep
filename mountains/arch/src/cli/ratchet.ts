/**
 * The `--ratchet` mode: compare the merge base's scorecard against HEAD's.
 *
 * A policy pin is a test, and a test can be re-anchored. The ratchet is what
 * notices: it measures the merge base and HEAD and fails when a tree's strict
 * count rises or a `block` gate is demoted to `report`. It reads the scorecard,
 * never the manifest's gates, so the comparison is data rather than a rule.
 *
 * The base measurement runs in a detached temporary worktree, so the analysis
 * reads the base tree's files. The worktree needs no `node_modules`: this
 * process supplies `typescript`, and nothing here spawns a package manager. It
 * is removed in a `finally`, on the failure path included.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ArchRegistry, ArchTree } from "../arch/arch.js";
import { workspacePackagePathForName } from "../repo/repo.js";
import { createGitRunner, type GitRunner } from "./changed.js";
import type { ArchReport, ArchReportPaths } from "./report.js";

type RatchetGate = "block" | "report";

/** The two scorecard fields the ratchet compares, one per tree. */
export interface RatchetEntry {
  readonly id: string;
  readonly gate: RatchetGate;
  readonly strictViolations: number;
}

/** One tree whose `(strict, gate)` pair differs between base and HEAD. */
interface RatchetChange {
  readonly id: string;
  /** `null` when the tree exists on only one side of the comparison. */
  readonly strictBase: number | null;
  readonly strictHead: number | null;
  readonly gateBase: RatchetGate | null;
  readonly gateHead: RatchetGate | null;
}

type RatchetFailureCode = "strict-rise" | "gate-demoted" | "new-blocking-tree" | "removed-tree";

interface RatchetFailure {
  readonly code: RatchetFailureCode;
  readonly treeId: string;
  readonly message: string;
}

interface RatchetComparison {
  /** Every tree id on either side; the denominator of "N trees compared". */
  readonly compared: number;
  readonly changes: readonly RatchetChange[];
  readonly failures: readonly RatchetFailure[];
}

function isRatchetGate(value: string): value is RatchetGate {
  return value === "block" || value === "report";
}

/**
 * The pure verdict table. Only two measurements per tree are read, so the same
 * comparison serves the CI ratchet and any future per-tree-config product.
 *
 * | base            | head                                                      |
 * |-----------------|-----------------------------------------------------------|
 * | present         | strict rose → fail; `block` demoted to `report` → fail     |
 * | present         | strict equal/fell, or `report` promoted to `block` → pass  |
 * | absent          | `block` with strict > 0 → fail; anything else → pass       |
 * | present         | absent → fail (a removed tree silences its debt)          |
 */
export function compareRatchet(
  base: readonly RatchetEntry[],
  head: readonly RatchetEntry[],
): RatchetComparison {
  const baseById = new Map(base.map((entry) => [entry.id, entry]));
  const headById = new Map(head.map((entry) => [entry.id, entry]));
  const ids = [...new Set([...baseById.keys(), ...headById.keys()])].sort();

  const changes: RatchetChange[] = [];
  const failures: RatchetFailure[] = [];
  for (const id of ids) {
    const before = baseById.get(id);
    const after = headById.get(id);

    if (before === undefined && after === undefined) {
      continue;
    }
    if (before === undefined && after !== undefined) {
      if (after.gate === "block" && after.strictViolations > 0) {
        failures.push({
          code: "new-blocking-tree",
          treeId: id,
          message: `${id}: new blocking tree with ${after.strictViolations} strict violation(s)`,
        });
      }
      changes.push({
        id,
        strictBase: null,
        strictHead: after.strictViolations,
        gateBase: null,
        gateHead: after.gate,
      });
      continue;
    }
    if (before !== undefined && after === undefined) {
      failures.push({
        code: "removed-tree",
        treeId: id,
        message: `${id}: tree removed since the merge base (a removed tree silences its debt)`,
      });
      changes.push({
        id,
        strictBase: before.strictViolations,
        strictHead: null,
        gateBase: before.gate,
        gateHead: null,
      });
      continue;
    }
    if (before === undefined || after === undefined) {
      continue;
    }

    if (after.strictViolations > before.strictViolations) {
      failures.push({
        code: "strict-rise",
        treeId: id,
        message: `${id}: strict violations rose ${before.strictViolations} -> ${after.strictViolations}`,
      });
    }
    if (before.gate === "block" && after.gate === "report") {
      failures.push({
        code: "gate-demoted",
        treeId: id,
        message: `${id}: gate demoted block -> report (a block gate must not be demoted)`,
      });
    }
    if (before.strictViolations !== after.strictViolations || before.gate !== after.gate) {
      changes.push({
        id,
        strictBase: before.strictViolations,
        strictHead: after.strictViolations,
        gateBase: before.gate,
        gateHead: after.gate,
      });
    }
  }

  return { compared: ids.length, changes, failures };
}

function countText(value: number | null): string {
  return value === null ? "-" : String(value);
}

function gateText(value: RatchetGate | null): string {
  return value ?? "-";
}

/** `id: strict base -> head, gate base -> head`, with `-` for a missing side. */
export function formatRatchetChange(change: RatchetChange): string {
  return `${change.id}: strict ${countText(change.strictBase)} -> ${countText(change.strictHead)}, gate ${gateText(change.gateBase)} -> ${gateText(change.gateHead)}`;
}

/** The human verdict: one line per changed tree, then clean or every failure. */
export function renderRatchet(comparison: RatchetComparison): string {
  const lines = comparison.changes.map(formatRatchetChange);
  if (comparison.failures.length === 0) {
    lines.push(`architecture ratchet: clean (${comparison.compared} trees compared)`);
  } else {
    lines.push(
      `architecture ratchet: ${comparison.failures.length} failure(s) — blocking`,
      ...comparison.failures.map((failure) => `  [${failure.code}] ${failure.message}`),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** `--json`: the same verdict as data; not required by CI, but cheap and stable. */
export function ratchetJson(baseLabel: string, comparison: RatchetComparison): string {
  return JSON.stringify(
    {
      base: baseLabel,
      compared: comparison.compared,
      clean: comparison.failures.length === 0,
      changes: comparison.changes,
      failures: comparison.failures,
    },
    null,
    2,
  );
}

export interface RatchetExecution {
  /** Everything the mode prints; the CLI owns the IO channel, not the wording. */
  readonly output: string;
  readonly exitCode: number;
}

/**
 * Runs the mode and renders its verdict: the no-delta answer, the human change
 * lines plus the clean/failure verdict, or the `--json` object.
 */
export function executeRatchet(
  baseRef: string,
  seams: RatchetSeams,
  format: "human" | "json",
): RatchetExecution {
  const outcome = runRatchet(baseRef, seams);
  if (outcome.kind === "no-delta") {
    if (format === "json") {
      const empty = compareRatchet([], []);
      return { output: `${ratchetJson(outcome.base, empty)}\n`, exitCode: 0 };
    }
    return { output: "no architecture delta (base is HEAD)\n", exitCode: 0 };
  }
  const output =
    format === "json"
      ? `${ratchetJson(outcome.base, outcome.comparison)}\n`
      : `arch:check --ratchet  base: ${outcome.base}\n${renderRatchet(outcome.comparison)}`;
  return {
    output,
    exitCode: outcome.comparison.failures.length === 0 ? 0 : 1,
  };
}

/**
 * Fail-closed validation of one measured scorecard. Kept out of the comparator
 * on purpose: a table cannot tell "missing tree" from "removed tree", so a
 * malformed or incomplete measurement is an operational error (exit 2), never a
 * silent smaller comparison.
 */
export function ratchetScorecardProblems(
  label: string,
  scorecard: { readonly trees: readonly RatchetEntry[] },
  analyzedTreeIds: readonly string[],
): string[] {
  const problems: string[] = [];
  if (scorecard.trees.length === 0) {
    problems.push(`${label} scorecard carries no trees`);
  }
  const seen = new Set<string>();
  for (const tree of scorecard.trees) {
    if (typeof tree.id !== "string" || tree.id.trim() === "") {
      problems.push(`${label} scorecard has a tree without an id`);
      continue;
    }
    if (seen.has(tree.id)) {
      problems.push(`${label} scorecard repeats tree "${tree.id}"`);
    }
    seen.add(tree.id);
    if (!Number.isInteger(tree.strictViolations) || tree.strictViolations < 0) {
      problems.push(
        `${label} scorecard tree "${tree.id}" has an invalid strict count "${String(tree.strictViolations)}"`,
      );
    }
    if (!isRatchetGate(tree.gate)) {
      problems.push(`${label} scorecard tree "${tree.id}" has an unknown gate "${tree.gate}"`);
    }
  }
  for (const id of analyzedTreeIds) {
    if (!seen.has(id)) {
      problems.push(`${label} scorecard omits analyzed tree "${id}"`);
    }
  }
  return problems;
}

/** The measurement seam: production passes `runArchReport`. */
type RatchetMeasure = (paths: ArchReportPaths) => ArchReport;

/** The policy that belongs to one checkout: its trees plus shared registry. */
export interface RatchetPolicy {
  readonly trees: readonly ArchTree[];
  readonly registry: ArchRegistry;
}

export interface RatchetSeams {
  /** The working tree the ratchet compares HEAD from. */
  readonly repoRoot: string;
  /** Injectable only for tests; production spawns the real git subprocess. */
  readonly git?: GitRunner;
  readonly measure: RatchetMeasure;
  /** The trees to analyze at HEAD (the current registry's trees). */
  readonly trees: readonly ArchTree[];
  /** The full HEAD registry for the repo-level package rule G9. */
  readonly registry?: ArchRegistry;
  /**
   * Loads the policy that belongs to a checkout root (the base worktree at
   * measurement time). Production reads that checkout's committed manifest
   * module; tests inject a fixture policy.
   */
  readonly loadPolicy?: (repoRoot: string) => RatchetPolicy;
}

/**
 * Loads the manifest module committed in another checkout, in a child Node
 * process so this process's module cache and policy imports stay untouched.
 * The child needs no `node_modules`: Node strips the TypeScript types and the
 * repo's `.js`-to-`.ts` loader resolves the manifest's relative imports.
 */
function loadPolicyFromCheckout(repoRoot: string, loaderRoot: string): RatchetPolicy {
  const basePackageRoot = workspacePackagePathForName(repoRoot, "@trailstep/factory-arch");
  if (basePackageRoot === undefined) {
    throw new Error(
      `base checkout at ${repoRoot} has no committed manifest module: the workspace layout names no @trailstep/factory-arch package; cannot load its architecture policy`,
    );
  }
  const manifestPath = path.join(repoRoot, basePackageRoot, "src", "arch", "manifest.ts");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `base checkout at ${repoRoot} has no committed manifest module at ${manifestPath}; cannot load its architecture policy`,
    );
  }
  const loaderPackageRoot = workspacePackagePathForName(loaderRoot, "@trailstep/factory-arch");
  const loaderPath =
    loaderPackageRoot === undefined
      ? ""
      : path.join(loaderRoot, loaderPackageRoot, "typescript-loader.mjs");
  const script = `const { manifest } = await import(${JSON.stringify(pathToFileURL(manifestPath).href)}); process.stdout.write(JSON.stringify(manifest));`;
  const args = [
    ...(loaderPath !== "" && existsSync(loaderPath)
      ? ["--import", pathToFileURL(loaderPath).href]
      : []),
    "--input-type=module",
    "-e",
    script,
  ];
  let stdout: string;
  try {
    stdout = execFileSync(process.execPath, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot load architecture policy from ${repoRoot}: ${detail}`);
  }
  const registry = JSON.parse(stdout) as ArchRegistry;
  return { trees: registry.trees, registry };
}

type RatchetOutcome =
  | { readonly kind: "no-delta"; readonly base: string }
  | { readonly kind: "compared"; readonly base: string; readonly comparison: RatchetComparison };

function requireGit(runner: GitRunner, args: readonly string[], command: string): string {
  const result = runner(args);
  if (!result.ok) {
    throw new Error(`${command} failed: ${result.stderr.trim() || "git exited non-zero"}`);
  }
  return result.stdout.trim();
}

/**
 * Removes the temporary worktree and, if `git worktree remove` refuses, prunes
 * the admin entry after deleting the directory. A leftover `.git/worktrees`
 * entry is a defect, so the fallback is unconditional.
 */
function removeWorktree(git: GitRunner, worktreePath: string): void {
  const removed = git(["worktree", "remove", "--force", worktreePath]);
  if (!removed.ok) {
    rmSync(worktreePath, { recursive: true, force: true });
    git(["worktree", "prune"]);
  }
}

/**
 * Resolves the merge base, measures it in a detached worktree, measures HEAD in
 * the working tree, and compares the two scorecards by tree id. Throws (exit 2)
 * on an unresolvable base, a missing merge base, a failed worktree add, or a
 * malformed measurement; the worktree is cleaned up on every one of those paths.
 */
export function runRatchet(baseRef: string, seams: RatchetSeams): RatchetOutcome {
  const git = seams.git ?? createGitRunner(seams.repoRoot);

  const resolved = git(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
  const commit = resolved.ok ? resolved.stdout.trim() : "";
  if (commit === "") {
    const detail = resolved.stderr.trim();
    throw new Error(
      `--ratchet --base "${baseRef}" does not resolve to a commit${detail === "" ? "" : ` (${detail})`}; refusing a HEAD-only ratchet.`,
    );
  }

  const mergeBaseResult = git(["merge-base", "HEAD", commit]);
  const mergeBase = mergeBaseResult.ok ? mergeBaseResult.stdout.trim() : "";
  if (mergeBase === "") {
    const detail = mergeBaseResult.stderr.trim();
    throw new Error(
      `--ratchet --base "${baseRef}" has no merge base with HEAD${detail === "" ? "" : ` (${detail})`}; refusing a HEAD-only ratchet.`,
    );
  }
  const base = `merge-base HEAD ${baseRef} (${mergeBase.slice(0, 12)})`;

  const head = requireGit(git, ["rev-parse", "HEAD"], "git rev-parse HEAD");
  if (head === "") {
    throw new Error("git rev-parse HEAD returned no commit; refusing a ratchet without a HEAD.");
  }
  if (mergeBase === head) {
    return { kind: "no-delta", base };
  }

  const scratch = mkdtempSync(path.join(tmpdir(), "arch-ratchet-"));
  const worktree = path.join(scratch, "base");
  try {
    const added = git(["worktree", "add", "--detach", "--quiet", worktree, mergeBase]);
    if (!added.ok) {
      throw new Error(`git worktree add failed: ${added.stderr.trim() || "git exited non-zero"}`);
    }
    const basePolicy = (
      seams.loadPolicy ?? ((root) => loadPolicyFromCheckout(root, seams.repoRoot))
    )(worktree);
    const baseReport = seams.measure({
      repoRoot: worktree,
      trees: basePolicy.trees,
      registry: basePolicy.registry,
    });
    const headReport = seams.measure({
      repoRoot: seams.repoRoot,
      trees: seams.trees,
      registry: seams.registry,
    });

    const problems = [
      ...ratchetScorecardProblems(
        `base (${mergeBase.slice(0, 12)})`,
        baseReport.scorecard,
        baseReport.trees.map((tree) => tree.tree.id),
      ),
      ...ratchetScorecardProblems(
        "HEAD",
        headReport.scorecard,
        headReport.trees.map((tree) => tree.tree.id),
      ),
    ];
    if (problems.length > 0) {
      throw new Error(
        `architecture ratchet cannot compare (${problems.length} malformed scorecard problem${
          problems.length === 1 ? "" : "s"
        }):\n${problems.map((problem) => `  - ${problem}`).join("\n")}`,
      );
    }

    return {
      kind: "compared",
      base,
      comparison: compareRatchet(baseReport.scorecard.trees, headReport.scorecard.trees),
    };
  } finally {
    removeWorktree(git, worktree);
    rmSync(scratch, { recursive: true, force: true });
  }
}
