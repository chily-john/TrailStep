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
} from "@mountain/policy";
export { treeManifest } from "@mountain/policy";
export { manifest } from "./trailstep-manifest.js";
