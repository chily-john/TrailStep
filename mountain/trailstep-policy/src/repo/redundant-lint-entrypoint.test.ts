import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findRepoRoot, workspacePackageDirectories } from "@mountain/arch";
import { describe, expect, it } from "vitest";
import {
  type LintEntrypointViolation,
  lintEntrypointViolations,
  type PackageManifestShape,
  type WorkspacePackageShape,
} from "./redundant-lint-entrypoint.js";

const repoRoot = findRepoRoot();

function readManifest(relativePath: string): PackageManifestShape {
  return JSON.parse(readFileSync(join(repoRoot, relativePath), "utf8")) as PackageManifestShape;
}

/** Every workspace package directory that holds a package manifest. */
function workspaceManifests(): WorkspacePackageShape[] {
  return workspacePackageDirectories(repoRoot).map((directory) => ({
    directory,
    manifest: readManifest(`${directory}/package.json`),
  }));
}

function realViolations(): LintEntrypointViolation[] {
  const turbo = JSON.parse(readFileSync(join(repoRoot, "turbo.json"), "utf8")) as {
    tasks?: Record<string, unknown>;
  };

  return lintEntrypointViolations({
    packages: workspaceManifests(),
    turboTasks: turbo.tasks ?? {},
    rootManifest: readManifest("package.json"),
  });
}

function messagesFor(key: LintEntrypointViolation["key"]): string[] {
  return realViolations()
    .filter((violation) => violation.key === key)
    .map((violation) => violation.message);
}

function fixtureViolations({
  packages = [],
  turboTasks = {},
  rootLint = "biome check .",
}: {
  packages?: WorkspacePackageShape[];
  turboTasks?: Record<string, unknown>;
  rootLint?: string | null;
}): LintEntrypointViolation[] {
  return lintEntrypointViolations({
    packages,
    turboTasks,
    rootManifest: rootLint === null ? {} : { scripts: { lint: rootLint } },
  });
}

