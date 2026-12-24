import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadArchRegistry, manifestProblems } from "@mountain/policy";
import { afterEach, describe, expect, it } from "vitest";
import { runArchCheck } from "./index.js";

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
): string {
  const root = mkdtempSync(join(tmpdir(), "arch-minimal-profile-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  writeFileSync(join(root, ".mountain", "arch.manifest.json"), JSON.stringify(manifest), "utf8");
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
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
    }),
    "utf8",
  );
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
      expect(check.stderr, label).toContain("manifest-field-invalid");
      expect(check.stderr, label).toContain(field);
      expect(check.stderr, label).not.toContain("TypeError");
      expect(check.stderr, label).not.toContain("Cannot read properties");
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
});
