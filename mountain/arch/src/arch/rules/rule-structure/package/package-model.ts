/**
 * Reads the package boundary G9 evaluates: one `package.json` per declared
 * package-model root plus the source specifiers of the files the coverage
 * guard already assigns to that root's tree.
 *
 * The model is built ONCE per CLI invocation. It never reads the registry from
 * a rule: the evaluator in `rule-g9.ts` receives plain data, so a fixture
 * workspace is as real as the repository.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type ArchRegistry, type ArchTree, packageModelRoots } from "@mountain/policy";
import { analyzedTreeFiles } from "../../../coverage/coverage.js";
import { collectSpecifiers } from "../../../engine/engine.js";
import type { PackageInfo, PackageInput, PackageSourceFile } from "./package-types.js";

/** The package.json slice the rule needs; every other field is irrelevant. */
interface PackageManifest {
  readonly name: string;
  readonly dependencies: readonly string[];
  readonly peerDependencies: readonly string[];
  readonly devDependencies: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Sorted declared names, so the model is byte-stable across JSON key order. */
function declaredNames(value: unknown, field: string, filePath: string): readonly string[] {
  if (value === undefined) {
    return [];
  }
  if (!isRecord(value)) {
    throw new Error(`package model: "${filePath}" has a non-object ${field}`);
  }
  return Object.keys(value).sort();
}

function readPackageManifest(tree: ArchTree, repoRoot: string): PackageManifest | null {
  const filePath = path.posix.join(tree.root, "package.json");
  const absolute = path.join(repoRoot, ...filePath.split("/"));
  if (!existsSync(absolute)) {
    // Declared package roots must carry a manifest; `packageInfo` fails closed
    // when this returns null.
    return null;
  }
  const parsed: unknown = JSON.parse(readFileSync(absolute, "utf8"));
  if (!isRecord(parsed) || typeof parsed.name !== "string" || parsed.name.trim() === "") {
    throw new Error(`package model: "${filePath}" must declare a non-empty name`);
  }
  return {
    name: parsed.name,
    dependencies: declaredNames(parsed.dependencies, "dependencies", filePath),
    peerDependencies: declaredNames(parsed.peerDependencies, "peerDependencies", filePath),
    devDependencies: declaredNames(parsed.devDependencies, "devDependencies", filePath),
  };
}

function sourceFile(filePath: string, repoRoot: string, testSuffix: string): PackageSourceFile {
  const absolute = path.join(repoRoot, ...filePath.split("/"));
  const sourceText = readFileSync(absolute, "utf8");
  return {
    path: filePath,
    isTest: filePath.endsWith(testSuffix),
    specifiers: collectSpecifiers(absolute, sourceText).map((specifier) => ({
      specifier: specifier.specifier,
      kind: specifier.kind,
      line: specifier.line,
      column: specifier.column,
    })),
  };
}

function packageInfo(tree: ArchTree, repoRoot: string, testSuffix: string): PackageInfo {
  const manifest = readPackageManifest(tree, repoRoot);
  if (manifest === null) {
    throw new Error(`package model: "${tree.root}/package.json" is missing`);
  }
  return {
    id: tree.id,
    root: tree.root,
    layer: tree.layer,
    ...manifest,
    files: analyzedTreeFiles(tree, repoRoot).map((filePath) =>
      sourceFile(filePath, repoRoot, testSuffix),
    ),
  };
}

/**
 * Builds the repo-level model from the registry's declared package model.
 * Files come from the coverage guard's `analyzedTreeFiles`, so G9 and the
 * fail-closed guard cannot disagree about which sources belong to a package.
 * A tree-only registry (no `packageModel`) yields an empty package list.
 */
export function collectPackageInput(registry: ArchRegistry, repoRoot: string): PackageInput {
  const testSuffix = registry.conventions.testSuffix;
  const treesByRoot = new Map(registry.trees.map((tree) => [tree.root, tree] as const));
  const packages: PackageInfo[] = [];
  const undeclaredRoots: string[] = [];
  for (const packageRoot of packageModelRoots(registry.packageModel)) {
    const tree = treesByRoot.get(packageRoot);
    if (tree === undefined) {
      // Public manifest validation rejects a tree-less package root before any
      // rule runs; a caller that bypasses it gets a structured G9 diagnostic
      // from runPackageRule instead of a raw throw, and the root is skipped so
      // the rest of the workspace still evaluates fail-closed.
      undeclaredRoots.push(packageRoot);
      continue;
    }
    packages.push(packageInfo(tree, repoRoot, testSuffix));
  }
  return {
    treeLayers: registry.treeLayers,
    packages,
    ...(undeclaredRoots.length === 0 ? {} : { undeclaredRoots }),
  };
}
