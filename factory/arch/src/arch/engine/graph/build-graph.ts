import { realpathSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  collectSourceFiles,
  compareStrings,
  loadTsconfig,
  relativePosixPath,
} from "../toolchain/toolchain.js";
import { collectSpecifiers } from "./collect-specifiers.js";
import type {
  ArchGraph,
  BuildGraphOptions,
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

function compareResolutionErrors(left: ResolutionError, right: ResolutionError): number {
  return (
    compareStrings(left.from, right.from) ||
    left.line - right.line ||
    left.column - right.column ||
    compareStrings(left.specifier, right.specifier)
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
  if (options.adapters === undefined || options.adapters.length === 0) {
    return undefined;
  }
  const treeRoot = path.resolve(projectRoot, options.treeRoot ?? "");
  return {
    adapters: options.adapters,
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
 * Determinism: files are sorted before analysis and edges/errors are sorted
 * afterwards, so the same tree always serializes byte-for-byte identically.
 */
export function buildGraph(options: BuildGraphOptions): ArchGraph {
  const projectRoot = path.resolve(options.projectRoot);
  const loaded = loadTsconfig(options.tsconfig);
  const sourceFiles = collectSourceFiles(loaded, projectRoot, options.includeTests ?? false, {
    include: options.include,
    exclude: options.exclude,
    sourceExtensions: options.sourceExtensions,
  });
  const fileSet = new Set(sourceFiles);
  const groupIndex = buildGroupIndex(options.manifest, projectRoot);
  const cache = createResolutionCache(projectRoot, loaded.options);
  const adapterContext = adapterContextFor(options, projectRoot);

  // Resolve every file's group once; edge lookups then stay cheap and do not
  // re-walk the group table for each of the ~900 specifiers.
  const groupByFile = new Map<string, GraphGroup | null>();
  for (const absoluteFile of sourceFiles) {
    groupByFile.set(absoluteFile, groupForFile(groupIndex, absoluteFile));
  }

  const files: GraphFile[] = [];
  const components: GraphComponent[] = [];
  const edges: GraphEdge[] = [];
  const componentEdges: GraphEdge[] = [];
  const recordedImports: RecordedImport[] = [];
  const resolutionErrors: ResolutionError[] = [];
  const parseErrors: ParseError[] = [];

  for (const absoluteFile of sourceFiles) {
    const sourceText = ts.sys.readFile(absoluteFile);
    if (sourceText === undefined) {
      throw new Error(`Cannot read source file "${absoluteFile}".`);
    }

    const filePath = relativePosixPath(projectRoot, absoluteFile);
    const group = groupByFile.get(absoluteFile) ?? null;

    files.push({
      path: filePath,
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

  edges.sort(compareEdges);
  recordedImports.sort(compareRecordedImports);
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
