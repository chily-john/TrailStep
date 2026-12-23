import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ArchInventoryApi } from "./arch-inventory.js";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

type PublicPackage = { name: string; directory: string; requiredFiles?: readonly string[] };

type Manifest = {
  name?: string;
  private?: boolean;
  scripts?: Record<string, string>;
  files?: string[];
  main?: string;
  types?: string;
  bin?: Record<string, string>;
};

type PackResult = { name: string; files?: { path: string }[] };

const packCommand =
  process.platform === "win32"
    ? { command: "cmd.exe", args: ["/d", "/s", "/c", "pnpm pack --dry-run --json"] }
    : { command: "pnpm", args: ["pack", "--dry-run", "--json"] };

const requiredFilesByPackage = new Map<string, readonly string[]>([
  ["@trailstep/cli", ["trailstep-skill/SKILL.md", "trailstep-authoring-skill/SKILL.md"]],
]);

function discoverPublicPackages(): PublicPackage[] {
  const discovered = inventoryModule.discoverProjectRoots(root);
  assert.deepEqual(
    discovered.unavailableRoots,
    [],
    `workspace roots must be enumerable: ${JSON.stringify(discovered.unavailableRoots)}`,
  );
  return discovered.packages
    .filter((pkg) => pkg.path !== "." && !pkg.private)
    .map((pkg) => {
      const requiredFiles = requiredFilesByPackage.get(pkg.name);
      return {
        name: pkg.name,
        directory: pkg.path,
        ...(requiredFiles === undefined ? {} : { requiredFiles }),
      };
    })
    .sort((left, right) => left.directory.localeCompare(right.directory));
}
const forbiddenPackedPathPatterns = [
  { label: ".trailstep", pattern: /^\.trailstep(?:\/|$)/u },
  { label: ".claude", pattern: /^\.claude(?:\/|$)/u },
  { label: "agent/skills", pattern: /^agent\/skills(?:\/|$)/u },
  { label: "skills-lock", pattern: /^skills-lock(?:\.json)?$/u },
  { label: "node_modules", pattern: /(?:^|\/)node_modules(?:\/|$)/u },
  { label: "turbo cache", pattern: /(?:^|\/)\.turbo(?:\/|$)/u },
];

// Any `coverage` path segment is test/tool output, except the real
// `@mountain/arch` source module that compiles to `dist/arch/coverage/coverage.*`.
// Keeping the exception to that exact path prevents arbitrary nested coverage
// directories from leaking into a published tarball.
const coveragePathSegment = /(?:^|\/)coverage(?:\/|$)/u;
const intendedCoverageModule =
  /^dist\/arch\/coverage\/coverage(?:\.js|\.d\.ts|\.js\.map|\.d\.ts\.map)$/u;

function assertCoverageGuardSamples(): void {
  for (const allowed of [
    "dist/arch/coverage/coverage.js",
    "dist/arch/coverage/coverage.d.ts",
    "dist/arch/coverage/coverage.js.map",
    "dist/arch/coverage/coverage.d.ts.map",
  ]) {
    assert.ok(intendedCoverageModule.test(allowed), `intended coverage module allowed: ${allowed}`);
  }
  for (const forbidden of [
    "coverage/index.html",
    "dist/coverage/index.js",
    "dist/arch/coverage/report.js",
    "dist/arch/coverage/nested/coverage/index.js",
    "other/dist/arch/coverage/coverage.js",
  ]) {
    assert.ok(
      coveragePathSegment.test(forbidden) && !intendedCoverageModule.test(forbidden),
      `nested or non-module coverage path must stay rejected: ${forbidden}`,
    );
  }
}
assertCoverageGuardSamples();

