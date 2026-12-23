/**
 * The questions the workflow asks of an architecture inventory: is it
 * well-formed, which rule ids may a boundary cite, which manifest groups exist.
 *
 * The serialized shape itself is `shared/step-io.types.ts`; it sits at rank 0
 * because the coverage model and every step input carry it, and nothing there
 * may import a step folder. Behaviour stays with the inventory owner, here.
 */

import type { ArchitectureInventory } from "../../shared/shared.js";

export interface InventoryValidation {
  readonly valid: boolean;
  readonly diagnostics: readonly string[];
}

export function validateInventory(value: unknown): InventoryValidation {
  const diagnostics: string[] = [];
  if (typeof value !== "object" || value === null) {
    return { valid: false, diagnostics: ["inventory is not an object"] };
  }

  const inventory = value as Partial<ArchitectureInventory>;
  if (inventory.schemaVersion !== 1) {
    diagnostics.push("inventory.schemaVersion must be 1");
  }
  const manifest = inventory.manifest;
  if (manifest?.available === false) {
    diagnostics.push("inventory.manifest is marked unavailable");
  }
  if (!Array.isArray(manifest?.ranks)) {
    diagnostics.push("inventory.manifest.ranks is missing");
  } else if (manifest.ranks.length === 0) {
    diagnostics.push("inventory.manifest.ranks is missing or empty");
  }
  if (!Array.isArray(inventory.analyzedRoots)) {
    diagnostics.push("inventory.analyzedRoots is missing");
  } else if (inventory.analyzedRoots.length === 0) {
    diagnostics.push("inventory.analyzedRoots is missing or empty");
  }
  if (!Array.isArray(inventory.packages)) {
    diagnostics.push("inventory.packages is missing");
  }
  if (!Array.isArray(inventory.rules)) {
    diagnostics.push("inventory.rules is missing");
  }

  return { valid: diagnostics.length === 0, diagnostics };
}

/** `G-7` and `G7` name the same rule; every other rule id keeps its dash. */
export function canonicalRuleId(id: string): string {
  return /^G-\d+$/u.test(id) ? id.replace("-", "") : id;
}

export function knownRuleIds(inventory: ArchitectureInventory): ReadonlySet<string> {
  return new Set([
    ...inventory.rules.map((rule) => rule.id),
    ...inventory.docRules.map((rule) => canonicalRuleId(rule)),
    ...DOC_ONLY_G_RULES,
  ]);
}

const DOC_ONLY_G_RULES = ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"] as const;

/** Every manifest group name a boundary may claim to own or split. */
export function knownManifestGroups(inventory: ArchitectureInventory): ReadonlySet<string> {
  const groups = new Set<string>();
  for (const rank of inventory.manifest.ranks) {
    for (const docGroup of rank.docGroups) {
      groups.add(docGroup);
    }
    for (const group of rank.groups) {
      groups.add(group.name);
      groups.add(group.targetGroup);
    }
  }
  for (const group of inventory.manifest.unrankedGroups) {
    groups.add(group.name);
    groups.add(group.targetGroup);
  }
  return groups;
}

export {
  findRuleRestatements,
  findUncitedCoveredCells,
  findUnlistedCoverage,
  findUnownedFacts,
  findUnscopedGateClaims,
  hasZeroCoveredCells,
  validateCoverageReferences,
} from "./references.js";
export { createInventoryStep } from "./step.js";
