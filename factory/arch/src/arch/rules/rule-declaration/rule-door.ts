import path from "node:path";
import ts from "typescript";
import type { ArchGraph } from "../../engine/engine.js";
import type { ArchManifest } from "../../manifest.js";
import {
  buildRuleIndex,
  createDiagnostic,
  type Diagnostic,
  frontDoorBasename,
  isFixturePath,
  isInsideFolder,
  type RuleContext,
  type RuleIndex,
  typeDoorFamily,
} from "../kernel/kernel.js";

/**
 * V-6b: a folder's front door must own at least one exported symbol. "Owned"
 * means the symbol's declaration lives in a file under the door's own folder
 * (the door itself counts). A door that only re-exports from outside its folder
 * is a barrel or a placeholder: it exists to satisfy V-6, not to be a decision
 * surface (placement-doctrine amendment §3.2).
 *
 * Report severity until the measured backlog is fixed. The three declared
 * exceptions live here as code, never as path pins: any door under `api/` (the
 * S-3 seam is intentionally pure re-exports), a package's `src/index.ts` (the
 * package root is outside V-6's folder loop), and a declared `<folder>.types.ts`
 * family. Nothing else is exempt; widening this list needs a rule note.
 *
 * Source text arrives through the injected `RuleContext`, so the fixture
 * harness supplies the tree in memory and the real run reads from disk. Module
 * specifiers resolve through the graph's edges, so `.js` → `.ts` mapping, path
 * aliases, and workspace packages are the engine's decision, not this rule's.
 */
export function v6bDoorOwnsExports(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext,
): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const conventions = manifest.conventions;
  const diagnostics: Diagnostic[] = [];

  for (const folder of index.folders) {
    if (folder === index.packageRoot || isFixturePath(index, folder)) {
      continue;
    }
    // A door under `api/` is the sanctioned pure re-export seam (S-3).
    if (folder.split("/").includes(conventions.publicSurfaceFolder)) {
      continue;
    }
    // A declared type-only family's door is its type surface, not a decision
    // surface; the family declaration is the existing, reviewed exemption.
    if (typeDoorFamily(index, folder) !== null) {
      continue;
    }
    const files = productionDirectFiles(index, folder);
    if (files.length === 0) {
      continue;
    }
    const doorName = frontDoorBasename(index, folder);
    const door = path.posix.join(folder, doorName);
    // A missing door is V-6's finding, not a second report from this rule.
    if (!files.includes(door)) {
      continue;
    }
    const sourceText = context.readSource(door);
    if (sourceText === undefined) {
      continue;
    }

    const facts = analyzeDoorExports(door, folder, sourceText, specifierTargets(graph, door));
    if (facts.owned) {
      continue;
    }

    const ownerName = path.posix.basename(folder);
    const position = { file: door, line: facts.firstExportLine ?? 1, column: 1 };
    diagnostics.push(
      facts.exportCount === 0
        ? createDiagnostic(manifest, "V-6b", {
            ...position,
            target: folder,
            message: `door-exports-nothing: ${ownerName}/${doorName} exports no symbol; declare the folder's public surface in the door or delete it.`,
          })
        : createDiagnostic(manifest, "V-6b", {
            ...position,
            target: folder,
            message: `door-reexports-only: every export of ${ownerName}/${doorName} resolves outside ${ownerName}/; declare an owned symbol in the door or delete the placeholder.`,
          }),
    );
  }

  return diagnostics;
}

/** A folder's direct production files, the same input V-6 uses. */
function productionDirectFiles(index: RuleIndex, folder: string): readonly string[] {
  return (index.children.get(folder)?.files ?? []).filter(
    (file) => !file.endsWith(index.manifest.conventions.testSuffix),
  );
}

/**
 * The target each specifier in the door resolves to. The engine already merged
 * value and type edges and resolved `.js`/alias/package specifiers, so the rule
 * never re-implements resolution.
 */
