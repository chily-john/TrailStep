/**
 * The export-closure walk: parses each reachable module, follows re-export
 * specifiers to their declaration sites, and records every `(file, name)` the
 * published entry exposes. A chain that cannot be read is reported in
 * `problems`, never silently treated as public.
 */

import path from "node:path";
import ts from "typescript";
import type { Discovery, PublishedPackage, SurfaceIo } from "../discovery/discovery.js";
import { createNodeNextResolver } from "../discovery/discovery.js";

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

interface ImportBinding {
  readonly specifier: string;
  /** The imported name; `default` and `*` (namespace) are explicit. */
  readonly importedName: string;
}

interface NamedExport {
  readonly exportedName: string;
  readonly localName: string;
  /** `null` when the export refers to a local declaration/import. */
  readonly from: string | null;
}

interface StarExport {
  readonly specifier: string;
  /** `export * as ns from "..."` carries the namespace name. */
  readonly namespaceName: string | null;
}

/** One module's export syntax, parsed once and cached. */
interface ModuleShape {
  /** Names declared at the top level, whether exported or not. */
  readonly declared: ReadonlySet<string>;
  /** Names exported directly by a declaration (`export const x`, ...). */
  readonly direct: ReadonlySet<string>;
  /** `export default identifier`; `null` when there is no default export. */
  readonly defaultIdentifier: string | null;
  /** True when a default export exists (declaration, identifier, or expression). */
  readonly hasDefault: boolean;
  readonly imports: ReadonlyMap<string, ImportBinding>;
  /** `import "./side-effect.js"`: an edge with no named consumer. */
  readonly sideEffectImports: readonly string[];
  /** `import("...")` and `import("...").Type`: a consumer of every export. */
  readonly dynamicImports: readonly string[];
  readonly named: readonly NamedExport[];
  readonly stars: readonly StarExport[];
}

export interface SurfaceState {
  readonly readText: (file: string) => string | undefined;
  readonly resolve: ReturnType<typeof createNodeNextResolver>;
  readonly sites: Set<string>;
  readonly problems: Set<string>;
  readonly shapes: Map<string, ModuleShape>;
  readonly names: Map<string, ReadonlySet<string>>;
}

function addBindingNames(name: ts.BindingName, names: Set<string>): void {
  if (ts.isIdentifier(name)) {
    names.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) {
      addBindingNames(element.name, names);
    }
  }
}

function declarationName(statement: ts.Statement): string | null {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)
  ) {
    return statement.name !== undefined && ts.isIdentifier(statement.name)
      ? statement.name.text
      : null;
  }

  return null;
}

function hasExportModifier(statement: ts.Statement): boolean {
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
}

function hasDefaultModifier(statement: ts.Statement): boolean {
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) === true;
}

/** Parses one source file into the export syntax the closure walks. */
function parseModule(file: string, text: string): ModuleShape {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const declared = new Set<string>();
  const direct = new Set<string>();
  const imports = new Map<string, ImportBinding>();
  const sideEffectImports: string[] = [];
  const named: NamedExport[] = [];
  const stars: StarExport[] = [];
  let defaultIdentifier: string | null = null;
  let hasDefault = false;

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause === undefined) {
        sideEffectImports.push(specifier);
        continue;
      }
      if (clause.name !== undefined) {
        imports.set(clause.name.text, { specifier, importedName: "default" });
      }
      const bindings = clause.namedBindings;
      if (bindings === undefined) {
        continue;
      }
      if (ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, { specifier, importedName: "*" });
      } else {
        for (const element of bindings.elements) {
          imports.set(element.name.text, {
            specifier,
            importedName: (element.propertyName ?? element.name).text,
          });
        }
      }
      continue;
    }

    if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      statement.moduleReference.expression !== undefined &&
      ts.isStringLiteralLike(statement.moduleReference.expression)
    ) {
      const specifier = statement.moduleReference.expression.text;
      imports.set(statement.name.text, { specifier, importedName: "*" });
      if (hasExportModifier(statement)) {
        direct.add(statement.name.text);
      }
      continue;
    }

    if (ts.isExportDeclaration(statement)) {
      const specifier =
        statement.moduleSpecifier !== undefined && ts.isStringLiteralLike(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : null;
      const clause = statement.exportClause;
      if (clause === undefined && specifier !== null) {
        stars.push({ specifier, namespaceName: null });
        continue;
      }
      if (clause !== undefined && ts.isNamespaceExport(clause) && specifier !== null) {
        stars.push({ specifier, namespaceName: clause.name.text });
        continue;
      }
      if (clause !== undefined && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          named.push({
            exportedName: element.name.text,
            localName: (element.propertyName ?? element.name).text,
            from: specifier,
          });
        }
      }
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      hasDefault = true;
      if (ts.isIdentifier(statement.expression)) {
        defaultIdentifier = statement.expression.text;
      }
      continue;
    }

    if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, direct);
      }
    }

    if (hasDefaultModifier(statement)) {
      hasDefault = true;
      const name = declarationName(statement);
      if (name !== null) {
        declared.add(name);
      }
      continue;
    }

    const name = declarationName(statement);
    if (name !== null) {
      declared.add(name);
      if (hasExportModifier(statement)) {
        direct.add(name);
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, declared);
      }
    }
  }

  return {
    declared,
    direct,
    defaultIdentifier,
    hasDefault,
    imports,
    sideEffectImports: [...new Set(sideEffectImports)].sort(),
    dynamicImports: dynamicImportSpecifiers(sourceFile),
    named,
    stars,
  };
}

