/**
 * The export-closure walk: parses each reachable module, follows re-export
 * specifiers to their declaration sites, and records every `(file, name)` the
 * published entry exposes. A chain that cannot be read is reported in
 * `problems`, never silently treated as public.
 */

import path from "node:path";
import type { Discovery, PublishedPackage, SurfaceIo } from "../discovery/discovery.js";
import { createNodeNextResolver } from "../discovery/discovery.js";
import {
  directExportedTypeNames,
  type ImportBinding,
  type ModuleShape,
  parseModule,
} from "./module-shape.js";

/** The amendment's chain ceiling for following re-export specifiers. */
const MAX_REEXPORT_HOPS = 16;

/** The sanctioned public seam inside a package, by folder name. */
const PUBLIC_SURFACE_FOLDER = "api";

/** The measured surface: public sites plus every chain the pass could not read. */
export interface PublicSurface {
  readonly packages: readonly PublishedPackage[];
  readonly sites: ReadonlySet<string>;
  readonly problems: readonly string[];
}

export interface SurfaceState {
  readonly readText: (file: string) => string | undefined;
  readonly resolve: ReturnType<typeof createNodeNextResolver>;
  readonly sites: Set<string>;
  readonly problems: Set<string>;
  readonly shapes: Map<string, ModuleShape>;
  readonly names: Map<string, ReadonlySet<string>>;
  /** Cached export-dependency closets for the test-consumer pass. */
  readonly dependencyCache: Map<string, ReadonlySet<string>>;
  /** `(file, name)` pairs whose declaration dependencies were already followed. */
  readonly followedDependencies: Set<string>;
  /**
   * Test-consumer walks follow the type surface of a consumed declaration to
   * the other exports it depends on; the public-surface walk leaves this off.
   */
  readonly followDeclarationDependencies: boolean;
}

/** Exposes the direct declared type names for the required-by-rule roster scan. */
export function directExportedTypes(file: string, text: string): ReadonlySet<string> {
  return directExportedTypeNames(file, text);
}

export function shapeOf(state: SurfaceState, file: string): ModuleShape | null {
  const cached = state.shapes.get(file);
  if (cached !== undefined) {
    return cached;
  }
  const text = state.readText(file);
  if (text === undefined) {
    state.problems.add(`${file}: source is not readable`);
    return null;
  }
  const shape = parseModule(file, text);
  state.shapes.set(file, shape);
  return shape;
}

/**
 * The names a module exports, including star re-exports. Cached per file; a
 * cycle is reported and contributes no names instead of recursing forever.
 */
export function exportedNames(
  state: SurfaceState,
  file: string,
  depth: number,
  stack: ReadonlySet<string>,
): ReadonlySet<string> {
  const cached = state.names.get(file);
  if (cached !== undefined) {
    return cached;
  }
  if (depth > MAX_REEXPORT_HOPS) {
    state.problems.add(`${file}: export chain exceeds ${MAX_REEXPORT_HOPS} hops`);
    return new Set();
  }
  if (stack.has(file)) {
    state.problems.add(`${file}: export chain cycles`);
    return new Set();
  }

  const shape = shapeOf(state, file);
  if (shape === null) {
    return new Set();
  }

  const nextStack = new Set(stack);
  nextStack.add(file);
  const names = new Set(shape.direct);
  if (shape.hasDefault) {
    names.add("default");
  }
  for (const entry of shape.named) {
    names.add(entry.exportedName);
  }
  for (const star of shape.stars) {
    if (star.namespaceName !== null) {
      names.add(star.namespaceName);
      continue;
    }
    const target = state.resolve(star.specifier, file);
    if (target.kind === "file") {
      for (const name of exportedNames(state, target.file, depth + 1, nextStack)) {
        names.add(name);
      }
    } else if (target.kind === "missing") {
      state.problems.add(`${file}: cannot resolve ${JSON.stringify(star.specifier)}`);
    }
  }

  state.names.set(file, names);
  return names;
}

