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

export { buildFixtureGraph } from "./fixture-harness.js";
export type {
  AdapterRegistry,
  AdapterRegistryOptions,
  AdapterSourceReader,
  ArchGraph,
  BuildGraphOptions,
  CollectedSpecifier,
  ComponentParser,
  EdgeKind,
  EngineLanguageAdapter,
  GraphComponent,
  GraphEdge,
  GraphFile,
  GraphFileLanguage,
  ParsedComponent,
  ParseError,
  RecordedImport,
  ResolutionError,
} from "./graph/graph.js";
export {
  buildGraph,
  collectSpecifiers,
  createAdapterRegistry,
  DEFAULT_ADAPTER_REGISTRY,
} from "./graph/graph.js";
export { summarizeGraph } from "./summarize.js";
export {
  adapterSelectsFile,
  compareStrings,
  isInside,
  loadTsconfig,
  relativePosixPath,
  selectPathOnlyFiles,
  type TreeFileAdapter,
  type TreeFileSelectionOptions,
  treeRelativePath,
  walkTreeFiles,
} from "./toolchain/toolchain.js";