/**
 * Every static string in an `import("...")` call or `import("...").Type`
 * node. A dynamic import can reach every export of its target, so the
 * import-graph walk treats the whole module as consumed. The alternative —
 * modelling the namespace object's later property reads — is not bounded, and
 * over-protecting test support is the safe direction for V-10.
 */
function dynamicImportSpecifiers(sourceFile: ts.SourceFile): readonly string[] {
  const specifiers = new Set<string>();
  const visit = (node: ts.Node): void => {
    const [argument] = ts.isCallExpression(node) ? node.arguments : [];
    if (
      argument !== undefined &&
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(argument)
    ) {
      specifiers.add(argument.text);
    }
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      specifiers.add(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return [...specifiers].sort();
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
): boolean {
  const key = `${file}\u0000${name}`;
  if (depth > MAX_REEXPORT_HOPS) {
    state.problems.add(`${file}#${name}: export chain exceeds ${MAX_REEXPORT_HOPS} hops`);
    return false;
  }
  if (stack.has(key)) {
    state.problems.add(`${file}#${name}: export chain cycles`);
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
    return true;
  }

  if (name === "default" && shape.hasDefault) {
    state.sites.add(key);
    if (shape.defaultIdentifier !== null) {
      resolveIdentifier(state, file, shape.defaultIdentifier, depth + 1, nextStack);
    }
    return true;
  }

  for (const entry of shape.named) {
    if (entry.exportedName !== name) {
      continue;
    }
    state.sites.add(key);
    if (entry.from !== null) {
      followSpecifier(state, file, entry.from, entry.localName, depth + 1, nextStack);
    } else if (shape.declared.has(entry.localName)) {
      // The exported site is the declaration's home; knip reports this name.
    } else {
      const binding = shape.imports.get(entry.localName);
      if (binding === undefined) {
        state.problems.add(
          `${file}#${name}: exports ${entry.localName}, which is neither declared nor imported`,
        );
      } else {
        followImport(state, file, binding, depth + 1, nextStack);
      }
    }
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
        resolveName(state, target.file, targetName, depth + 1, nextStack);
      }
    } else if (target.kind === "missing") {
      state.problems.add(`${file}#${name}: cannot resolve ${JSON.stringify(star.specifier)}`);
    }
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
        if (resolveName(state, target.file, name, depth + 1, nextStack)) {
          resolved = true;
        }
      }
    } else if (target.kind === "missing") {
      state.problems.add(`${file}: cannot resolve ${JSON.stringify(star.specifier)}`);
    }
  }

  return resolved;
}

function resolveIdentifier(
  state: SurfaceState,
  file: string,
  identifier: string,
  depth: number,
  stack: ReadonlySet<string>,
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
    followImport(state, file, binding, depth + 1, stack);
  }
}

function followSpecifier(
  state: SurfaceState,
  file: string,
  specifier: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): void {
  const target = state.resolve(specifier, file);
  if (target.kind === "file") {
    if (!resolveName(state, target.file, name, depth, stack)) {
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
      resolveName(state, target.file, name, depth, stack);
    }
    return;
  }
  if (!resolveName(state, target.file, binding.importedName, depth, stack)) {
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
export function createSurfaceState(io: SurfaceIo, discovery: Discovery): SurfaceState {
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
