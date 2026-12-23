/**
 * Declaration-level walk behind V-6b: follow re-export specifiers to the
 * declaring module (max 16 hops); an unreadable chain is a diagnostic.
 */

import ts from "typescript";
import { isInsideFolder, type RuleContext } from "../../kernel/kernel.js";

/** The door's measured export surface after the transitive walk. */
interface DoorExportFacts {
  readonly exportCount: number;
  readonly owned: boolean;
  readonly unresolved: boolean;
  readonly firstExportLine: number | null;
  readonly firstProblem: string | null;
}

interface ImportBinding {
  readonly specifier: string;
  readonly importedName: string;
}

interface NamedExport {
  readonly exportedName: string;
  readonly localName: string;
  readonly from: string | null;
}

interface StarExport {
  readonly specifier: string;
  readonly namespaceName: string | null;
}

interface ModuleFacts {
  readonly declared: ReadonlySet<string>;
  readonly direct: ReadonlySet<string>;
  readonly hasDefault: boolean;
  readonly defaultIdentifier: string | null;
  readonly imports: ReadonlyMap<string, ImportBinding>;
  readonly named: readonly NamedExport[];
  readonly stars: readonly StarExport[];
  readonly firstExportLine: number | null;
}

interface DoorContext {
  readonly folder: string;
  readonly edges: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly readSource: (file: string) => string | undefined;
  readonly facts: Map<string, ModuleFacts>;
  readonly names: Map<string, ReadonlySet<string>>;
  readonly problems: Set<string>;
}

type Resolution = {
  readonly owned: boolean;
  readonly unresolved: boolean;
  readonly found: boolean;
};
type Target =
  | { readonly kind: "file"; readonly file: string }
  | { readonly kind: "external" }
  | { readonly kind: "missing" };

const OWNED: Resolution = { owned: true, unresolved: false, found: true };
const OUTSIDE: Resolution = { owned: false, unresolved: false, found: true };
const UNRESOLVED: Resolution = { owned: false, unresolved: true, found: false };
const NOT_FOUND: Resolution = { owned: false, unresolved: false, found: false };

function merge(left: Resolution, right: Resolution): Resolution {
  return {
    owned: left.owned || right.owned,
    unresolved: left.unresolved || right.unresolved,
    found: left.found || right.found,
  };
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

function parseModule(file: string, text: string): ModuleFacts {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const declared = new Set<string>();
  const direct = new Set<string>();
  const imports = new Map<string, ImportBinding>();
  const named: NamedExport[] = [];
  const stars: StarExport[] = [];
  let defaultIdentifier: string | null = null;
  let hasDefault = false;
  let firstExportLine: number | null = null;

  const noteExport = (node: ts.Node): void => {
    if (firstExportLine === null) {
      firstExportLine =
        sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    }
  };

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause === undefined) {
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
      imports.set(statement.name.text, {
        specifier: statement.moduleReference.expression.text,
        importedName: "*",
      });
      if (hasExportModifier(statement)) {
        noteExport(statement);
        direct.add(statement.name.text);
      }
      continue;
    }

    if (ts.isExportDeclaration(statement)) {
      noteExport(statement);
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
      noteExport(statement);
      hasDefault = true;
      if (ts.isIdentifier(statement.expression)) {
        defaultIdentifier = statement.expression.text;
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      const exported = hasExportModifier(statement);
      if (exported) {
        noteExport(statement);
      }
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, declared);
        if (exported) {
          addBindingNames(declaration.name, direct);
        }
      }
      continue;
    }

    if (hasDefaultModifier(statement)) {
      noteExport(statement);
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
        noteExport(statement);
        direct.add(name);
      }
    }
  }

  return {
    declared,
    direct,
    defaultIdentifier,
    hasDefault,
    imports,
    named,
    stars,
    firstExportLine,
  };
}

function factsOf(context: DoorContext, file: string): ModuleFacts | null {
  const cached = context.facts.get(file);
  if (cached !== undefined) {
    return cached;
  }
  const text = context.readSource(file);
  if (text === undefined) {
    context.problems.add(`${file}: source is not readable`);
    return null;
  }
  const facts = parseModule(file, text);
  context.facts.set(file, facts);
  return facts;
}

function targetOf(context: DoorContext, file: string, specifier: string): Target {
  if (!specifier.startsWith(".")) {
    return { kind: "external" };
  }
  const target = context.edges.get(file)?.get(specifier);
  return target === undefined ? { kind: "missing" } : { kind: "file", file: target };
}

function isInside(context: DoorContext, file: string): boolean {
  return isInsideFolder(context.folder, file);
}

