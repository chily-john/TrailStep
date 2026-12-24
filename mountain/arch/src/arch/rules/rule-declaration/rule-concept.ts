import type { ArchManifest, ConceptEntry } from "@mountain/policy";
import ts from "typescript";
import type { ArchGraph } from "../../engine/engine.js";
import {
  buildRuleIndex,
  createDiagnostic,
  type Diagnostic,
  isFixturePath,
  type RuleContext,
  type RuleIndex,
} from "../kernel/kernel.js";

/**
 * N-3: one contract per concept (placement-doctrine amendment §1.1, §3.3).
 *
 * Four checks, strict since PB18 (the roster's placements and the overlap
 * resolutions landed, and the report measured 0 violations):
 *
 * 1. Roster coverage: every declared concept resolves to an owning module that
 *    exports every symbol the roster lists. `ownerPath` is repo-relative, so a
 *    per-package manifest can own a concept in this tree's glossary; the owner
 *    must be a readable production module (not a test), wherever it lives.
 *    `unowned` is an allowed state, reported once so the report carries the
 *    rename backlog; `needs-move` reports current → target for the same reason.
 * 2. Duplicate type name: two exported object types with the same name in two
 *    modules of one tree. The pair is unambiguous, so there is no score.
 * 3. Duplicate shape: two exported object types in two modules whose member
 *    names overlap by at least the declared threshold. The score is printed so
 *    the pair can be judged; same-module variants (input vs resolved) are
 *    deliberately not compared.
 * 4. Declared distinctions: a roster entry may declare a pair distinct with
 *    its reason (the engine's graph vocabulary mirrors tree policy on purpose).
 *    The declaration silences that one measured pair and is itself checked: it
 *    is reported stale once either type is gone or the pair stops overlapping.
 *
 * Inline restatement (a second module building a concept constructor's shape
 * with an object literal) is not checked: a sound implementation needs a type
 * checker, and a property-name match would be exactly the word-match
 * approximation the amendment forbids. The rule notes record the skip.
 */
export function n3ConceptOwnership(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext,
): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const edges = specifierEdges(graph);
  const exportCache = new Map<string, ReadonlySet<string>>();
  const diagnostics: Diagnostic[] = [];

  for (const concept of manifest.concepts) {
    diagnostics.push(...rosterDiagnostics(index, concept, context, edges, exportCache));
  }

  const shapes = collectTypeShapes(index, context);
  diagnostics.push(...duplicateNameDiagnostics(manifest, shapes));
  diagnostics.push(...distinctDeclarationDiagnostics(manifest, index, shapes));
  diagnostics.push(...duplicateShapeDiagnostics(manifest, shapes));

  return diagnostics;
}

/** One exported object type, its declaration site, and its declared member names. */
interface TypeShape {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly members: readonly string[];
}

function rosterDiagnostics(
  index: RuleIndex,
  concept: ConceptEntry,
  context: RuleContext,
  edges: ReadonlyMap<string, ReadonlyMap<string, string>>,
  exportCache: Map<string, ReadonlySet<string>>,
): Diagnostic[] {
  const manifest = index.manifest;

  if (concept.status === "unowned") {
    return [
      createDiagnostic(manifest, "N-3", {
        file: index.packageRoot,
        target: concept.concept,
        message: `concept-unowned: "${concept.concept}" has no owning module yet; the fix pass must name one before the concept can be routed mechanically.${concept.note === undefined ? "" : ` ${concept.note}`}`,
      }),
    ];
  }

  if (concept.ownerPath === null) {
    return [
      createDiagnostic(manifest, "N-3", {
        file: index.packageRoot,
        target: concept.concept,
        message: `concept-owner-missing: "${concept.concept}" is "${concept.status}" but declares no ownerPath.`,
      }),
    ];
  }

  const owner = concept.ownerPath;
  const source = context.readSource(owner);
  const graphFile = index.fileByPath.get(owner);
  const pathOnly = graphFile !== undefined && graphFile.language !== "typescript";
  const production =
    source !== undefined && !pathOnly && !owner.endsWith(manifest.conventions.testSuffix);
  if (!production) {
    return [
      createDiagnostic(manifest, "N-3", {
        file: owner,
        line: 1,
        target: concept.concept,
        message: `concept-owner-missing: "${concept.concept}" names owner "${owner}", which is not a readable production module in the repository.`,
      }),
    ];
  }

  const diagnostics: Diagnostic[] = [];
  const exported = exportedNamesOf(owner, context.readSource, edges, exportCache);
  for (const symbol of concept.symbols) {
    if (exported.has(symbol)) {
      continue;
    }
    diagnostics.push(
      createDiagnostic(manifest, "N-3", {
        file: owner,
        line: 1,
        target: concept.concept,
        message: `concept-symbol-missing: "${concept.concept}" declares "${symbol}", but ${owner} does not export it.`,
      }),
    );
  }

  if (concept.status === "needs-move") {
    diagnostics.push(
      createDiagnostic(manifest, "N-3", {
        file: owner,
        line: 1,
        target: concept.concept,
        message: `concept-owner-needs-move: "${concept.concept}" is owned by ${owner}${concept.targetPath === undefined ? "; no targetPath is recorded yet" : `; the fix pass moves it to ${concept.targetPath}`}.`,
      }),
    );
  }

  return diagnostics;
}