function specifierTargets(graph: ArchGraph, door: string): ReadonlyMap<string, string> {
  const targets = new Map<string, string>();
  for (const edge of graph.edges) {
    if (edge.from === door && !targets.has(edge.specifier)) {
      targets.set(edge.specifier, edge.to);
    }
  }
  return targets;
}

/** What the door's export surface looks like, without guessing at symbols. */
interface DoorExportFacts {
  /** Named exports, star exports, and direct declarations; `export {}` is zero. */
  readonly exportCount: number;
  /** True when at least one export resolves to a declaration under the folder. */
  readonly owned: boolean;
  /** 1-based line of the first export statement, or null when there is none. */
  readonly firstExportLine: number | null;
}

/**
 * Walks the door's top-level statements once. A direct declaration (including
 * `export default <expression>`) is owned because it lives in the door. A
 * named export of a local declaration is owned; a named export of an import is
 * owned only when that import resolves inside the folder. A `from` re-export is
 * owned only when its target resolves inside the folder.
 */
function analyzeDoorExports(
  door: string,
  folder: string,
  sourceText: string,
  targets: ReadonlyMap<string, string>,
): DoorExportFacts {
  const sourceFile = ts.createSourceFile(door, sourceText, ts.ScriptTarget.Latest, true);
  const declared = declaredNames(sourceFile);
  const imports = importedSpecifiers(sourceFile);

  let exportCount = 0;
  let owned = false;
  let firstExportLine: number | null = null;

  const noteExport = (node: ts.Node): void => {
    exportCount += 1;
    if (firstExportLine === null) {
      firstExportLine = lineOf(sourceFile, node);
    }
  };

  const ownsSpecifier = (specifier: string | undefined): boolean => {
    if (specifier === undefined) {
      return false;
    }
    const target = targets.get(specifier);
    return target !== undefined && isInsideFolder(folder, target);
  };

  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (firstExportLine === null) {
        firstExportLine = lineOf(sourceFile, statement);
      }
      const specifier =
        statement.moduleSpecifier !== undefined && ts.isStringLiteralLike(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : undefined;
      const ownsModule = ownsSpecifier(specifier);

      if (specifier !== undefined) {
        const elements =
          statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)
            ? statement.exportClause.elements.length
            : 1;
        exportCount += elements;
        if (ownsModule && elements > 0) {
          owned = true;
        }
        continue;
      }

      if (statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          noteExport(element);
          const localName = (element.propertyName ?? element.name).text;
          if (declared.has(localName) || ownsSpecifier(imports.get(localName))) {
            owned = true;
          }
        }
      }
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      noteExport(statement);
      if (!ts.isIdentifier(statement.expression)) {
        owned = true;
        continue;
      }
      const name = statement.expression.text;
      if (declared.has(name) || ownsSpecifier(imports.get(name))) {
        owned = true;
      }
      continue;
    }

    if (hasExportModifier(statement)) {
      noteExport(statement);
      owned = true;
    }
  }

  return { exportCount, owned, firstExportLine };
}

function hasExportModifier(statement: ts.Statement): boolean {
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/** Names declared at the door's top level, exported or not. */
function declaredNames(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, names);
      }
    } else if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      if (statement.name !== undefined && ts.isIdentifier(statement.name)) {
        names.add(statement.name.text);
      }
    }
  }
  return names;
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

/** Local binding name → the module specifier it was imported from. */
function importedSpecifiers(sourceFile: ts.SourceFile): ReadonlyMap<string, string> {
  const imports = new Map<string, string>();
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause === undefined) {
        continue;
      }
      if (clause.name !== undefined) {
        imports.set(clause.name.text, specifier);
      }
      const bindings = clause.namedBindings;
      if (bindings === undefined) {
        continue;
      }
      if (ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, specifier);
      } else {
        for (const element of bindings.elements) {
          imports.set(element.name.text, specifier);
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      statement.moduleReference.expression !== undefined &&
      ts.isStringLiteralLike(statement.moduleReference.expression)
    ) {
      imports.set(statement.name.text, statement.moduleReference.expression.text);
    }
  }
  return imports;
}