/** Quietly answers whether a module exports one name, without cycle diagnostics. */
function moduleExportsName(
  state: SurfaceState,
  file: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): boolean {
  if (depth > MAX_REEXPORT_HOPS || stack.has(file)) {
    return false;
  }
  const cached = state.names.get(file);
  if (cached?.has(name) === true) {
    return true;
  }
  const shape = shapeOf(state, file);
  if (shape === null) {
    return false;
  }
  if (shape.direct.has(name) || (name === "default" && shape.hasDefault)) {
    return true;
  }
  if (shape.named.some((entry) => entry.exportedName === name)) {
    return true;
  }
  const nextStack = new Set(stack);
  nextStack.add(file);
  for (const star of shape.stars) {
    if (star.namespaceName === name) {
      return true;
    }
    if (star.namespaceName !== null) {
      continue;
    }
    const target = state.resolve(star.specifier, file);
    if (
      target.kind === "file" &&
      moduleExportsName(state, target.file, name, depth + 1, nextStack)
    ) {
      return true;
    }
  }

  return false;
}

/** The names this module exports for one local declaration name. */
function namesExportedForLocal(shape: ModuleShape, localName: string): readonly string[] {
  const names: string[] = [];
  if (shape.direct.has(localName)) {
    names.push(localName);
  }
  for (const entry of shape.named) {
    if (entry.from === null && entry.localName === localName && entry.exportedName !== localName) {
      names.push(entry.exportedName);
    }
  }

  return names;
}

/** The local declaration behind an exported name, or `null` for a re-export. */
function localDeclarationName(shape: ModuleShape, name: string): string | null {
  if (shape.direct.has(name)) {
    return name;
  }
  for (const entry of shape.named) {
    if (entry.exportedName === name && entry.from === null && shape.declared.has(entry.localName)) {
      return entry.localName;
    }
  }

  return null;
}

/**
 * The exported names of `file` that the declaration behind `name` references
 * in its type surface. Re-export chains project their target's dependencies
 * back to the names `file` itself exports, so the current module's re-export
 * sites are reached too.
 */
function exportDependencyNames(
  state: SurfaceState,
  file: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): ReadonlySet<string> {
  const deps = new Set<string>();
  if (depth > MAX_REEXPORT_HOPS) {
    return deps;
  }
  const key = `${file}\u0000${name}`;
  const cached = state.dependencyCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  if (stack.has(key)) {
    return deps;
  }
  const shape = shapeOf(state, file);
  if (shape === null) {
    return deps;
  }
  const nextStack = new Set(stack);
  nextStack.add(key);

  const localName = localDeclarationName(shape, name);
  if (localName !== null) {
    for (const ref of shape.declarationRefs.get(localName) ?? []) {
      if (shape.declared.has(ref)) {
        for (const exportedName of namesExportedForLocal(shape, ref)) {
          deps.add(exportedName);
        }
      }
    }
    state.dependencyCache.set(key, deps);
    return deps;
  }

  for (const entry of shape.named) {
    if (entry.exportedName !== name || entry.from === null) {
      continue;
    }
    const target = state.resolve(entry.from, file);
    if (target.kind !== "file") {
      continue;
    }
    for (const dep of exportDependencyNames(
      state,
      target.file,
      entry.localName,
      depth + 1,
      nextStack,
    )) {
      if (moduleExportsName(state, file, dep, depth + 1, new Set())) {
        deps.add(dep);
      }
    }
  }
  for (const star of shape.stars) {
    if (star.namespaceName !== null) {
      continue;
    }
    const target = state.resolve(star.specifier, file);
    if (target.kind !== "file") {
      continue;
    }
    if (!moduleExportsName(state, target.file, name, depth + 1, new Set())) {
      continue;
    }
    for (const dep of exportDependencyNames(state, target.file, name, depth + 1, nextStack)) {
      if (moduleExportsName(state, file, dep, depth + 1, new Set())) {
        deps.add(dep);
      }
    }
  }

  state.dependencyCache.set(key, deps);
  return deps;
}

function followLocalDeclarationDependencies(
  state: SurfaceState,
  file: string,
  shape: ModuleShape,
  localName: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): void {
  for (const ref of shape.declarationRefs.get(localName) ?? []) {
    if (ref === localName) {
      continue;
    }
    if (shape.declared.has(ref)) {
      for (const exportedName of namesExportedForLocal(shape, ref)) {
        if (exportedName !== name) {
          resolveName(state, file, exportedName, depth + 1, stack, true);
        }
      }
    }
    const binding = shape.imports.get(ref);
    if (binding !== undefined) {
      followImport(state, file, binding, depth + 1, stack, true);
    }
  }
}

