/** TrailStep compatibility facade over its loaded manifest and generic types. */

export type {
  ArchConventions,
  ArchManifest,
  ArchRegistry,
  ConceptEntry,
  DemotionProtocol,
  DemotionRecord,
  Exemption,
  FactDeclaration,
  FolderLexicon,
  FolderNameDeclaration,
  RankGroup,
  RankLevel,
  RuleHome,
  RuleHomeEntry,
  RuleId,
  RuleScope,
  RuleSeverity,
  RuleSpec,
  TestQualityCheck,
  TestQualityDeclaration,
  TestQualityPolicy,
} from "@mountains/policy";
export { treeManifest } from "@mountains/policy";
export { manifest } from "./trailstep-manifest.js";
