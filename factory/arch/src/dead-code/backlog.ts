/**
 * The backlog artifact: unallowlisted findings grouped by the tree that owns
 * them, plus the measurement a reader needs to trust the grouping.
 *
 * The report carries the four lists V-10 needs:
 * - `declaredPublicSurface` — symbols reachable from a published package's
 *   entry (or its `api/` seam) that nothing inside the repo consumes. This is
 *   informational: it is how a published package's API is *supposed* to look.
 * - `testOnlyExports` (PA4) — symbols whose only consumers are tests, found by
 *   the test import-graph pass. Test-support API, never a deletion candidate.
 * - `requiredByRuleExports` (PB21) — symbols the strict N-3 concept roster
 *   requires to stay exported. Required-by-rule surface, never a deletion
 *   candidate.
 * - `internalDeadExports` — everything else. This is the fix backlog, and all
 *   of the tree grouping applies to it.
 *
 * The tree list is passed in (the registry's order and roots), never guessed:
 * "which trees exist" has one owner, and the report must not invent a second
 * answer. A finding outside every declared tree — a root script, a root
 * dependency — lands in a single `(repo root)` bucket so it is visible instead
 * of dropped.
 *
 * Only unallowlisted findings are listed. Allowed findings are counted, not
 * enumerated (the allowlist already names them), and expired entries are
 * carried separately because their findings re-enter this list by construction.
 * Ordering is total and stable, so two runs over the same repo state produce
 * byte-identical artifacts.
 */

import type { AllowlistEntry, AllowlistProblem } from "./allowlist.js";
import type { DeadCodeEvaluation, SurfaceFinding } from "./gate.js";
import type { KnipConfigReview } from "./knip-config.js";
import type { OtherFinding } from "./knip-report.js";

/** The one bucket for files outside every declared tree. */
const REPO_ROOT_TREE_ID = "(repo root)";

/** One tree's unallowlisted internal dead exports. */
interface BacklogTree {
  readonly id: string;
  readonly root: string;
  readonly count: number;
  readonly findings: readonly SurfaceFinding[];
}

/** One list's measured counts. */
interface BacklogSurfaceCounts {
  readonly findings: number;
  readonly allowed: number;
  readonly unallowlisted: number;
}

/** The machine-readable backlog `--report` writes. */
export interface DeadCodeBacklog {
  /** Where the allowlist was read from, repo-relative. */
  readonly allowlist: string;
  readonly counts: {
    /** Every symbol finding knip reported (allowed + unallowlisted). */
    readonly findings: number;
    /** Distinct files those findings live in. */
    readonly files: number;
    /** Findings covered by an unexpired entry. */
    readonly allowed: number;
    /** Findings with no entry, or with an expired one. */
    readonly unallowlisted: number;
    /** Allowlist entries past their expiry date. */
    readonly expired: number;
    /** Unexpired entries that matched no finding. */
    readonly stale: number;
    /** Valid allowlist entries read from the committed file. */
    readonly allowlistEntries: number;
    /** Every non-symbol knip finding (allowed + unallowlisted). */
    readonly otherFindings: number;
    /** Non-symbol findings covered by an unexpired `other` entry. */
    readonly otherAllowed: number;
    /** Non-symbol findings with no entry, or with an expired one. */
    readonly otherUnallowlisted: number;
  };
  /** The measured split of every symbol finding, so the backlog's shape is legible. */
  readonly byKind: {
    readonly export: number;
    readonly type: number;
  };
  /** The four-list split: only internal is the fix backlog. */
  readonly surface: {
    /** Published package names whose entries define the public surface. */
    readonly packages: readonly string[];
    /** Re-export chains the closure could not read; never silently public. */
    readonly problems: readonly string[];
    /** Test and dev-tooling roots the import-graph pass walked. */
    readonly testRoots: number;
    /** Import chains the test pass could not read; never silently test-only. */
    readonly testProblems: readonly string[];
    readonly public: BacklogSurfaceCounts;
    readonly test: BacklogSurfaceCounts;
    readonly requiredByRule: BacklogSurfaceCounts;
    readonly internal: BacklogSurfaceCounts;
  };
  /** Unallowlisted public-surface findings, flat and sorted. */
  readonly declaredPublicSurface: readonly SurfaceFinding[];
  /** Unallowlisted test-only findings, flat and sorted. */
  readonly testOnlyExports: readonly SurfaceFinding[];
  /** Unallowlisted required-by-rule findings, flat and sorted. */
  readonly requiredByRuleExports: readonly SurfaceFinding[];
  /** Unallowlisted internal dead exports, flat and sorted. */
  readonly internalDeadExports: readonly SurfaceFinding[];
  /** Unallowlisted internal dead exports, grouped by tree, in registry order. */
  readonly trees: readonly BacklogTree[];
  /** Unallowlisted non-symbol findings (files, dependencies, duplicates, ...). */
  readonly other: readonly OtherFinding[];
  readonly expiredEntries: readonly AllowlistEntry[];
  readonly staleEntries: readonly AllowlistEntry[];
  /** Allowlist defects, independent of any finding. */
  readonly allowlistProblems: readonly AllowlistProblem[];
  /** Which knip exemptions are permanent and which should migrate. */
  readonly knipConfig: KnipConfigReview;
}

/** A tree reference: the registry's id and root, structurally. */
interface BacklogTreeRef {
  readonly id: string;
  readonly root: string;
}

