import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps, type GitRunner, runCli } from "../index.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface FixtureOptions {
  readonly manifest?: unknown;
  readonly files?: Readonly<Record<string, string>>;
}

function fixture(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), "arch-cli-errors-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  const manifest = options.manifest ?? {
    schemaVersion: 1,
    trees: [{ id: "app", root: "src" }],
  };
  writeFileSync(join(root, ".mountain", "arch.manifest.json"), JSON.stringify(manifest), "utf8");
  writeFileSync(
    join(root, "src", "tsconfig.json"),
    JSON.stringify({ compilerOptions: {}, include: ["**/*.ts"] }),
    "utf8",
  );
  writeFileSync(join(root, "src", "main.ts"), "export const main = 1;\n", "utf8");
  for (const [path, source] of Object.entries(options.files ?? {})) {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source, "utf8");
  }
  return root;
}

function run(
  root: string,
  args: readonly string[],
  extra: Partial<CliDeps> = {},
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  let stdout = "";
  let stderr = "";
  const deps: CliDeps = {
    ...defaultDeps(),
    repoRoot: root,
    discoverRoot: true,
    io: {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      cwd: root,
    },
    ...extra,
  };
  const status = runCli(["--root", root, ...args], deps);
  return { status, stdout, stderr };
}

interface ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: Readonly<Record<string, unknown>>;
  };
}

function envelope(stderr: string): ErrorEnvelope {
  return JSON.parse(stderr) as ErrorEnvelope;
}

function dirtyGit(filePath: string): GitRunner {
  return (args) => {
    const command = args.join(" ");
    if (command.startsWith("status ")) {
      return { ok: true, stdout: ` M ${filePath}\0`, stderr: "" };
    }
    if (command.startsWith("diff ")) {
      return { ok: true, stdout: `M\0${filePath}\0`, stderr: "" };
    }
    if (command.startsWith("ls-files ")) {
      return { ok: true, stdout: "", stderr: "" };
    }
    return { ok: false, stdout: "", stderr: `unexpected git ${command}` };
  };
}

