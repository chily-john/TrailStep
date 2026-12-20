/**
 * TrailStep's consumer manifest, loaded from `.mountain/arch.manifest.json`.
 * Tests and the policy launcher read the same data file the checker loads.
 */

import { findRepoRoot } from "@mountains/arch";
import {
  type ArchRegistry,
  type ArchTree,
  loadArchRegistry,
  type RuleSpec,
} from "@mountains/policy";

const REPO_ROOT = findRepoRoot();
export type TrailStepRuleKey =
  | "G1"
  | "G2"
  | "G3"
  | "G4"
  | "G5"
  | "G6"
  | "G8"
  | "G9"
  | "S-3"
  | "S-5"
  | "S-6"
  | "S-9"
  | "V-4"
  | "V-6"
  | "V-6b"
  | "N-1"
  | "N-3"
  | "N-4"
  | "N-5"
  | "M-2"
  | "M-6"
  | "M-7"
  | "T-1"
  | "T-2"
  | "T-3"
  | "R-package-exports"
  | "R-package-tsconfig"
  | "R-preinstall-scripts"
  | "R-turbo-cache-inputs"
  | "R-lint-entrypoint";

export type TrailStepRules = Readonly<Record<string, RuleSpec>> &
  Readonly<Record<TrailStepRuleKey, RuleSpec>>;
export type TrailStepManifest = ArchRegistry & { readonly rules: TrailStepRules };
export const manifest: TrailStepManifest = loadArchRegistry(REPO_ROOT) as TrailStepManifest;
export const TREES = manifest.trees;
export const TREE_LAYERS = manifest.treeLayers;
const coreTree = manifest.trees.find((tree) => tree.id === "core");
if (coreTree === undefined) throw new Error("manifest has no core tree");
export const CORE_TREE: ArchTree = coreTree;
const archTree =
  manifest.trees.find((tree) => tree.id === "arch") ??
  manifest.trees.find((tree) => tree.id === "factory-arch");
if (archTree === undefined) throw new Error("manifest has no arch checker tree");
export const FACTORY_ARCH_TREE: ArchTree = archTree;
const flowsTree = manifest.trees.find((tree) => tree.id === "flows");
if (flowsTree === undefined) throw new Error("manifest has no flows tree");
export const CREATE_FLOWS_TREE: ArchTree = flowsTree;
export const CONCEPT_ROSTER = CORE_TREE.concepts ?? [];