/**
 * The test-consumer pass's cross-package type closure: consuming an export also
 * consumes the exports its signature/type alias references, including through
 * an entry barrel's re-exports.
 */
function followDeclarationDependencies(
  state: SurfaceState,
  file: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): void {
  if (!state.followDeclarationDependencies) {
    return;
  }
  const dependencyKey = `${file}\u0000${name}`;
  if (state.followedDependencies.has(dependencyKey)) {
    return;
  }
  state.followedDependencies.add(dependencyKey);
  const shape = shapeOf(state, file);
  if (shape === null) {
    return;
  }
  const localName = localDeclarationName(shape, name);
  if (localName !== null) {
    followLocalDeclarationDependencies(state, file, shape, localName, name, depth, stack);
    return;
  }
  const deps = exportDependencyNames(state, file, name, depth, new Set());
  for (const dep of deps) {
    if (dep !== name && moduleExportsName(state, file, dep, depth + 1, new Set())) {
      resolveName(state, file, dep, depth + 1, stack, true);
    }
  }
}

/**
 * Adds every site reached by one exported name. A re-export site is public by
 * syntax; the declaration site is added only after the chain resolves, which
 * is what keeps an internal export of a re-exported module out of the surface.
 */
export function resolveName(
  state: SurfaceState,
  file: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
  quiet = false,
): boolean {
  const key = `${file}\u0000${name}`;
  if (depth > MAX_REEXPORT_HOPS) {
    if (!quiet) {
      state.problems.add(`${file}#${name}: export chain exceeds ${MAX_REEXPORT_HOPS} hops`);
    }
    return false;
  }
  if (stack.has(key)) {
    if (!quiet) {
      state.problems.add(`${file}#${name}: export chain cycles`);
    }
    return false;
  }

  const shape = shapeOf(state, file);
  if (shape === null) {
    return false;
  }
  const nextStack = new Set(stack);
  nextStack.add(key);

  if (shape.direct.has(name)) {
    state.sites.add(key);
    followDeclarationDependencies(state, file, name, depth, nextStack);
    return true;
  }

  if (name === "default" && shape.hasDefault) {
    state.sites.add(key);
    if (shape.defaultIdentifier !== null) {
      resolveIdentifier(state, file, shape.defaultIdentifier, depth + 1, nextStack, quiet);
    }
    followDeclarationDependencies(state, file, name, depth, nextStack);
    return true;
  }

  for (const entry of shape.named) {
    if (entry.exportedName !== name) {
      continue;
    }
    state.sites.add(key);
    if (entry.from !== null) {
      followSpecifier(state, file, entry.from, entry.localName, depth + 1, nextStack, quiet);
    } else if (shape.declared.has(entry.localName)) {
      // The exported site is the declaration's home; knip reports this name.
    } else {
      const binding = shape.imports.get(entry.localName);
      if (binding === undefined) {
        state.problems.add(
          `${file}#${name}: exports ${entry.localName}, which is neither declared nor imported`,
        );
      } else {
        followImport(state, file, binding, depth + 1, nextStack, quiet);
      }
    }
    followDeclarationDependencies(state, file, name, depth, nextStack);
    return true;
  }

  for (const star of shape.stars) {
    if (star.namespaceName !== name) {
      continue;
    }
    state.sites.add(key);
    const target = state.resolve(star.specifier, file);
    if (target.kind === "file") {
      for (const targetName of exportedNames(state, target.file, depth + 1, nextStack)) {
        resolveName(state, target.file, targetName, depth + 1, nextStack, quiet);
      }
    } else if (target.kind === "missing") {
      state.problems.add(`${file}#${name}: cannot resolve ${JSON.stringify(star.specifier)}`);
    }
    followDeclarationDependencies(state, file, name, depth, nextStack);
    return true;
  }

  let resolved = false;
  for (const star of shape.stars) {
    if (star.namespaceName !== null) {
      continue;
    }
    const target = state.resolve(star.specifier, file);
    if (target.kind === "file") {
      if (exportedNames(state, target.file, depth + 1, nextStack).has(name)) {
        if (resolveName(state, target.file, name, depth + 1, nextStack, quiet)) {
          resolved = true;
        }
      }
    } else if (target.kind === "missing") {
      state.problems.add(`${file}: cannot resolve ${JSON.stringify(star.specifier)}`);
    }
  }
  if (resolved) {
    followDeclarationDependencies(state, file, name, depth, nextStack);
  }

  return resolved;
}

