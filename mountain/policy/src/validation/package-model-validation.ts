/**
 * Declarative package-model validation for `manifestProblems`.
 *
 * The package model is optional: absence means a tree-only project and
 * package-level rules skip. When declared, every package root must be a
 * canonical project-relative folder path matching a declared tree root, with a
 * parseable package.json whose name and dependency fields have the shape
 * package rules read, so malformed declarations fail closed as structured
 * manifest problems before any rule or coverage guard runs. Tree membership is
 * checked before reading package.json so a tree-less root reports
 * `package-model-root-unlisted` rather than a manifest-file error.
 */

import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { PackageModel } from "../schema/schema.js";

type ManifestProblem = { readonly code: string; readonly message: string };

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * True when a declared project-relative root is a non-empty '/'-separated path
 * with no absolute prefix, backslash or `..` traversal. Shared by tree roots
 * and packageModel roots so both reject the same aliases.
 */
export function isProjectRelativeRoot(value: string): boolean {
  return (
    value.trim() !== "" &&
    !value.startsWith("/") &&
    !value.split("/").includes("..") &&
    !value.includes("\\")
  );
}

/** Canonical form of a declared project-relative folder root; "." stays ".". */
export function canonicalProjectRoot(value: string): string {
  return posix.normalize(value.replace(/\/+$/u, ""));
}

/** Structured problems for a declared package model; empty when absent. */
export function packageModelProblems(
  packageModel: PackageModel | undefined,
  root: string,
  treeRoots: readonly string[],
): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  if (packageModel === undefined) return problems;
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };
  const declaredTrees = new Set(treeRoots);
  const seen = new Set<string>();
  for (const [index, pkgRoot] of packageModel.packages.entries()) {
    const fieldPath = `packageModel.packages[${index}]`;
    if (!isProjectRelativeRoot(pkgRoot)) {
      add(
        "package-model-root-invalid",
        `${fieldPath} root "${pkgRoot}" must be a non-empty project-relative '/'-separated path`,
      );
      continue;
    }
    const canonical = canonicalProjectRoot(pkgRoot);
    if (seen.has(canonical)) {
      add(
        "package-model-root-duplicate",
        `${fieldPath} root "${pkgRoot}" duplicates declared package root "${canonical}"`,
      );
      continue;
    }
    seen.add(canonical);
    if (canonical !== pkgRoot) {
      add(
        "package-model-root-invalid",
        `${fieldPath} root "${pkgRoot}" is not canonical; use "${canonical}" (a project-relative '/'-separated path)`,
      );
      continue;
    }
    if (!declaredTrees.has(pkgRoot)) {
      add(
        "package-model-root-unlisted",
        `${fieldPath} root "${pkgRoot}" has no matching declared tree root; declare a tree with root "${pkgRoot}" in trees (a coverage exemption cannot substitute for a tree)`,
      );
      continue;
    }
    const folder = join(root, pkgRoot);
    if (!isDirectory(folder)) {
      add(
        "package-model-root-missing",
        `${fieldPath} root "${pkgRoot}" is not a folder under ${root}`,
      );
      continue;
    }
    const manifestPath = join(folder, "package.json");
    if (!isFile(manifestPath)) {
      add(
        "package-model-manifest-missing",
        `${fieldPath} root "${pkgRoot}" has no package.json under ${root}`,
      );
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      add(
        "package-model-manifest-invalid",
        `${fieldPath} root "${pkgRoot}" package.json is not valid JSON: ${detail}`,
      );
      continue;
    }
    if (!isRecord(parsed)) {
      add(
        "package-model-manifest-invalid",
        `${fieldPath} root "${pkgRoot}" package.json must be a JSON object`,
      );
      continue;
    }
    if (typeof parsed.name !== "string" || parsed.name.trim() === "") {
      add(
        "package-model-manifest-invalid",
        `${fieldPath} root "${pkgRoot}" package.json must declare a non-empty string name`,
      );
    }
    for (const field of ["dependencies", "peerDependencies", "devDependencies"] as const) {
      if (parsed[field] !== undefined && !isRecord(parsed[field])) {
        add(
          "package-model-manifest-invalid",
          `${fieldPath} root "${pkgRoot}" package.json field "${field}" must be an object`,
        );
      }
    }
  }
  return problems;
}
