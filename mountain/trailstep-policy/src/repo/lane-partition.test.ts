import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { findRepoRoot, workspacePackageDirectories } from "./root.js";

/**
 * Lane partition guard: every workspace package's test files must be covered
 * exactly once by its `test:fast` and `test:e2e` scripts. The lane commands are
 * read from each package's own `package.json` and interpreted with Vitest's
 * file-filter/exclude semantics, so the guard follows the real manifest rather
 * than a hardcoded package list.
 */

const repoRoot = findRepoRoot();

interface LanePartitionPackage {
  readonly directory: string;
  readonly scripts: Readonly<Record<string, string>>;
  readonly testFiles: readonly string[];
}

type LaneViolationKind = "missing-lane" | "invalid-script" | "empty-lane" | "overlap" | "uncovered";

interface LaneViolation {
  readonly directory: string;
  readonly kind: LaneViolationKind;
  readonly lane?: string;
  readonly files?: readonly string[];
  readonly message: string;
}

interface LaneCommand {
  readonly includes: readonly string[];
  readonly excludes: readonly string[];
}

type ParsedLane =
  | { readonly ok: true; readonly lane: LaneCommand }
  | { readonly ok: false; readonly error: string };

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const IGNORED_DIRECTORIES = new Set(["node_modules", "dist", "coverage", ".turbo", ".trailstep"]);

/**
 * Flags that consume the following token as their value. File-selection flags
 * (`--exclude`, `--include`) are parsed explicitly; the rest are accepted and
 * ignored so a non-selection flag cannot be mistaken for a test-file filter.
 */
const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "--dir",
  "--project",
  "--reporter",
  "--outputFile",
  "--testNamePattern",
  "-t",
  "--testTimeout",
  "--hookTimeout",
  "--environment",
  "--pool",
  "--maxWorkers",
  "--minWorkers",
  "--setupFiles",
  "--globalSetup",
  "--globalTeardown",
  "--mode",
  "--browser",
]);

function shellWords(command: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let started = false;

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? "";

    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined;
      } else if (quote === '"' && character === "\\" && index + 1 < command.length) {
        index += 1;
        current += command[index] ?? "";
      } else {
        current += character;
      }
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      started = true;
      continue;
    }
    if (/\s/u.test(character)) {
      if (started) {
        words.push(current);
        current = "";
        started = false;
      }
      continue;
    }

    current += character;
    started = true;
  }

  if (quote !== undefined) {
    throw new Error(`unterminated quote in test command: ${command}`);
  }
  if (started) {
    words.push(current);
  }

  return words;
}

function parseLaneArgs(args: readonly string[]): ParsedLane {
  const includes: string[] = [];
  const excludes: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? "";

    if (argument === "--") {
      includes.push(...args.slice(index + 1));
      break;
    }
    if (argument === "--exclude") {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, error: "--exclude requires a pattern" };
      }
      excludes.push(value);
      index += 1;
      continue;
    }
    if (argument.startsWith("--exclude=")) {
      excludes.push(argument.slice("--exclude=".length));
      continue;
    }
    if (argument === "--include") {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, error: "--include requires a pattern" };
      }
      includes.push(value);
      index += 1;
      continue;
    }
    if (argument.startsWith("--include=")) {
      includes.push(argument.slice("--include=".length));
      continue;
    }
    if (argument.startsWith("-")) {
      const equalsIndex = argument.indexOf("=");
      if (equalsIndex > 0) {
        const flag = argument.slice(0, equalsIndex);
        if (VALUE_FLAGS.has(flag)) {
          continue;
        }
        return { ok: false, error: `unsupported test flag ${flag}` };
      }
      if (VALUE_FLAGS.has(argument)) {
        const value = args[index + 1];
        if (value === undefined) {
          return { ok: false, error: `${argument} requires a value` };
        }
        index += 1;
        continue;
      }
      return { ok: false, error: `unsupported test flag ${argument}` };
    }

    includes.push(argument);
  }

  return { ok: true, lane: { includes, excludes } };
}