function resolveIdentifier(
  state: SurfaceState,
  file: string,
  identifier: string,
  depth: number,
  stack: ReadonlySet<string>,
  quiet: boolean,
): void {
  const shape = shapeOf(state, file);
  if (shape === null) {
    return;
  }
  if (shape.declared.has(identifier)) {
    state.sites.add(`${file}\u0000${identifier}`);
    return;
  }
  const binding = shape.imports.get(identifier);
  if (binding !== undefined) {
    followImport(state, file, binding, depth + 1, stack, quiet);
  }
}

function followSpecifier(
  state: SurfaceState,
  file: string,
  specifier: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
  quiet: boolean,
): void {
  const target = state.resolve(specifier, file);
  if (target.kind === "file") {
    if (!resolveName(state, target.file, name, depth, stack, quiet)) {
      state.problems.add(
        `${file}#${name}: ${JSON.stringify(specifier)} does not export ${JSON.stringify(name)}`,
      );
    }
  } else if (target.kind === "missing") {
    state.problems.add(`${file}#${name}: cannot resolve ${JSON.stringify(specifier)}`);
  }
}

export function followImport(
  state: SurfaceState,
  file: string,
  binding: ImportBinding,
  depth: number,
  stack: ReadonlySet<string>,
  quiet = false,
): void {
  const target = state.resolve(binding.specifier, file);
  if (target.kind !== "file") {
    if (target.kind === "missing") {
      state.problems.add(`${file}: cannot resolve import ${JSON.stringify(binding.specifier)}`);
    }
    return;
  }
  if (binding.importedName === "*") {
    for (const name of exportedNames(state, target.file, depth, stack)) {
      resolveName(state, target.file, name, depth, stack, quiet);
    }
    return;
  }
  if (!resolveName(state, target.file, binding.importedName, depth, stack, quiet)) {
    state.problems.add(
      `${file}: ${JSON.stringify(binding.specifier)} does not export ${JSON.stringify(binding.importedName)}`,
    );
  }
}

/** Reads the closure for one published entry, plus its `api/` seam. */
function addPackageSurface(state: SurfaceState, io: SurfaceIo, pkg: PublishedPackage): void {
  for (const name of exportedNames(state, pkg.entry, 0, new Set())) {
    resolveName(state, pkg.entry, name, 0, new Set());
  }

  const apiDir = path.posix.join(pkg.dir, "src", PUBLIC_SURFACE_FOLDER);
  for (const file of io.listFiles(apiDir)) {
    if (!file.endsWith(".ts") || file.endsWith(".d.ts") || file.endsWith(".test.ts")) {
      continue;
    }
    for (const name of exportedNames(state, file, 0, new Set())) {
      resolveName(state, file, name, 0, new Set());
    }
  }
}

/**
 * The shared walk state, read once and resolved through the workspace map.
 * Exported for the public-surface door's test import walker; the door remains
 * the only entry point outside this folder.
 */
export function createSurfaceState(
  io: SurfaceIo,
  discovery: Discovery,
  followDeclarationDependencies = false,
): SurfaceState {
  const workspaceEntries = new Map<string, string>();
  for (const pkg of discovery.workspace) {
    if (pkg.entry !== null) {
      workspaceEntries.set(pkg.name, pkg.entry);
    }
  }

  return {
    readText: io.readText,
    resolve: createNodeNextResolver(io.readText, workspaceEntries),
    sites: new Set(),
    problems: new Set(),
    shapes: new Map(),
    names: new Map(),
    dependencyCache: new Map(),
    followedDependencies: new Set(),
    followDeclarationDependencies,
  };
}

/** Measures every published package's entry closure. */
export function computeSurface(discovery: Discovery, io: SurfaceIo): PublicSurface {
  const state = createSurfaceState(io, discovery);
  for (const pkg of discovery.published) {
    addPackageSurface(state, io, pkg);
  }

  return {
    packages: discovery.published,
    sites: state.sites,
    problems: [...state.problems].sort(),
  };
}
