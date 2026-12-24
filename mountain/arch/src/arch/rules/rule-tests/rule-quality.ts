import path from "node:path";
import type { ArchManifest, TestQualityCheck, TestQualityDeclaration } from "@mountain/policy";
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
 * T-3 (a test that cannot fail).
 *
 * T-3 is strict since W8-B: the mechanical checks (T-3a, T-3b, T-3d) block and
 * T-3c's heuristic is exempted per file through the declared allowlist where a
 * test legitimately exercises repository content, a subprocess, or shared
 * test support instead of a production import.
 *
 * It lives in `rule-tests/` because it reads test bodies; the graph index
 * already separates the test set from production.
 *
 * False-positive policy (design §3.3): structural exemptions are code and are
 * declared once — a fixture subtree, a `*.test-support.ts` helper, or a
 * `*-fixtures.ts` module is never a subject and never a producer. Anything
 * narrower is a `testQuality` declaration with an OI/BH `finding` and an
 * `expires` date; a blank finding is rejected and an expired or malformed
 * declaration is itself a diagnostic, so an exemption can never be silent.
 *
 * Source text arrives through the injected `RuleContext`, never the filesystem:
 * the fixture harness supplies the tree in memory and a real run supplies the
 * disk reader.
 */

/** T-3a's closed assertion vocabulary: a call whose callee is one of these. */
const ASSERTION_CALLEES = new Set(["expect", "assert"]);
/** T-3a's bare assertion helpers (node:assert's named functions). */
const ASSERTION_HELPERS = new Set(["strictEqual", "deepEqual", "deepStrictEqual", "equal"]);
/** T-3b's equality matchers: identical text on both sides is a tautology. */
const EQUALITY_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"]);
/** T-3b's truthiness matchers: a boolean/nullish literal is already the answer. */
const TRUTHINESS_MATCHERS = new Set([
  "toBeTruthy",
  "toBeFalsy",
  "toBeDefined",
  "toBeNull",
  "toBeUndefined",
]);
/** The `it`/`test` callables T-3d reads a callback body from. */
const TEST_CALLEES = new Set(["it", "test"]);
/** The ISO form a declaration's `expires` must use. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

const SUPPORT_SUFFIX = ".test-support.ts";
const FIXTURES_SUFFIX = "-fixtures.ts";

/** One finding before the manifest turns it into a `Diagnostic`. */
interface QualityFinding {
  readonly check: TestQualityCheck;
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly target: string;
  readonly message: string;
}

/**
 * The structural exemptions, declared once: a fixture subtree is test data, a
 * `*.test-support.ts` helper is scaffolding (its own assertions are not the
 * test), and a `*-fixtures.ts` module is a fixture. None of them is a T-3
 * subject.
 */
function isStructuralExemption(index: RuleIndex, file: string): boolean {
  if (isFixturePath(index, file)) {
    return true;
  }
  const basename = path.posix.basename(file);
  return basename.endsWith(SUPPORT_SUFFIX) || basename.endsWith(FIXTURES_SUFFIX);
}

/** The test files T-3 reads: every test file outside the structural exemptions. */
function qualityTestFiles(index: RuleIndex): readonly string[] {
  return index.typescriptTestFiles
    .map((file) => file.path)
    .filter((file) => !isStructuralExemption(index, file))
    .sort();
}

/** The production files T-3 reads as possible production edge targets. */
function qualityProductionFiles(index: RuleIndex): readonly string[] {
  return index.typescriptProductionFiles
    .map((file) => file.path)
    .filter((file) => !isStructuralExemption(index, file))
    .sort();
}

function isNamedCall(node: ts.Node, name: string): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name
  );
}

/** T-3a: a call in the closed assertion vocabulary, including `expect.soft` / `assert.ok`. */
function isAssertionCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) {
    return false;
  }
  const callee = node.expression;
  if (ts.isIdentifier(callee)) {
    return ASSERTION_CALLEES.has(callee.text) || ASSERTION_HELPERS.has(callee.text);
  }
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    ASSERTION_CALLEES.has(callee.expression.text)
  );
}

/** `expect(...)`'s single argument, or null when the call is something else. */
function expectArgument(node: ts.Node): ts.Expression | null {
  if (!isNamedCall(node, "expect") || node.arguments.length !== 1) {
    return null;
  }
  return node.arguments[0] ?? null;
}

