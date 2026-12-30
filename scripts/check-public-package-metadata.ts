import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import type { ArchInventoryApi } from "./arch-inventory.js";

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

const expectedRepository = {
  type: "git",
  url: "git+ssh://git@github.com/chily-john/trailstep.git",
};

const depFields = ["dependencies", "devDependencies", "peerDependencies"] as const;

type Manifest = {
  name: string;
  version?: string;
  private?: boolean;
  license?: string;
  scripts?: Record<string, string>;
  repository?: { type?: string; url?: string };
  bugs?: { url?: string };
  homepage?: string;
  publishConfig?: { access?: string };
  files?: string[];
  main?: string;
  types?: string;
  exports?: Record<string, { import?: string; types?: string }>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

function readJson<T = Manifest>(root: string, path: string): T {
  return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

function assertFile(root: string, path: string): void {
  assert.ok(existsSync(join(root, path)), `Expected ${path} to exist`);
}

function expectedCaretPeerRange(
  manifestByName: Map<string, Manifest>,
  packageName: string,
): string {
  const version = manifestByName.get(packageName)?.version;
  assert.equal(typeof version, "string", `${packageName} must declare a version`);
  const declaredVersion = version ?? "";
  const [stableVersion = declaredVersion] = declaredVersion.split("-");
  assert.match(stableVersion, /^\d+\.\d+\.\d+$/u, `${packageName} must declare a stable version`);
  return `^${stableVersion}`;
}

function assertNoPostinstallScripts(packageManifests: Manifest[]): void {
  for (const manifest of packageManifests) {
    assert.equal(
      manifest.scripts?.postinstall,
      undefined,
      `${manifest.name} must not define a postinstall prompt`,
    );
  }
}

function assertPublicNpmMetadata(root: string, manifest: Manifest, packagePath: string): void {
  assertPublicPackageVersion(manifest);
  assert.equal(manifest.license, "Apache-2.0", `${manifest.name} must use Apache-2.0`);
  assert.deepEqual(
    manifest.repository,
    expectedRepository,
    `${manifest.name} must expose repository metadata`,
  );
  assert.equal(
    manifest.bugs?.url,
    "https://github.com/chily-john/trailstep/issues",
    `${manifest.name} must expose bugs metadata`,
  );
  assert.equal(
    manifest.homepage,
    "https://github.com/chily-john/trailstep#readme",
    `${manifest.name} must expose homepage metadata`,
  );
  assert.equal(
    manifest.publishConfig?.access,
    "public",
    `${manifest.name} must publish with public access`,
  );
  const files = manifest.files;
  assert.ok(Array.isArray(files), `${manifest.name} must declare explicit files`);
  assert.ok(files.includes("dist"), `${manifest.name} must publish dist`);
  assert.ok(files.includes("README.md"), `${manifest.name} must publish README.md`);
  assert.ok(files.includes("LICENSE"), `${manifest.name} must publish LICENSE`);
  assert.equal(manifest.main, "./dist/index.js", `${manifest.name} must declare main`);
  assert.equal(manifest.types, "./dist/index.d.ts", `${manifest.name} must declare types`);
  assert.equal(
    manifest.exports?.["."]?.import,
    "./dist/index.js",
    `${manifest.name} must export ESM`,
  );
  assert.equal(
    manifest.exports?.["."]?.types,
    "./dist/index.d.ts",
    `${manifest.name} must export types`,
  );

  assertFile(root, posix.join(packagePath, "README.md"));
  assertFile(root, posix.join(packagePath, "LICENSE"));
}

function assertPublicPackageVersion(manifest: Manifest): void {
  const version = manifest.version;
  assert.equal(typeof version, "string", `${manifest.name} must declare a version`);
  const declaredVersion = version ?? "";
  assert.match(
    declaredVersion,
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u,
    `${manifest.name} must declare a semver-compatible version`,
  );
  assert.notEqual(declaredVersion, "0.0.0", `${manifest.name} must not publish as 0.0.0`);
}

/**
 * Package-name contract for a release workspace package. Engine packages keep
 * the @trailstep scope, mountain packages move to @mountain except the
 * explicitly transitional legacy name (deprecated create-flows alias).
 */
const LEGACY_RELEASE_PACKAGE_NAMES: Readonly<Record<string, string>> = {
  "mountain/flows": "@mountain/flows",
  "mountain/create-flows": "@trailstep/create-flows",
};

function expectedReleasePackageName(directory: string): string {
  const legacy = LEGACY_RELEASE_PACKAGE_NAMES[directory];
  if (legacy !== undefined) {
    return legacy;
  }
  const root = directory.split("/")[0] ?? directory;
  if (root === "engine") {
    return `@trailstep/${basename(directory)}`;
  }
  if (root === "mountain") {
    return `@mountain/${basename(directory)}`;
  }
  return `@trailstep/${basename(directory)}`;
}

function packageDirectoryPath(root: string, packageDirectory: string): string {
  const resolved = resolve(root, packageDirectory);
  const relativePath = relative(root, resolved).split(sep).join("/");
  if (
    relativePath === "" ||
    relativePath === "." ||
    relativePath.startsWith("../") ||
    relativePath === ".." ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`--package ${packageDirectory} must name a package directory inside ${root}`);
  }
  return relativePath;
}

/**
 * Single-package mode: validates one public package's manifest metadata and
 * required README/LICENSE files with the same assertions the workspace-wide
 * default mode uses, without requiring the rest of the workspace to be present.
 */
function verifyPublicPackageMetadataForPackage(root: string, packageDirectory: string): void {
  const packagePath = packageDirectoryPath(root, packageDirectory);
  const manifest = readJson<Manifest>(root, posix.join(packagePath, "package.json"));
  assert.equal(
    manifest.name,
    expectedReleasePackageName(packagePath),
    `${packagePath}/package.json must name ${expectedReleasePackageName(packagePath)}`,
  );
  assert.notEqual(manifest.private, true, `${manifest.name} must be a public package`);
  assertPublicNpmMetadata(root, manifest, packagePath);
}

function verifyPublicPackageMetadata(root: string): void {
  const rootPackage = readJson<Manifest>(root, "package.json");
  const changesetConfig = readJson<{ ignore?: string[] }>(root, ".changeset/config.json");
  const discovered = inventoryModule.discoverProjectRoots(root);

  // A workspace member that cannot be enumerated is an unlisted package, not a
  // silently skipped one: the inventory reader is the only package list.
  assert.deepEqual(
    discovered.unavailableRoots,
    [],
    `workspace roots must be enumerable: ${JSON.stringify(discovered.unavailableRoots)}`,
  );

  const workspacePackages = discovered.packages.filter((pkg) => pkg.path !== ".");
  const publishablePackages = workspacePackages.filter((pkg) => pkg.private !== true);
  assert.ok(
    publishablePackages.length > 0,
    "workspace must contain at least one publishable package",
  );

  // A release root is any top-level workspace directory that holds at least
  // one publishable package. Private packages in that root still carry the
  // release naming and Changesets-ignore contract; a root with no publishable
  // packages is out of scope for publish metadata.
  const releaseRoots = new Set(
    publishablePackages.map((pkg) => pkg.path.split("/")[0] ?? pkg.path),
  );
  const releasePackages = workspacePackages.filter((pkg) =>
    releaseRoots.has(pkg.path.split("/")[0] ?? pkg.path),
  );
  assert.ok(releasePackages.length > 0, "release roots must contain at least one package");

  const releaseManifests = releasePackages.map((pkg) =>
    readJson<Manifest>(root, `${pkg.path}/package.json`),
  );
  const manifestByName = new Map(releaseManifests.map((manifest) => [manifest.name, manifest]));

  for (const pkg of releasePackages) {
    const manifest = readJson<Manifest>(root, `${pkg.path}/package.json`);
    assert.equal(
      manifest.name,
      expectedReleasePackageName(pkg.path),
      `${pkg.path}/package.json must name ${expectedReleasePackageName(pkg.path)}`,
    );
  }

  assertNoPostinstallScripts([rootPackage, ...releaseManifests]);

  const unpublishedPackageNames = releasePackages
    .filter((pkg) => pkg.private === true)
    .map((pkg) => pkg.name)
    .sort();

  for (const pkg of publishablePackages) {
    const manifest = manifestByName.get(pkg.name);
    assert.ok(manifest, `${pkg.name} manifest must exist`);
    assertPublicNpmMetadata(root, manifest, pkg.path);
  }

  for (const packageName of unpublishedPackageNames) {
    const manifest = manifestByName.get(packageName);
    assert.ok(manifest, `${packageName} manifest must exist`);
    assert.equal(manifest.private, true, `${packageName} must be private`);
    assert.ok(
      changesetConfig.ignore?.includes(packageName),
      `${packageName} must be ignored by Changesets`,
    );
  }

  assert.equal(
    manifestByName.get("@trailstep/authoring")?.dependencies?.["@trailstep/core"],
    "workspace:*",
    "@trailstep/authoring must keep @trailstep/core as a workspace dependency",
  );
  assert.equal(
    manifestByName.get("@trailstep/authoring")?.peerDependencies?.["@trailstep/core"],
    expectedCaretPeerRange(manifestByName, "@trailstep/core"),
    "@trailstep/authoring must declare peer compatibility with the current @trailstep/core version",
  );
  assert.equal(
    manifestByName.get("@trailstep/cli")?.dependencies?.["@trailstep/core"],
    "workspace:*",
    "@trailstep/cli must keep @trailstep/core as a workspace dependency",
  );
  assert.equal(
    manifestByName.get("@trailstep/cli")?.peerDependencies?.["@trailstep/core"],
    expectedCaretPeerRange(manifestByName, "@trailstep/core"),
    "@trailstep/cli must declare peer compatibility with the current @trailstep/core version",
  );
  assert.equal(
    manifestByName.get("@mountain/flows")?.dependencies?.["@trailstep/authoring"],
    "workspace:^",
    "@mountain/flows must keep @trailstep/authoring as a cross-layer workspace dependency",
  );
  assert.equal(
    manifestByName.get("@mountain/flows")?.peerDependencies?.["@trailstep/authoring"],
    expectedCaretPeerRange(manifestByName, "@trailstep/authoring"),
    "@mountain/flows must declare peer compatibility with the current @trailstep/authoring version",
  );
  assert.equal(
    manifestByName.get("@trailstep/create-flows")?.dependencies?.["@mountain/flows"],
    "workspace:^",
    "@trailstep/create-flows deprecated alias must depend on @mountain/flows across layers",
  );
  for (const skillDirectory of ["trailstep-skill", "trailstep-authoring-skill"]) {
    assert.ok(
      manifestByName.get("@trailstep/cli")?.files?.includes(skillDirectory),
      `@trailstep/cli must include ${skillDirectory} in published files`,
    );
  }

  for (const depField of depFields) {
    for (const [depName, depRange] of Object.entries(rootPackage[depField] ?? {})) {
      if (depName.startsWith("@trailstep/")) {
        assert.equal(
          depRange,
          "workspace:*",
          `root ${depField}[${depName}] must be workspace:* so version bumps never desync pnpm-lock.yaml from package.json (run pnpm install after any manifest change)`,
        );
      }
      if (depName.startsWith("@mountain/")) {
        assert.equal(
          depRange,
          "workspace:^",
          `root ${depField}[${depName}] must be workspace:^ across the layer boundary so published ranges are real`,
        );
      }
    }
  }
}

function parseArgs(argv: readonly string[]): { readonly packageDirectory?: string } {
  let packageDirectory: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    if (argument === "--package") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new Error("--package requires a package directory path.");
      }
      packageDirectory = value;
      index += 1;
      continue;
    }
    if (argument.startsWith("--package=")) {
      const value = argument.slice("--package=".length);
      if (value === "") {
        throw new Error("--package requires a package directory path.");
      }
      packageDirectory = value;
      continue;
    }
    throw new Error(`unknown argument "${argument}".`);
  }
  return packageDirectory === undefined ? {} : { packageDirectory };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isMainModule()) {
  try {
    const { packageDirectory } = parseArgs(process.argv.slice(2));
    const root = process.cwd();
    if (packageDirectory === undefined) {
      verifyPublicPackageMetadata(root);
      console.log("Public package metadata verified.");
    } else {
      verifyPublicPackageMetadataForPackage(root, packageDirectory);
      console.log(`Public package metadata verified for ${packageDirectory}.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
