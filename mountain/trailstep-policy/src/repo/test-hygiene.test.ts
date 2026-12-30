import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { findRepoRoot, workspacePackageDirectories } from "./root.js";

/**
 * Test hygiene guard for Phase A4:
 * - tests, test-support helpers and test fixtures must not use fixed
 *   `node_modules/.tmp-*` sandboxes;
 * - tests, test-support helpers and test fixtures must not assign or delete
 *   `process.env.*` directly (use the shared `withEnv` helper instead). The env
 *   check is AST-based so fixture strings and comments do not produce false
 *   positives. It covers direct assignment/deletion plus the statically
 *   visible `Object.assign`/`Object.defineProperty`/`Reflect.set`/
 *   `Reflect.deleteProperty` forms targeting `process.env`; mutation through an
 *   alias (`const env = process.env; env.X = ...`) remains outside static scope.
 *   The canonical `withEnv` implementation bodies and the CLI setup reset seam
 *   are the only allowed direct env-mutation sites.
 *
 * The guard file itself is excluded from the real scan because it embeds
 * intentionally-bad fixture sources.
 */

const REPO_ROOT = findRepoRoot();
const GUARD_RELATIVE_PATH = "mountain/trailstep-policy/src/repo/test-hygiene.test.ts";
const IGNORED_FOLDERS = new Set(["node_modules", "dist", ".turbo", "coverage"]);

interface SourceFile {
  readonly path: string;
  readonly source: string;
}

const ENV_MUTATION_ALLOWED_FILES = new Set([
  // The shared Vitest setup file is the intentional per-file env boundary: it
  // clears TRAILSTEP_*, scopes TMPDIR to the file temp root and sets HOME
  // before each test file. The guard still scans it for fixed temp paths.
  "engine/cli/src/test-support/setup-clean-env.ts",
]);

const DYNAMIC_TEXT = "\u241F";

function isProcessEnv(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "process" &&
    node.name.text === "env"
  );
}

function targetsProcessEnv(node: ts.Expression): boolean {
  return (
    (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression)) ||
    (ts.isElementAccessExpression(node) && isProcessEnv(node.expression)) ||
    isProcessEnv(node)
  );
}

function functionName(node: ts.Node): string | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name) {
    return node.name.text;
  }
  if (ts.isArrowFunction(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }
    if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }
  }
  return undefined;
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function symbolicText(node: ts.Expression): string {
  if (ts.isStringLiteralLike(node)) {
    return node.text;
  }
  if (ts.isParenthesizedExpression(node)) {
    return symbolicText(node.expression);
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      text += `${symbolicText(span.expression)}${span.literal.text}`;
    }
    return text;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return symbolicText(node.left) + symbolicText(node.right);
  }
  return DYNAMIC_TEXT;
}

function containsFixedNodeModulesTmpPath(text: string): boolean {
  const nodeModules = /(?:^|[/\\\u241F])node_modules(?=[/\\\u241F]|$)/u.exec(text);
  if (nodeModules === null) {
    return false;
  }
  const rest = text.slice(nodeModules.index + nodeModules[0].length);
  return /(?:^|[/\\\u241F])\.tmp-/u.test(rest);
}

function isJoinOrResolveCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) {
    return callee.text === "join" || callee.text === "resolve";
  }
  if (ts.isPropertyAccessExpression(callee)) {
    return callee.name.text === "join" || callee.name.text === "resolve";
  }
  return false;
}

function fixedObjectMethodMutation(node: ts.CallExpression): string | null {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) {
    return null;
  }
  const target = node.arguments[0];
  if (target === undefined || !isProcessEnv(target)) {
    return null;
  }
  if (!ts.isIdentifier(callee.expression)) {
    return null;
  }
  const owner = callee.expression.text;
  const method = callee.name.text;
  if (
    owner === "Object" &&
    (method === "assign" || method === "defineProperty" || method === "defineProperties")
  ) {
    return `${owner}.${method}(process.env, ...) mutation`;
  }
  if (owner === "Reflect" && (method === "set" || method === "deleteProperty")) {
    return `${owner}.${method}(process.env, ...) mutation`;
  }
  return null;
}

