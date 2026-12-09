/**
 * Public surface of the folder-structure rules: shared private helpers (G4),
 * folder width (G5), and reach-ins that bypass a front door (G8). Each measures
 * a folder's shape in the graph rather than a whole-layer property.
 */

export {
  g4NcaViolations,
  isG4ReachIn,
  isG4ScopeFolder,
  ncaCandidateCount,
} from "./rule-g4.js";
export {
  type FolderWidth,
  folderClassLabel,
  folderWidthGate,
  g5FolderWidth,
  measureFolderWidths,
} from "./rule-g5.js";
export { g8ReachIns } from "./rule-g8.js";