/** Every exported object type in the tree's production files, fixtures excluded. */
function collectTypeShapes(index: RuleIndex, context: RuleContext): TypeShape[] {
  const shapes: TypeShape[] = [];
  for (const file of index.typescriptProductionFiles) {
    if (isFixturePath(index, file.path)) {
      continue;
    }
    const source = context.readSource(file.path);
    if (source === undefined) {
      continue;
    }
    const sourceFile = ts.createSourceFile(file.path, source, ts.ScriptTarget.Latest, true);
    const exported = directlyExportedNames(sourceFile);
    for (const statement of sourceFile.statements) {
      const shape = shapeOf(sourceFile, file.path, statement);
      if (shape === null || !exported.has(shape.name)) {
        continue;
      }
      shapes.push(shape);
    }
  }
  return shapes.sort((left, right) =>
    left.file === right.file ? left.line - right.line : left.file < right.file ? -1 : 1,
  );
}

/**
 * The local names a module exports directly: an `export` modifier on the
 * declaration, or a same-file `export { Local as Public }` clause. A type
 * re-exported only through another module is still declared where it is
 * written, so this is the right test for "two exported types".
 *
 * Exported through the declaration door because the placement counters measure
 * the same surface: one definition of "directly exported name" for N-3's
 * duplicate check and the scorecard's export denominator.
 */
export function directlyExportedNames(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined) {
      if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          names.add((element.propertyName ?? element.name).text);
        }
      }
      continue;
    }
    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      continue;
    }
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isFunctionDeclaration(statement)
    ) {
      if (statement.name !== undefined) {
        names.add(statement.name.text);
      }
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, names);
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

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return modifiers?.some((modifier) => modifier.kind === kind) === true;
}

function shapeOf(
  sourceFile: ts.SourceFile,
  file: string,
  statement: ts.Statement,
): TypeShape | null {
  if (ts.isInterfaceDeclaration(statement)) {
    return {
      name: statement.name.text,
      file,
      line: declarationLine(sourceFile, statement),
      members: memberNames(statement.members),
    };
  }
  if (!ts.isTypeAliasDeclaration(statement)) {
    return null;
  }
  const members = aliasMemberNames(statement.type);
  if (members.length === 0) {
    return null;
  }
  return {
    name: statement.name.text,
    file,
    line: declarationLine(sourceFile, statement),
    members,
  };
}

function declarationLine(sourceFile: ts.SourceFile, statement: ts.Statement): number {
  return sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile)).line + 1;
}

/** A type alias's literal members; an intersection contributes each literal's members. */
function aliasMemberNames(type: ts.TypeNode): readonly string[] {
  if (ts.isTypeLiteralNode(type)) {
    return memberNames(type.members);
  }
  if (ts.isIntersectionTypeNode(type)) {
    return type.types.flatMap((part) =>
      ts.isTypeLiteralNode(part) ? memberNames(part.members) : [],
    );
  }
  return [];
}

/** Declared member names; index and call signatures carry no name and are skipped. */
function memberNames(members: ts.NodeArray<ts.TypeElement>): readonly string[] {
  const names: string[] = [];
  for (const member of members) {
    if (member.name === undefined) {
      continue;
    }
    if (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)) {
      names.push(member.name.text);
    }
  }
  return [...new Set(names)].sort();
}

function duplicateNameDiagnostics(
  manifest: ArchManifest,
  shapes: readonly TypeShape[],
): Diagnostic[] {
  const byName = new Map<string, TypeShape[]>();
  for (const shape of shapes) {
    const group = byName.get(shape.name) ?? [];
    group.push(shape);
    byName.set(shape.name, group);
  }

  const diagnostics: Diagnostic[] = [];
  for (const [name, group] of byName) {
    for (let left = 0; left < group.length; left += 1) {
      for (let right = left + 1; right < group.length; right += 1) {
        const first = group[left];
        const second = group[right];
        if (first === undefined || second === undefined || first.file === second.file) {
          continue;
        }
        diagnostics.push(
          createDiagnostic(manifest, "N-3", {
            file: second.file,
            line: second.line,
            target: name,
            message: `duplicate-type-name: "${name}" is exported from ${first.file} and ${second.file}; one concept, one home — keep the owner's declaration and import it.`,
          }),
        );
      }
    }
  }
  return diagnostics;
}

