import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findRepoRoot } from "@mountain/arch";
import { afterEach, describe, expect, it } from "vitest";
import {
  importedSpecifiers,
  MAINTENANCE_SCRIPT_ENTRYPOINTS,
  PREINSTALL_SCRIPT_ENTRYPOINTS,
  preinstallScriptPaths,
  relativeSpecifiers,
  runtimeRelativeSpecifiers,
  SCRIPT_ENTRYPOINTS,
  scriptAllowlistViolations,
} from "./preinstall-scripts.js";

/** Relative imports are only meaningful in the TypeScript entry points. */
const TYPESCRIPT_EXTENSION = ".ts";

/** Independent literal inventory: adding a scripts/ entry is a deliberate edit. */
const EXPECTED_SCRIPT_ENTRYPOINTS = [
  "scripts/arch-inventory.ts",
  "scripts/arch-sync.ts",
  "scripts/changed-lane.ts",
  "scripts/check-local-artifact-ignore.ts",
  "scripts/check-lockfile-sync.ts",
  "scripts/check-packed-consumer.ts",
  "scripts/check-public-package-metadata.ts",
  "scripts/pack-public-packages.ts",
  "scripts/refresh-openviking-index.sh",
  "scripts/sandbox.ts",
  "scripts/smoke-surface.ts",
  "scripts/validate-storage-cleaners.ts",
] as const;

/** Pre-install-safe entries must run before `pnpm install` (no installed deps or build). */
const EXPECTED_PREINSTALL_SCRIPT_ENTRYPOINTS = [
  "scripts/arch-inventory.ts",
  "scripts/changed-lane.ts",
  "scripts/check-local-artifact-ignore.ts",
  "scripts/check-lockfile-sync.ts",
  "scripts/check-public-package-metadata.ts",
  "scripts/refresh-openviking-index.sh",
] as const;

/** Maintenance entries require installed deps and/or built dist artifacts. */
const EXPECTED_MAINTENANCE_SCRIPT_ENTRYPOINTS = [
  "scripts/arch-sync.ts",
  "scripts/check-packed-consumer.ts",
  "scripts/pack-public-packages.ts",
  "scripts/sandbox.ts",
  "scripts/smoke-surface.ts",
  "scripts/validate-storage-cleaners.ts",
] as const;

const repoRoot = findRepoRoot();

/** The rejection message the real-file scan reports: file, specifier, and fix. */
function relativeSpecifierFailure(file: string, specifier: string): string {
  return (
    `${file}: relative import "${specifier}". Fix: scripts/ entries stay single-file and ` +
    "dependency-free; use node: builtins only and put multi-file maintenance code in mountain/."
  );
}

/** Every file under `scripts/` (recursively), repo-relative. */
function scriptEntries(directory = "scripts"): string[] {
  return readdirSync(join(repoRoot, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? scriptEntries(path) : [path];
  });
}

function scriptFiles(): string[] {
  return scriptEntries().filter((file) => file.endsWith(TYPESCRIPT_EXTENSION));
}

