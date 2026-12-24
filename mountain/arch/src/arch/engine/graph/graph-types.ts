/**
 * Graph shapes for the architecture engine.
 *
 * The engine is product code: every repository-specific value (folder roots,
 * group names, ranks, declared families) arrives through the `EngineManifest`
 * parameter. Nothing in this directory may embed a project path, package name,
 * or folder name — `portability.test.ts` enforces that.
 *
 * The engine is deliberately rule-free. It exposes the file/edge/group graph
 * that the rule layer consumes; it never decides whether an edge is legal.
 */

import type { ParsedComponent } from "./component-parser.js";

/** Whether an edge is needed at runtime or only by the type checker (G-2a). */
export type EdgeKind = "value" | "type";

/** How a graph file entered the analyzed set: TypeScript or path-only inventory. */
export type GraphFileLanguage = "typescript" | "path-only";

/** What an adapter-resolved target is: leaf data, a parsed code carrier, or path-only source. */
type EngineAdapterRole = "asset" | "component" | "path-only";

/**
 * The adapter fields the engine needs. The registry's `LanguageAdapter`
 * satisfies this structurally; the engine never imports the policy layer. A
 * match is exact on `(extension, query)` and never falls back to TypeScript.
 */
export interface EngineLanguageAdapter {
  readonly id: string;
  readonly extension: string;
  readonly query?: string;
  readonly role: EngineAdapterRole;
  /** The parser a component adapter runs; `asset` and `path-only` forbid it. */
  readonly parser?: string;
  readonly include?: readonly string[];
}

/**
 * One component/code parser implementation. The engine ships `script-block`;
 * a consumer registers additional parser kinds in an `AdapterRegistry` and
 * pairs the kind with a manifest component adapter declaration.
 */
export interface ComponentParser {
  /** Parse one container into specifiers (written paths + kind) and parse errors. */
  parse(filePath: string, sourceText: string): ParsedComponent;
}

/** Reads a file's source text; returns `undefined` when unreadable. */
export type AdapterSourceReader = (filePath: string) => string | undefined;

/** Consumer registrations layered over the built-in adapter registry. */
export interface AdapterRegistryOptions {
  /** Component parser kinds keyed by the manifest `parser` id; overrides built-ins. */
  readonly componentParsers?: Readonly<Record<string, ComponentParser>>;
  /** Source text reader; defaults to the TypeScript host's file read. */
  readonly readSource?: AdapterSourceReader;
}

/**
 * The open adapter registry contract. Built-in dependency parsing (TypeScript/
 * JavaScript source extraction, the `script-block` component parser) and target
 * resolution/edge construction live in the engine; a consumer extends the
 * registry with a component parser kind and/or source reader and passes it to
 * `buildGraph` or `runArchCheck`. Path-only adapters need no code registration.
 */
export interface AdapterRegistry {
  /** Registered component parser kinds, sorted; used to validate declarations. */
  parserIds(): readonly string[];
  /** The parser implementation for one declared kind, or undefined. */
  getComponentParser(id: string): ComponentParser | undefined;
  /** Read source text for one file; defaults to the TypeScript host read. */
  readSource(filePath: string): string | undefined;
}

/**
 * The manifest fields the engine needs. The concrete `ArchManifest` satisfies
 * this structurally, and a fixture supplies a minimal object with the same
 * shape — so fixtures never have to build the full production manifest.
 */
export interface EngineRankGroup {
  readonly name: string;
  /** Project-root-relative, `/`-separated (the manifest's convention). */
  readonly root: string;
  /** The normative group this folder becomes; several folders may share one. */
  readonly targetGroup: string;
}

export interface EngineRank {
  readonly rank: number;
  /** The normative group order inside this rank; flattened across ranks it is G2's layer list. */
  readonly docGroups: readonly string[];
  readonly groups: readonly EngineRankGroup[];
}

export interface EngineUnrankedGroup {
  readonly name: string;
  readonly root: string;
  readonly targetGroup: string;
  readonly allowedImportRanks: readonly number[];
}

export interface EngineManifest {
  readonly ranks: readonly EngineRank[];
  readonly unrankedGroups: readonly EngineUnrankedGroup[];
}

/** One group as the graph exposes it, with its rank and layer position. */
export interface GraphGroup {
  readonly name: string;
  readonly root: string;
  /** The owning rank, or `null` for a group the manifest leaves unranked. */
  readonly rank: number | null;
  /** Index in the flattened `docGroups` order, or `null` for an unranked group. */
  readonly layerIndex: number | null;
  readonly targetGroup: string;
}

