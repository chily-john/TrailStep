/**
 * G9 — the repo-level tree-boundary policy.
 *
 * Three defect classes, one rule:
 *   - `package-layer-upward`: A → B is legal only when A's layer index is
 *     STRICTLY greater than B's, so dependencies always point down the
 *     project's `treeLayers` order. The order is data; reordering the array
 *     reclassifies every edge with no rule edit.
 *   - `package-deep-specifier`: a workspace package imported through any
 *     subpath (`<name>/<anything>`) is a violation. There is no exception; a
 *     published `./package.json` export is not a source-import licence.
 *   - `package-undeclared-dependency`: a production VALUE import of a workspace
 *     package that the importing `package.json` does not declare in
 *     dependencies or peerDependencies; a test file may rely on a dev
 *     declaration. Type-only imports are erased at runtime and are covered by
 *     the deep-specifier/layering checks, not this runtime-dependency check.
 *
 * Edge sources: production `dependencies`/`peerDependencies` plus source
 * specifiers in non-test files. A test file's source import is a dev-only edge:
 * it never constrains layering, and it is undeclared only when the package has
 * no declaration of any kind.
 */

import type { ArchManifest, ArchRegistry } from "../../../manifest.js";
import {
  createDiagnostic,
  createDiagnosticComparator,
  type Diagnostic,
} from "../../kernel/kernel.js";
import { collectPackageInput } from "./package-model.js";
import type { PackageInfo, PackageInput } from "./package-types.js";

interface LayerEdge {
  readonly from: PackageInfo;
  readonly to: PackageInfo;
  /** Where the edge is reported: the declaration wins over a source import. */
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
}

function sortedNames(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

/** The workspace package a specifier names, or undefined for an external one. */
export function workspacePackageFor(
  specifier: string,
  packagesByName: ReadonlyMap<string, PackageInfo>,
): string | undefined {
  if (packagesByName.has(specifier)) {
    return specifier;
  }
  let match: string | undefined;
  for (const name of packagesByName.keys()) {
    if (specifier.startsWith(`${name}/`) && (match === undefined || name.length > match.length)) {
      match = name;
    }
  }
  return match;
}

function layerPositions(input: PackageInput): ReadonlyMap<string, number> {
  const positions = new Map<string, number>();
  for (const [index, layer] of input.treeLayers.entries()) {
    positions.set(layer, index);
  }
  return positions;
}

function requireLayer(positions: ReadonlyMap<string, number>, pkg: PackageInfo): number {
  const position = positions.get(pkg.layer);
  if (position === undefined) {
    // Validation (registry + coverage) exits 2 before the rule can run; this
    // throw keeps a fixture or a programmatic caller from silently guessing.
    throw new Error(
      `package rule: package "${pkg.id}" declares layer "${pkg.layer}", which treeLayers does not define`,
    );
  }
  return position;
}

/**
 * The layering edges: every production dependency/peer dependency between tree
 * packages, plus every workspace specifier in a non-test source file. Edges are
 * deduplicated per package pair; the declaration's `package.json` location wins
 * because removing the declaration is the complete fix.
 */
function layerEdges(
  input: PackageInput,
  packagesByName: ReadonlyMap<string, PackageInfo>,
): readonly LayerEdge[] {
  const edges = new Map<string, LayerEdge>();

  for (const pkg of input.packages) {
    for (const dependency of sortedNames([...pkg.dependencies, ...pkg.peerDependencies])) {
      const target = packagesByName.get(dependency);
      if (target === undefined || target.id === pkg.id) {
        continue;
      }
      edges.set(`${pkg.id}\u0000${target.id}`, {
        from: pkg,
        to: target,
        file: `${pkg.root}/package.json`,
        line: null,
        column: null,
      });
    }
  }

  for (const pkg of input.packages) {
    for (const file of pkg.files) {
      if (file.isTest) {
        continue;
      }
      for (const specifier of file.specifiers) {
        const dependency = workspacePackageFor(specifier.specifier, packagesByName);
        if (dependency === undefined) {
          continue;
        }
        const target = packagesByName.get(dependency);
        if (target === undefined || target.id === pkg.id) {
          continue;
        }
        const key = `${pkg.id}\u0000${target.id}`;
        if (!edges.has(key)) {
          edges.set(key, {
            from: pkg,
            to: target,
            file: file.path,
            line: specifier.line,
            column: specifier.column,
          });
        }
      }
    }
  }

  return [...edges.values()].sort(
    (left, right) =>
      (left.from.id < right.from.id ? -1 : left.from.id > right.from.id ? 1 : 0) ||
      (left.to.id < right.to.id ? -1 : left.to.id > right.to.id ? 1 : 0),
  );
}

function layerDiagnostics(
  manifest: ArchManifest,
  input: PackageInput,
  edges: readonly LayerEdge[],
): Diagnostic[] {
  const positions = layerPositions(input);
  const diagnostics: Diagnostic[] = [];

  for (const edge of edges) {
    const fromPosition = requireLayer(positions, edge.from);
    const toPosition = requireLayer(positions, edge.to);
    if (fromPosition > toPosition) {
      continue;
    }
    const relation =
      fromPosition === toPosition
        ? `at the same layer (${edge.from.layer})`
        : `at layer "${edge.to.layer}", above "${edge.from.layer}"`;
    diagnostics.push(
      createDiagnostic(manifest, "G9", {
        file: edge.file,
        line: edge.line,
        column: edge.column,
        target: edge.to.name,
        message: `package-layer-upward: ${edge.from.name} depends on ${edge.to.name}, which is ${relation}; dependencies must point to a strictly lower layer.`,
      }),
    );
  }

  return diagnostics;
}

/** Runtime declarations for one file: dev declarations only count for tests. */
function runtimeDeclared(pkg: PackageInfo, isTest: boolean): ReadonlySet<string> {
  return new Set([
    ...pkg.dependencies,
    ...pkg.peerDependencies,
    ...(isTest ? pkg.devDependencies : []),
  ]);
}

function sourceDiagnostics(
  manifest: ArchManifest,
  input: PackageInput,
  packagesByName: ReadonlyMap<string, PackageInfo>,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const pkg of input.packages) {
    for (const file of pkg.files) {
      for (const specifier of file.specifiers) {
        const dependency = workspacePackageFor(specifier.specifier, packagesByName);
        if (dependency === undefined || dependency === pkg.name) {
          continue;
        }

        if (specifier.specifier !== dependency) {
          diagnostics.push(
            createDiagnostic(manifest, "G9", {
              file: file.path,
              line: specifier.line,
              column: specifier.column,
              target: specifier.specifier,
              message: `package-deep-specifier: imports "${specifier.specifier}" from workspace package "${dependency}"; import the package root, never a subpath.`,
            }),
          );
        }

        if (specifier.kind === "value" && !runtimeDeclared(pkg, file.isTest).has(dependency)) {
          diagnostics.push(
            createDiagnostic(manifest, "G9", {
              file: file.path,
              line: specifier.line,
              column: specifier.column,
              target: dependency,
              message: `package-undeclared-dependency: ${file.isTest ? "test" : "production"} import of "${specifier.specifier}" needs ${pkg.name} to declare ${dependency} in ${file.isTest ? "dependencies, peerDependencies, or devDependencies" : "dependencies or peerDependencies"}.`,
            }),
          );
        }
      }
    }
  }

  return diagnostics;
}

