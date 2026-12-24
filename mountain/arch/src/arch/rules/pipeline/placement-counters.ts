/**
 * The placement-doctrine counters (amendment §6) the scorecard summary prints.
 *
 * A report block, never a rule: nothing here adds a diagnostic, a verdict or a
 * required input. Every counter is derived from the tree the run already
 * analyzed, so a countable target can sit beside the scores without a second
 * analysis:
 *
 * - `doors` reuses V-6b's analyzed-door list, so the count cannot drift from
 *   the doors the rule actually checked;
 * - `exports` is one AST pass over the tree's production files, counting the
 *   names each module exports directly (the same helper N-3 uses, so "exported"
 *   has one definition);
 * - `singleFileFolders` is folder shape from the shared rule index;
 * - `concepts` is N-3's roster coverage, already manifest data.
 *
 * The dead-surface pair (test-only exports and internal dead exports) is
 * deliberately absent: knip measures it in its own `--dead-code` mode, which is
 * mutually exclusive with `--report`/`--check` and spawns a subprocess. The
 * reason lives in `manifest.placementCounters.omitted` and is printed with the
 * block, so a missing metric is visible rather than silently dropped.
 */

import type { ArchManifest } from "@mountain/policy";
import ts from "typescript";
import type { ArchGraph } from "../../engine/engine.js";
import {
  buildRuleIndex,
  isFixturePath,
  type RuleContext,
  type RuleIndex,
} from "../kernel/kernel.js";
import { directlyExportedNames, doorCandidates } from "../rule-declaration/rule-declaration.js";
import { diskRuleContext } from "./run-rules.js";

/** N-3's roster coverage for one tree: every concept in exactly one status. */
interface ConceptCoverage {
  readonly total: number;
  readonly aligned: number;
  readonly needsMove: number;
  readonly unowned: number;
}

/** One tree's countable placement targets. Aggregate by summing the counts. */
export interface PlacementCounters {
  /** Doors V-6b analyzed in this tree (`doorCandidates`, exemptions removed). */
  readonly doors: number;
  /** Names the tree's production files export directly. */
  readonly exports: number;
  /** Folders below the package root with exactly one production file. */
  readonly singleFileFolders: number;
  readonly concepts: ConceptCoverage;
}

/**
 * Direct export names across the tree's production files: an `export` modifier
 * on a declaration, or an `export { ... }` clause, counted by the same helper
 * N-3 uses so "exported" has one definition. Parent pointers are not needed for
 * either, and skipping them keeps this pass cheap beside the rules' own
 * analysis; a file the context cannot read contributes nothing rather than
 * becoming a finding.
 */
function countExports(index: RuleIndex, context: RuleContext): number {
  let total = 0;
  for (const file of index.typescriptProductionFiles) {
    if (isFixturePath(index, file.path)) {
      continue;
    }
    const source = context.readSource(file.path);
    if (source === undefined) {
      continue;
    }
    const sourceFile = ts.createSourceFile(file.path, source, ts.ScriptTarget.Latest, false);
    total += directlyExportedNames(sourceFile).size;
  }
  return total;
}

/**
 * Folders below the package root with exactly one production file, fixture
 * trees and the package root itself excluded. Colocated tests never make a
 * folder "not single-file": the count is about production shape, not test
 * colocation (which T-1 already enforces).
 */
function countSingleFileFolders(index: RuleIndex): number {
  let total = 0;
  for (const folder of index.folders) {
    if (folder === index.packageRoot || isFixturePath(index, folder)) {
      continue;
    }
    const production = (index.children.get(folder)?.files ?? []).filter(
      (file) => !file.endsWith(index.manifest.conventions.testSuffix),
    );
    if (production.length === 1) {
      total += 1;
    }
  }
  return total;
}

function conceptCoverage(manifest: ArchManifest): ConceptCoverage {
  const statuses = manifest.concepts.map((entry) => entry.status);
  return {
    total: statuses.length,
    aligned: statuses.filter((status) => status === "aligned").length,
    needsMove: statuses.filter((status) => status === "needs-move").length,
    unowned: statuses.filter((status) => status === "unowned").length,
  };
}

/**
 * Measures one tree's placement counters. `context` defaults to the production
 * read seam, so a real run reads disk; a fixture passes its in-memory sources.
 */
export function measurePlacement(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext = diskRuleContext(graph),
): PlacementCounters {
  const index = buildRuleIndex(graph, manifest);
  return {
    doors: doorCandidates(index).length,
    exports: countExports(index, context),
    singleFileFolders: countSingleFileFolders(index),
    concepts: conceptCoverage(manifest),
  };
}
