import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type ts from "typescript";

/** One statically readable `step({ id })` call. */
export interface StepIdSite {
  readonly id: string;
  /** Package-relative `file:line` of the `step({ id })` call (zero-based line). */
  readonly where: string;
}

/** A `step({ id })` call whose id cannot be read statically. */
export interface UnreadableStepId {
  readonly where: string;
  readonly reason: string;
}

/** The result of scanning one package's production sources for step ids. */
export interface StepDiscovery {
  readonly literals: readonly StepIdSite[];
  readonly unreadable: readonly UnreadableStepId[];
}

const requireFromTrailtest = createRequire(import.meta.url);

/**
 * The scanner runs in tests, so it loads the TypeScript compiler lazily through
 * Node's resolver at call time instead of adding a runtime dependency to the
 * published package. It resolves `typescript` from the scanned project root
 * first (so an isolated fixture project can provide its own compiler), then
 * falls back to the location of `@trailstep/trailtest`; importing this helper
 * never loads the compiler.
 */
function loadTypescript(packageRoot: string): typeof ts {
  try {
    return createRequire(path.join(packageRoot, "package.json"))("typescript") as typeof ts;
  } catch {
    try {
      return requireFromTrailtest("typescript") as typeof ts;
    } catch (error) {
      throw new Error(
        'discoverStepIds requires the "typescript" package; install it in the scanned project or alongside @trailstep/trailtest to parse production sources.',
        { cause: error },
      );
    }
  }
}

function isTestFile(file: string): boolean {
  return file.endsWith(".test.ts");
}

/** Every non-test `.ts` file under `root`, in a stable order. */
function productionSources(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...productionSources(full));
      continue;
    }
    if (entry.name.endsWith(".ts") && !isTestFile(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function stringLiteralValue(tsApi: typeof ts, node: ts.Expression): string | undefined {
  return tsApi.isStringLiteral(node) || tsApi.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

/**
 * Resolves `step({ id: STEP_ID_CONSTANT })` when the file declares that `const`
 * with a string literal. The value is statically knowable, so reading it keeps
 * the inventory sound; anything else stays unreadable and fails the caller.
 */
function declaredConstString(
  tsApi: typeof ts,
  sourceFile: ts.SourceFile,
  name: string,
): string | undefined {
  for (const statement of sourceFile.statements) {
    if (!tsApi.isVariableStatement(statement)) {
      continue;
    }
    if ((statement.declarationList.flags & tsApi.NodeFlags.Const) === 0) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (!tsApi.isIdentifier(declaration.name) || declaration.name.text !== name) {
        continue;
      }
      const initializer = declaration.initializer;
      if (initializer === undefined) {
        continue;
      }
      const literal = stringLiteralValue(tsApi, initializer);
      if (literal !== undefined) {
        return literal;
      }
    }
  }
  return undefined;
}

function isStepCall(tsApi: typeof ts, node: ts.CallExpression): boolean {
  return tsApi.isIdentifier(node.expression) && node.expression.text === "step";
}

/** The literal `id` of a `step({ id: "..." })` call, or why it is not literal. */
function stepIdOfObject(
  tsApi: typeof ts,
  sourceFile: ts.SourceFile,
  config: ts.ObjectLiteralExpression,
): { readonly id: string } | { readonly reason: string } {
  const idProperty = config.properties.find(
    (property): property is ts.PropertyAssignment =>
      tsApi.isPropertyAssignment(property) &&
      tsApi.isIdentifier(property.name) &&
      property.name.text === "id",
  );
  if (idProperty === undefined) {
    return { reason: "step() config has no `id` property" };
  }
  const initializer = idProperty.initializer;
  const literal = stringLiteralValue(tsApi, initializer);
  if (literal !== undefined) {
    return { id: literal };
  }
  if (tsApi.isIdentifier(initializer)) {
    const resolved = declaredConstString(tsApi, sourceFile, initializer.text);
    if (resolved !== undefined) {
      return { id: resolved };
    }
    return {
      reason: `step() \`id\` references ${initializer.text}, which is not a declared const string literal`,
    };
  }
  return { reason: "step() `id` is not a statically readable string literal" };
}

function stepIdSites(
  tsApi: typeof ts,
  packageRoot: string,
  file: string,
  source: string,
): StepDiscovery {
  const sourceFile = tsApi.createSourceFile(file, source, tsApi.ScriptTarget.Latest, true);
  const literals: StepIdSite[] = [];
  const unreadable: UnreadableStepId[] = [];
  const relativeWhere = (line: number): string => `${path.relative(packageRoot, file)}:${line}`;

  const visit = (node: ts.Node): void => {
    if (tsApi.isCallExpression(node) && isStepCall(tsApi, node)) {
      const config = node.arguments[0];
      if (config === undefined || !tsApi.isObjectLiteralExpression(config)) {
        unreadable.push({
          where: relativeWhere(sourceFile.getLineAndCharacterOfPosition(node.getStart()).line),
          reason: "step() was not called with an inline object literal",
        });
      } else {
        const found = stepIdOfObject(tsApi, sourceFile, config);
        const line = sourceFile.getLineAndCharacterOfPosition(config.getStart()).line;
        if ("id" in found) {
          literals.push({ id: found.id, where: relativeWhere(line) });
        } else {
          unreadable.push({ where: relativeWhere(line), reason: found.reason });
        }
      }
    }
    tsApi.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { literals, unreadable };
}

/**
 * Scans `packageRoot/src/**\/*.ts` (excluding `*.test.ts`) for every `step()`
 * call and returns its statically readable ids and any unreadable sites.
 * A same-file top-level `const` string id is resolved; any other computed or
 * dynamic id is reported in `unreadable` so callers fail loudly.
 */
export function discoverStepIds(packageRoot: string): StepDiscovery {
  const root = path.resolve(packageRoot);
  const tsApi = loadTypescript(root);
  const literals: StepIdSite[] = [];
  const unreadable: UnreadableStepId[] = [];
  for (const file of productionSources(path.join(root, "src"))) {
    const discovery = stepIdSites(tsApi, root, file, readFileSync(file, "utf8"));
    literals.push(...discovery.literals);
    unreadable.push(...discovery.unreadable);
  }
  return { literals, unreadable };
}