function isBooleanOrNullishLiteral(node: ts.Node): boolean {
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
    return true;
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) {
    return true;
  }
  return ts.isIdentifier(node) && node.text === "undefined";
}

function isLiteral(node: ts.Node): boolean {
  return (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    ts.isNoSubstitutionTemplateLiteral(node)
  );
}

/** Unwraps syntax that does not change the computed value. */
function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAwaitExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** True when an expression computes a call anywhere beneath its wrappers. */
function containsCallExpression(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) {
      return;
    }
    if (ts.isCallExpression(current)) {
      found = true;
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

/**
 * T-3b: the tautologies the design names, and nothing broader.
 * - `expect(true|false|null|undefined).toBeTruthy/toBeFalsy/toBeDefined/toBeNull/toBeUndefined()`
 * - identical source text on both sides of `toBe`/`toEqual`/`toStrictEqual`
 *   (literal vs the same literal, or expression vs itself), except two
 *   identically-called functions, which are the legitimate determinism idiom
 *   `expect(render(x)).toBe(render(x))`.
 */
function tautologyOf(node: ts.CallExpression, sourceFile: ts.SourceFile): string | null {
  if (!ts.isPropertyAccessExpression(node.expression)) {
    return null;
  }
  const matcher = node.expression.name.text;
  const actual = expectArgument(node.expression.expression);
  if (actual === null) {
    return null;
  }
  if (TRUTHINESS_MATCHERS.has(matcher) && isBooleanOrNullishLiteral(actual)) {
    return `expect(${actual.getText(sourceFile)}).${matcher}() asserts a boolean/nullish literal`;
  }
  if (!EQUALITY_MATCHERS.has(matcher) || node.arguments.length !== 1) {
    return null;
  }
  const expected = node.arguments[0];
  if (expected === undefined) {
    return null;
  }
  if (actual.getText(sourceFile) !== expected.getText(sourceFile)) {
    return null;
  }
  if (isLiteral(unwrapExpression(actual))) {
    return `expect(${actual.getText(sourceFile)}).${matcher}(${expected.getText(sourceFile)}) asserts a literal against the same literal`;
  }
  if (containsCallExpression(actual) && containsCallExpression(expected)) {
    return null;
  }
  return `expect(...).${matcher}(...) asserts the same expression against itself`;
}

/** A literal or `undefined`/`void` expression-bodied callback does nothing. */
function isNoOpExpression(node: ts.Expression): boolean {
  const unwrapped = unwrapExpression(node);
  if (ts.isIdentifier(unwrapped) && unwrapped.text === "undefined") {
    return true;
  }
  if (unwrapped.kind === ts.SyntaxKind.VoidExpression) {
    return true;
  }
  return isLiteral(unwrapped);
}

/** T-3d: an `it`/`test` callback whose block body is empty or expression is a no-op. */
function isEmptyTestBody(node: ts.CallExpression): string | null {
  if (!ts.isIdentifier(node.expression) || !TEST_CALLEES.has(node.expression.text)) {
    return null;
  }
  const callback = node.arguments[1];
  if (
    callback === undefined ||
    !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
  ) {
    return null;
  }
  const empty = ts.isBlock(callback.body)
    ? callback.body.statements.length === 0
    : isNoOpExpression(callback.body);
  if (!empty) {
    return null;
  }
  const name = node.arguments[0];
  return name !== undefined && ts.isStringLiteralLike(name)
    ? name.text
    : `${node.expression.text} callback`;
}

/** The calendar day number for a `YYYY-MM-DD` date, or null when it is invalid. */
function calendarDay(isoDate: string): number | null {
  const match = ISO_DATE.exec(isoDate);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const millis = Date.UTC(year, month - 1, day);
  const date = new Date(millis);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return millis;
}

/** Why one declaration cannot license a finding, or null when it can. */
function declarationProblem(
  declaration: TestQualityDeclaration,
  reviewedOn: string,
): string | null {
  if (declaration.finding.trim() === "") {
    return "it has no finding id (an exemption must name an OI/BH finding)";
  }
  if (declaration.reason.trim() === "") {
    return "it has no reason";
  }
  const expires = calendarDay(declaration.expires);
  const reviewed = calendarDay(reviewedOn);
  if (expires === null) {
    return `expires ${JSON.stringify(declaration.expires)} is not an ISO calendar date`;
  }
  if (reviewed === null) {
    return `the policy's reviewedOn ${JSON.stringify(reviewedOn)} is not an ISO calendar date`;
  }
  if (expires < reviewed) {
    return `it expired on ${declaration.expires} (the policy review date is ${reviewedOn})`;
  }
  return null;
}

function licenses(manifest: ArchManifest, finding: QualityFinding): boolean {
  return manifest.testQuality.declarations.some(
    (declaration) =>
      declaration.path === finding.file &&
      declaration.check === finding.check &&
      declarationProblem(declaration, manifest.testQuality.reviewedOn) === null,
  );
}

/**
 * Turns the local findings into manifest diagnostics, applying the `testQuality`
 * allowlist. A declaration that cannot license anything is reported once, under
 * its own file, so an exemption cannot be malformed or expired silently.
 */
function finish(
  manifest: ArchManifest,
  rule: "T-3",
  findings: readonly QualityFinding[],
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const finding of findings) {
    if (licenses(manifest, finding)) {
      continue;
    }
    diagnostics.push(
      createDiagnostic(manifest, rule, {
        file: finding.file,
        target: finding.target,
        line: finding.line,
        column: finding.column,
        message: `${finding.check}: ${finding.message}`,
      }),
    );
  }
  for (const declaration of manifest.testQuality.declarations) {
    const problem = declarationProblem(declaration, manifest.testQuality.reviewedOn);
    if (problem === null) {
      continue;
    }
    diagnostics.push(
      createDiagnostic(manifest, rule, {
        file: declaration.path,
        target: declaration.check,
        message: `test-quality-allowlist-invalid: the ${declaration.check} declaration cannot license a finding because ${problem}.`,
      }),
    );
  }
  return diagnostics;
}