describe("redundant lint entry points", () => {
  it("discovers the workspace packages it guards", () => {
    expect(workspaceManifests().length).toBeGreaterThan(0);
  });

  it("declares no package-level lint script", () => {
    expect(messagesFor("package-script").join("\n")).toBe("");
  });

  it("has no turbo lint task", () => {
    expect(messagesFor("turbo-task").join("\n")).toBe("");
  });

  it("runs biome once from the root", () => {
    expect(messagesFor("root-script").join("\n")).toBe("");
  });

  it("runs biome over the whole tree from the root", () => {
    expect(messagesFor("root-target").join("\n")).toBe("");
  });

  it("names the package and the fix for a package-level lint script", () => {
    const violations = fixtureViolations({
      packages: [
        {
          directory: "packages/fixture",
          manifest: { name: "@trailstep/fixture", scripts: { lint: "biome check src" } },
        },
      ],
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("packages/fixture/package.json");
    expect(violations[0]?.message).toContain("@trailstep/fixture");
    expect(violations[0]?.message).toContain("biome check .");
  });

  it("names turbo.json for a lint task", () => {
    const violations = fixtureViolations({ turboTasks: { lint: { outputs: [] } } });

    expect(violations).toHaveLength(1);
    expect(violations[0]?.key).toBe("turbo-task");
    expect(violations[0]?.message).toContain("turbo.json");
  });

  it("rejects a root command that is missing, chained, or not biome", () => {
    expect(fixtureViolations({ rootLint: null })).toHaveLength(1);
    expect(fixtureViolations({ rootLint: "turbo run lint" }).map(({ key }) => key)).toEqual([
      "root-script",
      "root-script",
    ]);
    expect(fixtureViolations({ rootLint: "biome check . && turbo run lint" })).toHaveLength(1);
  });

  it.each([
    ["a subdirectory", "biome check src"],
    ["a relative subdirectory", "biome check ./src"],
    ["no target", "biome check"],
  ])("rejects %s as the root lint target", (_label, rootLint) => {
    const violations = fixtureViolations({ rootLint });

    expect(violations).toHaveLength(1);
    expect(violations[0]?.key).toBe("root-target");
    expect(violations[0]?.message).toContain("package.json: scripts.lint");
    expect(violations[0]?.message).toContain(JSON.stringify(rootLint));
    expect(violations[0]?.message).toContain(
      "a narrower target silently leaves files outside it unchecked",
    );
  });

  it("does not pin the root command beyond a single biome invocation", () => {
    expect(fixtureViolations({ rootLint: "biome check . --error-on-warnings" })).toEqual([]);
    expect(fixtureViolations({ rootLint: "biome check ./" })).toEqual([]);
  });
});

function biomeCheck(cwd: string) {
  return spawnSync(
    process.execPath,
    [join(repoRoot, "node_modules/@biomejs/biome/bin/biome"), "check", "."],
    { cwd, encoding: "utf8", timeout: 60_000 },
  );
}

// A fixture placed under a `.trailstep/worktrees/<name>` path, mirroring the managed
// worktree location. A leading double-star-slash negative pattern in `biome.json` matches
// an ancestor directory component of the cwd (such as `.trailstep`), so the config must use
// anchored exclusions that only ignore `.trailstep` inside the supported workspace roots.
function worktreeFixture(base: string, name: string): string {
  const fixture = join(base, ".trailstep", "worktrees", name);
  mkdirSync(fixture, { recursive: true });
  copyFileSync(join(repoRoot, "biome.json"), join(fixture, "biome.json"));
  // Biome's VCS integration requires an ignore file. Keep it minimal so the
  // biome.json exclusions, not .gitignore, are what the tests prove.
  writeFileSync(join(fixture, ".gitignore"), "node_modules/\n");
  return fixture;
}

describe("biome checks from a .trailstep-nested worktree", () => {
  it("checks clean files and reports misformatted files in the worktree", () => {
    const base = mkdtempSync(join(tmpdir(), "trailstep-biome-worktree-"));
    try {
      const fixture = worktreeFixture(base, "fixture");
      writeFileSync(join(fixture, "clean.ts"), "export const value = 1;\n");

      const clean = biomeCheck(fixture);
      expect(clean.stdout + clean.stderr).toContain("Checked 2 files");
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);

      writeFileSync(join(fixture, "bad.ts"), "export const bad = {a:1}\n");
      const broken = biomeCheck(fixture);
      expect(broken.status).not.toBe(0);
      expect(broken.stdout + broken.stderr).toContain("bad.ts");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("still ignores .trailstep directories in workspace roots and at the project root", () => {
    const base = mkdtempSync(join(tmpdir(), "trailstep-biome-exclusions-"));
    try {
      const fixture = worktreeFixture(base, "fixture");
      writeFileSync(join(fixture, "sentinel.ts"), "export const sentinel = {a:1}\n");
      const ignoredDirectories = [
        ".trailstep",
        "engine/example/.trailstep",
        "trailleap/example/.trailstep",
        "mountain/example/.trailstep",
      ];
      for (const directory of ignoredDirectories) {
        const target = join(fixture, directory);
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "excluded.ts"), "export const excluded = {a:1}\n");
      }

      const result = biomeCheck(fixture);
      const output = result.stdout + result.stderr;
      expect(result.status).not.toBe(0);
      expect(output).toContain("sentinel.ts");
      expect(output).toContain("Checked 2 files");
      for (const directory of ignoredDirectories) {
        expect(output).not.toContain(`${directory}/excluded.ts`);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("ignores generated .mountain/arch files", () => {
    const base = mkdtempSync(join(tmpdir(), "trailstep-biome-generated-"));
    try {
      const fixture = worktreeFixture(base, "fixture");
      mkdirSync(join(fixture, ".mountain", "arch"), { recursive: true });
      writeFileSync(
        join(fixture, ".mountain", "arch", "generated.ts"),
        "export const generated = {a:1}\n",
      );

      const result = biomeCheck(fixture);
      const output = result.stdout + result.stderr;
      expect(result.status, output).toBe(0);
      expect(output).toContain("Checked 1 file");
      expect(output).not.toContain("generated.ts");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("checks the full repository root", () => {
    const result = biomeCheck(repoRoot);
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(0);
    const match = output.match(/Checked (\d+) files?/);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThan(1000);
    // Spawns Biome over the whole repo; measured ~30-35s under parallel load, so
    // this explicit opt-in keeps the 10s shared default from flaking it.
  }, 90_000);
});
