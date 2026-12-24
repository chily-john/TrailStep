/**
 * Public programmatic entry: load the consumer manifest (or accept one),
 * build the open rule registry, validate and analyze, and return the report
 * plus the blocking verdict.
 */

import {
  type ArchRegistry,
  assertManifestValid,
  type LoadArchRegistryOptions,
  loadArchRegistry,
  normalizeArchRegistry,
} from "@mountain/policy";
import {
  coverageProblems,
  createRuleRegistry,
  type RuleModule,
  type RuleRegistry,
  ruleRegistryForManifest,
} from "./arch/arch.js";
import { type ArchReport, runArchReport } from "./cli/cli.js";

export interface RunArchCheckOptions {
  readonly root: string;
  readonly manifest?: ArchRegistry;
  /** Extra rule modules layered over the built-ins; a duplicate id overrides. */
  readonly rules?: readonly RuleModule[];
  /** A pre-built registry; mutually exclusive with `rules`. */
  readonly ruleRegistry?: RuleRegistry;
  readonly configDirectory?: string;
  readonly fileName?: string;
}

export interface ArchCheckResult {
  readonly manifest: ArchRegistry;
  readonly ruleRegistry: RuleRegistry;
  readonly report: ArchReport;
  readonly blocking: boolean;
}

export function runArchCheck(options: RunArchCheckOptions): ArchCheckResult {
  const loadOptions: LoadArchRegistryOptions = {
    ...(options.configDirectory === undefined ? {} : { configDirectory: options.configDirectory }),
    ...(options.fileName === undefined ? {} : { fileName: options.fileName }),
  };
  const manifest =
    options.manifest === undefined
      ? loadArchRegistry(options.root, loadOptions)
      : normalizeArchRegistry(options.manifest);
  const ruleRegistry =
    options.ruleRegistry ??
    (options.rules === undefined
      ? ruleRegistryForManifest(manifest, options.root)
      : createRuleRegistry(options.rules));
  assertManifestValid(manifest, options.root, ruleRegistry.ids());
  const coverage = coverageProblems(manifest, options.root);
  if (coverage.length > 0) {
    throw new Error(
      `architecture coverage is incomplete (${coverage.length} problem${
        coverage.length === 1 ? "" : "s"
      }):\n${coverage.map((problem) => `  - [${problem.code}] ${problem.message}`).join("\n")}`,
    );
  }
  const report = runArchReport({
    repoRoot: options.root,
    trees: manifest.trees,
    registry: manifest,
    ruleRegistry,
  });
  const blocking =
    report.trees.some(
      (tree) =>
        tree.tree.gate === "block" &&
        (tree.diagnostics.some((diagnostic) => diagnostic.set === "hard") ||
          tree.graph.resolutionErrors.length > 0 ||
          tree.graph.parseErrors.length > 0),
    ) || report.packages.diagnostics.some((diagnostic) => diagnostic.set === "hard");
  return { manifest, ruleRegistry, report, blocking };
}
