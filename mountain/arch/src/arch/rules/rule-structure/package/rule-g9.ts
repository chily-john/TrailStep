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
 *   - `package-undeclared-dependency`: a production import of a workspace
 *     package that the importing `package.json` does not declare in
 *     dependencies or peerDependencies. A production `import type` is still a
 *     dependency on the package, so it needs the same declaration; a test file
 *     may rely on a dev declaration.
 *
 * Edge sources: production `dependencies`/`peerDependencies` plus source
 * specifiers in non-test files. A test file's source import is a dev-only edge:
 * it never constrains layering, and it is undeclared only when the package has
 * no declaration of any kind.
 *
 * Provenance: an edge keeps every declaration and source-import origin, not
 * one winning location. The diagnostic is reported at the declaration when one
 * exists (else the first origin), and changed mode blocks when ANY origin is
 * touched, so a source edit cannot hide behind a `package.json` location.
 */

import type { ArchManifest, ArchRegistry } from "@mountain/policy";
import {
  createDiagnostic,
  createDiagnosticComparator,
  type Diagnostic,
} from "../../kernel/kernel.js";
import { collectPackageInput } from "./package-model.js";
import type { PackageInfo, PackageInput } from "./package-types.js";

interface LayerOrigin {
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
  /** A `package.json` declaration origin; it wins the report location. */
  readonly declaration: boolean;
}

interface LayerEdge {
  readonly from: PackageInfo;
  readonly to: PackageInfo;
  /** Every declaration and source import that creates this package pair. */
  readonly origins: readonly LayerOrigin[];
}

/** Declaration first, then file/line/column; byte-stable across runs. */
function compareOrigins(left: LayerOrigin, right: LayerOrigin): number {
  if (left.declaration !== right.declaration) {
    return left.declaration ? -1 : 1;
  }
  return (
    (left.file < right.file ? -1 : left.file > right.file ? 1 : 0) ||
    (left.line ?? 0) - (right.line ?? 0) ||
    (left.column ?? 0) - (right.column ?? 0)
  );
}

function sortedNames(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

/** The workspace package a specifier names, or undefined for an external one. */
function workspacePackageFor(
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
 * deduplicated per package pair, but each edge keeps every origin that creates
 * it: the `package.json` declaration and each source import. The declaration is
 * the reporting location when present; changed mode consumes all origins.
 */
function layerEdges(
  input: PackageInput,
  packagesByName: ReadonlyMap<string, PackageInfo>,
): readonly LayerEdge[] {
  const edges = new Map<
    string,
    { from: PackageInfo; to: PackageInfo; origins: Map<string, LayerOrigin> }
  >();

  const addOrigin = (from: PackageInfo, to: PackageInfo, origin: LayerOrigin): void => {
    const key = `${from.id}\u0000${to.id}`;
    const edge = edges.get(key) ?? { from, to, origins: new Map<string, LayerOrigin>() };
    const originKey = `${origin.file}\u0000${origin.line ?? ""}\u0000${origin.column ?? ""}\u0000${origin.declaration ? "declaration" : "import"}`;
    if (!edge.origins.has(originKey)) {
      edge.origins.set(originKey, origin);
    }
    edges.set(key, edge);
  };

  for (const pkg of input.packages) {
    for (const dependency of sortedNames([...pkg.dependencies, ...pkg.peerDependencies])) {
      const target = packagesByName.get(dependency);
      if (target === undefined || target.id === pkg.id) {
        continue;
      }
      addOrigin(pkg, target, {
        file: `${pkg.root}/package.json`,
        line: null,
        column: null,
        declaration: true,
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
        addOrigin(pkg, target, {
          file: file.path,
          line: specifier.line,
          column: specifier.column,
          declaration: false,
        });
      }
    }
  }

  return [...edges.values()]
    .map((edge) => ({
      from: edge.from,
      to: edge.to,
      origins: [...edge.origins.values()].sort(compareOrigins),
    }))
    .sort(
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
    const primary = edge.origins.find((origin) => origin.declaration) ?? edge.origins[0];
    if (primary === undefined) {
      continue;
    }
    const relation =
      fromPosition === toPosition
        ? `at the same layer (${edge.from.layer})`
        : `at layer "${edge.to.layer}", above "${edge.from.layer}"`;
    diagnostics.push(
      createDiagnostic(manifest, "G9", {
        file: primary.file,
        line: primary.line,
        column: primary.column,
        // Changed mode blocks when any origin is touched; the report stays at
        // one deterministic location.
        origins: edge.origins.map((origin) => ({
          file: origin.file,
          line: origin.line,
          column: origin.column,
        })),
        target: edge.to.name,
        message: `package-layer-upward: ${edge.from.name} depends on ${edge.to.name}, which is ${relation}; dependencies must point to a strictly lower layer.`,
      }),
    );
  }

  return diagnostics;
}

/**
 * Declarations that satisfy one file: dev declarations only count for tests.
 * The import's value/type kind does not matter: a production `import type` is
 * still a dependency on the package and needs a production declaration.
 */
function declaredDependencies(pkg: PackageInfo, isTest: boolean): ReadonlySet<string> {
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

        if (!declaredDependencies(pkg, file.isTest).has(dependency)) {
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

/** Structured G9 diagnostics for package roots skipped because no tree declares them. */
function undeclaredRootDiagnostics(
  manifest: ArchManifest,
  roots: readonly string[],
): readonly Diagnostic[] {
  if (roots.length === 0 || manifest.rules.G9 === undefined) {
    return [];
  }
  return roots.map((root) =>
    createDiagnostic(manifest, "G9", {
      file: root === "." ? "package.json" : `${root}/package.json`,
      line: null,
      column: null,
      target: root,
      message: `package-model-root-unlisted: declared package root "${root}" has no matching tree; declare a tree with root "${root}" or remove it from packageModel.`,
    }),
  );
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
  // Package rules are opt-in: no declared package model means a tree-only
  // project, so G9 skips cleanly instead of discovering pnpm/package.json.
  if (registry.packageModel === undefined) {
    return [];
  }
  const input = collectPackageInput(registry, repoRoot);
  const diagnostics = [
    ...undeclaredRootDiagnostics(policy, input.undeclaredRoots ?? []),
    ...evaluatePackageRule(policy, input),
  ];
  return diagnostics.sort(createDiagnosticComparator(policy.ruleOrder));
}

/**
 * Changed mode's ratchet: a repo-level finding blocks when ANY origin of the
 * edge is a touched source file. A declaration origin alone lives in an
 * untracked-source `package.json`, but a source import of an already-declared
 * dependency still makes the touched file block.
 */
export function scopePackageDiagnostics(
  diagnostics: readonly Diagnostic[],
  touched: readonly string[],
): readonly Diagnostic[] {
  const touchedSet = new Set(touched);
  return diagnostics.filter((diagnostic) => {
    const origins =
      diagnostic.origins === undefined ? [{ file: diagnostic.file }] : diagnostic.origins;
    return origins.some((origin) => touchedSet.has(origin.file));
  });
}