describe("pre-install scripts", () => {
  it("rejects a relative import in a pre-install script", () => {
    const source = 'import { readFileSync } from "./repo-files.js";\n';

    expect(runtimeRelativeSpecifiers(source)).toEqual(["./repo-files.js"]);

    const [specifier] = relativeSpecifiers(source);
    const message = relativeSpecifierFailure("scripts/fixture.ts", specifier ?? "");
    expect(message).toContain("scripts/fixture.ts");
    expect(message).toContain("./repo-files.js");
    expect(message).toContain("Fix: scripts/ entries stay single-file and dependency-free");
    expect(message).toContain("put multi-file maintenance code in mountain/");
  });

  it("rejects relative export-from specifiers too", () => {
    expect(runtimeRelativeSpecifiers('export { x } from "../shared/x.js";')).toEqual([
      "../shared/x.js",
    ]);
  });

  it("allows type-only relative contracts erased by Node type stripping", () => {
    const source =
      'import type { A } from "./contract.js";\nexport type { B } from "../other/contract.js";\n';

    expect(relativeSpecifiers(source)).toEqual(["./contract.js", "../other/contract.js"]);
    expect(runtimeRelativeSpecifiers(source)).toEqual([]);
  });

  it("still rejects a runtime import beside a type-only contract", () => {
    const source = 'import type { A } from "./contract.js";\nimport { b } from "./runtime.js";\n';

    expect(runtimeRelativeSpecifiers(source)).toEqual(["./runtime.js"]);
  });

  it("rejects side-effect relative imports", () => {
    expect(runtimeRelativeSpecifiers('import "./secret.js";\n')).toEqual(["./secret.js"]);
    expect(runtimeRelativeSpecifiers("import './single-quoted.js';\n")).toEqual([
      "./single-quoted.js",
    ]);
  });

  it("rejects dynamic relative imports", () => {
    expect(runtimeRelativeSpecifiers('const secret = await import("./secret.js");')).toEqual([
      "./secret.js",
    ]);
    expect(importedSpecifiers("const secret = await import( './secret.js' );")).toEqual([
      "./secret.js",
    ]);
  });

  it("accepts side-effect and dynamic node: imports", () => {
    expect(importedSpecifiers('import "node:fs";')).toEqual(["node:fs"]);
    expect(importedSpecifiers('const fs = await import("node:fs/promises");')).toEqual([
      "node:fs/promises",
    ]);
    expect(
      relativeSpecifiers('import "node:fs";\nconst fs = await import("node:fs/promises");'),
    ).toEqual([]);
  });

  it("returns one specifier per statement", () => {
    const source = [
      'import type { A } from "./a.js";',
      'import { b } from "../b.js";',
      'import "./side-effect.js";',
      'export * from "./re-export.js";',
      'const dynamic = await import("./dynamic.js");',
      'import { join } from "node:path";',
      "",
    ].join("\n");

    expect(importedSpecifiers(source)).toEqual([
      "./a.js",
      "../b.js",
      "./side-effect.js",
      "./re-export.js",
      "./dynamic.js",
      "node:path",
    ]);
  });

  it("accepts node: and bare specifiers", () => {
    expect(relativeSpecifiers('import { join } from "node:path";')).toEqual([]);
    expect(importedSpecifiers('import { join } from "node:path";')).toEqual(["node:path"]);
  });

  it("keeps every script free of relative specifiers", () => {
    const files = scriptFiles();

    // The allowlist guard pins the directory floor; this only needs a
    // non-vacuous TypeScript subset to scan.
    expect(files.length).toBeGreaterThan(0);

    const failures = files.flatMap((file) => {
      const specifiers = runtimeRelativeSpecifiers(readFileSync(join(repoRoot, file), "utf8"));
      return specifiers.map((specifier) => relativeSpecifierFailure(file, specifier));
    });

    expect(failures.join("\n")).toBe("");
  });

  it("accepts TypeScript entry points and shell wrappers", () => {
    expect(
      scriptAllowlistViolations([
        "scripts/check-lockfile-sync.ts",
        "scripts/nested/helper.ts",
        "scripts/refresh-openviking-index.sh",
      ]),
    ).toEqual([]);
  });

  it.each([".js", ".cjs", ".mjs", ".mts"])("rejects a %s entry point", (extension) => {
    const file = `scripts/legacy${extension}`;
    const [violation] = scriptAllowlistViolations([file]);

    expect(violation?.file).toBe(file);
    expect(violation?.extension).toBe(extension);
    expect(violation?.message).toContain(`${file}: extension is ${JSON.stringify(extension)}`);
    expect(violation?.message).toContain("scripts/ holds one language");
    expect(violation?.message).toContain("put multi-file maintenance code in mountain/");
  });

  it("rejects an extensionless script", () => {
    const [violation] = scriptAllowlistViolations(["scripts/legacy"]);

    expect(violation?.extension).toBe("(none)");
    expect(violation?.message).toContain("scripts/ holds one language");
  });

  it("holds exactly the expected allowlisted script entry points", () => {
    const files = scriptEntries();
    const failures = scriptAllowlistViolations(files).map((violation) => violation.message);

    // Report the offending file and its fix before the inventory diff, so a
    // hostile addition fails with the ruling instead of a bare list mismatch.
    expect(failures.join("\n")).toBe("");
    expect([...SCRIPT_ENTRYPOINTS].sort()).toEqual([...EXPECTED_SCRIPT_ENTRYPOINTS].sort());
    expect(files.slice().sort()).toEqual([...EXPECTED_SCRIPT_ENTRYPOINTS].sort());
  });

  it("partitions script entry points into pre-install-safe and maintenance groups", () => {
    // Pre-install-safe entries must not need installed deps or built dist.
    expect([...PREINSTALL_SCRIPT_ENTRYPOINTS].sort()).toEqual(
      [...EXPECTED_PREINSTALL_SCRIPT_ENTRYPOINTS].sort(),
    );
    // Post-build maintenance entries still obey the same single-file guard.
    expect([...MAINTENANCE_SCRIPT_ENTRYPOINTS].sort()).toEqual(
      [...EXPECTED_MAINTENANCE_SCRIPT_ENTRYPOINTS].sort(),
    );
    const overlap = PREINSTALL_SCRIPT_ENTRYPOINTS.filter((entry) =>
      (MAINTENANCE_SCRIPT_ENTRYPOINTS as readonly string[]).includes(entry),
    );
    expect(overlap).toEqual([]);
    expect([...PREINSTALL_SCRIPT_ENTRYPOINTS, ...MAINTENANCE_SCRIPT_ENTRYPOINTS].sort()).toEqual(
      [...EXPECTED_SCRIPT_ENTRYPOINTS].sort(),
    );
  });

  it("points every node scripts/ entry at an existing file", () => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const paths = preinstallScriptPaths(manifest.scripts ?? {});

    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => !existsSync(join(repoRoot, path)))).toEqual([]);
  });

  it("refuses to write the canonical OpenViking docs URI", () => {
    const scriptPath = join(repoRoot, "scripts/refresh-openviking-index.sh");
    const source = readFileSync(scriptPath, "utf8");

    // Seeded proof (a): the destructive restore lane is gone, not just renamed.
    expect(source).not.toContain("--restore-docs");
    expect(source).not.toContain("restore_docs_from_git");
    expect(source).toContain("set -euo pipefail");

    // Every write invocation must be guarded and must never name the canonical
    // docs URI; only the read-only `ov export` may read that URI.
    const writeInvocations = source
      .split("\n")
      .filter((line) => /\bov\s+(add-resource|write)\b/u.test(line));
    expect(writeInvocations.length).toBeGreaterThan(0);
    for (const line of writeInvocations) {
      expect(line).not.toContain("CANONICAL_DOCS_URI");
    }
    expect(source).not.toMatch(/\bov\s+import\b/u);

    const restoreRun = spawnSync("bash", [scriptPath, "--restore-docs"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(restoreRun.status).toBe(2);
    expect(restoreRun.stderr).toContain("unknown argument: --restore-docs");

    // Seeded proof (b): the guard itself rejects any attempt to target the
    // canonical docs URI, so reintroducing a write path fails closed.
    const guardRun = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; guard_not_docs ./packages/x "$2"',
        "_",
        scriptPath,
        "viking://resources/trailstep/docs",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(guardRun.status).toBe(1);
    expect(guardRun.stderr).toContain("REFUSING TO WRITE");

    const docsSourceRun = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; guard_not_docs ./docs "$2"',
        "_",
        scriptPath,
        "viking://resources/trailstep/packages/x",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(docsSourceRun.status).toBe(1);
    expect(docsSourceRun.stderr).toContain("REFUSING TO SYNC");
  });
});

