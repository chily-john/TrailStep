/**
 * Public surface of the declaration rules: module/API boundaries (M-6), file
 * and folder declaration names (N-1, N-4, V-4, V-6), door ownership (V-6b),
 * concept ownership (N-3), and surface/shape declarations (S-5, S-6, S-9). Each
 * reads how a file or folder declares itself, not how the graph is layered.
 *
 * Two measurement helpers are on the door because the scorecard's placement
 * counters read the same facts the rules do: the doors V-6b analyzes
 * (`doorCandidates`) and the names a module exports directly
 * (`directlyExportedNames`). Sharing them keeps the printed metric from
 * drifting away from what the rules actually checked.
 */

export { directlyExportedNames, n3ConceptOwnership } from "./rule-concept.js";
export { doorCandidates, v6bDoorOwnsExports } from "./rule-door.js";
export { n5DurableFactWriters } from "./rule-facts.js";
export { m6AmbientEnv } from "./rule-module.js";
export {
  n1ReservedFilenames,
  n4FolderLexicon,
  v4RepeatedPrefixes,
  v6FrontDoorPresence,
} from "./rule-naming.js";
export { s5BannedFolderNames, s6InternalImportsSurface, s9MissingLevel } from "./rule-shape.js";
