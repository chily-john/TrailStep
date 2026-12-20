import path from "node:path";
import { compareStrings, isInside, matchesAnyGlob, relativePosixPath } from "@mountains/policy";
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