function duplicateShapeDiagnostics(
  manifest: ArchManifest,
  shapes: readonly TypeShape[],
): Diagnostic[] {
  const overlap = manifest.conventions.conceptOverlap;
  const declared = declaredDistinctions(manifest);

  const diagnostics: Diagnostic[] = [];
  for (let left = 0; left < shapes.length; left += 1) {
    const first = shapes[left];
    if (first === undefined || first.members.length < overlap.minimumMembers) {
      continue;
    }
    for (let right = left + 1; right < shapes.length; right += 1) {
      const second = shapes[right];
      if (second === undefined || second.file === first.file) {
        continue;
      }
      if (second.members.length < overlap.minimumMembers) {
        continue;
      }
      // A same-name pair is the unambiguous duplicate-name case above; a
      // shape diagnostic would only repeat it without adding the score.
      if (first.name === second.name) {
        continue;
      }
      // A pair the roster declares distinct is still measured; the declaration
      // is only trusted while the measurement holds, which is what
      // `distinctDeclarationDiagnostics` checks.
      if (declared.has(pairKey(first.name, second.name))) {
        continue;
      }
      const shared = first.members.filter((member) => second.members.includes(member)).length;
      const score = shared / Math.max(first.members.length, second.members.length);
      if (score < overlap.threshold) {
        continue;
      }
      diagnostics.push(
        createDiagnostic(manifest, "N-3", {
          file: second.file,
          line: second.line,
          target: `${first.name} / ${second.name}`,
          message: `duplicate-type-shape: "${first.name}" (${first.file}) and "${second.name}" (${second.file}) share ${shared} member names; overlap score ${score.toFixed(2)} (threshold ${overlap.threshold.toFixed(2)}). Give the concept one home or make the types differ.`,
        }),
      );
    }
  }
  return diagnostics;
}

/**
 * The key that identifies one unordered type pair: its two names, sorted.
 */
function pairKey(first: string, second: string): string {
  return first < second ? `${first}\u0000${second}` : `${second}\u0000${first}`;
}

/** Every pair this tree's roster declares distinct, keyed by name pair. */
function declaredDistinctions(manifest: ArchManifest): ReadonlyMap<string, string> {
  const declared = new Map<string, string>();
  for (const concept of manifest.concepts) {
    for (const pair of concept.distinctFrom ?? []) {
      const [left, right] = pair.types;
      declared.set(pairKey(left, right), pair.reason);
    }
  }
  return declared;
}

/**
 * The roster's declared distinctions are checked, not trusted: a declaration
 * licenses one measured pair only while both types are still exported object
 * types in this tree and still overlap at the threshold. A rename or a real
 * differentiation makes the declaration stale, and a stale declaration is
 * reported, so it can never outlive the distinction it explains.
 */
function distinctDeclarationDiagnostics(
  manifest: ArchManifest,
  index: RuleIndex,
  shapes: readonly TypeShape[],
): Diagnostic[] {
  const { threshold } = manifest.conventions.conceptOverlap;
  const diagnostics: Diagnostic[] = [];

  for (const concept of manifest.concepts) {
    for (const pair of concept.distinctFrom ?? []) {
      const [leftName, rightName] = pair.types;
      const left = shapes.find((shape) => shape.name === leftName);
      const right = shapes.find((shape) => shape.name === rightName);

      if (left === undefined || right === undefined) {
        const missing = [
          left === undefined ? leftName : null,
          right === undefined ? rightName : null,
        ].filter((name): name is string => name !== null);
        diagnostics.push(
          createDiagnostic(manifest, "N-3", {
            file: index.packageRoot,
            target: `${leftName} / ${rightName}`,
            message: `distinct-declaration-stale: "${leftName} / ${rightName}" is declared distinct, but ${missing.map((name) => `"${name}"`).join(" and ")} ${missing.length === 1 ? "is" : "are"} not an exported object type in this tree. Rename the declaration or delete it.`,
          }),
        );
        continue;
      }

      const shared = left.members.filter((member) => right.members.includes(member)).length;
      const score = shared / Math.max(left.members.length, right.members.length);
      if (score < threshold) {
        diagnostics.push(
          createDiagnostic(manifest, "N-3", {
            file: index.packageRoot,
            target: `${leftName} / ${rightName}`,
            message: `distinct-declaration-stale: "${leftName} / ${rightName}" is declared distinct but no longer overlaps (score ${score.toFixed(2)} < ${threshold.toFixed(2)}). The types now differ on their own, so delete the declaration.`,
          }),
        );
      }
    }
  }

  return diagnostics;
}

