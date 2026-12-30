/**
 * Diagnostic-only manifest/pin drift report.
 *
 * Compares two manifest snapshots and names the changed manifest fields,
 * changed/added/removed tree bodies, and the repository pin files a reviewer
 * must inspect. It is pure: no filesystem, git, or write path lives here, so it
 * can never silently rewrite the manifest, allowlist, policy or tests.
 */

import type { ArchRegistry } from "../manifest.js";

interface TreePinDrift {
  readonly treeId: string;
  readonly status: "added" | "removed" | "changed";
  readonly changedFields: readonly string[];
}

interface PinDriftReport {
  readonly baseRef: string;
  readonly changedFields: readonly string[];
  readonly trees: readonly TreePinDrift[];
  readonly affectedFiles: readonly string[];
  readonly drifted: boolean;
}

const POLICY_PIN_FILES = [
  "mountain/trailstep-policy/src/policy-pin.test.ts",
  "mountain/trailstep-policy/src/manifest.test.ts",
  "mountain/trailstep-policy/src/manifest-validation.test.ts",
] as const;

const TREE_PIN_FILES = [
  "mountain/trailstep-policy/src/cli-report.test.ts",
  "mountain/trailstep-policy/src/repo/portable-arch-cli.test.ts",
  "mountain/trailstep-policy/src/trees.test.ts",
  "mountain/trailstep-policy/src/scorecard.test.ts",
] as const;

const ARTIFACT_PIN_FILES = [
  "mountain/trailstep-policy/src/artifacts/skill.test.ts",
  "mountain/trailstep-policy/src/artifacts/prompt.test.ts",
] as const;

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalize(left) === canonicalize(right);
}

function changedObjectFields(
  base: Readonly<Record<string, unknown>>,
  current: Readonly<Record<string, unknown>>,
): string[] {
  const keys = new Set([...Object.keys(base), ...Object.keys(current)]);
  return [...keys]
    .filter((key) => !sameValue(base[key], current[key]))
    .sort((left, right) => left.localeCompare(right));
}

function sortedFields(record: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(record).sort((left, right) => left.localeCompare(right));
}

export function diagnosePinDrift(
  baseRef: string,
  base: ArchRegistry,
  current: ArchRegistry,
): PinDriftReport {
  const baseRecord = base as unknown as Record<string, unknown>;
  const currentRecord = current as unknown as Record<string, unknown>;
  const changedFields = changedObjectFields(
    Object.fromEntries(Object.entries(baseRecord).filter(([key]) => key !== "trees")),
    Object.fromEntries(Object.entries(currentRecord).filter(([key]) => key !== "trees")),
  );

  const baseTrees = new Map(base.trees.map((tree) => [tree.id, tree]));
  const currentTrees = new Map(current.trees.map((tree) => [tree.id, tree]));
  const orderedIds = [
    ...base.trees.map((tree) => tree.id),
    ...current.trees.map((tree) => tree.id).filter((id) => !baseTrees.has(id)),
  ];
  const trees: TreePinDrift[] = [];
  for (const treeId of orderedIds) {
    const before = baseTrees.get(treeId);
    const after = currentTrees.get(treeId);
    if (before === undefined && after !== undefined) {
      trees.push({
        treeId,
        status: "added",
        changedFields: sortedFields(after as unknown as Record<string, unknown>),
      });
      continue;
    }
    if (before !== undefined && after === undefined) {
      trees.push({
        treeId,
        status: "removed",
        changedFields: sortedFields(before as unknown as Record<string, unknown>),
      });
      continue;
    }
    if (before !== undefined && after !== undefined) {
      const fields = changedObjectFields(
        before as unknown as Record<string, unknown>,
        after as unknown as Record<string, unknown>,
      );
      if (fields.length > 0) {
        trees.push({ treeId, status: "changed", changedFields: fields });
      }
    }
  }

  const drifted = changedFields.length > 0 || trees.length > 0;
  const affected = new Set<string>();
  if (drifted) {
    for (const file of POLICY_PIN_FILES) affected.add(file);
  }
  if (trees.length > 0) {
    for (const file of TREE_PIN_FILES) affected.add(file);
    for (const file of ARTIFACT_PIN_FILES) affected.add(file);
  }
  if (changedFields.length > 0) {
    for (const file of ARTIFACT_PIN_FILES) affected.add(file);
  }

  return {
    baseRef,
    changedFields,
    trees,
    affectedFiles: [...affected].sort((left, right) => left.localeCompare(right)),
    drifted,
  };
}

export function renderPinDriftReport(report: PinDriftReport): string {
  if (!report.drifted) {
    return `No manifest/pin drift against ${report.baseRef}.\n`;
  }
  const lines = [`Manifest/pin drift against ${report.baseRef}:`];
  if (report.changedFields.length > 0) {
    lines.push(`Changed manifest fields: ${report.changedFields.join(", ")}`);
  }
  for (const tree of report.trees) {
    const fields = tree.changedFields.length === 0 ? "(no fields)" : tree.changedFields.join(", ");
    lines.push(`Tree ${tree.treeId} (${tree.status}): ${fields}`);
  }
  lines.push("Affected files:");
  for (const file of report.affectedFiles) {
    lines.push(`  - ${file}`);
  }
  return `${lines.join("\n")}\n`;
}