/**
 * T-3: a test that cannot fail. Four checks, one rule:
 * - `test-no-assertion` — the file calls no assertion in the closed vocabulary;
 * - `test-tautology` — a literal asserted against itself, or a boolean/nullish
 *   literal under a truthiness matcher;
 * - `test-no-production-call` — the graph has no edge from the test to any
 *   production file in the tree (fixture targets excluded);
 * - `test-empty-body` — an `it`/`test` callback whose block body is empty.
 */
export function t3TestQuality(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext,
): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const productionPaths = new Set(qualityProductionFiles(index));
  const edgesFrom = new Map<string, readonly string[]>();
  for (const edge of graph.edges) {
    if (!productionPaths.has(edge.to)) {
      continue;
    }
    edgesFrom.set(edge.from, [...(edgesFrom.get(edge.from) ?? []), edge.to]);
  }

  const findings: QualityFinding[] = [];
  for (const testPath of qualityTestFiles(index)) {
    const sourceText = context.readSource(testPath);
    if (sourceText === undefined) {
      continue;
    }
    const sourceFile = ts.createSourceFile(testPath, sourceText, ts.ScriptTarget.Latest, true);
    const positionOf = (node: ts.Node): { line: number; column: number } => {
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      return { line: position.line + 1, column: position.character + 1 };
    };
    let asserted = false;

    const visit = (node: ts.Node): void => {
      if (isAssertionCall(node)) {
        asserted = true;
      }
      if (ts.isCallExpression(node)) {
        const tautology = tautologyOf(node, sourceFile);
        if (tautology !== null) {
          findings.push({
            check: "test-tautology",
            file: testPath,
            ...positionOf(node),
            target: ts.isPropertyAccessExpression(node.expression)
              ? node.expression.name.text
              : "expect",
            message: tautology,
          });
        }
        const emptyBody = isEmptyTestBody(node);
        if (emptyBody !== null) {
          findings.push({
            check: "test-empty-body",
            file: testPath,
            ...positionOf(node),
            target: emptyBody,
            message: `the ${JSON.stringify(emptyBody)} callback has no statement; the test exercises nothing.`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);

    if (!asserted) {
      findings.push({
        check: "test-no-assertion",
        file: testPath,
        line: null,
        column: null,
        target: "no assertion call",
        message:
          "the file calls no assertion (expect, assert/assert.*, strictEqual/deepEqual/deepStrictEqual/equal); a test without an assertion cannot fail.",
      });
    }
    if ((edgesFrom.get(testPath) ?? []).length === 0) {
      findings.push({
        check: "test-no-production-call",
        file: testPath,
        line: null,
        column: null,
        target: "no production import edge",
        message:
          "the test has no edge to a production module (only the test runner, node built-ins or test support); exercise the behavior under test.",
      });
    }
  }

  return finish(manifest, "T-3", findings);
}