const scriptPath = join(repoRoot, "scripts/check-lockfile-sync.ts");

const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function lockfile(settings: string, overrides?: string): string {
  return [
    "lockfileVersion: '9.0'",
    "",
    "settings:",
    ...settings.split("\n").map((line) => `  ${line}`),
    "",
    ...(overrides === undefined
      ? []
      : ["overrides:", ...overrides.split("\n").map((line) => `  ${line}`), ""]),
    "importers:",
    "",
    "  .:",
    "    devDependencies:",
    "      left-pad:",
    "        specifier: ^1.0.0",
    "        version: 1.3.0",
    "",
  ].join("\n");
}

function fixture(files: {
  readonly lockfile?: string;
  readonly workspace?: string;
  readonly npmrc?: string;
}): string {
  const root = mkdtempSync(join(tmpdir(), "trailstep-lockfile-sync-"));
  createdRoots.push(root);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture-root",
      private: true,
      devDependencies: { "left-pad": "^1.0.0" },
    }),
    "utf8",
  );
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    files.lockfile ?? lockfile("autoInstallPeers: true\nexcludeLinksFromLockfile: false"),
    "utf8",
  );
  if (files.workspace !== undefined) {
    writeFileSync(join(root, "pnpm-workspace.yaml"), files.workspace, "utf8");
  }
  if (files.npmrc !== undefined) {
    writeFileSync(join(root, ".npmrc"), files.npmrc, "utf8");
  }
  return root;
}