/** One analyzed source file and its group membership. */
export interface GraphFile {
  /** Project-root-relative, always `/`-separated so serialized output is stable. */
  readonly path: string;
  /** TypeScript source or path-only inventory; TS content rules read only the former. */
  readonly language: GraphFileLanguage;
  /** The group whose root contains this file, or `null` for the ungrouped root bucket. */
  readonly group: string | null;
  readonly rank: number | null;
  readonly layerIndex: number | null;
  readonly targetGroup: string | null;
}

/** One import/export specifier resolved to another file in the analyzed set. */
export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly specifier: string;
  readonly kind: EdgeKind;
  readonly line: number;
  readonly column: number;
  readonly fromGroup: string | null;
  readonly toGroup: string | null;
}

/**
 * A parsed component node. It is deliberately outside `files`, so every
 * source-only rule reader stays blind: no rule sees this array.
 */
export interface GraphComponent {
  readonly path: string;
  readonly group: string | null;
  readonly rank: number | null;
  readonly layerIndex: number | null;
  readonly targetGroup: string | null;
  readonly adapterId: string;
}

/**
 * An adapter-resolved specifier. `target` is project-root-relative and always
 * outside the analyzed source set for an asset; the import has no edge.
 */
export interface RecordedImport {
  readonly from: string;
  readonly specifier: string;
  readonly target: string;
  readonly adapterId: string;
  readonly role: EngineAdapterRole;
  readonly kind: EdgeKind;
  readonly line: number;
  readonly column: number;
}

/** A component parse diagnostic. Never a silent leaf: one entry per failure. */
export interface ParseError {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

/**
 * A specifier that could not be resolved. Node builtins and modules outside the
 * analyzed set are not errors; a missing relative path or an undeclared package
 * is, and it is surfaced here rather than silently dropped.
 */
export interface ResolutionError {
  readonly from: string;
  readonly specifier: string;
  readonly kind: EdgeKind;
  readonly line: number;
  readonly column: number;
  readonly reason: string;
}

interface GraphStats {
  readonly files: number;
  readonly edges: number;
  readonly valueEdges: number;
  readonly typeEdges: number;
  readonly recordedImports: number;
  readonly resolutionErrors: number;
}
/** The complete graph the rule layer consumes. */
export interface ArchGraph {
  /** Absolute project root; every `path` above is relative to it. */
  readonly projectRoot: string;
  readonly files: readonly GraphFile[];
  /**
   * Component nodes and their edges are separate collections so no source rule
   * ever reads them. `files`/`edges` stay TypeScript-source-only; a component
   * is reachable only through `components`/`componentEdges`.
   */
  readonly components: readonly GraphComponent[];
  readonly edges: readonly GraphEdge[];
  readonly componentEdges: readonly GraphEdge[];
  readonly groups: readonly GraphGroup[];
  /** Adapter-resolved imports; assets have no node and no edge. */
  readonly recordedImports: readonly RecordedImport[];
  readonly resolutionErrors: readonly ResolutionError[];
  readonly parseErrors: readonly ParseError[];
  readonly stats: GraphStats;
  /**
   * Reads one project-root-relative source path through the registry that built
   * this graph. Rule contexts use this seam so an injected `readSource` is
   * honored consistently; absent on hand-built fixture graphs.
   */
  readonly readSource?: (filePath: string) => string | undefined;
}

/** Inputs to a real-tree graph build. */
export interface BuildGraphOptions {
  /** Absolute project root; manifest group roots resolve against it. */
  readonly projectRoot: string;
  /**
   * Absolute path to the tsconfig that supplies files and compiler options.
   * Absent for a path-only tree with no TypeScript toolchain (no TS inputs).
   */
  readonly tsconfig?: string;
  readonly manifest: EngineManifest;
  /** Default `false`: the architecture graph counts production files only. */
  readonly includeTests?: boolean;
  /**
   * Project-root-relative globs added to the tsconfig's file list. A tree
   * supplies its `include` globs here (`<package-root>/test` is the first
   * consumer); the engine never embeds such a path itself.
   */
  readonly include?: readonly string[];
  /** Project-root-relative globs removed from the analyzed file set. */
  readonly exclude?: readonly string[];
  /** File extensions the `include` globs may match; defaults to TypeScript's. */
  readonly sourceExtensions?: readonly string[];
  /**
   * Tree-declared non-TypeScript adapters. Absent means TS-only resolution, so
   * every existing caller resolves exactly as before.
   */
  readonly adapters?: readonly EngineLanguageAdapter[];
  /** Runtime adapter registry; defaults to the built-ins plus the default reader. */
  readonly adapterRegistry?: AdapterRegistry;
  /**
   * Project-root-relative tree root used for adapter containment. Defaults to
   * the project root; `runArchReport` passes the tree's `root`.
   */
  readonly treeRoot?: string;
}
