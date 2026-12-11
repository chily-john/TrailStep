/**
 * Public surface of the rule kernel.
 *
 * The kernel is the shared, rule-free vocabulary every rule folder imports:
 * the diagnostic contract and factory (`rule-contract.ts`, `diagnostics.ts`),
 * the folder/file index over the graph (`graph-index.ts`), and the SCC helper
 * G1 and `--changed` both use. It imports the engine and the manifest, never a
 * rule implementation, so no rule folder can close a cycle through it.
 */

export {
  applyExemptions,
  createDiagnostic,
  createDiagnosticComparator,
  diagnosticJson,
  diagnosticSet,
  findingJson,
  isOperationalDiagnostic,
  operationalDiagnosticJson,
  parseErrorDiagnostic,
  parseErrorDiagnostics,
  renderDiagnostic,
  renderFinding,
  renderOperationalDiagnostic,
  resolutionErrorDiagnostic,
  resolutionErrorDiagnostics,
  scopeOperationalDiagnostics,
} from "./diagnostics.js";
export type { FolderChildren, FolderClass, RuleIndex, TypeDoorFamily } from "./graph-index.js";
export {
  bandRootsOf,
  buildRuleIndex,
  colocatedTestChildren,
  countedChildren,
  directChild,
  folderClass,
  folderDepth,
  folderOf,
  frontDoorBasename,
  isFixturePath,
  isInsideFolder,
  logicalChildren,
  productionFilesIn,
  typeDoorFamily,
} from "./graph-index.js";
export type {
  CheckFinding,
  Diagnostic,
  DiagnosticInput,
  DiagnosticOrigin,
  DiagnosticSet,
  DiagnosticTargetKind,
  OperationalDiagnostic,
  OperationalDiagnosticCode,
  RuleContext,
  RuleFunction,
} from "./rule-contract.js";
export { componentMembership, stronglyConnectedComponents } from "./scc.js";
