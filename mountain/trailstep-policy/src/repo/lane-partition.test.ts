import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
        "src/grill-it-away/grill-it-away.test.ts",
        "src/take-it-away/take-it-away.test.ts",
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