describe("structured --json CLI failures", () => {
  it("renders explicit-root manifest-not-found details with manifestPath and searchedPaths", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-cli-missing-"));
    roots.push(root);
    const result = run(root, ["--check", "--json"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    const parsed = envelope(result.stderr);
    expect(parsed.error.code).toBe("manifest-not-found");
    const missingPath = join(root, ".mountain", "arch.manifest.json");
    expect(parsed.error.details).toMatchObject({
      manifestPath: missingPath,
      searchedPaths: [missingPath],
    });
    expect(parsed.error.details).not.toHaveProperty("origin");
  });

  it("renders manifest-invalid-json on stderr with empty stdout and unchanged text mode", () => {
    const root = fixture();
    const manifestPath = join(root, ".mountain", "arch.manifest.json");
    writeFileSync(manifestPath, "{not-json", "utf8");

    const json = run(root, ["--check", "--json"]);
    expect(json.status).toBe(2);
    expect(json.stdout).toBe("");
    const parsed = envelope(json.stderr);
    expect(parsed.error.code).toBe("manifest-invalid-json");
    expect(parsed.error.message).toContain("is not valid JSON");
    expect(parsed.error.details).toMatchObject({ manifestPath });

    const text = run(root, ["--check"]);
    expect(text.status).toBe(2);
    expect(text.stdout).toBe("");
    expect(text.stderr).toBe(`arch:check: ${parsed.error.message}\n`);
  });

  it("renders schemaVersion failures as manifest-validation-failed details.problems", () => {
    for (const [manifest, code] of [
      [{ trees: [] }, "manifest-version-missing"],
      [{ schemaVersion: 2, trees: [] }, "manifest-version-unsupported"],
    ] as const) {
      const root = fixture({ manifest });
      const result = run(root, ["--check", "--json"]);
      expect(result.status, code).toBe(2);
      expect(result.stdout).toBe("");
      const parsed = envelope(result.stderr);
      expect(parsed.error.code).toBe("manifest-validation-failed");
      expect(parsed.error.details.manifestPath).toBe(join(root, ".mountain", "arch.manifest.json"));
      expect(parsed.error.details.problems).toContainEqual(expect.objectContaining({ code }));
    }
  });

  it("renders every rule-module failure code with structured details", () => {
    const scenarios = [
      {
        label: "invalid ruleModules shape",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: "rules.mjs",
        },
        expected: "rule-modules-invalid",
        files: {},
      },
      {
        label: "path invalid",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: ["../escape.mjs"],
        },
        expected: "rule-module-path-invalid",
        files: {},
      },
      {
        label: "duplicate",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: ["rules.mjs", "rules.mjs"],
        },
        expected: "rule-module-duplicate",
        files: {},
      },
      {
        label: "missing",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: ["missing.mjs"],
        },
        expected: "rule-module-missing",
        files: {},
      },
      {
        label: "malformed",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: ["rules.mjs"],
        },
        expected: "rule-module-malformed",
        files: { "rules.mjs": "export const rules = [{ id: 'R-x' }];\n" },
      },
      {
        label: "load failed nested",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: ["rules.ts"],
        },
        expected: "rule-module-load-failed",
        files: {
          "package.json": JSON.stringify({ type: "module" }),
          "rules.ts": 'import { missing } from "./missing-helper.js";\nexport const rules = [];\n',
        },
      },
      {
        label: "unsupported syntax",
        manifest: {
          schemaVersion: 1,
          trees: [{ id: "app", root: "src" }],
          ruleModules: ["rules.ts"],
        },
        expected: "rule-module-unsupported-syntax",
        files: {
          "package.json": JSON.stringify({ type: "module" }),
          "rules.ts": "export enum Color { Red = 1 }\nexport const rules = [];\n",
        },
      },
    ] as const;
    for (const scenario of scenarios) {
      const root = fixture({ manifest: scenario.manifest, files: scenario.files });
      const result = run(root, ["--check", "--json"]);
      expect(result.status, scenario.label).toBe(2);
      expect(result.stdout, scenario.label).toBe("");
      const parsed = envelope(result.stderr);
      expect(parsed.error.code, scenario.label).toBe(scenario.expected);
      expect(parsed.error.details.manifestPath, scenario.label).toBe(
        join(root, ".mountain", "arch.manifest.json"),
      );
      if (
        scenario.expected === "rule-module-missing" ||
        scenario.expected === "rule-module-malformed" ||
        scenario.expected === "rule-module-load-failed" ||
        scenario.expected === "rule-module-unsupported-syntax"
      ) {
        expect(typeof parsed.error.details.module, scenario.label).toBe("string");
      } else {
        expect(Array.isArray(parsed.error.details.problems), scenario.label).toBe(true);
      }
      if (scenario.expected === "rule-module-load-failed") {
        expect(parsed.error.message).toContain("missing-helper.js");
      }
    }
  });

  it("renders full coverage-incomplete on stderr and keeps success JSON unchanged", () => {
    const root = fixture({
      files: { "src/tool.py": 'print("uncovered")\n' },
    });
    const failed = run(root, ["--check", "--json"]);
    expect(failed.status).toBe(2);
    expect(failed.stdout).toBe("");
    const parsed = envelope(failed.stderr);
    expect(parsed.error.code).toBe("coverage-incomplete");
    expect(parsed.error.details.root).toBe(root);
    expect(parsed.error.details.problems).toContainEqual(
      expect.objectContaining({ code: "source-file-unclassified" }),
    );

    const clean = fixture();
    const ok = run(clean, ["--check", "--json"]);
    expect(ok.status).toBe(0);
    expect(ok.stderr).toBe("");
    const success = JSON.parse(ok.stdout) as {
      scorecard: { strictViolations: number };
      diagnostics: unknown[];
    };
    expect(success.scorecard.strictViolations).toBe(0);
    expect(success.diagnostics).toEqual([]);
  });

  it("renders both changed-coverage-incomplete branches as structured JSON", () => {
    const outsideRoot = fixture();
    const outside = run(outsideRoot, ["--changed", "--json"], {
      git: dirtyGit("docs/note.ts"),
    });
    expect(outside.status).toBe(2);
    expect(outside.stdout).toBe("");
    const outsideParsed = envelope(outside.stderr);
    expect(outsideParsed.error.code).toBe("changed-coverage-incomplete");
    expect(outsideParsed.error.details.root).toBe(outsideRoot);
    expect(outsideParsed.error.details.problems).toContainEqual(
      expect.objectContaining({ code: "changed-file-outside-trees" }),
    );

    const uncoveredRoot = fixture();
    const uncovered = run(uncoveredRoot, ["--changed", "--json"], {
      git: dirtyGit("src/notes.tsx"),
    });
    expect(uncovered.status).toBe(2);
    expect(uncovered.stdout).toBe("");
    const uncoveredParsed = envelope(uncovered.stderr);
    expect(uncoveredParsed.error.code).toBe("changed-coverage-incomplete");
    expect(uncoveredParsed.error.details.problems).toContainEqual(
      expect.objectContaining({ code: "changed-file-uncovered" }),
    );
  });

  it("renders dead-code operational failures as structured JSON under --json", () => {
    const root = fixture();
    const json = run(root, ["--dead-code", "--json"]);
    expect(json.status).toBe(2);
    expect(json.stdout).toBe("");
    const parsed = envelope(json.stderr);
    expect(parsed.error.code).toBe("dead-code-operational-error");
    expect(parsed.error.message).toContain("cannot read the dead-code allowlist");
    expect(parsed.error.details.manifestPath).toBe(join(root, ".mountain", "arch.manifest.json"));
  });
});
