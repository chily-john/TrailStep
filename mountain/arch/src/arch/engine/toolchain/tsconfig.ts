import { readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { compareStrings, isInside, matchesAnyGlob, relativePosixPath } from "@mountain/policy";
import ts from "typescript";

/** The compiler options and file list parsed from one package tsconfig. */
export interface LoadedTsconfig {
  readonly options: ts.CompilerOptions;
  readonly fileNames: readonly string[];
}

function formatDiagnostic(diagnostic: ts.Diagnostic): string {
  return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
}

/**
 * Reads a tsconfig with the compiler's own parser, so `extends`, path mapping,
 * and NodeNext semantics match what `tsc` and the build use. A malformed config
 * throws: the graph would otherwise be silently smaller than the package.
 */
export function loadTsconfig(tsconfigPath: string): LoadedTsconfig {
  const absolute = path.resolve(tsconfigPath);
  const read = ts.readConfigFile(absolute, ts.sys.readFile);

  if (read.error) {
    throw new Error(`Cannot read ${absolute}: ${formatDiagnostic(read.error)}`);
  }

  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    path.dirname(absolute),
    undefined,
    absolute,
  );

  if (parsed.errors.length > 0) {
    const messages = parsed.errors.map((error) => formatDiagnostic(error)).join("\n");
    throw new Error(`Invalid project ${absolute}:\n${messages}`);
  }

  return {
    options: parsed.options,
    fileNames: parsed.fileNames.map((fileName) => path.resolve(fileName)),
  };
}

const TEST_FILE_SUFFIXES = [
  ".test.ts",
  ".test.tsx",
  ".test.mts",
  ".test.cts",
  ".spec.ts",
  ".spec.tsx",
  ".spec.mts",
  ".spec.cts",
] as const;

/** A colocated or cross-cutting test file, by its conventional suffix. */
function isTestFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();

  return TEST_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * The analyzed file list: tsconfig inputs under the project root, plus any
 * project-root-relative `include` globs the caller supplies (a tree's extra
 * source set), with tests filtered unless asked for. Sorted with a code-unit
 * comparator so two builds of the same tree produce the same order on every
 * machine.
 */
export interface SourceFileSelection {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly sourceExtensions?: readonly string[];
}

export function collectSourceFiles(
  loaded: LoadedTsconfig,
  projectRoot: string,
  includeTests: boolean,
  selection: SourceFileSelection = {},
): readonly string[] {
  const files = new Set<string>();
  const excluded = selection.exclude ?? [];

  const accept = (fileName: string): void => {
    if (!isInside(projectRoot, fileName)) {
      return;
    }
    if (!includeTests && isTestFile(fileName)) {
      return;
    }
    if (matchesAnyGlob(excluded, relativePosixPath(projectRoot, fileName))) {
      return;
    }
    files.add(path.resolve(fileName));
  };

  for (const fileName of loaded.fileNames) {
    accept(fileName);
  }

  const include = selection.include ?? [];
  if (include.length > 0) {
    const matched = ts.sys.readDirectory(
      projectRoot,
      selection.sourceExtensions,
      excluded.length === 0 ? undefined : excluded,
      include,
    );
    for (const fileName of matched) {
      accept(fileName);
    }
  }

  return [...files].sort(compareStrings);
}

/** Directories that never hold analyzed source, at any depth. */
const IGNORED_DIRECTORY_NAMES = new Set([
  "node_modules",
  "dist",
  ".turbo",
  ".git",
  ".architecture",
  ".vite",
]);

/** Generated tool output directories skipped only at the tree root. */
const ROOT_GENERATED_DIRECTORY_NAMES = new Set(["coverage", "coverage-tmp"]);

/**
 * Recursively lists every file under a tree root, skipping build/tooling output.
 * Symlinked entries follow lexical paths, cycles terminate through real paths,
 * and an unresolvable entry throws rather than disappearing. Shared by graph
 * inventory and the coverage guard so the two enumerate identically.
 */
export function walkTreeFiles(
  directory: string,
  ancestors: ReadonlySet<string> = new Set(),
  isTreeRoot = true,
): readonly string[] {
  const realDirectory = realpathSync(directory);
  if (ancestors.has(realDirectory)) {
    return [];
  }
  const branch = new Set(ancestors).add(realDirectory);
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(absolute);
    } catch {
      throw new Error(
        `coverage cannot enumerate "${absolute}": it is a broken symlink or an unreadable entry`,
      );
    }
    if (stats.isDirectory()) {
      if (
        IGNORED_DIRECTORY_NAMES.has(entry.name) ||
        (isTreeRoot && ROOT_GENERATED_DIRECTORY_NAMES.has(entry.name))
      ) {
        continue;
      }
      files.push(...walkTreeFiles(absolute, branch, false));
    } else if (stats.isFile()) {
      files.push(absolute);
    }
  }
  return files;
}

/** The adapter fields tree-file inventory needs (structural, engine-local). */
export interface TreeFileAdapter {
  readonly extension: string;
  readonly role: "asset" | "component" | "path-only";
  readonly include?: readonly string[];
}

export interface TreeFileSelectionOptions {
  /** Absolute project root. */
  readonly projectRoot: string;
  /** Project-root-relative tree root (`packages/app` or `.`). */
  readonly treeRoot: string;
  readonly adapters: readonly TreeFileAdapter[];
  /** Project-root-relative exclusion globs. */
  readonly exclude: readonly string[];
}

/** True when an adapter's extension and include globs select one tree file. */
export function adapterSelectsFile(
  adapter: Pick<TreeFileAdapter, "extension" | "include">,
  treeRelative: string,
  repoPath: string,
): boolean {
  if (!repoPath.toLowerCase().endsWith(adapter.extension)) {
    return false;
  }
  const include = adapter.include;
  return (
    include === undefined ||
    include.length === 0 ||
    include.some((glob) => path.posix.matchesGlob(treeRelative, glob))
  );
}

/** The tree-relative path used against adapter include globs. */
export function treeRelativePath(treeRoot: string, repoPath: string): string {
  const root = treeRoot === "." ? "" : treeRoot.replace(/\/+$/, "");
  return root === "" ? repoPath : path.posix.relative(root, repoPath);
}

/** Every path-only adapter file under the tree, absolute and sorted. */
export function selectPathOnlyFiles(options: TreeFileSelectionOptions): readonly string[] {
  const pathOnly = options.adapters.filter((adapter) => adapter.role === "path-only");
  if (pathOnly.length === 0) {
    return [];
  }
  const treeRoot = path.resolve(options.projectRoot, options.treeRoot);
  return walkTreeFiles(treeRoot)
    .filter((absolute) => {
      const repoPath = relativePosixPath(options.projectRoot, absolute);
      if (matchesAnyGlob(options.exclude, repoPath)) {
        return false;
      }
      const treeRelative = treeRelativePath(options.treeRoot, repoPath);
      return pathOnly.some((adapter) => adapterSelectsFile(adapter, treeRelative, repoPath));
    })
    .sort(compareStrings);
}
