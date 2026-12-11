/**
 * Public surface of the architecture engine. Rules consume `ArchGraph`; the CLI
 * also uses `buildFixtureGraph` for `arch:explain` examples and
 * `summarizeGraph` for the scorecard.
 *
 * The real capabilities live one level down: `graph/` builds the file/edge/
 * group graph and owns its shapes, `toolchain/` reads the tsconfig and selects
 * files, and the fixture harness and summarizer sit beside this door. Callers
 * import this file, never a sibling implementation, so a deep import fails G8.
 */

export type { FixtureGraph, FixtureTree } from "./fixture-harness.js";
export { buildFixtureGraph } from "./fixture-harness.js";
export type {
  ArchGraph,
  BuildGraphOptions,
  CollectedSpecifier,
  EdgeKind,
  EngineAdapterRole,
  EngineLanguageAdapter,
  EngineManifest,
  GraphComponent,
  GraphEdge,
  GraphFile,
  GraphGroup,
  GraphStats,
  ParseError,
  RecordedImport,
  ResolutionError,
} from "./graph/graph.js";
export { buildGraph, collectSpecifiers } from "./graph/graph.js";
export type { GraphSummary, GroupSummary } from "./summarize.js";
export { summarizeGraph } from "./summarize.js";
export {
  collectSourceFiles,
  compareStrings,
  isInside,
  isTestFile,
  type LoadedTsconfig,
  loadTsconfig,
  relativePosixPath,
  type SourceFileSelection,
  toPosixPath,
} from "./toolchain/toolchain.js";
