import { realpathSync } from "node:fs";
import path from "node:path";
import {
  collectSourceFiles,
  compareStrings,
  loadTsconfig,
  relativePosixPath,
  selectPathOnlyFiles,
} from "../toolchain/toolchain.js";
import { collectSpecifiers } from "./collect-specifiers.js";
import { DEFAULT_ADAPTER_REGISTRY } from "./component-parser.js";
import type {
  ArchGraph,
  BuildGraphOptions,
  EngineLanguageAdapter,
  GraphComponent,
  GraphEdge,
  GraphFile,
  GraphGroup,
  ParseError,
  RecordedImport,
  ResolutionError,
} from "./graph-types.js";
import { buildGroupIndex, groupForFile } from "./groups.js";
import {
  type AdapterResolutionContext,
  createResolutionCache,
  resolveSpecifier,
} from "./resolve-specifiers.js";

function compareEdges(left: GraphEdge, right: GraphEdge): number {
  return (
    compareStrings(left.from, right.from) ||
    compareStrings(left.to, right.to) ||
    left.line - right.line ||
    left.column - right.column ||
    compareStrings(left.specifier, right.specifier) ||
    compareStrings(left.kind, right.kind)
  );
}

function compareComponents(left: GraphComponent, right: GraphComponent): number {
  return compareStrings(left.path, right.path);
}

function compareResolutionErrors(left: ResolutionError, right: ResolutionError): number {
  return (
    compareStrings(left.from, right.from) ||
    left.line - right.line ||
    left.column - right.column ||
    compareStrings(left.specifier, right.specifier)
  );
}

function compareParseErrors(left: ParseError, right: ParseError): number {
  return (
    compareStrings(left.file, right.file) ||
    left.line - right.line ||
    left.column - right.column ||
    compareStrings(left.message, right.message)
  );
}

function compareRecordedImports(left: RecordedImport, right: RecordedImport): number {
  return (
    compareStrings(left.from, right.from) ||
    left.line - right.line ||
    left.column - right.column ||
    compareStrings(left.specifier, right.specifier) ||
    compareStrings(left.adapterId, right.adapterId) ||
    compareStrings(left.role, right.role) ||
    compareStrings(left.target, right.target)
  );
}

/** One build's adapter context, or `undefined` when the tree declares none. */
function adapterContextFor(
  options: BuildGraphOptions,
  projectRoot: string,
): AdapterResolutionContext | undefined {
  const dependencyAdapters = (options.adapters ?? []).filter(
    (adapter): adapter is EngineLanguageAdapter & { readonly role: "asset" | "component" } =>
      adapter.role !== "path-only",
  );
  if (dependencyAdapters.length === 0) {
    return undefined;
  }
  const treeRoot = path.resolve(projectRoot, options.treeRoot ?? "");
  return {
    adapters: dependencyAdapters,
    projectRoot,
    realProjectRoot: realpathSync(projectRoot),
    treeRoot,
    realTreeRoot: realpathSync(treeRoot),
  };
}

/**
 * Builds the architecture graph for one tsconfig.
 *
 * Edge model: one edge per import/export specifier occurrence. An edge exists
 * only when the specifier resolves to a file in the analyzed set; imports of
 * node builtins, packages, or build output are not architecture edges (they
 * have no group on both ends). An unresolved relative path or undeclared
 * package is not dropped — it is a `ResolutionError`.
 *
 * Adapters (PF9): a tree may declare non-TypeScript import rules. An asset
 * (`?raw` Markdown) is a `RecordedImport` with no node and no edge. A component
 * (`.svelte`) becomes a `GraphComponent`, its parsed script imports become
 * `componentEdges`, and both stay outside `files`/`edges` so no source rule
 * reads them. A component whose script does not parse is still a node and is
 * reported as a `ParseError` — never a silent leaf.
 *
 * Determinism: files, components, edges, parse errors and recorded imports are
 * sorted before the graph is returned, so the same tree always serializes
 * byte-for-byte identically.
 */