function exportedNames(
  context: DoorContext,
  file: string,
  depth: number,
  stack: ReadonlySet<string>,
): ReadonlySet<string> {
  const cached = context.names.get(file);
  if (cached !== undefined) {
    return cached;
  }
  if (depth > 16) {
    context.problems.add(`${file}: export chain exceeds 16 hops`);
    return new Set();
  }
  if (stack.has(file)) {
    context.problems.add(`${file}: export chain cycles`);
    return new Set();
  }

  const facts = factsOf(context, file);
  if (facts === null) {
    return new Set();
  }
  const nextStack = new Set(stack);
  nextStack.add(file);
  const names = new Set(facts.direct);
  if (facts.hasDefault) {
    names.add("default");
  }
  for (const entry of facts.named) {
    names.add(entry.exportedName);
  }
  for (const star of facts.stars) {
    if (star.namespaceName !== null) {
      names.add(star.namespaceName);
      continue;
    }
    const target = targetOf(context, file, star.specifier);
    if (target.kind === "file") {
      for (const name of exportedNames(context, target.file, depth + 1, nextStack)) {
        names.add(name);
      }
    } else if (target.kind === "missing") {
      context.problems.add(`${file}: cannot resolve ${JSON.stringify(star.specifier)}`);
    }
  }

  context.names.set(file, names);
  return names;
}

function resolveExport(
  context: DoorContext,
  file: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): Resolution {
  const key = `${file}\u0000${name}`;
  if (depth > 16) {
    context.problems.add(`${file}#${name}: export chain exceeds 16 hops`);
    return UNRESOLVED;
  }
  if (stack.has(key)) {
    context.problems.add(`${file}#${name}: export chain cycles`);
    return UNRESOLVED;
  }

  const facts = factsOf(context, file);
  if (facts === null) {
    return UNRESOLVED;
  }
  const nextStack = new Set(stack);
  nextStack.add(key);

  if (facts.direct.has(name)) {
    return isInside(context, file) ? OWNED : OUTSIDE;
  }

  if (name === "default" && facts.hasDefault) {
    return resolveDefault(context, file, facts, depth, nextStack);
  }

  for (const entry of facts.named) {
    if (entry.exportedName !== name) {
      continue;
    }
    if (entry.from !== null) {
      return followSpecifier(context, file, entry.from, entry.localName, depth + 1, nextStack);
    }
    if (facts.declared.has(entry.localName)) {
      return isInside(context, file) ? OWNED : OUTSIDE;
    }
    const binding = facts.imports.get(entry.localName);
    if (binding === undefined) {
      context.problems.add(
        `${file}#${name}: exports ${entry.localName}, which is neither declared nor imported`,
      );
      return UNRESOLVED;
    }
    return followImport(context, file, binding, depth + 1, nextStack);
  }

  for (const star of facts.stars) {
    if (star.namespaceName !== name) {
      continue;
    }
    const target = targetOf(context, file, star.specifier);
    if (target.kind === "file") {
      return resolveAll(context, target.file, depth + 1, nextStack);
    }
    if (target.kind === "missing") {
      context.problems.add(`${file}#${name}: cannot resolve ${JSON.stringify(star.specifier)}`);
      return UNRESOLVED;
    }
    return OUTSIDE;
  }

  let resolved: Resolution = NOT_FOUND;
  for (const star of facts.stars) {
    if (star.namespaceName !== null) {
      continue;
    }
    const target = targetOf(context, file, star.specifier);
    if (target.kind === "file") {
      if (exportedNames(context, target.file, depth + 1, nextStack).has(name)) {
        resolved = merge(resolved, resolveExport(context, target.file, name, depth + 1, nextStack));
      }
    } else if (target.kind === "missing") {
      context.problems.add(`${file}: cannot resolve ${JSON.stringify(star.specifier)}`);
      resolved = merge(resolved, UNRESOLVED);
    }
  }

  return resolved;
}

function resolveDefault(
  context: DoorContext,
  file: string,
  facts: ModuleFacts,
  depth: number,
  stack: ReadonlySet<string>,
): Resolution {
  if (facts.defaultIdentifier === null) {
    return isInside(context, file) ? OWNED : OUTSIDE;
  }
  if (facts.declared.has(facts.defaultIdentifier)) {
    return isInside(context, file) ? OWNED : OUTSIDE;
  }
  const binding = facts.imports.get(facts.defaultIdentifier);
  if (binding !== undefined) {
    return followImport(context, file, binding, depth + 1, stack);
  }
  // A global/expression default is constructed in the door itself.
  return isInside(context, file) ? OWNED : OUTSIDE;
}

