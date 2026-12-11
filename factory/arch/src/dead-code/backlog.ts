/**
 * The backlog artifact: unallowlisted findings grouped by the tree that owns
 * them, plus the measurement a reader needs to trust the grouping.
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
import type { DeadCodeEvaluation } from "./gate.js";
import type { KnipConfigReview } from "./knip-config.js";
import type { DeadCodeFinding, OtherFinding } from "./knip-report.js";

/** The one bucket for files outside every declared tree. */
const REPO_ROOT_TREE_ID = "(repo root)";

/** One tree's unallowlisted findings. */
interface BacklogTree {
  readonly id: string;
  readonly root: string;
  readonly count: number;
  readonly findings: readonly DeadCodeFinding[];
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
  };
  /** The measured split of every symbol finding, so the backlog's shape is legible. */
  readonly byKind: {
    readonly export: number;
    readonly type: number;
  };
  /** Unallowlisted findings, grouped by tree, in registry order. */
  readonly trees: readonly BacklogTree[];
  /** Non-symbol findings (files, dependencies, duplicates, ...), not allowlistable. */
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
  readonly other: readonly OtherFinding[];
  readonly allowlistProblems: readonly AllowlistProblem[];
  readonly knipConfig: KnipConfigReview;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareFindings(left: DeadCodeFinding, right: DeadCodeFinding): number {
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

/** Builds the artifact. Pure: the caller reads the files, evaluates, and passes results in. */
export function buildBacklog(input: BuildBacklogInput): DeadCodeBacklog {
  const unallowlisted = [...input.evaluation.unallowlisted].sort(compareFindings);
  const all = [...input.evaluation.allowed, ...input.evaluation.unallowlisted];
  const byTree = new Map<string, DeadCodeFinding[]>();
  for (const finding of unallowlisted) {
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
      unallowlisted: unallowlisted.length,
      expired: input.evaluation.expired.length,
      stale: input.evaluation.stale.length,
      allowlistEntries: input.allowlistEntryCount,
    },
    byKind: {
      export: all.filter((finding) => finding.kind === "export").length,
      type: all.filter((finding) => finding.kind === "type").length,
    },
    trees,
    other: [...input.other].sort(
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
