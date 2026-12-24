/**
 * Public surface of graph construction.
 *
 * The graph builder is the engine's one export that turns a tsconfig plus a
 * manifest into files, groups, and edges, and it owns the graph shapes those
 * results use. `build-graph.ts` composes the specifier collector, the group
 * index, and the resolver; callers import this door so those parts stay a
 * private implementation of one capability.
 */

export { buildGraph } from "./build-graph.js";
export type { CollectedSpecifier } from "./collect-specifiers.js";
export { collectSpecifiers } from "./collect-specifiers.js";
export type { ParsedComponent } from "./component-parser.js";
export { createAdapterRegistry, DEFAULT_ADAPTER_REGISTRY } from "./component-parser.js";
export type {
  AdapterRegistry,
  AdapterRegistryOptions,
  AdapterSourceReader,
  ArchGraph,
  BuildGraphOptions,
  ComponentParser,
  EdgeKind,
  EngineLanguageAdapter,
  EngineManifest,
  GraphComponent,
  GraphEdge,
  GraphFile,
  GraphFileLanguage,
  ParseError,
  RecordedImport,
  ResolutionError,
} from "./graph-types.js";
