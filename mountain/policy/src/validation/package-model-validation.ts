/**
 * Declarative package-model validation for `manifestProblems`.
 *
 * The package model is optional: absence means a tree-only project and
 * package-level rules skip. When declared, every package root must be a valid
 * project-relative folder with a parseable package.json whose name and
 * dependency fields have the shape package rules read, so malformed
 * declarations fail closed as structured manifest problems before any rule or
 * coverage guard runs.
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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

/** Structured problems for a declared package model; empty when absent. */
export function packageModelProblems(
  packageModel: PackageModel | undefined,
  root: string,
): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  if (packageModel === undefined) return problems;
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };
  const seen = new Set<string>();
  for (const pkgRoot of packageModel.packages) {
    if (
      pkgRoot.trim() === "" ||
      pkgRoot.startsWith("/") ||
      pkgRoot.includes("..") ||
      pkgRoot.includes("\\")
    ) {
      add(
        "package-model-root-invalid",
        `package model root "${pkgRoot}" must be a non-empty project-relative '/'-separated path`,
      );
      continue;
    }
    if (seen.has(pkgRoot)) {
      add(
        "package-model-root-duplicate",
        `package model root "${pkgRoot}" is declared more than once`,
      );
      continue;
    }
    seen.add(pkgRoot);
    const folder = join(root, pkgRoot);
    if (!isDirectory(folder)) {
      add(
        "package-model-root-missing",
        `package model root "${pkgRoot}" is not a folder under ${root}`,
      );
      continue;
    }
    const manifestPath = join(folder, "package.json");
    if (!isFile(manifestPath)) {
      add(
        "package-model-manifest-missing",
        `package model root "${pkgRoot}" has no package.json under ${root}`,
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
        `package model root "${pkgRoot}" package.json is not valid JSON: ${detail}`,
      );
      continue;
    }
    if (!isRecord(parsed)) {
      add(
        "package-model-manifest-invalid",
        `package model root "${pkgRoot}" package.json must be a JSON object`,
      );
      continue;
    }
    if (typeof parsed.name !== "string" || parsed.name.trim() === "") {
      add(
        "package-model-manifest-invalid",
        `package model root "${pkgRoot}" package.json must declare a non-empty string name`,
      );
    }
    for (const field of ["dependencies", "peerDependencies", "devDependencies"] as const) {
      if (parsed[field] !== undefined && !isRecord(parsed[field])) {
        add(
          "package-model-manifest-invalid",
          `package model root "${pkgRoot}" package.json field "${field}" must be an object`,
        );
      }
    }
  }
  return problems;
}