function findViolations(file: SourceFile): string[] {
  const violations: string[] = [];
  const sf = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true);
  const envMutationAllowed = ENV_MUTATION_ALLOWED_FILES.has(file.path);

  const visit = (node: ts.Node, insideWithEnv: boolean, suppressFixedPath: boolean): void => {
    const nextInsideWithEnv =
      ts.isFunctionLike(node) && functionName(node) === "withEnv" ? true : insideWithEnv;

    if (ts.isCallExpression(node) && isJoinOrResolveCall(node)) {
      const joinedArgs = node.arguments.map((argument) => symbolicText(argument)).join("/");
      if (containsFixedNodeModulesTmpPath(joinedArgs)) {
        violations.push(`${file.path}:${lineOf(sf, node)} fixed node_modules temp sandbox`);
      }
      for (const child of node.getChildren(sf)) {
        visit(child, nextInsideWithEnv, true);
      }
      return;
    }

    if (
      !suppressFixedPath &&
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateExpression(node) ||
        (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken))
    ) {
      if (containsFixedNodeModulesTmpPath(symbolicText(node))) {
        violations.push(`${file.path}:${lineOf(sf, node)} fixed node_modules temp path`);
        for (const child of node.getChildren(sf)) {
          visit(child, nextInsideWithEnv, true);
        }
        return;
      }
    }

    if (!nextInsideWithEnv && !envMutationAllowed) {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        targetsProcessEnv(node.left)
      ) {
        violations.push(`${file.path}:${lineOf(sf, node)} direct process.env assignment`);
      }

      if (ts.isDeleteExpression(node) && targetsProcessEnv(node.expression)) {
        violations.push(`${file.path}:${lineOf(sf, node)} direct process.env deletion`);
      }

      if (ts.isCallExpression(node)) {
        const mutation = fixedObjectMethodMutation(node);
        if (mutation !== null) {
          violations.push(`${file.path}:${lineOf(sf, node)} ${mutation}`);
        }
      }
    }

    ts.forEachChild(node, (child) => visit(child, nextInsideWithEnv, suppressFixedPath));
  };
  visit(sf, false, false);
  return violations;
}

function collectTestFiles(root: string, packageDirs: readonly string[]): SourceFile[] {
  const files: SourceFile[] = [];
  const visited = new Set<string>();

  for (const packageDir of packageDirs) {
    if (visited.has(packageDir)) {
      continue;
    }
    visited.add(packageDir);
    const absolutePackage = path.join(root, packageDir);
    const walk = (absoluteDir: string): void => {
      for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!IGNORED_FOLDERS.has(entry.name)) {
            walk(path.join(absoluteDir, entry.name));
          }
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".ts")) {
          continue;
        }
        const absolutePath = path.join(absoluteDir, entry.name);
        const relativePath = path.relative(root, absolutePath).split(path.sep).join("/");
        if (relativePath === GUARD_RELATIVE_PATH) {
          continue;
        }
        const isTest = entry.name.endsWith(".test.ts");
        const isTestSupport =
          relativePath.includes("/test-support/") ||
          relativePath.startsWith("test-support/") ||
          entry.name.endsWith(".test-support.ts") ||
          relativePath.includes("/test/fixtures/") ||
          relativePath.startsWith("test/fixtures/");
        if (!isTest && !isTestSupport) {
          continue;
        }
        files.push({ path: relativePath, source: readFileSync(absolutePath, "utf8") });
      }
    };
    walk(absolutePackage);
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function violationsFor(sources: readonly SourceFile[]): string[] {
  return sources.flatMap(findViolations);
}

