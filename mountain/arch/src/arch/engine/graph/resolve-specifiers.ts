import { realpathSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";

import type { EngineLanguageAdapter } from "./graph-types.js";

const BUILTIN_MODULES = new Set(builtinModules);

/**
 * Node builtins need no resolution: `ts.resolveModuleName` reports them as
 * unresolved because they are ambient, but they are never architecture edges.
 */
function isBuiltinSpecifier(specifier: string): boolean {
  return specifier.startsWith("node:") || BUILTIN_MODULES.has(specifier);
}

/** What a specifier resolved to, or why it did not. */
type ResolutionKind = "file" | "recorded" | "external" | "missing";

export interface ResolutionOutcome {
  readonly kind: ResolutionKind;
  /** Absolute target, or `null` when nothing resolved. */
  readonly resolvedPath: string | null;
  /** The matched adapter's id, or `null` for a TypeScript/external outcome. */
  readonly adapterId: string | null;
  /** The matched adapter's role, or `null` for a non-adapter outcome. */
  readonly role: "asset" | "component" | null;
  /** Human-readable reason for a real resolution failure. */
  readonly reason: string | null;
}

/**
 * The adapter shape the resolver needs: the engine's manifest adapter minus
 * `parser`, because this module resolves specifiers and never parses a file.
 * Projected from `EngineLanguageAdapter` rather than restated (N-3); the
 * engine's own mirror keeps the policy layer's `LanguageAdapter` one-way.
 */
type AdapterSpec = Omit<EngineLanguageAdapter, "parser" | "role"> & {
  readonly role: "asset" | "component";
};

/** One build's adapter declarations and absolute tree root. */
export interface AdapterResolutionContext {
  readonly adapters: readonly AdapterSpec[];
  /** Absolute project root; the target must also stay inside it. */
  readonly projectRoot: string;
  /** `realpathSync(projectRoot)`, computed once per build. */
  readonly realProjectRoot: string;
  /** Absolute tree root; a target must stay strictly inside it. */
  readonly treeRoot: string;
  /** `realpathSync(treeRoot)`, computed once per build. */
  readonly realTreeRoot: string;
}

/** One cache per graph build; resolution is the expensive half of the engine. */
export function createResolutionCache(
  projectRoot: string,
  options: ts.CompilerOptions,
): ts.ModuleResolutionCache {
  const canonicalFileName = ts.sys.useCaseSensitiveFileNames
    ? (fileName: string): string => fileName
    : (fileName: string): string => fileName.toLowerCase();

  return ts.createModuleResolutionCache(projectRoot, canonicalFileName, options);
}

/**
 * A specifier's path and query, split at the FIRST `?`. A literal `?` in a
 * path is unsupported by this contract: the first one always starts the query,
 * which is why the adapter match can be an exact `(extension, query)` pair.
 */
function splitQuery(specifier: string): { pathPart: string; query: string } {
  const separator = specifier.indexOf("?");
  if (separator === -1) {
    return { pathPart: specifier, query: "" };
  }
  return { pathPart: specifier.slice(0, separator), query: specifier.slice(separator) };
}

function matchAdapter(
  specifier: string,
  adapters: readonly AdapterSpec[],
): { adapter: AdapterSpec; pathPart: string } | null {
  const { pathPart, query } = splitQuery(specifier);
  const extension = path.posix.extname(pathPart).toLowerCase();
  const adapter = adapters.find(
    (candidate) => candidate.extension === extension && (candidate.query ?? "") === query,
  );
  return adapter === undefined ? null : { adapter, pathPart };
}

/** The same containment contract as `toolchain.isInside`; local so the resolver stays a leaf. */
function isStrictlyInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function toPosix(value: string): string {
  return path.sep === "/" ? value : value.split(path.sep).join("/");
}

function missing(adapter: AdapterSpec, message: string): ResolutionOutcome {
  return {
    kind: "missing",
    resolvedPath: null,
    adapterId: adapter.id,
    role: adapter.role,
    reason: `adapter "${adapter.id}" ${message}`,
  };
}

/**
 * Resolves a matched adapter target as a file inside its declared tree. A
 * match never falls back to `ts.resolveModuleName`: a missing file, an escape
 * through `..` or a symlink, and a target outside the adapter's `include`
 * globs are resolution errors that name the adapter.
 */
function resolveAdapterTarget(
  specifier: string,
  containingFile: string,
  adapter: AdapterSpec,
  pathPart: string,
  context: AdapterResolutionContext,
): ResolutionOutcome {
  if (path.isAbsolute(pathPart)) {
    return missing(adapter, `specifier "${specifier}" must be relative`);
  }

  const target = path.resolve(path.dirname(containingFile), pathPart);
  const treeRelative = toPosix(path.relative(context.treeRoot, target));
  if (!isStrictlyInside(context.treeRoot, target)) {
    return missing(adapter, `target "${treeRelative}" is outside tree root`);
  }
  if (!isStrictlyInside(context.projectRoot, target)) {
    return missing(
      adapter,
      `target "${toPosix(path.relative(context.projectRoot, target))}" is outside project root`,
    );
  }

  try {
    if (!statSync(target).isFile()) {
      return missing(adapter, `target "${treeRelative}" is not a file`);
    }
  } catch {
    return missing(adapter, `target "${treeRelative}" does not exist or is not a file`);
  }

  let realTarget: string;
  try {
    realTarget = realpathSync(target);
  } catch {
    return missing(adapter, `target "${treeRelative}" cannot be resolved to a real file`);
  }
  if (!isStrictlyInside(context.realTreeRoot, realTarget)) {
    return missing(adapter, `target "${treeRelative}" escapes tree root through a symlink`);
  }
  if (!isStrictlyInside(context.realProjectRoot, realTarget)) {
    return missing(adapter, `target "${treeRelative}" escapes project root through a symlink`);
  }

  const include = adapter.include;
  if (
    include !== undefined &&
    include.length > 0 &&
    !include.some((glob) => path.posix.matchesGlob(treeRelative, glob))
  ) {
    return missing(
      adapter,
      `target "${treeRelative}" is outside its include globs (${include.join(", ")})`,
    );
  }

  return {
    kind: "recorded",
    resolvedPath: target,
    adapterId: adapter.id,
    role: adapter.role,
    reason: null,
  };
}

/**
 * Resolves with the same `ts.resolveModuleName` + cache path the compiler uses,
 * so NodeNext `.js` specifiers, `exports` maps, and `.d.ts` targets behave
 * exactly as they do in a build. Never guesses an extension by hand.
 *
 * A declared adapter is consulted first. An undeclared extension or query does
 * not match, so it proceeds to TypeScript resolution exactly as before — the
 * negative proof that this is not a blanket ignore.
 */
export function resolveSpecifier(
  specifier: string,
  containingFile: string,
  options: ts.CompilerOptions,
  cache: ts.ModuleResolutionCache,
  adapterContext?: AdapterResolutionContext,
): ResolutionOutcome {
  if (adapterContext !== undefined) {
    const match = matchAdapter(specifier, adapterContext.adapters);
    if (match !== null) {
      return resolveAdapterTarget(
        specifier,
        containingFile,
        match.adapter,
        match.pathPart,
        adapterContext,
      );
    }
  }

  const resolution = ts.resolveModuleName(specifier, containingFile, options, ts.sys, cache);

  if (resolution.resolvedModule) {
    return {
      kind: "file",
      resolvedPath: path.resolve(resolution.resolvedModule.resolvedFileName),
      adapterId: null,
      role: null,
      reason: null,
    };
  }

  if (isBuiltinSpecifier(specifier)) {
    return {
      kind: "external",
      resolvedPath: null,
      adapterId: null,
      role: null,
      reason: null,
    };
  }

  return {
    kind: "missing",
    resolvedPath: null,
    adapterId: null,
    role: null,
    reason: `module "${specifier}" did not resolve`,
  };
}