/** Evaluates G9 over an in-memory workspace. Pure; the fixture seam. */
export function evaluatePackageRule(
  manifest: ArchManifest,
  input: PackageInput,
): readonly Diagnostic[] {
  // Validate the vocabulary once, before any edge is classified: an unknown
  // layer must fail closed, never silently skip an edge.
  const positions = layerPositions(input);
  for (const pkg of input.packages) {
    requireLayer(positions, pkg);
  }

  const packagesByName = new Map<string, PackageInfo>();
  for (const pkg of input.packages) {
    if (packagesByName.has(pkg.name)) {
      throw new Error(`package rule: package name "${pkg.name}" is declared by more than one tree`);
    }
    packagesByName.set(pkg.name, pkg);
  }

  const diagnostics = [
    ...layerDiagnostics(manifest, input, layerEdges(input, packagesByName)),
    ...sourceDiagnostics(manifest, input, packagesByName),
  ];
  return diagnostics.sort(createDiagnosticComparator(manifest.ruleOrder));
}

/**
 * The production entry: read the registry's package model once, then evaluate.
 * Callers invoke this once per CLI invocation, never per tree.
 */
export function runPackageRule(
  registry: ArchRegistry,
  repoRoot: string,
  policy: ArchManifest,
): readonly Diagnostic[] {
  return evaluatePackageRule(policy, collectPackageInput(registry, repoRoot));
}

/**
 * Changed mode's ratchet: a repo-level finding blocks only when it names a
 * touched source file. Declaration edges live in `package.json` (not a tracked
 * source file) and stay report/check findings.
 */
export function scopePackageDiagnostics(
  diagnostics: readonly Diagnostic[],
  touched: readonly string[],
): readonly Diagnostic[] {
  const touchedSet = new Set(touched);
  return diagnostics.filter((diagnostic) => touchedSet.has(diagnostic.file));
}