function resolveAll(
  context: DoorContext,
  file: string,
  depth: number,
  stack: ReadonlySet<string>,
): Resolution {
  if (depth > 16) {
    context.problems.add(`${file}: export chain exceeds 16 hops`);
    return UNRESOLVED;
  }
  if (stack.has(file)) {
    context.problems.add(`${file}: export chain cycles`);
    return UNRESOLVED;
  }

  const facts = factsOf(context, file);
  if (facts === null) {
    return UNRESOLVED;
  }
  const nextStack = new Set(stack);
  nextStack.add(file);

  let resolved: Resolution = isInside(context, file) && facts.direct.size > 0 ? OWNED : OUTSIDE;

  if (facts.hasDefault) {
    resolved = merge(resolved, resolveDefault(context, file, facts, depth, nextStack));
  }

  for (const entry of facts.named) {
    if (entry.from !== null) {
      resolved = merge(
        resolved,
        followSpecifier(context, file, entry.from, entry.localName, depth + 1, nextStack),
      );
      continue;
    }
    if (facts.declared.has(entry.localName)) {
      if (isInside(context, file)) {
        resolved = merge(resolved, OWNED);
      }
      continue;
    }
    const binding = facts.imports.get(entry.localName);
    if (binding === undefined) {
      context.problems.add(
        `${file}#${entry.exportedName}: exports ${entry.localName}, which is neither declared nor imported`,
      );
      resolved = merge(resolved, UNRESOLVED);
    } else {
      resolved = merge(resolved, followImport(context, file, binding, depth + 1, nextStack));
    }
  }

  for (const star of facts.stars) {
    const target = targetOf(context, file, star.specifier);
    if (target.kind === "file") {
      resolved = merge(resolved, resolveAll(context, target.file, depth + 1, nextStack));
    } else if (target.kind === "missing") {
      context.problems.add(`${file}: cannot resolve ${JSON.stringify(star.specifier)}`);
      resolved = merge(resolved, UNRESOLVED);
    }
  }

  return resolved;
}

function followSpecifier(
  context: DoorContext,
  file: string,
  specifier: string,
  name: string,
  depth: number,
  stack: ReadonlySet<string>,
): Resolution {
  const target = targetOf(context, file, specifier);
  if (target.kind === "file") {
    const resolved = resolveExport(context, target.file, name, depth, stack);
    if (!resolved.found && !resolved.unresolved) {
      context.problems.add(
        `${file}#${name}: ${JSON.stringify(specifier)} does not export ${JSON.stringify(name)}`,
      );
      return UNRESOLVED;
    }
    return resolved;
  }
  if (target.kind === "missing") {
    context.problems.add(`${file}#${name}: cannot resolve ${JSON.stringify(specifier)}`);
    return UNRESOLVED;
  }
  return OUTSIDE;
}

function followImport(
  context: DoorContext,
  file: string,
  binding: ImportBinding,
  depth: number,
  stack: ReadonlySet<string>,
): Resolution {
  const target = targetOf(context, file, binding.specifier);
  if (target.kind === "missing") {
    context.problems.add(`${file}: cannot resolve ${JSON.stringify(binding.specifier)}`);
    return UNRESOLVED;
  }
  if (target.kind === "external") {
    return OUTSIDE;
  }
  if (binding.importedName === "*") {
    return resolveAll(context, target.file, depth, stack);
  }
  const resolved = resolveExport(context, target.file, binding.importedName, depth, stack);
  if (!resolved.found && !resolved.unresolved) {
    context.problems.add(
      `${file}: ${JSON.stringify(binding.specifier)} does not export ${JSON.stringify(binding.importedName)}`,
    );
    return UNRESOLVED;
  }
  return resolved;
}

export function analyzeDoorExports(
  door: string,
  folder: string,
  sourceText: string,
  edges: ReadonlyMap<string, ReadonlyMap<string, string>>,
  ruleContext: RuleContext,
): DoorExportFacts {
  const context: DoorContext = {
    folder,
    edges,
    readSource: ruleContext.readSource,
    facts: new Map([[door, parseModule(door, sourceText)]]),
    names: new Map(),
    problems: new Set(),
  };
  const facts = context.facts.get(door);
  if (facts === undefined) {
    return {
      exportCount: 0,
      owned: false,
      unresolved: false,
      firstExportLine: null,
      firstProblem: null,
    };
  }

  const exportCount =
    facts.direct.size + (facts.hasDefault ? 1 : 0) + facts.named.length + facts.stars.length;
  const resolved = resolveAll(context, door, 0, new Set());
  const firstProblem = [...context.problems].sort()[0] ?? null;

  return {
    exportCount,
    owned: resolved.owned,
    unresolved: resolved.unresolved,
    firstExportLine: facts.firstExportLine,
    firstProblem,
  };
}