describe("test hygiene", () => {
  it("rejects fixed node_modules temp sandboxes in test and fixture sources", () => {
    const fixtures: SourceFile[] = [
      {
        path: "fixture-join.test.ts",
        source: 'const cwd = join("node_modules", ".tmp-trailstep-main-tests", task.id);\n',
      },
      {
        path: "fixture-resolve-multiline.test.ts",
        source:
          'const cwd = resolve(\n  "node_modules",\n  ".tmp-sandbox-tests",\n  task.id,\n);\n',
      },
      {
        path: "fixture-setup.ts",
        source: 'const home = resolve("node_modules", ".tmp-trailstep-vitest-home", workerId);\n',
      },
      {
        path: "fixture-literal.test.ts",
        source: 'const cwd = path.join(process.cwd(), "node_modules/.tmp-sandbox");\n',
      },
      {
        path: "engine/core/test/fixtures/isolated.test-support.ts",
        source: 'const cwd = join("node_modules", ".tmp-core-fixture");\n',
      },
      {
        path: "engine/dashboard/test/fixtures/dashboard-test-fixtures.ts",
        source: 'const cwd = path.join(process.cwd(), "node_modules", ".tmp-dashboard-fixture");\n',
      },
    ];

    const violations = violationsFor(fixtures);
    expect(violations).toHaveLength(fixtures.length);
    expect(violations.join("\n")).toContain("fixed node_modules temp");
  });

  it("rejects property-access, template and concatenated fixed temp paths", () => {
    const fixtures: SourceFile[] = [
      {
        path: "property-join.test.ts",
        source:
          'const cwd = path.join(process.cwd(), "node_modules", ".tmp-property-tests", task.id);\n',
      },
      {
        path: "property-resolve.test.ts",
        source:
          'const cwd = nodePath.resolve(\n  process.cwd(),\n  "node_modules",\n  ".tmp-resolve-tests",\n  task.id,\n);\n',
      },
      {
        path: "template-arg.test.ts",
        source: 'const cwd = join(process.cwd(), "node_modules", `.tmp-\x24{task.id}`);\n',
      },
      {
        path: "template-literal.test.ts",
        source: "const cwd = `\x24{root}/node_modules/.tmp-\x24{task.id}`;\n",
      },
      {
        path: "concat-arg.test.ts",
        source: 'const cwd = join(process.cwd(), "node_modules", ".tmp-" + task.id);\n',
      },
      {
        path: "concat-full.test.ts",
        source: 'const cwd = root + "/node_modules/" + ".tmp-" + task.id;\n',
      },
      {
        path: "concat-single-arg.test.ts",
        source: 'const cwd = resolve(root, "node_modules/.tmp-" + task.id);\n',
      },
    ];

    const violations = violationsFor(fixtures);
    expect(violations).toHaveLength(fixtures.length);
    expect(violations.join("\n")).toContain("fixed node_modules temp");
  });

  it("accepts auto-cleaned OS temp dirs and legitimate run-name fixtures", () => {
    const clean: SourceFile[] = [
      {
        path: "clean.test.ts",
        source: [
          'import { tmpDir } from "./isolated.js";',
          'const TEST_ROOT = tmpDir("trailstep-clean-tests-");',
          'const runName = ".legit-run.tmp-abc123";',
          'const runDir = join(cwd, ".trailstep", "runs", runName);',
          'const resolvedRunDir = path.resolve(cwd, ".trailstep", "runs", runName);',
          'const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");',
          'const cacheFile = path.join(cwd, "node_modules", ".cache", "client.js");',
          'const dotted = join(cwd, "node_modules", "@scope", "foo.tmp-bar");',
        ].join("\n"),
      },
    ];

    expect(violationsFor(clean)).toEqual([]);
  });

  it("rejects direct process.env mutation forms in tests and fixture helpers", () => {
    const bad: SourceFile[] = [
      {
        path: "assign.test.ts",
        source: 'process.env.TRAILSTEP_RUNS_ROOT = "elsewhere/runs";\n',
      },
      {
        path: "delete.test.ts",
        source: "delete process.env.TRAILSTEP_CLI_ENTRY;\n",
      },
      {
        path: "element.test.ts",
        source: 'process.env["TRAILSTEP_RUNS_ROOT"] = "elsewhere/runs";\n',
      },
      {
        path: "engine/core/test/fixtures/isolated.test-support.ts",
        source: 'process.env.TRAILSTEP_FIXTURE = "1";\n',
      },
      {
        path: "engine/dashboard/test/fixtures/dashboard-test-fixtures.ts",
        source: "delete process.env.TRAILSTEP_FIXTURE;\n",
      },
      {
        path: "object-assign.test.ts",
        source: 'Object.assign(process.env, { TRAILSTEP_X: "1" });\n',
      },
      {
        path: "object-define.test.ts",
        source: 'Object.defineProperty(process.env, "TRAILSTEP_X", { value: "1" });\n',
      },
      {
        path: "reflect-set.test.ts",
        source: 'Reflect.set(process.env, "TRAILSTEP_X", "1");\n',
      },
      {
        path: "reflect-delete.test.ts",
        source: 'Reflect.deleteProperty(process.env, "TRAILSTEP_X");\n',
      },
    ];
    const clean: SourceFile[] = [
      {
        path: "clean-env.test.ts",
        source: [
          "const saved = process.env.TRAILSTEP_RUNS_ROOT;",
          'await withEnv({ TRAILSTEP_RUNS_ROOT: "elsewhere/runs" }, async () => {',
          "  expect(process.env.TRAILSTEP_RUNS_ROOT).toBe('elsewhere/runs');",
          "});",
        ].join("\n"),
      },
      {
        path: "script-string.test.ts",
        source: 'const script = `process.env.TRAILSTEP_X = "1";`;\nwriteFileSync(entry, script);\n',
      },
      {
        path: "object-assign-copy.test.ts",
        source: "const copy = Object.assign({}, process.env);\n",
      },
      {
        path: "reflect-get.test.ts",
        source: 'const value = Reflect.get(process.env, "TRAILSTEP_X");\n',
      },
      {
        path: "engine/core/test/fixtures/isolated.test-support.ts",
        source: [
          "export function withEnv(overrides, run) {",
          "  for (const [key, value] of Object.entries(overrides)) {",
          "    if (value === undefined) {",
          "      delete process.env[key];",
          "    } else {",
          "      process.env[key] = value;",
          "    }",
          "  }",
          "  return run();",
          "}",
        ].join("\n"),
      },
    ];

    const violations = violationsFor(bad);
    const text = violations.join("\n");
    expect(violations).toHaveLength(bad.length);
    expect(text).toContain("direct process.env assignment");
    expect(text).toContain("direct process.env deletion");
    expect(text).toContain("Object.assign(process.env");
    expect(text).toContain("Object.defineProperty(process.env");
    expect(text).toContain("Reflect.set(process.env");
    expect(text).toContain("Reflect.deleteProperty(process.env");
    expect(violationsFor(clean)).toEqual([]);
  });

  it("scans workspace tests, test-support and fixtures with no violations", () => {
    const files = collectTestFiles(REPO_ROOT, workspacePackageDirectories(REPO_ROOT));
    const paths = files.map((file) => file.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "engine/cli/src/test-support/isolated.ts",
        "engine/cli/src/test-support/setup-clean-env.ts",
        "engine/core/test/fixtures/isolated.test-support.ts",
        "engine/core/test/fixtures/lifecycle.test-support.ts",
        "engine/core/src/internal/execution/run-workflow/run-workflow.test-support.ts",
        "engine/dashboard/test/fixtures/dashboard-test-fixtures.ts",
        "mountain/flows/test/fixtures/architecture-charter/fixtures.ts",
      ]),
    );
    expect(paths).not.toContain(GUARD_RELATIVE_PATH);
    expect(paths).not.toContain("engine/trailtest/src/sandbox.ts");
    expect(paths).not.toContain("vitest.shared.ts");
    // 394 files today: 381 test files plus 13 fixture/test-support helpers.
    expect(files.length).toBeGreaterThanOrEqual(390);
    expect(violationsFor(files)).toEqual([]);
  }, 90_000); // Parses the whole workspace test/fixture set with the TS AST; ~43s observed under concurrent load, so 90s opt-in.
});
