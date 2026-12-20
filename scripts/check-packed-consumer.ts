import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

import type { ArchInventoryApi } from "./arch-inventory.js";

// Packed-tarball consumer proof for the three-root layout. It packs every
// public workspace package, installs the tarballs into a disposable consumer
// (never workspace links), verifies no packed manifest still carries a
// workspace: protocol, proves the one-way engine/trailleap/mountains dependency
// direction on the packed manifests, and imports the published workflow/core
// surfaces from the consumer. Run after `pnpm build`.

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

type Manifest = {
  name?: string;
  private?: boolean;
  version?: string;
  main?: string;
  types?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

type PublicPackage = {
  readonly name: string;
  readonly version: string;
  readonly directory: string;
  readonly manifest: Manifest;
};

const ROOT_ORDER = ["engine", "trailleap", "mountains"] as const;

function readJson(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

function layerOf(directory: string): number {
  const index = (ROOT_ORDER as readonly string[]).indexOf(directory.split("/")[0] ?? "");
  return index === -1 ? ROOT_ORDER.length : index;
}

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
      const manifest = readJson(join(root, pkg.path, "package.json"));
      assert.equal(manifest.name, pkg.name, `${pkg.path}/package.json must be ${pkg.name}`);
      const version = manifest.version;
      if (typeof version !== "string") {
        throw new Error(`${pkg.name} must declare a version`);
      }
      assert.equal(manifest.private, undefined, `${pkg.name} must be publishable`);
      const main = manifest.main;
      assert.ok(main !== undefined, `${pkg.name} must declare main`);
      assert.ok(
        existsSync(join(root, pkg.path, main)),
        `${pkg.name} main ${main} is missing; run \`pnpm build\` first`,
      );
      return { name: pkg.name, version, directory: pkg.path, manifest };
    })
    .sort((left, right) => {
      const layer = layerOf(left.directory) - layerOf(right.directory);
      return layer !== 0 ? layer : left.directory.localeCompare(right.directory);
    });
}

function packAll(
  packages: readonly PublicPackage[],
  tarballDirectory: string,
): Map<string, string> {
  const tarballs = new Map<string, string>();
  for (const pkg of packages) {
    const before = new Set(readdirSync(tarballDirectory));
    execFileSync("pnpm", ["pack", "--pack-destination", tarballDirectory], {
      cwd: join(root, pkg.directory),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const created = readdirSync(tarballDirectory).filter(
      (name) => name.endsWith(".tgz") && !before.has(name),
    );
    assert.equal(created.length, 1, `${pkg.name} pack produced ${created.length} tarballs`);
    const tarball = join(tarballDirectory, created[0] ?? "");
    assert.ok(existsSync(tarball), `${pkg.name} tarball was not written`);
    tarballs.set(pkg.name, tarball);
  }
  return tarballs;
}

function fileSpec(tarball: string): string {
  return pathToFileURL(tarball).href;
}

function assertNoWorkspaceProtocols(pkg: PublicPackage, manifest: Manifest): void {
  for (const field of [
    "dependencies",
    "peerDependencies",
    "devDependencies",
    "optionalDependencies",
  ] as const) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      assert.ok(
        !range.startsWith("workspace:"),
        `${pkg.name} packed ${field} ${name} still uses ${JSON.stringify(range)}`,
      );
    }
  }
}

function assertDirection(pkg: PublicPackage, manifest: Manifest): void {
  const rootLayer = pkg.directory.split("/")[0] ?? "";
  const production = {
    ...(manifest.dependencies ?? {}),
    ...(manifest.peerDependencies ?? {}),
  };
  if (rootLayer === "engine") {
    for (const name of Object.keys(production)) {
      assert.ok(
        !name.startsWith("@mountains/") && !name.startsWith("@trailleap/"),
        `engine package ${pkg.name} must not depend on ${name} (one-way direction)`,
      );
    }
  }
  if (rootLayer === "trailleap") {
    for (const name of Object.keys(production)) {
      assert.ok(
        !name.startsWith("@mountains/"),
        `trailleap package ${pkg.name} must not depend on ${name} (one-way direction)`,
      );
    }
  }
}

