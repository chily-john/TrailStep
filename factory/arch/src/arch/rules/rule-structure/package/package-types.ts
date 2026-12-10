/**
 * Shapes for the repo-level package rule (G9).
 *
 * The rule is deliberately independent of a tree graph: a package boundary is
 * a `package.json` plus the source files the coverage guard already assigns to
 * that tree. A fixture can therefore describe a whole workspace in memory, and
 * the same evaluator runs over the real registry once per CLI invocation.
 */

import type { Diagnostic } from "../../kernel/kernel.js";

/** One module specifier occurrence in a source file. */
export interface PackageSourceSpecifier {
  readonly specifier: string;
  /** Runtime load or type-only reference (the graph's edge kind); both are dependencies. */
  readonly kind: "value" | "type";
  /** 1-based, matching editor and SARIF positions. */
  readonly line: number;
  readonly column: number;
}

/** One analyzed source file of a package. */
export interface PackageSourceFile {
  /** Repo-relative, `/`-separated (the graph's convention). */
  readonly path: string;
  readonly isTest: boolean;
  readonly specifiers: readonly PackageSourceSpecifier[];
}

/** One tree package: its layer, manifest declarations, and analyzed sources. */
export interface PackageInfo {
  /** The tree id (not the npm package name). */
  readonly id: string;
  /** Repo-relative package root. */
  readonly root: string;
  /** One of `PackageInput.treeLayers`. */
  readonly layer: string;
  /** The `package.json` name; also the workspace package vocabulary. */
  readonly name: string;
  readonly dependencies: readonly string[];
  readonly peerDependencies: readonly string[];
  readonly devDependencies: readonly string[];
  readonly files: readonly PackageSourceFile[];
}

/**
 * Everything G9 evaluates. `treeLayers` is project data ordered low → high;
 * the rule only ever reads the index of a layer, never a count or a known id.
 */
export interface PackageInput {
  readonly treeLayers: readonly string[];
  readonly packages: readonly PackageInfo[];
}

/** The repo-level rule's findings. They are ordinary diagnostics with rule G9. */
export interface PackageRuleResult {
  readonly diagnostics: readonly Diagnostic[];
}