export function buildGraph(options: BuildGraphOptions): ArchGraph {
  const projectRoot = path.resolve(options.projectRoot);
  const loaded =
    options.tsconfig === undefined
      ? { options: {}, fileNames: [] }
      : loadTsconfig(options.tsconfig);
  const sourceFiles = collectSourceFiles(loaded, projectRoot, options.includeTests ?? false, {
    include: options.include,
    exclude: options.exclude,
    sourceExtensions: options.sourceExtensions,
  });
  const fileSet = new Set(sourceFiles);
  const groupIndex = buildGroupIndex(options.manifest, projectRoot);
  const cache = createResolutionCache(projectRoot, loaded.options);
  const adapterRegistry = options.adapterRegistry ?? DEFAULT_ADAPTER_REGISTRY;
  const adapterContext = adapterContextFor(options, projectRoot);
  const adapterById = new Map(
    (options.adapters ?? []).map((adapter) => [adapter.id, adapter] as const),
  );

  // Resolve every file's group once; edge lookups then stay cheap and do not
  // re-walk the group table for each of the ~900 specifiers.
  const groupByFile = new Map<string, GraphGroup | null>();
  for (const absoluteFile of sourceFiles) {
    groupByFile.set(absoluteFile, groupForFile(groupIndex, absoluteFile));
  }

  const files: GraphFile[] = [];
  const componentsByPath = new Map<string, GraphComponent>();
  const pendingComponents = new Set<string>();
  const edges: GraphEdge[] = [];
  const componentEdges: GraphEdge[] = [];
  const recordedImports: RecordedImport[] = [];
  const resolutionErrors: ResolutionError[] = [];
  const parseErrors: ParseError[] = [];

  /** The node for one component target, created once per path. */
  const componentFor = (absoluteFile: string, adapterId: string): GraphComponent => {
    const existing = componentsByPath.get(absoluteFile);
    if (existing !== undefined) {
      return existing;
    }
    const group = groupForFile(groupIndex, absoluteFile);
    const component: GraphComponent = {
      path: relativePosixPath(projectRoot, absoluteFile),
      group: group?.name ?? null,
      rank: group?.rank ?? null,
      layerIndex: group?.layerIndex ?? null,
      targetGroup: group?.targetGroup ?? null,
      adapterId,
    };
    componentsByPath.set(absoluteFile, component);
    pendingComponents.add(absoluteFile);
    return component;
  };

  for (const absoluteFile of sourceFiles) {
    const sourceText = adapterRegistry.readSource(absoluteFile);
    if (sourceText === undefined) {
      throw new Error(`Cannot read source file "${absoluteFile}".`);
    }

    const filePath = relativePosixPath(projectRoot, absoluteFile);
    const group = groupByFile.get(absoluteFile) ?? null;

    files.push({
      path: filePath,
      language: "typescript",
      group: group?.name ?? null,
      rank: group?.rank ?? null,
      layerIndex: group?.layerIndex ?? null,
      targetGroup: group?.targetGroup ?? null,
    });

    for (const specifier of collectSpecifiers(absoluteFile, sourceText)) {
      const outcome = resolveSpecifier(
        specifier.specifier,
        absoluteFile,
        loaded.options,
        cache,
        adapterContext,
      );
      const target = outcome.resolvedPath;

      if (
        outcome.kind === "recorded" &&
        target !== null &&
        outcome.adapterId !== null &&
        outcome.role !== null
      ) {
        // A source-declared adapter import is a recorded import; a component
        // target also opens a component node and the edge into it.
        recordedImports.push({
          from: filePath,
          specifier: specifier.specifier,
          target: relativePosixPath(projectRoot, target),
          adapterId: outcome.adapterId,
          role: outcome.role,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
        });
        if (outcome.role === "component") {
          const component = componentFor(target, outcome.adapterId);
          componentEdges.push({
            from: filePath,
            to: component.path,
            specifier: specifier.specifier,
            kind: specifier.kind,
            line: specifier.line,
            column: specifier.column,
            fromGroup: group?.name ?? null,
            toGroup: component.group,
          });
        }
      } else if (outcome.kind === "file" && target !== null && fileSet.has(target)) {
        const targetGroup = groupByFile.get(target) ?? null;
        edges.push({
          from: filePath,
          to: relativePosixPath(projectRoot, target),
          specifier: specifier.specifier,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
          fromGroup: group?.name ?? null,
          toGroup: targetGroup?.name ?? null,
        });
      } else if (outcome.kind === "missing") {
        resolutionErrors.push({
          from: filePath,
          specifier: specifier.specifier,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
          reason: outcome.reason ?? "unresolved module",
        });
      }
    }
  }

  // Path-only adapters inventory files as first-class source for path, shape,
  // naming and width rules without extracting specifiers, resolving edges or
  // emitting unresolved-import diagnostics.
  for (const absoluteFile of selectPathOnlyFiles({
    projectRoot,
    treeRoot: options.treeRoot ?? "",
    adapters: options.adapters ?? [],
    exclude: options.exclude ?? [],
  })) {
    if (fileSet.has(absoluteFile)) {
      continue;
    }
    const filePath = relativePosixPath(projectRoot, absoluteFile);
    const group = groupForFile(groupIndex, absoluteFile);
    files.push({
      path: filePath,
      language: "path-only",
      group: group?.name ?? null,
      rank: group?.rank ?? null,
      layerIndex: group?.layerIndex ?? null,
      targetGroup: group?.targetGroup ?? null,
    });
  }
  files.sort((left, right) => compareStrings(left.path, right.path));

  // The component worklist: parse each component once, in sorted path order, so
  // a component reached from two importers is still one node and one parse.
  for (;;) {
    const next = [...pendingComponents].sort(compareStrings)[0];
    if (next === undefined) {
      break;
    }
    pendingComponents.delete(next);
    const component = componentsByPath.get(next);
    if (component === undefined) {
      continue;
    }
    const sourceText = adapterRegistry.readSource(next);
    if (sourceText === undefined) {
      throw new Error(`Cannot read component file "${next}".`);
    }
    const adapter = adapterById.get(component.adapterId);
    const parser =
      adapter?.role === "component" && adapter.parser !== undefined
        ? adapterRegistry.getComponentParser(adapter.parser)
        : undefined;
    if (parser === undefined) {
      // Validation forbids malformed declarations; an unregistered parser kind
      // still fails closed instead of treating the component as an empty leaf.
      parseErrors.push({
        file: component.path,
        line: 1,
        column: 1,
        message: `component adapter "${component.adapterId}" declares no registered parser`,
      });
      continue;
    }

    const parsed = parser.parse(component.path, sourceText);
    for (const error of parsed.parseErrors) {
      parseErrors.push(error);
    }
    for (const specifier of parsed.specifiers) {
      const outcome = resolveSpecifier(
        specifier.specifier,
        next,
        loaded.options,
        cache,
        adapterContext,
      );
      const target = outcome.resolvedPath;
      if (
        outcome.kind === "recorded" &&
        outcome.role === "component" &&
        target !== null &&
        outcome.adapterId !== null
      ) {
        // A component's own imports are component edges, never recorded
        // imports: recorded imports are the source-declared adapter surface.
        const targetComponent = componentFor(target, outcome.adapterId);
        componentEdges.push({
          from: component.path,
          to: targetComponent.path,
          specifier: specifier.specifier,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
          fromGroup: component.group,
          toGroup: targetComponent.group,
        });
      } else if (
        outcome.kind === "recorded" &&
        outcome.role === "asset" &&
        target !== null &&
        outcome.adapterId !== null
      ) {
        // An asset has no node and no edge, so recording it is the only way a
        // component's asset reference stays visible. (A component target is
        // represented by the component edge above, not as a recorded import.)
        recordedImports.push({
          from: component.path,
          specifier: specifier.specifier,
          target: relativePosixPath(projectRoot, target),
          adapterId: outcome.adapterId,
          role: outcome.role,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
        });
      } else if (outcome.kind === "file" && target !== null && fileSet.has(target)) {
        componentEdges.push({
          from: component.path,
          to: relativePosixPath(projectRoot, target),
          specifier: specifier.specifier,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
          fromGroup: component.group,
          toGroup: groupByFile.get(target)?.name ?? null,
        });
      } else if (outcome.kind === "missing") {
        resolutionErrors.push({
          from: component.path,
          specifier: specifier.specifier,
          kind: specifier.kind,
          line: specifier.line,
          column: specifier.column,
          reason: outcome.reason ?? "unresolved module",
        });
      }
    }
  }

  const components = [...componentsByPath.values()].sort(compareComponents);
  edges.sort(compareEdges);
  componentEdges.sort(compareEdges);
  recordedImports.sort(compareRecordedImports);
  parseErrors.sort(compareParseErrors);
  resolutionErrors.sort(compareResolutionErrors);

  return {
    projectRoot,
    files,
    components,
    edges,
    componentEdges,
    groups: groupIndex.groups,
    recordedImports,
    resolutionErrors,
    parseErrors,
    readSource: (filePath) => adapterRegistry.readSource(path.resolve(projectRoot, filePath)),
    stats: {
      files: files.length,
      edges: edges.length,
      valueEdges: edges.filter((edge) => edge.kind === "value").length,
      typeEdges: edges.filter((edge) => edge.kind === "type").length,
      recordedImports: recordedImports.length,
      resolutionErrors: resolutionErrors.length,
    },
  };
}