/** The target each import specifier resolves to, per importing file. */
function specifierEdges(graph: ArchGraph): ReadonlyMap<string, ReadonlyMap<string, string>> {
  const edges = new Map<string, Map<string, string>>();
  for (const edge of graph.edges) {
    let bySpecifier = edges.get(edge.from);
    if (bySpecifier === undefined) {
      bySpecifier = new Map();
      edges.set(edge.from, bySpecifier);
    }
    if (!bySpecifier.has(edge.specifier)) {
      bySpecifier.set(edge.specifier, edge.to);
    }
  }
  return edges;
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

interface ModuleExports {
  readonly direct: ReadonlySet<string>;
  readonly named: readonly NamedExport[];
  readonly stars: readonly string[];
  readonly imports: ReadonlyMap<string, ImportBinding>;
}

/**
 * The transitive export names of one module, following `export ... from`, star
 * re-exports, and import-then-export (max 16 hops, cycle-guarded, cached).
 * Roster coverage uses it so a front door's re-exported symbols count, which
 * is how the wait/ family's door exposes its implementations.
 */
function exportedNamesOf(
  file: string,
  readSource: (path: string) => string | undefined,
  edges: ReadonlyMap<string, ReadonlyMap<string, string>>,
  cache: Map<string, ReadonlySet<string>>,
  depth = 0,
  stack: ReadonlySet<string> = new Set(),
): ReadonlySet<string> {
  const cached = cache.get(file);
  if (cached !== undefined) {
    return cached;
  }
  if (depth > 16 || stack.has(file)) {
    return new Set();
  }
  const source = readSource(file);
  if (source === undefined) {
    return new Set();
  }
  const facts = moduleExports(file, source);
  const nextStack = new Set(stack);
  nextStack.add(file);
  const names = new Set(facts.direct);

  const resolve = (specifier: string): string | undefined =>
    specifier.startsWith(".") ? edges.get(file)?.get(specifier) : undefined;

  for (const entry of facts.named) {
    if (entry.from !== null) {
      const target = resolve(entry.from);
      const targetNames =
        target === undefined
          ? undefined
          : exportedNamesOf(target, readSource, edges, cache, depth + 1, nextStack);
      if (targetNames?.has(entry.localName) === true) {
        names.add(entry.exportedName);
      }
      continue;
    }
    if (facts.direct.has(entry.localName)) {
      names.add(entry.exportedName);
      continue;
    }
    const binding = facts.imports.get(entry.localName);
    if (binding === undefined) {
      continue;
    }
    const target = resolve(binding.specifier);
    const targetNames =
      target === undefined
        ? undefined
        : exportedNamesOf(target, readSource, edges, cache, depth + 1, nextStack);
    if (binding.importedName === "*" || targetNames?.has(binding.importedName) === true) {
      names.add(entry.exportedName);
    }
  }

  for (const specifier of facts.stars) {
    const target = resolve(specifier);
    if (target === undefined) {
      continue;
    }
    for (const name of exportedNamesOf(target, readSource, edges, cache, depth + 1, nextStack)) {
      names.add(name);
    }
  }

  cache.set(file, names);
  return names;
}

function moduleExports(file: string, source: string): ModuleExports {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const direct = new Set<string>();
  const named: NamedExport[] = [];
  const stars: string[] = [];
  const imports = new Map<string, ImportBinding>();

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name !== undefined) {
        imports.set(clause.name.text, { specifier, importedName: "default" });
      }
      const bindings = clause?.namedBindings;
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

    if (ts.isExportDeclaration(statement)) {
      const from =
        statement.moduleSpecifier !== undefined && ts.isStringLiteralLike(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : null;
      const clause = statement.exportClause;
      if (clause === undefined) {
        if (from !== null) {
          stars.push(from);
        }
        continue;
      }
      if (ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          named.push({
            exportedName: element.name.text,
            localName: (element.propertyName ?? element.name).text,
            from,
          });
        }
      }
      continue;
    }

    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      continue;
    }
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isFunctionDeclaration(statement)
    ) {
      if (statement.name !== undefined) {
        direct.add(statement.name.text);
      }
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, direct);
      }
    }
  }

  return { direct, named, stars, imports };
}
