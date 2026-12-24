/** Public surface of the rule kernel. */
export {
  applyExemptions,
  createDiagnostic,
  createDiagnosticComparator,
  diagnosticJson,
  findingJson,
  isOperationalDiagnostic,
  parseErrorDiagnostics,
  renderDiagnostic,
  renderFinding,
  resolutionErrorDiagnostics,
  scopeOperationalDiagnostics,
} from "./diagnostics.js";
export type { FolderClass, RuleIndex } from "./graph-index.js";
export {
  bandRootsOf,
  buildRuleIndex,
  colocatedTestChildren,
  directChild,
  folderClass,
  folderDepth,
  folderOf,
  frontDoorBasename,
  isFixturePath,
  isInsideFolder,
  logicalChildren,
  typeDoorFamily,
} from "./graph-index.js";
export type {
  CheckFinding,
  DeclarativeRuleModule,
  Diagnostic,
  DiagnosticOrigin,
  DiagnosticSet,
  OperationalDiagnostic,
  RepoRuleContext,
  RepoRuleFunction,
  RepoRuleModule,
  RuleContext,
  RuleFunction,
  RuleModule,
  TreeRuleModule,
} from "./rule-contract.js";
export { defineRuleModule, defineRuleModules } from "./rule-contract.js";
export { componentMembership, stronglyConnectedComponents } from "./scc.js";