// The generic checker/policy packages are repository-agnostic. Their packed
// dist must contain only modules compiled from current src and no repository
// strings or TrailStep rule vocabulary from stale build output.
const GENERIC_PACKAGE_NAMES = new Set(["@mountain/arch", "@mountain/policy"]);
const GENERIC_DIST_FORBIDDEN = [
  /trailstep/iu,
  /factory-arch/u,
  /\.trailstep/u,
  /(?<!\.)mountain\/(?:flows|sub-agents|arch|trailstep-policy)/u,
  /engine\/(?:core|cli|authoring|dashboard|trailtest|mcp|provider-[a-z]+)/u,
  /create-flows/iu,
  /report-trees/iu,
  /cli-tree/iu,
  /core-trees/iu,
  /factory\//u,
  /packages\/core/u,
  /\bcore pilot\b/iu,
  /\bpath-resolution\b/u,
  /\bconfig-write\b/u,
  /\bterminal-state\b/u,
  /\battempt-accounting\b/u,
  /\bschema-version\b/u,
  /\brun-identity\b/u,
  /\brunStatePath\b/u,
  /\bbranchStatePath\b/u,
  /\bdefaultRunsRoot\b/u,
  /\bmutateConfigScopes?\b/u,
  /\bisLifecycleReopenEvent\b/u,
  /\bselectCurrentLifecycleCycle\b/u,
  /\battemptBudget\b/u,
  /\bRUN_STATE_SCHEMA_VERSION\b/u,
  /\bvalidateRunIdentifier\b/u,
];
const GENERIC_DIST_MODULE = /^dist\/(.+)\.(?:d\.ts\.map|d\.ts|js\.map|js)$/u;

function assertGenericDistContents(pkg: PublicPackage, files: ReadonlySet<string>): void {
  if (!GENERIC_PACKAGE_NAMES.has(pkg.name)) return;
  for (const filePath of files) {
    if (!filePath.startsWith("dist/")) continue;
    const module = GENERIC_DIST_MODULE.exec(filePath);
    assert.ok(
      module !== null,
      `${pkg.name} packed file "${filePath}" is not a compiled module from dist`,
    );
    const sourceBase = module?.[1] ?? "";
    assert.ok(
      existsSync(join(root, pkg.directory, "src", `${sourceBase}.ts`)),
      `${pkg.name} packed file "${filePath}" has no current source module src/${sourceBase}.ts`,
    );
    const content = readFileSync(join(root, pkg.directory, filePath), "utf8");
    for (const pattern of GENERIC_DIST_FORBIDDEN) {
      assert.ok(
        !pattern.test(content),
        `${pkg.name} packed file "${filePath}" contains forbidden repository text ${pattern}`,
      );
    }
  }
}

function readJson(path: string): Manifest {
  return JSON.parse(readFileSync(join(root, path), "utf8")) as Manifest;
}

function assertRootCommand(): void {
  const rootManifest = readJson("package.json");
  assert.equal(
    rootManifest.scripts?.["pack:public:dry-run"],
    "node scripts/pack-public-packages.ts",
    "root package.json must expose pack:public:dry-run",
  );
}

function assertExplicitPackageSet(publicPackages: readonly PublicPackage[]): void {
  assert.ok(publicPackages.length > 0, "workspace must contain a public package to pack");
  assert.equal(
    new Set(publicPackages.map((pkg) => pkg.name)).size,
    publicPackages.length,
    "public package names must be unique",
  );
  assert.equal(
    new Set(publicPackages.map((pkg) => pkg.directory)).size,
    publicPackages.length,
    "public package directories must be unique",
  );

  for (const pkg of publicPackages) {
    assert.notEqual(
      pkg.directory,
      ".",
      `${pkg.name} must be a workspace package root, not the repository root`,
    );
    assert.notEqual(
      readJson(`${pkg.directory}/package.json`).private,
      true,
      `${pkg.name} must be publishable, not private`,
    );
  }
}

