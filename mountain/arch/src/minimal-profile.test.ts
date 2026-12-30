import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadArchRegistry, manifestProblems } from "@mountain/policy";
import { afterEach, describe, expect, it } from "vitest";
import { type ComponentParser, createAdapterRegistry, runArchCheck } from "./index.js";

const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "launch.mjs");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CLEAN_FILES: Record<string, string> = {
  "src/app.ts":
    'import { renderHome } from "./pages/pages.js";\nexport const app = renderHome();\n',
  "src/pages/pages.ts": 'export function renderHome(): string {\n  return "home";\n}\n',
};

const INLINE_IMPORT_PARSER: ComponentParser = {
  parse(_filePath, sourceText) {
    const match = /from\s+"([^"]+)"/u.exec(sourceText);
    return {
      specifiers:
        match === null ? [] : [{ specifier: match[1] ?? "", kind: "value", line: 1, column: 1 }],
      parseErrors: [],
    };
  },
};

const REACH_IN_FILES: Record<string, string> = {
  "src/app.ts": 'import { secret } from "./ui/private.js";\nexport const app = secret;\n',
  "src/ui/ui.ts": "export const ui = 1;\n",
  "src/ui/private.ts": "export const secret = 2;\n",
};

function writeProject(
  files: Record<string, string>,
  manifest: unknown = {
    schemaVersion: 1,
    trees: [{ id: "site", root: "." }],
  },
  options: { readonly tsconfigPaths?: readonly string[] } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), "arch-minimal-profile-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  writeFileSync(join(root, ".mountain", "arch.manifest.json"), JSON.stringify(manifest), "utf8");
  const tsconfig = JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    },
    include: ["src/**/*.ts"],
  });
  for (const tsconfigPath of options.tsconfigPaths ?? ["tsconfig.json"]) {
    const absolute = join(root, tsconfigPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, tsconfig, "utf8");
  }
  for (const [file, source] of Object.entries(files)) {
    const absolute = join(root, file);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source, "utf8");
  }
  return root;
}

function runCli(
  cwd: string,
  args: readonly string[],
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [LAUNCHER, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failed.status ?? -1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

interface CliErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: {
      readonly root?: string;
      readonly manifestPath?: string;
      readonly problems?: readonly { readonly code: string; readonly message: string }[];
    };
  };
}

function parseErrorEnvelope(stderr: string): CliErrorEnvelope {
  return JSON.parse(stderr) as CliErrorEnvelope;
}

/* Minimal-profile cases spawn the real launcher against temporary projects and
 * compile TypeScript fixtures; each process-heavy test opts in to 60s instead
 * of relying on the shared 10s default. */
