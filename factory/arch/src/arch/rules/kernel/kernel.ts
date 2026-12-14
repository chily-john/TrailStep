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
  Diagnostic,
  OperationalDiagnostic,
  RuleContext,
  RuleFunction,
} from "./rule-contract.js";
export { componentMembership, stronglyConnectedComponents } from "./scc.js";
