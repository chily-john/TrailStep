/**
 * Minimal manifest profile and manifest schema version validation.
 *
 * A consumer manifest only has to declare what its project actually uses: a
 * single `schemaVersion: 1` plus its trees and optional overrides. Generic
 * built-in rules, neutral conventions, budgets, empty rosters and package-layer
 * defaults fill every omitted field. Explicitly declared values are validated
 * fail-closed; omitting an optional field is not a policy violation.
 */

import {
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_DOC_URI,
  DEFAULT_PLACEMENT_COUNTERS,
  DEFAULT_POLICY_REVIEWED_ON,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
} from "./defaults.js";
import type { ArchRegistry } from "./manifest.js";

/** The manifest schema version this package reads and validates. */
export const MANIFEST_SCHEMA_VERSION = 1 as const;

/** Every manifest schema version the generic loader accepts. */
export const SUPPORTED_MANIFEST_SCHEMA_VERSIONS = [MANIFEST_SCHEMA_VERSION] as const;

/** One manifest schema version failure, in the validator's problem shape. */
export interface ManifestSchemaVersionProblem {
  readonly code: string;
  readonly message: string;
}

/** The single home for manifest schema version validation (fail closed). */
export function manifestSchemaVersionProblem(value: unknown): ManifestSchemaVersionProblem | null {
  if (value === undefined) {
    return {
      code: "manifest-version-missing",
      message: `schemaVersion is required; supported schemaVersion values: ${SUPPORTED_MANIFEST_SCHEMA_VERSIONS.join(", ")}`,
    };
  }
  if (
    typeof value !== "number" ||
    !SUPPORTED_MANIFEST_SCHEMA_VERSIONS.includes(
      value as (typeof SUPPORTED_MANIFEST_SCHEMA_VERSIONS)[number],
    )
  ) {
    return {
      code: "manifest-version-unsupported",
      message: `schemaVersion ${JSON.stringify(value)} is not supported; supported schemaVersion values: ${SUPPORTED_MANIFEST_SCHEMA_VERSIONS.join(", ")}`,
    };
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function normalizeTree(
  rawTree: unknown,
  treeLayers: unknown,
  manifestConventions: unknown,
): unknown {
  if (!isRecord(rawTree)) {
    return rawTree;
  }
  const defaultLayer =
    Array.isArray(treeLayers) && typeof treeLayers[0] === "string" ? treeLayers[0] : "default";
  const conventions =
    rawTree.conventions === undefined
      ? manifestConventions === undefined
        ? clone(DEFAULT_TREE_CONVENTIONS)
        : clone(manifestConventions)
      : rawTree.conventions;
  return {
    ...rawTree,
    root: rawTree.root === undefined ? "." : rawTree.root,
    layer: rawTree.layer === undefined ? defaultLayer : rawTree.layer,
    include: rawTree.include === undefined ? [] : rawTree.include,
    exclude: rawTree.exclude === undefined ? [] : rawTree.exclude,
    adapters: rawTree.adapters === undefined ? [] : rawTree.adapters,
    dispatchers: rawTree.dispatchers === undefined ? [] : rawTree.dispatchers,
    gate: rawTree.gate === undefined ? "block" : rawTree.gate,
    ranks: rawTree.ranks === undefined ? [] : rawTree.ranks,
    unrankedGroups: rawTree.unrankedGroups === undefined ? [] : rawTree.unrankedGroups,
    typeOnlyFamilies: rawTree.typeOnlyFamilies === undefined ? [] : rawTree.typeOnlyFamilies,
    contractFamilyRoots:
      rawTree.contractFamilyRoots === undefined ? [] : rawTree.contractFamilyRoots,
    conventions,
  };
}

/**
 * Applies the minimal manifest profile: fills omitted optional fields with
 * neutral defaults while preserving every explicit value (including `null` and
 * malformed ones, so validation can reject them fail-closed). `schemaVersion`
 * is never filled; it must be declared and is validated separately.
 */
export function normalizeArchRegistry(raw: unknown): ArchRegistry {
  if (!isRecord(raw)) {
    return raw as ArchRegistry;
  }
  const conventions =
    raw.conventions === undefined ? clone(DEFAULT_TREE_CONVENTIONS) : raw.conventions;
  const treeLayers = raw.treeLayers === undefined ? ["default"] : raw.treeLayers;
  const rules =
    raw.rules === undefined
      ? raw.ruleOrder === undefined
        ? clone(DEFAULT_RULE_PACK)
        : {}
      : raw.rules;
  const ruleOrder =
    raw.ruleOrder === undefined ? (isRecord(rules) ? Object.keys(rules) : []) : raw.ruleOrder;
  const trees =
    raw.trees === undefined
      ? []
      : Array.isArray(raw.trees)
        ? raw.trees.map((tree) => normalizeTree(tree, treeLayers, conventions))
        : raw.trees;
  return {
    ...raw,
    ranks: raw.ranks === undefined ? [] : raw.ranks,
    unrankedGroups: raw.unrankedGroups === undefined ? [] : raw.unrankedGroups,
    dispatchers: raw.dispatchers === undefined ? [] : raw.dispatchers,
    typeOnlyFamilies: raw.typeOnlyFamilies === undefined ? [] : raw.typeOnlyFamilies,
    contractFamilyRoots: raw.contractFamilyRoots === undefined ? [] : raw.contractFamilyRoots,
    docUri: raw.docUri === undefined ? DEFAULT_DOC_URI : raw.docUri,
    conventions,
    rules,
    ruleOrder,
    concepts: raw.concepts === undefined ? [] : raw.concepts,
    facts: raw.facts === undefined ? [] : raw.facts,
    ruleHomes: raw.ruleHomes === undefined ? [] : raw.ruleHomes,
    budgets: raw.budgets === undefined ? clone(DEFAULT_BUDGETS) : raw.budgets,
    exemptions: raw.exemptions === undefined ? [] : raw.exemptions,
    testQuality:
      raw.testQuality === undefined
        ? { reviewedOn: DEFAULT_POLICY_REVIEWED_ON, declarations: [] }
        : raw.testQuality,
    demotionProtocol:
      raw.demotionProtocol === undefined
        ? {
            ...DEFAULT_DEMOTION_PROTOCOL,
            reviewedOn: DEFAULT_POLICY_REVIEWED_ON,
          }
        : raw.demotionProtocol,
    demotions: raw.demotions === undefined ? [] : raw.demotions,
    treeLayers,
    trees,
    coverageExemptions: raw.coverageExemptions === undefined ? [] : raw.coverageExemptions,
    sourceOutOfScope: raw.sourceOutOfScope === undefined ? [] : raw.sourceOutOfScope,
    placementCounters:
      raw.placementCounters === undefined
        ? clone(DEFAULT_PLACEMENT_COUNTERS)
        : raw.placementCounters,
  } as unknown as ArchRegistry;
}