describe("minimal manifest profile", () => {
  it("validates a single-tree TS project with no ranks, layers, rosters or conventions", () => {
    const root = writeProject(CLEAN_FILES);
    const loaded = loadArchRegistry(root);
    expect(manifestProblems(loaded, root)).toEqual([]);
    expect(loaded.treeLayers).toEqual(["default"]);
    expect(loaded.trees[0]?.ranks).toEqual([]);
    expect(loaded.trees[0]?.conventions.internalFolder).toBe("internal");

    const result = runArchCheck({ root });
    expect(result.blocking).toBe(false);
    expect(result.report.scorecard.strictViolations).toBe(0);
    expect(result.report.trees[0]?.diagnostics).toEqual([]);
  });

  it("runs clean report and check through the CLI from a minimal fixture", () => {
    const root = writeProject(CLEAN_FILES);
    const check = runCli(root, ["--check", "--json"]);
    expect(check.status).toBe(0);
    expect(check.stderr).toBe("");
    const parsed = JSON.parse(check.stdout) as {
      scorecard: { strictViolations: number };
    };
    expect(parsed.scorecard.strictViolations).toBe(0);

    const report = runCli(root, ["--report", "--json"]);
    expect(report.status).toBe(0);
    expect(report.stderr).toBe("");
    expect((JSON.parse(report.stdout) as { strictViolations: number }).strictViolations).toBe(0);
  }, 60_000);

  it("fails closed with structured errors for declared nulls and malformed shapes through the CLI", () => {
    const cases = [
      {
        label: "declared null ranks",
        manifest: { schemaVersion: 1, ranks: null, trees: [{ id: "site", root: "." }] },
        field: '"ranks"',
      },
      {
        label: "empty rules array",
        manifest: {
          schemaVersion: 1,
          rules: [],
          ruleOrder: [],
          trees: [{ id: "site", root: "." }],
        },
        field: '"rules"',
      },
      {
        label: "null tree element",
        manifest: { schemaVersion: 1, trees: [null] },
        field: '"trees[0]"',
      },
    ] as const;
    for (const { label, manifest, field } of cases) {
      const root = writeProject(CLEAN_FILES, manifest);
      const loaded = loadArchRegistry(root);
      const problems = manifestProblems(loaded, root);
      expect(
        problems.some(
          (problem) => problem.code === "manifest-field-invalid" && problem.message.includes(field),
        ),
        `${label}: expected structured problem for ${field}`,
      ).toBe(true);

      const check = runCli(root, ["--check", "--json"]);
      expect(check.status, label).toBe(2);
      expect(check.stdout, label).toBe("");
      expect(check.stderr, label).not.toContain("TypeError");
      expect(check.stderr, label).not.toContain("Cannot read properties");
      const envelope = parseErrorEnvelope(check.stderr);
      expect(envelope.error.code, label).toBe("manifest-validation-failed");
      expect(envelope.error.details.manifestPath, label).toBe(
        join(root, ".mountain", "arch.manifest.json"),
      );
      expect(
        envelope.error.details.problems?.some(
          (problem) => problem.code === "manifest-field-invalid" && problem.message.includes(field),
        ),
        label,
      ).toBe(true);
    }
  }, 60_000);

  it("diagnoses a planted reach-in on the minimal profile", () => {
    const root = writeProject(REACH_IN_FILES);
    const loaded = loadArchRegistry(root);
    expect(manifestProblems(loaded, root)).toEqual([]);

    const result = runArchCheck({ root });
    expect(result.blocking).toBe(true);
    const g8 = result.report.trees[0]?.diagnostics.filter((diagnostic) => diagnostic.rule === "G8");
    expect(g8?.length).toBeGreaterThan(0);
    expect(result.report.scorecard.strictViolations).toBeGreaterThan(0);

    const check = runCli(root, ["--check", "--json"]);
    expect(check.status).toBe(1);
    const parsed = JSON.parse(check.stdout) as { diagnostics: { rule: string }[] };
    expect(parsed.diagnostics.some((diagnostic) => diagnostic.rule === "G8")).toBe(true);
  }, 60_000);

  it("runs a single-tree game rooted in an arbitrary folder with no package assumptions", () => {
    const root = writeProject(
      {
        "game/src/main.ts":
          'import { renderScene } from "./scene/scene.js";\nexport const game = renderScene();\n',
        "game/src/scene/scene.ts":
          'export function renderScene(): string {\n  return "scene";\n}\n',
      },
      { schemaVersion: 1, trees: [{ id: "game", root: "game" }] },
      { tsconfigPaths: ["game/tsconfig.json"] },
    );
    expect(existsSync(join(root, "package.json"))).toBe(false);
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(false);

    const loaded = loadArchRegistry(root);
    expect(manifestProblems(loaded, root)).toEqual([]);
    const result = runArchCheck({ root });
    expect(result.blocking).toBe(false);
    expect(result.report.trees[0]?.diagnostics).toEqual([]);
    expect(result.report.packages.diagnostics).toEqual([]);
    expect(result.report.scorecard.strictViolations).toBe(0);

    const check = runCli(root, ["--check", "--json"]);
    expect(check.status).toBe(0);
    expect(check.stderr).toBe("");
    expect(
      (JSON.parse(check.stdout) as { scorecard: { strictViolations: number } }).scorecard
        .strictViolations,
    ).toBe(0);
    const report = runCli(root, ["--report", "--json"]);
    expect(report.status).toBe(0);
    expect((JSON.parse(report.stdout) as { strictViolations: number }).strictViolations).toBe(0);
  }, 60_000);

  it("runs a multi-tree project without a package model or any package.json", () => {
    const root = writeProject(
      {
        "app/src/main.ts":
          'import { renderScreen } from "./screen/screen.js";\nexport const app = renderScreen();\n',
        "app/src/screen/screen.ts":
          'export function renderScreen(): string {\n  return "screen";\n}\n',
        "library/src/index.ts": "export const library = 1;\n",
      },
      {
        schemaVersion: 1,
        trees: [
          { id: "app", root: "app" },
          { id: "library", root: "library" },
        ],
      },
      { tsconfigPaths: ["app/tsconfig.json", "library/tsconfig.json"] },
    );
    expect(existsSync(join(root, "package.json"))).toBe(false);

    const loaded = loadArchRegistry(root);
    expect(manifestProblems(loaded, root)).toEqual([]);
    const result = runArchCheck({ root });
    expect(result.blocking).toBe(false);
    expect(result.report.trees.map((tree) => tree.tree.id)).toEqual(["app", "library"]);
    expect(result.report.trees.flatMap((tree) => tree.diagnostics)).toEqual([]);
    expect(result.report.packages.diagnostics).toEqual([]);
    expect(result.report.scorecard.strictViolations).toBe(0);

    const check = runCli(root, ["--check", "--json"]);
    expect(check.status).toBe(0);
    expect(check.stderr).toBe("");
  }, 60_000);

  it("skips G9 with no package model and diagnoses the same workspace when declared", () => {
    const files = {
      "packages/low/package.json": JSON.stringify({
        name: "@fixture/low",
        dependencies: { "@fixture/high": "workspace:*" },
      }),
      "packages/high/package.json": JSON.stringify({ name: "@fixture/high" }),
      "packages/low/src/index.ts": "export const low = 1;\n",
      "packages/high/src/index.ts": "export const high = 1;\n",
    };
    const baseManifest = {
      schemaVersion: 1,
      treeLayers: ["low", "high"],
      trees: [
        { id: "low", root: "packages/low", layer: "low" },
        { id: "high", root: "packages/high", layer: "high" },
      ],
    };
    const root = writeProject(files, baseManifest, {
      tsconfigPaths: ["packages/low/tsconfig.json", "packages/high/tsconfig.json"],
    });

    const treeOnly = loadArchRegistry(root);
    expect(manifestProblems(treeOnly, root)).toEqual([]);
    const skipped = runArchCheck({ root });
    expect(skipped.blocking).toBe(false);
    expect(skipped.report.packages.diagnostics).toEqual([]);
    expect(runCli(root, ["--check", "--json"]).status).toBe(0);

    writeFileSync(
      join(root, ".mountain", "arch.manifest.json"),
      JSON.stringify({
        ...baseManifest,
        packageModel: { packages: ["packages/low", "packages/high"] },
      }),
      "utf8",
    );
    const declaredLoaded = loadArchRegistry(root);
    expect(manifestProblems(declaredLoaded, root)).toEqual([]);
    const checked = runArchCheck({ root });
    expect(checked.blocking).toBe(true);
    expect(checked.report.packages.diagnostics).toHaveLength(1);
    expect(checked.report.packages.diagnostics[0]).toMatchObject({
      rule: "G9",
      message: expect.stringContaining("package-layer-upward"),
    });

    const cli = runCli(root, ["--check", "--json"]);
    expect(cli.status).toBe(1);
    const parsed = JSON.parse(cli.stdout) as { diagnostics: { rule: string }[] };
    expect(parsed.diagnostics.some((diagnostic) => diagnostic.rule === "G9")).toBe(true);
  }, 60_000);

  it("fails closed with structured manifest validation for malformed or invalid package models", () => {
    const base = { schemaVersion: 1, trees: [{ id: "site", root: "." }] };
    const cases = [
      {
        label: "declared null",
        manifest: { ...base, packageModel: null },
        code: "manifest-field-invalid",
        contains: '"packageModel"',
      },
      {
        label: "packages not an array",
        manifest: { ...base, packageModel: { packages: "nope" } },
        code: "manifest-field-invalid",
        contains: '"packageModel.packages"',
      },
      {
        label: "missing root",
        manifest: {
          ...base,
          trees: [
            { id: "site", root: "." },
            { id: "missing", root: "missing" },
          ],
          packageModel: { packages: ["missing"] },
        },
        code: "package-model-root-missing",
        contains: "missing",
      },
      {
        label: "non-canonical tree root",
        manifest: { schemaVersion: 1, trees: [{ id: "site", root: "./" }] },
        code: "tree-root-invalid",
        contains: 'use "."',
      },
      {
        label: "missing package.json",
        manifest: { ...base, packageModel: { packages: ["."] } },
        code: "package-model-manifest-missing",
        contains: '"."',
      },
      {
        label: "duplicate root",
        manifest: { ...base, packageModel: { packages: [".", "."] } },
        code: "package-model-root-duplicate",
        contains: '"."',
      },
    ] as const;
    for (const { label, manifest, code, contains } of cases) {
      const root = writeProject(CLEAN_FILES, manifest);
      const loaded = loadArchRegistry(root);
      const problems = manifestProblems(loaded, root);
      expect(
        problems.some((problem) => problem.code === code && problem.message.includes(contains)),
        `${label}: expected ${code} (${contains}), received ${JSON.stringify(problems)}`,
      ).toBe(true);

      const check = runCli(root, ["--check", "--json"]);
      expect(check.status, label).toBe(2);
      expect(check.stdout, label).toBe("");
      expect(check.stderr, label).not.toContain("TypeError");
      expect(check.stderr, label).not.toContain("Cannot read properties");
      const envelope = parseErrorEnvelope(check.stderr);
      expect(envelope.error.code, label).toBe("manifest-validation-failed");
      expect(
        envelope.error.details.problems?.some(
          (problem) => problem.code === code && problem.message.includes(contains),
        ),
        label,
      ).toBe(true);
    }

    const invalidManifestRoot = writeProject(
      {
        ...CLEAN_FILES,
        "package.json": "{not-json",
      },
      { ...base, packageModel: { packages: ["."] } },
    );
    const invalidLoaded = loadArchRegistry(invalidManifestRoot);
    expect(manifestProblems(invalidLoaded, invalidManifestRoot)).toContainEqual(
      expect.objectContaining({ code: "package-model-manifest-invalid" }),
    );
    const invalidCli = runCli(invalidManifestRoot, ["--check", "--json"]);
    expect(invalidCli.status).toBe(2);
    const invalidEnvelope = parseErrorEnvelope(invalidCli.stderr);
    expect(invalidEnvelope.error.code).toBe("manifest-validation-failed");
    expect(
      invalidEnvelope.error.details.problems?.some(
        (problem) => problem.code === "package-model-manifest-invalid",
      ),
    ).toBe(true);
  }, 60_000);

  it("fails closed with structured manifest problems when package roots lack a tree", () => {
    const exemptRoot = writeProject(
      {
        "src/index.ts": "export const index = 1;\n",
        "packages/a/package.json": JSON.stringify({ name: "a" }),
      },
      {
        schemaVersion: 1,
        trees: [{ id: "site", root: "." }],
        coverageDeferralSlices: ["packages"],
        coverageExemptions: [
          { root: "packages/a", reason: "fixture deferral", deferredTo: "packages" },
        ],
        packageModel: { packages: ["packages/a"] },
      },
    );
    const exemptProblems = manifestProblems(loadArchRegistry(exemptRoot), exemptRoot);
    expect(
      exemptProblems.some(
        (problem) =>
          problem.code === "package-model-root-unlisted" &&
          problem.message.includes("packageModel.packages[0]") &&
          problem.message.includes('"packages/a"'),
      ),
      JSON.stringify(exemptProblems),
    ).toBe(true);
    const exemptCli = runCli(exemptRoot, ["--check", "--json"]);
    expect(exemptCli.status).toBe(2);
    expect(exemptCli.stderr).not.toContain("package model: declared package root");
    expect(exemptCli.stderr).not.toContain("TypeError");
    const exemptEnvelope = parseErrorEnvelope(exemptCli.stderr);
    expect(exemptEnvelope.error.code).toBe("manifest-validation-failed");
    expect(
      exemptEnvelope.error.details.problems?.some(
        (problem) =>
          problem.code === "package-model-root-unlisted" &&
          problem.message.includes("packageModel.packages[0]"),
      ),
    ).toBe(true);

    const rootPackage = writeProject(
      {
        "package.json": JSON.stringify({ name: "root-app" }),
        "app/src/index.ts": "export const app = 1;\n",
      },
      {
        schemaVersion: 1,
        trees: [{ id: "app", root: "app" }],
        packageModel: { packages: ["."] },
      },
      { tsconfigPaths: ["app/tsconfig.json"] },
    );
    const rootProblems = manifestProblems(loadArchRegistry(rootPackage), rootPackage);
    expect(
      rootProblems.some(
        (problem) =>
          problem.code === "package-model-root-unlisted" &&
          problem.message.includes("packageModel.packages[0]") &&
          problem.message.includes('"."'),
      ),
      JSON.stringify(rootProblems),
    ).toBe(true);
    const rootCli = runCli(rootPackage, ["--check", "--json"]);
    expect(rootCli.status).toBe(2);
    expect(rootCli.stderr).not.toContain("package-unlisted");
    expect(rootCli.stderr).not.toContain("package model: declared package root");
    const rootEnvelope = parseErrorEnvelope(rootCli.stderr);
    expect(rootEnvelope.error.code).toBe("manifest-validation-failed");
    expect(
      rootEnvelope.error.details.problems?.some(
        (problem) =>
          problem.code === "package-model-root-unlisted" &&
          problem.message.includes("packageModel.packages[0]"),
      ),
    ).toBe(true);
  }, 60_000);

  it("rejects non-canonical package-root aliases and alias duplicates", () => {
    const files = {
      ...CLEAN_FILES,
      "packages/a/package.json": JSON.stringify({ name: "@fixture/a" }),
    };
    const manifestFor = (packages: readonly string[]) => ({
      schemaVersion: 1,
      trees: [{ id: "a", root: "packages/a" }],
      packageModel: { packages },
    });

    const aliasRoot = writeProject(files, manifestFor(["./packages/a"]), {
      tsconfigPaths: ["packages/a/tsconfig.json"],
    });
    const aliasProblems = manifestProblems(loadArchRegistry(aliasRoot), aliasRoot);
    expect(
      aliasProblems.some(
        (problem) =>
          problem.code === "package-model-root-invalid" &&
          problem.message.includes("packageModel.packages[0]") &&
          problem.message.includes('"./packages/a"') &&
          problem.message.includes('"packages/a"'),
      ),
      JSON.stringify(aliasProblems),
    ).toBe(true);
    const aliasCli = runCli(aliasRoot, ["--check", "--json"]);
    expect(aliasCli.status).toBe(2);
    const aliasEnvelope = parseErrorEnvelope(aliasCli.stderr);
    expect(aliasEnvelope.error.code).toBe("manifest-validation-failed");
    expect(
      aliasEnvelope.error.details.problems?.some(
        (problem) => problem.code === "package-model-root-invalid",
      ),
    ).toBe(true);

    const duplicateRoot = writeProject(files, manifestFor(["packages/a", "packages/a/"]), {
      tsconfigPaths: ["packages/a/tsconfig.json"],
    });
    const duplicateProblems = manifestProblems(loadArchRegistry(duplicateRoot), duplicateRoot);
    expect(
      duplicateProblems.some(
        (problem) =>
          problem.code === "package-model-root-duplicate" &&
          problem.message.includes("packageModel.packages[1]"),
      ),
      JSON.stringify(duplicateProblems),
    ).toBe(true);
    const duplicateCli = runCli(duplicateRoot, ["--check", "--json"]);
    expect(duplicateCli.status).toBe(2);
    const duplicateEnvelope = parseErrorEnvelope(duplicateCli.stderr);
    expect(duplicateEnvelope.error.code).toBe("manifest-validation-failed");
    expect(
      duplicateEnvelope.error.details.problems?.some(
        (problem) => problem.code === "package-model-root-duplicate",
      ),
    ).toBe(true);
  }, 60_000);

  it("runs a path-only tree without a tsconfig and counts its files in width rules", () => {
    const files: Record<string, string> = {};
    for (let index = 1; index <= 9; index += 1) {
      files[`service/src/feature/f${index}.py`] = `value = ${index}\n`;
    }
    const root = writeProject(
      files,
      {
        schemaVersion: 1,
        trees: [
          {
            id: "py",
            root: "service",
            adapters: [{ id: "python", extension: ".py", role: "path-only" }],
          },
        ],
      },
      { tsconfigPaths: [] },
    );
    expect(existsSync(join(root, "service", "tsconfig.json"))).toBe(false);
    expect(manifestProblems(loadArchRegistry(root), root)).toEqual([]);

    const result = runArchCheck({ root });
    const graph = result.report.trees[0]?.graph;
    expect(graph?.files.map((file) => file.path)).toHaveLength(9);
    expect(graph?.edges).toEqual([]);
    expect(graph?.resolutionErrors).toEqual([]);
    expect(graph?.parseErrors).toEqual([]);
    expect(result.report.scorecard.files.production).toBe(9);
    expect(result.report.scorecard.edges.total).toBe(0);
    expect(result.blocking).toBe(true);
    expect(result.report.trees[0]?.diagnostics).toContainEqual(
      expect.objectContaining({ rule: "G5", file: "service/src/feature" }),
    );

    const check = runCli(root, ["--check", "--json"]);
    expect(check.status).toBe(1);
    expect(check.stderr).toBe("");
    const parsed = JSON.parse(check.stdout) as {
      diagnostics: { rule: string; file: string }[];
    };
    expect(parsed.diagnostics).toContainEqual(
      expect.objectContaining({ rule: "G5", file: "service/src/feature" }),
    );
  }, 60_000);

  it("fails unclassified source-like files closed in coverage and the CLI", () => {
    const root = writeProject(
      {
        "service/src/main.ts": "export const main = 1;\n",
        "service/src/tool.py": 'print("path only")\n',
      },
      { schemaVersion: 1, trees: [{ id: "py", root: "service" }] },
      { tsconfigPaths: ["service/tsconfig.json"] },
    );
    expect(manifestProblems(loadArchRegistry(root), root)).toEqual([]);
    expect(() => runArchCheck({ root })).toThrow(/source-file-unclassified/);

    const check = runCli(root, ["--check", "--json"]);
    expect(check.status).toBe(2);
    expect(check.stdout).toBe("");
    const coverageEnvelope = parseErrorEnvelope(check.stderr);
    expect(coverageEnvelope.error.code).toBe("coverage-incomplete");
    expect(coverageEnvelope.error.details.root).toBe(root);
    expect(
      coverageEnvelope.error.details.problems?.some(
        (problem) =>
          problem.code === "source-file-unclassified" &&
          problem.message.includes('"service/src/tool.py"'),
      ),
    ).toBe(true);

    writeFileSync(
      join(root, ".mountain", "arch.manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        trees: [
          {
            id: "py",
            root: "service",
            adapters: [{ id: "python", extension: ".py", role: "path-only" }],
          },
        ],
      }),
      "utf8",
    );
    expect(runArchCheck({ root }).blocking).toBe(false);
    expect(runCli(root, ["--check", "--json"]).status).toBe(0);
  }, 60_000);

  it("registers a consumer component parser kind through runArchCheck", () => {
    const manifest = {
      schemaVersion: 1,
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [{ id: "view", extension: ".view", role: "component", parser: "custom-view" }],
        },
      ],
    };
    const root = writeProject(
      {
        "src/app.ts": 'import View from "./View.view";\nexport const app = View;\n',
        "src/View.view": 'import { target } from "./target.js";\nvoid target;\n',
        "src/target.ts": "export const target = 1;\n",
      },
      manifest,
    );
    const loaded = loadArchRegistry(root);
    expect(manifestProblems(loaded, root).map((problem) => problem.code)).toContain(
      "tree-adapter-parser-unknown",
    );
    expect(
      manifestProblems(loaded, root, undefined, { componentParsers: ["custom-view"] }),
    ).toEqual([]);
    expect(() => runArchCheck({ root })).toThrow(/tree-adapter-parser-unknown/);

    const parser: ComponentParser = {
      parse(_filePath, sourceText) {
        const match = /from\s+"([^"]+)"/u.exec(sourceText);
        return {
          specifiers:
            match === null
              ? []
              : [{ specifier: match[1] ?? "", kind: "value", line: 1, column: 1 }],
          parseErrors: [],
        };
      },
    };
    const result = runArchCheck({
      root,
      adapterRegistry: createAdapterRegistry({
        componentParsers: { "custom-view": parser },
      }),
    });
    const graph = result.report.trees[0]?.graph;
    expect(graph?.components.map((component) => component.path)).toEqual(["src/View.view"]);
    expect(graph?.parseErrors).toEqual([]);
    expect(graph?.resolutionErrors).toEqual([]);
    expect(graph?.componentEdges).toHaveLength(2);
    expect(result.blocking).toBe(false);
  }, 60_000);

  it("clears web component adapters through real component coverage with a registered parser", () => {
    const extensions = [".vue", ".jsx", ".astro", ".mdx"] as const;
    const adapters = extensions.map((extension, index) => ({
      id: `web-component-${index + 1}`,
      extension,
      role: "component",
      parser: "inline-import",
    }));
    const imports = extensions
      .map((extension, index) => `import C${index} from "./View${index}${extension}";`)
      .join("\n");
    const files: Record<string, string> = {
      "src/app.ts": `${imports}\nexport const views = [C0, C1, C2, C3];\n`,
      "src/target.ts": "export const target = 1;\n",
    };
    extensions.forEach((extension, index) => {
      files[`src/View${index}${extension}`] =
        'import { target } from "./target.js";\nvoid target;\n';
    });
    const root = writeProject(files, {
      schemaVersion: 1,
      trees: [{ id: "site", root: ".", adapters }],
    });
    expect(
      manifestProblems(loadArchRegistry(root), root, undefined, {
        componentParsers: ["inline-import"],
      }),
    ).toEqual([]);

    const result = runArchCheck({
      root,
      adapterRegistry: createAdapterRegistry({
        componentParsers: { "inline-import": INLINE_IMPORT_PARSER },
      }),
    });
    const graph = result.report.trees[0]?.graph;
    expect(graph?.components.map((component) => component.path)).toEqual([
      "src/View0.vue",
      "src/View1.jsx",
      "src/View2.astro",
      "src/View3.mdx",
    ]);
    expect(graph?.recordedImports).toHaveLength(4);
    expect(graph?.componentEdges).toHaveLength(8);
    expect(graph?.parseErrors).toEqual([]);
    expect(graph?.resolutionErrors).toEqual([]);
    expect(result.blocking).toBe(false);
  }, 60_000);

  it("fails closed for component adapters without a registered parser and for unadapted source-like files", () => {
    const files = {
      ...CLEAN_FILES,
      "src/View.vue": "<template><div /></template>\n",
      "src/App.svelte": "<template><div /></template>\n",
    };
    const missingParserRoot = writeProject(files, {
      schemaVersion: 1,
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [{ id: "vue", extension: ".vue", role: "component" }],
        },
      ],
    });
    expect(
      manifestProblems(loadArchRegistry(missingParserRoot), missingParserRoot).map(
        (problem) => problem.code,
      ),
    ).toContain("tree-adapter-parser-missing");
    expect(() => runArchCheck({ root: missingParserRoot })).toThrow(/tree-adapter-parser-missing/);

    const unknownParserRoot = writeProject(files, {
      schemaVersion: 1,
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [{ id: "vue", extension: ".vue", role: "component", parser: "missing-parser" }],
        },
      ],
    });
    expect(
      manifestProblems(loadArchRegistry(unknownParserRoot), unknownParserRoot).map(
        (problem) => problem.code,
      ),
    ).toContain("tree-adapter-parser-unknown");
    expect(() => runArchCheck({ root: unknownParserRoot })).toThrow(/tree-adapter-parser-unknown/);

    const noAdapterRoot = writeProject(files);
    expect(manifestProblems(loadArchRegistry(noAdapterRoot), noAdapterRoot)).toEqual([]);
    let message = "";
    try {
      runArchCheck({ root: noAdapterRoot });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("source-file-unclassified");
    expect(message).toContain('"src/View.vue"');
    expect(message).toContain('"src/App.svelte"');
  }, 60_000);

  it("keeps built-in script-block svelte support while failing unimported components closed", () => {
    const manifest = {
      schemaVersion: 1,
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [
            { id: "svelte", extension: ".svelte", role: "component", parser: "script-block" },
          ],
        },
      ],
    };
    const importedRoot = writeProject(
      {
        "src/app.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
        "src/App.svelte":
          '<script lang="ts">\nimport { target } from "./target.js";\nexport const value = target;\n</script>\n<main />\n',
        "src/target.ts": "export const target = 1;\n",
      },
      manifest,
    );
    const result = runArchCheck({ root: importedRoot });
    const graph = result.report.trees[0]?.graph;
    expect(graph?.components.map((component) => component.path)).toEqual(["src/App.svelte"]);
    expect(graph?.parseErrors).toEqual([]);
    expect(result.blocking).toBe(false);

    const orphanRoot = writeProject({ ...CLEAN_FILES, "src/App.svelte": "<main />\n" }, manifest);
    let message = "";
    try {
      runArchCheck({ root: orphanRoot });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("component-file-uncovered");
    expect(message).toContain('"src/App.svelte"');
  }, 60_000);
});