function runCheck(root: string) {
  return spawnSync(process.execPath, [scriptPath], { cwd: root, encoding: "utf8" });
}

describe("check-lockfile-sync settings", () => {
  it("prints clean-tree and --lockfile-only fix guidance for manifest drift", () => {
    const root = fixture({});
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "fixture-root",
        private: true,
        devDependencies: { "left-pad": "^2.0.0" },
      }),
      "utf8",
    );

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("devDependencies > left-pad specifier mismatch");
    expect(result.stderr).toContain("pnpm install --lockfile-only");
    expect(result.stderr).toContain("CLEAN tree");
    expect(result.stderr).toContain("pnpm install --frozen-lockfile");
  });

  it("accepts a lockfile whose settings match the pnpm defaults", () => {
    const root = fixture({});

    const result = runCheck(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("in sync with all workspace manifests and settings");
  });

  it("fails on a lockfile settings-only drift even when importers match", () => {
    const root = fixture({
      lockfile: lockfile("autoInstallPeers: false\nexcludeLinksFromLockfile: false"),
    });

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("settings > autoInstallPeers mismatch");
    expect(result.stderr).toContain("lockfile: false, expected: true from pnpm default");
  });

  it("compares a declared pnpm-workspace.yaml setting against the lockfile", () => {
    const agreed = fixture({
      lockfile: lockfile("autoInstallPeers: false\nexcludeLinksFromLockfile: false"),
      workspace: "packages: []\nautoInstallPeers: false\n",
    });
    expect(runCheck(agreed).status).toBe(0);

    const drifted = fixture({
      lockfile: lockfile("autoInstallPeers: true\nexcludeLinksFromLockfile: false"),
      workspace: "packages: []\nautoInstallPeers: false\n",
    });
    const result = runCheck(drifted);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("expected: false from pnpm-workspace.yaml");
  });

  it("still reads legacy .npmrc settings and reports them as the disagreement source", () => {
    const root = fixture({
      lockfile: lockfile("autoInstallPeers: true\nexcludeLinksFromLockfile: false"),
      npmrc: "auto-install-peers=false\n",
    });

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("expected: false from .npmrc");
  });
});

describe("check-lockfile-sync overrides", () => {
  const WORKSPACE_WITH_OVERRIDES = "packages: []\noverrides:\n  esbuild: 0.28.1\n";

  it("accepts a lockfile whose overrides match pnpm-workspace.yaml", () => {
    const root = fixture({
      lockfile: lockfile(
        "autoInstallPeers: true\nexcludeLinksFromLockfile: false",
        "esbuild: 0.28.1",
      ),
      workspace: WORKSPACE_WITH_OVERRIDES,
    });

    const result = runCheck(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("in sync with all workspace manifests and settings");
  });

  it("fails on an overrides value drift even when importers and settings match", () => {
    const root = fixture({
      lockfile: lockfile(
        "autoInstallPeers: true\nexcludeLinksFromLockfile: false",
        "esbuild: 0.27.0",
      ),
      workspace: WORKSPACE_WITH_OVERRIDES,
    });

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "overrides > esbuild mismatch (lockfile: 0.27.0, expected: 0.28.1 from pnpm-workspace.yaml)",
    );
  });

  it("fails when a declared override is missing from the lockfile", () => {
    const root = fixture({
      lockfile: lockfile("autoInstallPeers: true\nexcludeLinksFromLockfile: false"),
      workspace: WORKSPACE_WITH_OVERRIDES,
    });

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "overrides > esbuild is declared (0.28.1) but missing from the lockfile",
    );
  });

  it("fails when the lockfile records an override the workspace does not declare", () => {
    const root = fixture({
      lockfile: lockfile(
        "autoInstallPeers: true\nexcludeLinksFromLockfile: false",
        "left-pad: 1.3.0",
      ),
      workspace: "packages: []\n",
    });

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "overrides > left-pad is recorded (1.3.0) but not declared in pnpm-workspace.yaml",
    );
  });
});

describe("refresh-openviking-index script mode", () => {
  it("is tracked executable so direct invocation matches OPENVIKING.md", () => {
    const result = spawnSync("git", ["ls-files", "-s", "scripts/refresh-openviking-index.sh"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\s+/u)[0]).toBe("100755");
  });
});