interface BuildBacklogInput {
  readonly allowlistPath: string;
  readonly allowlistEntryCount: number;
  readonly trees: readonly BacklogTreeRef[];
  readonly evaluation: DeadCodeEvaluation;
  readonly surface: {
    readonly packages: readonly string[];
    readonly problems: readonly string[];
    readonly testRoots: number;
    readonly testProblems: readonly string[];
  };
  readonly allowlistProblems: readonly AllowlistProblem[];
  readonly knipConfig: KnipConfigReview;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareFindings(left: SurfaceFinding, right: SurfaceFinding): number {
  return (
    compareText(left.file, right.file) ||
    compareText(left.symbol, right.symbol) ||
    compareText(left.kind, right.kind)
  );
}

/** The deepest declared root that contains the file, or `null`. */
function treeFor(file: string, trees: readonly BacklogTreeRef[]): BacklogTreeRef | null {
  let best: BacklogTreeRef | null = null;
  for (const tree of trees) {
    if (file !== tree.root && !file.startsWith(`${tree.root}/`)) {
      continue;
    }
    if (best === null || tree.root.length > best.root.length) {
      best = tree;
    }
  }

  return best;
}

function countsOf(
  surface: SurfaceFinding["surface"],
  allowed: readonly SurfaceFinding[],
  unallowlisted: readonly SurfaceFinding[],
): BacklogSurfaceCounts {
  const matching = (finding: SurfaceFinding): boolean => finding.surface === surface;
  return {
    findings: allowed.filter(matching).length + unallowlisted.filter(matching).length,
    allowed: allowed.filter(matching).length,
    unallowlisted: unallowlisted.filter(matching).length,
  };
}

/** Builds the artifact. Pure: the caller reads the files, evaluates, and passes results in. */
export function buildBacklog(input: BuildBacklogInput): DeadCodeBacklog {
  const all = [...input.evaluation.allowed, ...input.evaluation.unallowlisted];
  const publicUnallowlisted = input.evaluation.unallowlisted
    .filter((finding) => finding.surface === "public")
    .sort(compareFindings);
  const testUnallowlisted = input.evaluation.unallowlisted
    .filter((finding) => finding.surface === "test")
    .sort(compareFindings);
  const requiredByRuleUnallowlisted = input.evaluation.unallowlisted
    .filter((finding) => finding.surface === "requiredByRule")
    .sort(compareFindings);
  const internalUnallowlisted = input.evaluation.unallowlisted
    .filter((finding) => finding.surface === "internal")
    .sort(compareFindings);

  const publicCounts = countsOf("public", input.evaluation.allowed, input.evaluation.unallowlisted);
  const testCounts = countsOf("test", input.evaluation.allowed, input.evaluation.unallowlisted);
  const requiredByRuleCounts = countsOf(
    "requiredByRule",
    input.evaluation.allowed,
    input.evaluation.unallowlisted,
  );
  const internalCounts = countsOf(
    "internal",
    input.evaluation.allowed,
    input.evaluation.unallowlisted,
  );

  const byTree = new Map<string, SurfaceFinding[]>();
  for (const finding of internalUnallowlisted) {
    const tree = treeFor(finding.file, input.trees);
    const id = tree === null ? REPO_ROOT_TREE_ID : tree.id;
    const bucket = byTree.get(id);
    if (bucket === undefined) {
      byTree.set(id, [finding]);
    } else {
      bucket.push(finding);
    }
  }

  const trees: BacklogTree[] = input.trees
    .filter((tree) => byTree.has(tree.id))
    .map((tree) => {
      const findings = byTree.get(tree.id) ?? [];
      return { id: tree.id, root: tree.root, count: findings.length, findings };
    });
  const rootFindings = byTree.get(REPO_ROOT_TREE_ID) ?? [];
  if (rootFindings.length > 0) {
    trees.push({
      id: REPO_ROOT_TREE_ID,
      root: ".",
      count: rootFindings.length,
      findings: rootFindings,
    });
  }

  return {
    allowlist: input.allowlistPath,
    counts: {
      findings: all.length,
      files: new Set(all.map((finding) => finding.file)).size,
      allowed: input.evaluation.allowed.length,
      unallowlisted: input.evaluation.unallowlisted.length,
      expired: input.evaluation.expired.length,
      stale: input.evaluation.stale.length,
      allowlistEntries: input.allowlistEntryCount,
      otherFindings:
        input.evaluation.otherAllowed.length + input.evaluation.otherUnallowlisted.length,
      otherAllowed: input.evaluation.otherAllowed.length,
      otherUnallowlisted: input.evaluation.otherUnallowlisted.length,
    },
    byKind: {
      export: all.filter((finding) => finding.kind === "export").length,
      type: all.filter((finding) => finding.kind === "type").length,
    },
    surface: {
      packages: input.surface.packages,
      problems: input.surface.problems,
      testRoots: input.surface.testRoots,
      testProblems: input.surface.testProblems,
      public: publicCounts,
      test: testCounts,
      requiredByRule: requiredByRuleCounts,
      internal: internalCounts,
    },
    declaredPublicSurface: publicUnallowlisted,
    testOnlyExports: testUnallowlisted,
    requiredByRuleExports: requiredByRuleUnallowlisted,
    internalDeadExports: internalUnallowlisted,
    trees,
    other: [...input.evaluation.otherUnallowlisted].sort(
      (left, right) =>
        compareText(left.kind, right.kind) ||
        compareText(left.file, right.file) ||
        compareText(left.symbol, right.symbol),
    ),
    expiredEntries: input.evaluation.expired,
    staleEntries: input.evaluation.stale,
    allowlistProblems: input.allowlistProblems,
    knipConfig: input.knipConfig,
  };
}