function assertInstalledFromTarballs(consumer: string, packages: readonly PublicPackage[]): void {
  const nodeModules = realpathSync(join(consumer, "node_modules"));
  for (const pkg of packages) {
    const installed = join(nodeModules, ...pkg.name.split("/"));
    assert.ok(existsSync(installed), `${pkg.name} was not installed in the consumer`);
    if (lstatSync(installed).isSymbolicLink()) {
      const target = realpathSync(installed);
      assert.ok(
        !target.startsWith(`${root}${sep}`),
        `${pkg.name} is linked back to the workspace (${relative(root, target)})`,
      );
    }
    const installedManifest = readJson(join(installed, "package.json"));
    assert.equal(installedManifest.name, pkg.name);
    assert.equal(installedManifest.version, pkg.version);
    assertNoWorkspaceProtocols(pkg, installedManifest);
    assertDirection(pkg, installedManifest);
  }
}

function writeConsumerScript(consumer: string): string {
  const scriptPath = join(consumer, "consumer-check.mjs");
  writeFileSync(
    scriptPath,
    [
      'import assert from "node:assert/strict";',
      "",
      'const core = await import("@trailstep/core");',
      'const authoring = await import("@trailstep/authoring");',
      'const trailtest = await import("@trailstep/trailtest");',
      'const flows = await import("@mountains/flows");',
      'const alias = await import("@trailstep/create-flows");',
      'const subAgents = await import("@trailstep/sub-agents");',
      'const arch = await import("@mountains/arch");',
      'const policy = await import("@mountains/policy");',
      "",
      'assert.equal(typeof authoring.step, "function");',
      'assert.equal(typeof authoring.done, "function");',
      'assert.equal(typeof core.runWorkflow, "function");',
      'assert.equal(typeof trailtest.tmpProject, "function");',
      "assert.ok(subAgents.delegate !== undefined);",
      'assert.equal(flows.architectureCharter.id, "architecture-charter");',
      'assert.equal(flows.grillItAway.id, "grill-it-away");',
      'assert.equal(flows.takeItAway.id, "take-it-away");',
      'assert.equal(alias.architectureCharter.id, "architecture-charter");',
      'assert.equal(alias.grillItAway.id, "grill-it-away");',
      'assert.equal(alias.takeItAway.id, "take-it-away");',
      'assert.equal(typeof arch.runArchCheck, "function");',
      'assert.equal(typeof arch.runCli, "function");',
      'assert.equal(typeof policy.loadArchRegistry, "function");',
      'assert.equal(typeof policy.DEFAULT_RULE_PACK, "object");',
      "",
      "for (const specifier of [",
      '  "@trailstep/cli",',
      '  "@trailstep/mcp",',
      '  "@trailstep/provider-claude",',
      '  "@trailstep/provider-codex",',
      '  "@trailstep/provider-gemini",',
      '  "@trailstep/provider-pi",',
      "]) {",
      "  const url = import.meta.resolve(specifier);",
      "  assert.ok(url.startsWith('file://' + process.cwd()), specifier + ' resolved outside the consumer: ' + url);",
      "}",
      'console.log("packed consumer import/resolve proof passed");',
      "",
    ].join("\n"),
    "utf8",
  );
  return scriptPath;
}

const packages = discoverPublicPackages();
const temp = mkdtempSync(join(tmpdir(), "trailstep-packed-consumer-"));
try {
  const tarballsDir = join(temp, "tarballs");
  const consumer = join(temp, "consumer");
  mkdirSync(tarballsDir, { recursive: true });
  mkdirSync(consumer, { recursive: true });

  const tarballs = packAll(packages, tarballsDir);
  const dependencies = Object.fromEntries(
    packages.map((pkg) => [pkg.name, fileSpec(tarballs.get(pkg.name) ?? "")]),
  );
  writeFileSync(
    join(consumer, "package.json"),
    `${JSON.stringify(
      {
        name: "trailstep-packed-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const overrideLines = Object.entries(dependencies).map(
    ([name, range]) => `  ${JSON.stringify(name)}: ${JSON.stringify(range)}`,
  );
  writeFileSync(
    join(consumer, "pnpm-workspace.yaml"),
    `overrides:\n${overrideLines.join("\n")}\n`,
    "utf8",
  );

  execFileSync("pnpm", ["install", "--ignore-scripts", "--no-frozen-lockfile"], {
    cwd: consumer,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  assertInstalledFromTarballs(consumer, packages);
  const scriptPath = writeConsumerScript(consumer);
  execFileSync(process.execPath, [scriptPath], { cwd: consumer, encoding: "utf8" });
  console.log(`Packed-tarball consumer chain verified (${packages.length} packages).`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