function assertPackageManifest(pkg: PublicPackage): Manifest {
  const manifest = readJson(`${pkg.directory}/package.json`);
  assert.equal(manifest.name, pkg.name, `${pkg.directory} must be ${pkg.name}`);
  assert.notEqual(manifest.private, true, `${pkg.name} must be publishable, not private`);
  const files = manifest.files;
  assert.ok(Array.isArray(files), `${pkg.name} must declare explicit files`);
  assert.ok(files.includes("dist"), `${pkg.name} must include dist in files`);
  assert.ok(files.includes("README.md"), `${pkg.name} must include README.md in files`);
  assert.ok(files.includes("LICENSE"), `${pkg.name} must include LICENSE in files`);

  assertBuiltEntry(pkg, manifest.main, "main");
  assertBuiltEntry(pkg, manifest.types, "types");
  for (const [binName, binPath] of Object.entries(manifest.bin ?? {})) {
    assertBuiltEntry(pkg, binPath, `bin ${binName}`);
  }

  return manifest;
}

function assertBuiltEntry(
  pkg: PublicPackage,
  manifestPath: string | undefined,
  label: string,
): void {
  if (manifestPath === undefined) {
    return;
  }
  const normalized = normalizePackagePath(manifestPath) as string;
  assert.ok(
    normalized.startsWith("dist/"),
    `${pkg.name} ${label} must point at a dist runtime entry`,
  );
  void pkg;
  void label;
}

function packDryRun(pkg: PublicPackage): PackResult {
  const stdout = execFileSync(packCommand.command, packCommand.args, {
    cwd: join(root, pkg.directory),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = parsePackJson(stdout);
  const [packResult] = Array.isArray(parsed) ? parsed : [parsed];
  assert.ok(packResult, `${pkg.name} npm pack --dry-run returned no package data`);
  return packResult as PackResult;
}

function parsePackJson(stdout: string): unknown {
  const lines = stdout.trim().split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const candidate = lines.slice(index).join("\n").trim();
    if (!candidate.startsWith("{") && !candidate.startsWith("[")) {
      continue;
    }
    try {
      return JSON.parse(candidate);
    } catch {}
  }

  assert.fail(`pnpm pack --dry-run --json did not emit parseable JSON:\n${stdout}`);
}

function assertPackedContents(
  pkg: PublicPackage,
  manifest: Manifest,
  packResult: PackResult,
): void {
  assert.equal(packResult.name, pkg.name, `${pkg.name} dry-run packed the wrong package`);
  const files = new Set(
    (packResult.files ?? [])
      .map((file) => normalizePackagePath(file.path))
      .filter((path): path is string => Boolean(path)),
  );

  for (const requiredFile of [
    "README.md",
    "LICENSE",
    "package.json",
    normalizePackagePath(manifest.main),
    normalizePackagePath(manifest.types),
    ...Object.values(manifest.bin ?? {}).map(normalizePackagePath),
    ...(pkg.requiredFiles ?? []),
  ].filter((path): path is string => Boolean(path))) {
    assert.ok(files.has(requiredFile), `${pkg.name} packed contents must include ${requiredFile}`);
  }

  for (const filePath of files) {
    for (const { label, pattern } of forbiddenPackedPathPatterns) {
      assert.ok(
        !pattern.test(filePath),
        `${pkg.name} tarball must not include ${label}: ${filePath}`,
      );
    }
    if (coveragePathSegment.test(filePath)) {
      const allowed = pkg.name === "@mountain/arch" && intendedCoverageModule.test(filePath);
      assert.ok(allowed, `${pkg.name} tarball must not include coverage output: ${filePath}`);
    }
  }
  assertGenericDistContents(pkg, files);
}

function normalizePackagePath(path: string | undefined): string | undefined {
  return path
    ?.replace(/\\/gu, "/")
    .replace(/^\.\//u, "")
    .replace(/^package\//u, "");
}

assertRootCommand();
const publicPackages = discoverPublicPackages();
assertExplicitPackageSet(publicPackages);

for (const pkg of publicPackages) {
  const manifest = assertPackageManifest(pkg);
  const packResult = packDryRun(pkg);
  assertPackedContents(pkg, manifest, packResult);
  console.log(`Verified npm pack dry-run for ${pkg.name}.`);
}

console.log("Public package pack dry-runs verified.");