function parseLaneCommand(command: string): ParsedLane {
  let words: string[];
  try {
    words = shellWords(command);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  const runner = words[0];
  if (runner === "vitest") {
    if (words[1] !== "run") {
      return { ok: false, error: "vitest test lane must use `vitest run`" };
    }
    return parseLaneArgs(words.slice(2));
  }
  if (
    runner === "node" &&
    (words[1] === "scripts/vitest-run.mjs" || words[1] === "./scripts/vitest-run.mjs")
  ) {
    // engine/cli/scripts/vitest-run.mjs forwards every argument to
    // `vitest run`; it is the CLI package's test runner wrapper.
    return parseLaneArgs(words.slice(2));
  }

  return {
    ok: false,
    error: `unsupported test runner ${JSON.stringify(command)}; expected vitest or node scripts/vitest-run.mjs`,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/gu, "/").replace(/^\.\//u, "");
  let source = "^";

  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index] ?? "";

    if (character === "*") {
      if (normalized[index + 1] === "*") {
        if (normalized[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (character === "?") {
      source += "[^/]";
      continue;
    }
    if (character === "{") {
      const end = normalized.indexOf("}", index);
      if (end !== -1) {
        const options = normalized
          .slice(index + 1, end)
          .split(",")
          .map(escapeRegExp);
        source += `(?:${options.join("|")})`;
        index = end;
        continue;
      }
    }
    source += escapeRegExp(character);
  }

  source += "$";
  return new RegExp(source, "u");
}

function matchesIncludeFilter(file: string, filter: string): boolean {
  const normalized = filter.replace(/^\.\//u, "");
  if (/[*?{[\]]/u.test(normalized)) {
    return globToRegExp(normalized).test(file);
  }
  const directory = normalized.replace(/\/$/u, "");
  return file === directory || file.startsWith(`${directory}/`) || file.includes(normalized);
}

function laneFiles(testFiles: readonly string[], lane: LaneCommand): string[] {
  return testFiles
    .filter((file) => {
      if (lane.excludes.some((pattern) => globToRegExp(pattern).test(file))) {
        return false;
      }
      if (lane.includes.length === 0) {
        return true;
      }
      return lane.includes.some((filter) => matchesIncludeFilter(file, filter));
    })
    .sort();
}

function lanePartitionViolations(packages: readonly LanePartitionPackage[]): LaneViolation[] {
  const violations: LaneViolation[] = [];

  for (const pkg of packages) {
    const files = [...pkg.testFiles].sort();
    if (files.length === 0) {
      continue;
    }

    const fastScript = pkg.scripts["test:fast"];
    const e2eScript = pkg.scripts["test:e2e"];

    if (fastScript === undefined) {
      violations.push({
        directory: pkg.directory,
        kind: "missing-lane",
        lane: "test:fast",
        files,
        message: `${pkg.directory}: test-bearing package has no test:fast script`,
      });
      continue;
    }

    const fast = parseLaneCommand(fastScript);
    if (!fast.ok) {
      violations.push({
        directory: pkg.directory,
        kind: "invalid-script",
        lane: "test:fast",
        message: `${pkg.directory}: test:fast script is not understood: ${fast.error}`,
      });
      continue;
    }
    const fastFiles = laneFiles(files, fast.lane);

    if (e2eScript === undefined) {
      const uncovered = files.filter((file) => !fastFiles.includes(file));
      if (uncovered.length > 0) {
        violations.push({
          directory: pkg.directory,
          kind: "uncovered",
          files: uncovered,
          message:
            `${pkg.directory}: package has no test:e2e script, so test:fast must cover every test file; ` +
            `missing: ${uncovered.join(", ")}`,
        });
      }
      continue;
    }

    const e2e = parseLaneCommand(e2eScript);
    if (!e2e.ok) {
      violations.push({
        directory: pkg.directory,
        kind: "invalid-script",
        lane: "test:e2e",
        message: `${pkg.directory}: test:e2e script is not understood: ${e2e.error}`,
      });
      continue;
    }
    const e2eFiles = laneFiles(files, e2e.lane);

    if (fastFiles.length === 0) {
      violations.push({
        directory: pkg.directory,
        kind: "empty-lane",
        lane: "test:fast",
        message: `${pkg.directory}: test:fast matches no test files`,
      });
    }
    if (e2eFiles.length === 0) {
      violations.push({
        directory: pkg.directory,
        kind: "empty-lane",
        lane: "test:e2e",
        message: `${pkg.directory}: test:e2e matches no test files`,
      });
    }

    const overlap = files.filter((file) => fastFiles.includes(file) && e2eFiles.includes(file));
    if (overlap.length > 0) {
      violations.push({
        directory: pkg.directory,
        kind: "overlap",
        files: overlap,
        message: `${pkg.directory}: test:fast and test:e2e both run: ${overlap.join(", ")}`,
      });
    }

    const union = new Set([...fastFiles, ...e2eFiles]);
    const uncovered = files.filter((file) => !union.has(file));
    if (uncovered.length > 0) {
      violations.push({
        directory: pkg.directory,
        kind: "uncovered",
        files: uncovered,
        message: `${pkg.directory}: no lane runs: ${uncovered.join(", ")}`,
      });
    }
  }

  return violations;
}

function collectTestFiles(root: string, directory = "", depth = 0): string[] {
  const entries = readdirSync(join(root, directory), { withFileTypes: true });
  const found: string[] = [];

  for (const entry of entries) {
    const relative = directory.length === 0 ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      if (depth === 0 && entry.name === "data") {
        continue;
      }
      found.push(...collectTestFiles(root, relative, depth + 1));
    } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
      found.push(relative);
    }
  }

  return found;
}

function workspaceLaneInputs(): LanePartitionPackage[] {
  return workspacePackageDirectories(repoRoot).map((directory) => {
    const absolute = join(repoRoot, directory);
    const manifest = JSON.parse(readFileSync(join(absolute, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    return {
      directory,
      scripts: manifest.scripts ?? {},
      testFiles: collectTestFiles(absolute),
    };
  });
}

function lanesFor(pkg: LanePartitionPackage): { readonly fast: string[]; readonly e2e: string[] } {
  const fast = parseLaneCommand(pkg.scripts["test:fast"] ?? "");
  const e2e = parseLaneCommand(pkg.scripts["test:e2e"] ?? "");
  if (!fast.ok || !e2e.ok) {
    throw new Error(`fixture scripts must be valid: ${pkg.directory}`);
  }
  return {
    fast: laneFiles(pkg.testFiles, fast.lane),
    e2e: laneFiles(pkg.testFiles, e2e.lane),
  };
}

const SLOW_TIMEOUT_THRESHOLD_MS = 10_000;
const TEST_TIMEOUT_ROOTS = new Set(["it", "test", "describe"]);
const HOOK_TIMEOUT_ROOTS = new Set([
  "beforeAll",
  "afterAll",
  "beforeEach",
  "afterEach",
  "aroundAll",
  "aroundEach",
]);

/**
 * Explicit fast-lane test/test-level timeouts above the shared 10s default.
 * Values are repo-relative file paths -> every allowed timeout value (sorted,
 * one entry per occurrence) so a new slow opt-in in an already-listed file
 * still fails until this literal allowlist is updated.
 */
const FAST_LANE_SLOW_TIMEOUT_ALLOWLIST: Readonly<Record<string, readonly number[]>> = {
  "engine/authoring/src/index.test.ts": [30_000, 30_000, 30_000, 30_000],
  "engine/cli/src/internal/agents/mcp/tool-json/prune.test.ts": [60_000],
  "engine/cli/src/internal/commands/integrations/mcp/command.test.ts": [
    30_000, 30_000, 30_000, 30_000,
  ],
  "engine/cli/src/internal/commands/run-control/continue/background-continue.test.ts": [
    20_000, 20_000, 20_000, 20_000, 20_000, 20_000,
  ],
  "engine/cli/src/internal/project/storage-lifecycle/storage-lifecycle.test.ts": [30_000],
  "engine/core/src/index.test.ts": [60_000, 60_000, 60_000, 60_000, 60_000],
  "engine/core/src/internal/run-store/run-context/run-context-storage.test.ts": [15_000],
  "engine/core/test/run-state-contract-exhaustive.test.ts": [120_000],
  "engine/mcp/test/discovery-wrappers.test.ts": [30_000, 30_000, 30_000],
  "engine/mcp/test/run-workflow-detached-survival.test.ts": [60_000],
  "engine/mcp/test/run-workflow-input-transport.test.ts": [30_000, 30_000],
  "engine/mcp/test/run-wrapper-contract.test.ts": [30_000, 30_000, 30_000, 30_000],
  "engine/mcp/test/server-contract.test.ts": [20_000],
  "engine/mcp/test/six-tool-surface.test.ts": [30_000, 30_000, 30_000, 30_000, 30_000],
  "engine/mcp/test/surface-smoke.test.ts": [120_000],
  "engine/mcp/test/trst-run-state-contract.test.ts": [20_000, 20_000],
  "engine/trailtest/src/helpers.test.ts": [30_000, 30_000, 30_000, 30_000],
  "engine/trailtest/src/surface-smoke.test.ts": [30_000],
  "mountain/arch/src/checker.test.ts": [30_000, 60_000, 60_000, 60_000, 120_000, 120_000],
  "mountain/arch/src/custom-rules.test.ts": [
    60_000, 120_000, 120_000, 120_000, 120_000, 120_000, 120_000,
  ],
  "mountain/arch/src/minimal-profile.test.ts": [
    60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000,
    60_000, 60_000, 60_000,
  ],
  "mountain/trailstep-policy/src/cli.test.ts": [120_000, 120_000, 120_000, 120_000, 120_000],
  "mountain/trailstep-policy/src/engine/golden.test.ts": [30_000, 60_000],
  "mountain/trailstep-policy/src/repo/changed-lane.test.ts": [60_000, 60_000],
  "mountain/trailstep-policy/src/repo/dependency-ladder.test.ts": [30_000, 30_000],
  "mountain/trailstep-policy/src/repo/lane-partition.test.ts": [30_000],
  "mountain/trailstep-policy/src/repo/portable-arch-cli.test.ts": [60_000, 120_000],
  "mountain/trailstep-policy/src/repo/redundant-lint-entrypoint.test.ts": [90_000],
  "mountain/trailstep-policy/src/repo/test-hygiene.test.ts": [90_000],
  "mountain/trailstep-policy/src/scorecard.test.ts": [120_000, 120_000, 120_000],
};

function rootCallIdentifier(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (
    ts.isPropertyAccessExpression(expression) ||
    ts.isCallExpression(expression) ||
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    return rootCallIdentifier(expression.expression);
  }
  return undefined;
}

function numericLiteralValue(expression: ts.Expression): number | undefined {
  if (ts.isNumericLiteral(expression)) {
    return Number(expression.text.replaceAll("_", ""));
  }
  if (ts.isParenthesizedExpression(expression)) {
    return numericLiteralValue(expression.expression);
  }
  return undefined;
}

function collectNumericConstants(sourceFile: ts.SourceFile): Map<string, number> {
  const constants = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const value = numericLiteralValue(node.initializer);
      if (value !== undefined) {
        constants.set(node.name.text, value);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return constants;
}

function timeoutValue(
  expression: ts.Expression,
  constants: ReadonlyMap<string, number>,
): number | undefined {
  const literal = numericLiteralValue(expression);
  if (literal !== undefined) {
    return literal;
  }
  if (ts.isIdentifier(expression)) {
    return constants.get(expression.text);
  }
  return undefined;
}

function optionsTimeout(
  call: ts.CallExpression,
  constants: ReadonlyMap<string, number>,
): number | undefined {
  const options = call.arguments[1];
  if (options === undefined || !ts.isObjectLiteralExpression(options)) {
    return undefined;
  }
  for (const property of options.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "timeout"
    ) {
      return timeoutValue(property.initializer, constants);
    }
  }
  return undefined;
}

/** Explicit Vitest test/suite/hook timeouts in one source file, > shared default. */
function slowTimeoutsInSource(source: string): readonly number[] {
  const sourceFile = ts.createSourceFile("fixture.test.ts", source, ts.ScriptTarget.Latest, true);
  const constants = collectNumericConstants(sourceFile);
  const slowTimeouts: number[] = [];

  const record = (value: number | undefined): void => {
    if (value !== undefined && value > SLOW_TIMEOUT_THRESHOLD_MS) {
      slowTimeouts.push(value);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const root = rootCallIdentifier(node.expression);
      if (root !== undefined && TEST_TIMEOUT_ROOTS.has(root)) {
        record(optionsTimeout(node, constants));
        const timeoutArg = node.arguments[2];
        if (timeoutArg !== undefined) {
          record(timeoutValue(timeoutArg, constants));
        }
      } else if (root !== undefined && HOOK_TIMEOUT_ROOTS.has(root)) {
        const timeoutArg = node.arguments[1];
        if (timeoutArg !== undefined) {
          record(timeoutValue(timeoutArg, constants));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return slowTimeouts.sort((left, right) => left - right);
}

function slowTimeoutViolations(
  sources: readonly { readonly path: string; readonly source: string }[],
  allowlist: Readonly<Record<string, readonly number[]>>,
): string[] {
  const actual = new Map<string, readonly number[]>();
  for (const file of sources) {
    const slowTimeouts = slowTimeoutsInSource(file.source);
    if (slowTimeouts.length > 0) {
      actual.set(file.path, slowTimeouts);
    }
  }

  const violations: string[] = [];
  const paths = new Set([...actual.keys(), ...Object.keys(allowlist)]);
  for (const file of [...paths].sort()) {
    const expected = [...(allowlist[file] ?? [])].sort((left, right) => left - right);
    const observed = actual.get(file) ?? [];
    if (
      expected.length !== observed.length ||
      expected.some((value, index) => value !== observed[index])
    ) {
      violations.push(
        `${file}: explicit >${SLOW_TIMEOUT_THRESHOLD_MS}ms fast-lane timeouts must match the literal allowlist (allowed ${JSON.stringify(expected)}, found ${JSON.stringify(observed)})`,
      );
    }
  }
  return violations;
}

function fastLaneTestSources(): readonly { readonly path: string; readonly source: string }[] {
  const sources: { path: string; source: string }[] = [];
  for (const pkg of workspaceLaneInputs()) {
    const fast = parseLaneCommand(pkg.scripts["test:fast"] ?? "");
    if (!fast.ok) {
      throw new Error(`${pkg.directory}: test:fast script is not understood: ${fast.error}`);
    }
    for (const file of laneFiles(pkg.testFiles, fast.lane)) {
      sources.push({
        path: `${pkg.directory}/${file}`,
        source: readFileSync(join(repoRoot, pkg.directory, file), "utf8"),
      });
    }
  }
  return sources;
}

describe("test lane partition guard", () => {
  it("partitions every workspace package's test files across test:fast and test:e2e", () => {
    const violations = lanePartitionViolations(workspaceLaneInputs());

    expect(violations.map((violation) => violation.message).join("\n")).toBe("");
  });

  it("verifies the real cli, core, mcp and flows e2e scripts", () => {
    const inputs = new Map(workspaceLaneInputs().map((input) => [input.directory, input] as const));

    const expectedE2e: Readonly<Record<string, readonly string[]>> = {
      "engine/cli": ["src/e2e-continuation.test.ts"],
      "engine/core": ["src/internal/execution/run-workflow/run-workflow-parallel-tracks.test.ts"],
      "engine/mcp": ["test/run-workflow-tool.test.ts"],
      "mountain/flows": [
        "src/architecture-charter/architecture-charter.e2e.test.ts",
        "src/feature-implementation/take-it-away/take-it-away.test.ts",
        "src/grill-it-away/grill-it-away.test.ts",
      ],
    };

    for (const [directory, e2eFiles] of Object.entries(expectedE2e)) {
      const pkg = inputs.get(directory);
      expect(pkg, `${directory} must be a workspace package`).toBeDefined();
      expect(pkg?.scripts["test:fast"], directory).toBeTypeOf("string");
      expect(pkg?.scripts["test:e2e"], directory).toBeTypeOf("string");
      const lanes = lanesFor(pkg as LanePartitionPackage);
      expect(lanes.e2e, directory).toEqual(e2eFiles);
      expect(
        lanes.fast.filter((file) => e2eFiles.includes(file)),
        `${directory} test:fast must exclude its e2e files`,
      ).toEqual([]);
      expect(lanes.fast.length, `${directory} test:fast must be non-empty`).toBeGreaterThan(0);
    }
  });

  it("covers at least one no-e2e package entirely from test:fast", () => {
    const inputs = workspaceLaneInputs();
    const noE2e = inputs.filter(
      (pkg) => pkg.testFiles.length > 0 && pkg.scripts["test:e2e"] === undefined,
    );

    expect(noE2e.map((pkg) => pkg.directory)).toContain("mountain/trailstep-policy");
    expect(noE2e.map((pkg) => pkg.directory)).toContain("engine/authoring");
    for (const pkg of noE2e) {
      const fast = parseLaneCommand(pkg.scripts["test:fast"] ?? "");
      expect(fast.ok, pkg.directory).toBe(true);
      if (!fast.ok) continue;
      expect(laneFiles(pkg.testFiles, fast.lane), pkg.directory).toEqual([...pkg.testFiles].sort());
    }
  });

  it("accepts a clean partition fixture", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/clean",
        scripts: {
          "test:fast": "vitest run --exclude src/slow.test.ts",
          "test:e2e": "vitest run src/slow.test.ts",
        },
        testFiles: ["src/a.test.ts", "src/slow.test.ts"],
      },
      {
        directory: "packages/fast-only",
        scripts: { "test:fast": "vitest run" },
        testFiles: ["src/a.test.ts"],
      },
    ]);

    expect(violations).toEqual([]);
  });

  it("rejects overlap between test:fast and test:e2e", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/overlap",
        scripts: {
          "test:fast": "vitest run --exclude src/e2e.test.ts",
          "test:e2e": "vitest run src/e2e.test.ts src/both.test.ts",
        },
        testFiles: ["src/both.test.ts", "src/e2e.test.ts"],
      },
    ]);

    expect(violations).toContainEqual(
      expect.objectContaining({
        directory: "packages/overlap",
        kind: "overlap",
        files: ["src/both.test.ts"],
      }),
    );
  });

  it("rejects a test file omitted from both lanes", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/missing",
        scripts: {
          "test:fast": "vitest run --exclude src/e2e.test.ts --exclude src/forgotten.test.ts",
          "test:e2e": "vitest run src/e2e.test.ts",
        },
        testFiles: ["src/e2e.test.ts", "src/forgotten.test.ts"],
      },
    ]);

    expect(violations).toContainEqual(
      expect.objectContaining({
        directory: "packages/missing",
        kind: "uncovered",
        files: ["src/forgotten.test.ts"],
      }),
    );
  });

  it("rejects a no-e2e package whose test:fast omits a test file", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/no-e2e",
        scripts: { "test:fast": "vitest run --exclude src/slow.test.ts" },
        testFiles: ["src/a.test.ts", "src/slow.test.ts"],
      },
    ]);

    expect(violations).toEqual([
      expect.objectContaining({
        directory: "packages/no-e2e",
        kind: "uncovered",
        files: ["src/slow.test.ts"],
      }),
    ]);
  });

  it("rejects a package declaring test:e2e without test:fast", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/no-fast",
        scripts: { "test:e2e": "vitest run src/e2e.test.ts" },
        testFiles: ["src/e2e.test.ts"],
      },
    ]);

    expect(violations).toEqual([
      expect.objectContaining({ directory: "packages/no-fast", kind: "missing-lane" }),
    ]);
  });

  it("rejects a declared e2e lane that matches no test files", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/empty-e2e",
        scripts: {
          "test:fast": "vitest run",
          "test:e2e": "vitest run src/missing.test.ts",
        },
        testFiles: ["src/a.test.ts"],
      },
    ]);

    expect(violations).toContainEqual(
      expect.objectContaining({
        directory: "packages/empty-e2e",
        kind: "empty-lane",
        lane: "test:e2e",
      }),
    );
  });

  it("rejects an unrecognized test runner or flag instead of guessing coverage", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/unknown-runner",
        scripts: {
          "test:fast": "jest src/a.test.ts",
          "test:e2e": "vitest run src/e2e.test.ts",
        },
        testFiles: ["src/a.test.ts", "src/e2e.test.ts"],
      },
      {
        directory: "packages/unknown-flag",
        scripts: {
          "test:fast": "vitest run --mystery src/a.test.ts",
          "test:e2e": "vitest run src/e2e.test.ts",
        },
        testFiles: ["src/a.test.ts", "src/e2e.test.ts"],
      },
      {
        directory: "packages/unknown-equals-flag",
        scripts: {
          "test:fast": "vitest run --mystery=value src/a.test.ts",
          "test:e2e": "vitest run src/e2e.test.ts",
        },
        testFiles: ["src/a.test.ts", "src/e2e.test.ts"],
      },
    ]);

    expect(violations).toContainEqual(
      expect.objectContaining({
        directory: "packages/unknown-runner",
        kind: "invalid-script",
        lane: "test:fast",
      }),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({
        directory: "packages/unknown-flag",
        kind: "invalid-script",
        lane: "test:fast",
      }),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({
        directory: "packages/unknown-equals-flag",
        kind: "invalid-script",
        lane: "test:fast",
      }),
    );
  });

  it("accepts a known value flag in --flag=value form", () => {
    const violations = lanePartitionViolations([
      {
        directory: "packages/known-equals-flag",
        scripts: {
          "test:fast": "vitest run --reporter=dot --exclude src/e2e.test.ts",
          "test:e2e": "vitest run src/e2e.test.ts",
        },
        testFiles: ["src/a.test.ts", "src/e2e.test.ts"],
      },
    ]);

    expect(violations).toEqual([]);
  });
});

