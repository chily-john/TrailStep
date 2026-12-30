import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { findRepoRoot, workspacePackageDirectories } from "./root.js";

/**
 * Test hygiene guard for Phase A4:
 * - tests and CLI test-support must not use fixed `node_modules/.tmp-*` sandboxes;
 * - tests must not assign or delete `process.env.*` directly (use the shared
 *   `withEnv` helper instead). The env check is AST-based so fixture strings and
 *   comments do not produce false positives. Dynamic mutation through an alias
 *   (for example `Object.assign(process.env, ...)`) is outside this guard's scope.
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

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function findViolations(file: SourceFile): string[] {
  const violations: string[] = [];
  const sf = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true);

  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) {
      if (/(?:^|[/\\])node_modules[/\\]\.tmp-/u.test(node.text)) {
        violations.push(`${file.path}:${lineOf(sf, node)} fixed node_modules temp path`);
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "join" || node.expression.text === "resolve")
    ) {
      const args = node.arguments;
      const nodeModulesIndex = args.findIndex(
        (arg) => ts.isStringLiteralLike(arg) && arg.text === "node_modules",
      );
      if (
        nodeModulesIndex >= 0 &&
        args
          .slice(nodeModulesIndex + 1)
          .some((arg) => ts.isStringLiteralLike(arg) && arg.text.startsWith(".tmp-"))
      ) {
        violations.push(`${file.path}:${lineOf(sf, node)} fixed node_modules temp sandbox`);
      }
    }

    if (file.path.endsWith(".test.ts")) {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        targetsProcessEnv(node.left)
      ) {
        violations.push(`${file.path}:${lineOf(sf, node)} direct process.env assignment`);
      }

      if (
        ts.isDeleteExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        isProcessEnv(node.expression.expression)
      ) {
        violations.push(`${file.path}:${lineOf(sf, node)} direct process.env deletion`);
      }
      if (
        ts.isDeleteExpression(node) &&
        ts.isElementAccessExpression(node.expression) &&
        isProcessEnv(node.expression.expression)
      ) {
        violations.push(`${file.path}:${lineOf(sf, node)} direct process.env deletion`);
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);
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
          relativePath.includes("/test-support/") || relativePath.startsWith("test-support/");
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
  it("rejects fixed node_modules temp sandboxes in test sources", () => {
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
    ];

    expect(violationsFor(fixtures)).toHaveLength(4);
    expect(violationsFor(fixtures).join("\n")).toContain("fixed node_modules temp");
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
          'const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");',
        ].join("\n"),
      },
    ];

    expect(violationsFor(clean)).toEqual([]);
  });

  it("rejects direct process.env assignment and deletion in test files", () => {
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
    ];

    expect(violationsFor(bad).join("\n")).toContain("direct process.env assignment");
    expect(violationsFor(bad).join("\n")).toContain("direct process.env deletion");
    expect(violationsFor(clean)).toEqual([]);
  });

  it("covers workspace test files and CLI test-support with no violations", () => {
    const files = collectTestFiles(REPO_ROOT, workspacePackageDirectories(REPO_ROOT));
    expect(files.length).toBeGreaterThan(0);
    expect(files.map((file) => file.path)).toContain(
      "engine/cli/src/test-support/setup-clean-env.ts",
    );
    expect(violationsFor(files)).toEqual([]);
  });
});
