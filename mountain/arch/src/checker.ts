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
  type AdapterRegistry,
  coverageProblems,
  createRuleRegistry,
  DEFAULT_ADAPTER_REGISTRY,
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
  /** Runtime adapter registry layered over the built-ins. */
  readonly adapterRegistry?: AdapterRegistry;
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
  if (options.rules !== undefined && options.ruleRegistry !== undefined) {
    throw new Error(
      "runArchCheck options `rules` and `ruleRegistry` are mutually exclusive; pass one, not both",
    );
  }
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
  const adapterRegistry = options.adapterRegistry ?? DEFAULT_ADAPTER_REGISTRY;
  assertManifestValid(manifest, options.root, ruleRegistry.ids(), {
    componentParsers: adapterRegistry.parserIds(),
  });
  const coverage = coverageProblems(manifest, options.root, { adapterRegistry });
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
    adapterRegistry,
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
