/**
 * One module's export syntax, parsed once by the closure walk.
 *
 * Beyond the export/import facts the public-surface closure needs, this parser
 * records the type references each top-level declaration makes. The
 * test-consumer pass uses them to follow a consumed export's signature and
 * type-alias dependencies (for example a test calling a helper also consumes
 * the option type in that helper's signature), while the public-surface pass
 * leaves dependency following off.
 */

import ts from "typescript";

export interface ImportBinding {
  readonly specifier: string;
  /** The imported name; `default` and `*` (namespace) are explicit. */
  readonly importedName: string;
}

/** One module's export syntax, parsed once and cached. */
export interface ModuleShape {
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
  readonly named: readonly {
    readonly exportedName: string;
    readonly localName: string;
    /** `null` when the export refers to a local declaration/import. */
    readonly from: string | null;
  }[];
  readonly stars: readonly {
    readonly specifier: string;
    /** `export * as ns from "..."` carries the namespace name. */
    readonly namespaceName: string | null;
  }[];
  /** Top-level declaration name -> identifiers referenced in its type surface. */
  readonly declarationRefs: ReadonlyMap<string, ReadonlySet<string>>;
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

function addEntityName(name: ts.EntityName, refs: Set<string>): void {
  if (ts.isIdentifier(name)) {
    refs.add(name.text);
    return;
  }
  addEntityName(name.left, refs);
}

function addExpressionName(expression: ts.Expression, refs: Set<string>): void {
  if (ts.isIdentifier(expression)) {
    refs.add(expression.text);
    return;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    addExpressionName(expression.expression, refs);
  }
}

function isFunctionLikeWithBody(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    node.body !== undefined
  );
}

/**
 * Identifiers referenced by the declaration's type annotations and signature
 * types (including a type alias's right-hand side and an interface's member
 * types), never by a function body or runtime initializer. That is the part
 * of a consumed export's declaration a consumer is type-entitled to.
 */
function declarationTypeReferences(statement: ts.Statement): ReadonlySet<string> {
  const refs = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (isFunctionLikeWithBody(node)) {
      node.typeParameters?.forEach(visit);
      node.parameters.forEach(visit);
      if (node.type !== undefined) {
        visit(node.type);
      }
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      if (node.type !== undefined) {
        visit(node.type);
      }
      if (
        node.initializer !== undefined &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        visit(node.initializer);
      }
      return;
    }
    if (ts.isTypeReferenceNode(node)) {
      addEntityName(node.typeName, refs);
    } else if (ts.isExpressionWithTypeArguments(node)) {
      addExpressionName(node.expression, refs);
    } else if (ts.isTypeQueryNode(node)) {
      addEntityName(node.exprName, refs);
    }
    ts.forEachChild(node, visit);
  };
  visit(statement);

  return refs;
}

function collectDeclarationReferences(
  sourceFile: ts.SourceFile,
): ReadonlyMap<string, ReadonlySet<string>> {
  const references = new Map<string, ReadonlySet<string>>();
  for (const statement of sourceFile.statements) {
    const names = new Set<string>();
    const name = declarationName(statement);
    if (name !== null) {
      names.add(name);
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, names);
      }
    }
    if (names.size === 0) {
      continue;
    }
    const refs = declarationTypeReferences(statement);
    for (const localName of names) {
      references.set(localName, refs);
    }
  }

  return references;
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

/** Parses one source file into the export syntax the closure walks. */
export function parseModule(file: string, text: string): ModuleShape {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const declared = new Set<string>();
  const direct = new Set<string>();
  const imports = new Map<string, ImportBinding>();
  const sideEffectImports: string[] = [];
  const named: { exportedName: string; localName: string; from: string | null }[] = [];
  const stars: { specifier: string; namespaceName: string | null }[] = [];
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
    declarationRefs: collectDeclarationReferences(sourceFile),
  };
}

/** The exported interfaces and type aliases declared directly by this source. */
export function directExportedTypeNames(file: string, text: string): ReadonlySet<string> {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
      hasExportModifier(statement) &&
      statement.name !== undefined
    ) {
      names.add(statement.name.text);
    }
  }

  return names;
}