describe("fast-lane timeout guard", () => {
  it("keeps the shared Vitest test/hook timeout at 10s", () => {
    const shared = readFileSync(join(repoRoot, "vitest.shared.ts"), "utf8");
    for (const key of ["testTimeout", "hookTimeout"]) {
      const match = new RegExp(`${key}:\\s*(\\d[\\d_]*)`, "u").exec(shared);
      expect(match, `${key} must be a numeric literal in vitest.shared.ts`).not.toBeNull();
      expect(Number((match?.[1] ?? "").replaceAll("_", "")), key).toBe(10_000);
    }
  });

  it("detects only explicit >10s test/suite/hook timeouts, not unrelated options or timed-out calls", () => {
    const source = [
      'import { beforeAll, describe, it } from "vitest";',
      "const BIG = 30_000;",
      'it("default", () => { const options = { timeout: 60_000 }; });',
      'it("at default", () => {}, 10_000);',
      'it("numeric opt-in", () => {}, 12_000);',
      'it("named const opt-in", () => {}, BIG);',
      'it("options opt-in", { timeout: 20_000 }, () => {});',
      'it("named options opt-in", { timeout: BIG }, () => {});',
      'describe("suite opt-in", { timeout: 15_000 }, () => {});',
      'describe("suite arg opt-in", () => {}, 11_000);',
      'it.each([1])("each opt-in", () => {}, 14_000);',
      "beforeAll(() => {}, BIG);",
      'it("runtime timeout option", () => { spawnSync("x", [], { timeout: 90_000 }); });',
    ].join("\n");

    expect(slowTimeoutsInSource(source)).toEqual([
      11_000, 12_000, 14_000, 15_000, 20_000, 30_000, 30_000, 30_000,
    ]);
  });

  it("allows only listed timeouts and rejects new slow opt-ins or growth", () => {
    const allowed = { "a.test.ts": [20_000] } as const;
    const clean = [{ path: "a.test.ts", source: 'it("slow", () => {}, 20_000);' }];
    expect(slowTimeoutViolations(clean, allowed)).toEqual([]);
    expect(
      slowTimeoutViolations(
        [{ path: "a.test.ts", source: 'it("slow", () => {}, 30_000);' }],
        allowed,
      ),
    ).toHaveLength(1);
    expect(
      slowTimeoutViolations(
        [
          {
            path: "a.test.ts",
            source: 'it("slow", () => {}, 20_000); it("second", () => {}, 20_000);',
          },
        ],
        allowed,
      ),
    ).toHaveLength(1);
    const extraFileViolations = slowTimeoutViolations(
      [{ path: "b.test.ts", source: 'it("slow", () => {}, 20_000);' }],
      allowed,
    );
    // Both the unlisted slow opt-in and the stale allowlist entry are reported.
    expect(extraFileViolations).toHaveLength(2);
    expect(extraFileViolations.join("\n")).toContain("b.test.ts");
  });

  it("keeps every explicit >10s timeout in fast-lane tests on the literal allowlist", () => {
    const sources = fastLaneTestSources();
    expect(sources.length).toBeGreaterThan(100);
    expect(slowTimeoutViolations(sources, FAST_LANE_SLOW_TIMEOUT_ALLOWLIST)).toEqual([]);
  }, 30_000); // Parses every fast-lane test file with the TS AST; explicit slow opt-in.
});
