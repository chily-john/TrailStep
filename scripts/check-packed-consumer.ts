import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
// workspace: protocol, proves the one-way engine/trailleap/mountain dependency
// direction on the packed manifests, and imports the published workflow/core
// surfaces from the consumer. Run after `pnpm build`.

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
  timeout: 30_000,
}).trim();

const CLI_TIMEOUT_MS = 120_000;
const COMMAND_TIMEOUT_MS = 120_000;
const INSTALL_TIMEOUT_MS = 300_000;

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

type Manifest = {
  name?: string;
  private?: boolean;
  version?: string;
  main?: string;
  types?: string;
  bin?: string | Record<string, string>;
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

const ROOT_ORDER = ["engine", "trailleap", "mountain"] as const;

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
      timeout: COMMAND_TIMEOUT_MS,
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
        !name.startsWith("@mountain/") && !name.startsWith("@trailleap/"),
        `engine package ${pkg.name} must not depend on ${name} (one-way direction)`,
      );
    }
  }
  if (rootLayer === "trailleap") {
    for (const name of Object.keys(production)) {
      assert.ok(
        !name.startsWith("@mountain/"),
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

function assertPackedArchRuleModuleConsumer(consumer: string): void {
  const archRoot = join(consumer, "node_modules", "@mountain", "arch");
  const archManifest = readJson(join(archRoot, "package.json"));
  const bin =
    typeof archManifest.bin === "string" ? archManifest.bin : archManifest.bin?.["mountain-arch"];
  assert.ok(
    typeof bin === "string",
    "@mountain/arch installed manifest must declare the mountain-arch bin",
  );
  const cliPath = join(archRoot, bin);
  assert.ok(existsSync(cliPath), `@mountain/arch installed bin ${bin} is missing`);

  const project = join(consumer, "arch-rule-consumer");
  mkdirSync(join(project, ".mountain"), { recursive: true });
  mkdirSync(join(project, "src", "core", "owner"), { recursive: true });
  writeFileSync(
    join(project, "package.json"),
    '{"name":"arch-rule-consumer","private":true,"type":"module"}\n',
    "utf8",
  );
  writeFileSync(
    join(project, "tsconfig.json"),
    '{"compilerOptions":{},"include":["src/**/*.ts"]}\n',
    "utf8",
  );
  writeFileSync(
    join(project, "src", "core", "owner", "owner.ts"),
    "export const owner = 1;\n",
    "utf8",
  );
  writeFileSync(
    join(project, "src", "core", "consumer.ts"),
    `import { owner } from ${JSON.stringify("./owner/owner.js")};\nexport const consumer = owner;\n`,
    "utf8",
  );
  writeFileSync(
    join(project, ".mountain", "arch.manifest.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        trees: [{ id: "app", root: "." }],
        ruleModules: ["rules.mjs", "src/rules.ts"],
        rules: {
          "R-js": {
            severity: "strict",
            anchor: "R-js | packed helper import",
            fix: "Apply the packed js fix.",
            scope: { include: ["src/core/consumer.ts"] },
          },
          "R-ts": {
            severity: "report",
            anchor: "R-ts | packed helper import",
            fix: "Apply the packed ts fix.",
            scope: { include: ["src/core/owner/**"] },
          },
        },
        ruleOrder: ["R-js", "R-ts"],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  writeFileSync(
    join(project, "rules.mjs"),
    [
      'import { createDiagnostic, defineRuleModule, defineRuleModules } from "@mountain/arch";',
      "",
      "const rule = defineRuleModule({",
      '  id: "R-js",',
      '  appliesTo: "per-tree",',
      "  run: (_graph, manifest) => [",
      '    createDiagnostic(manifest, "R-js", {',
      '      file: "src/core/consumer.ts",',
      "      line: 1,",
      "      column: 1,",
      '      target: "packed helper",',
      '      message: "R-js packed finding",',
      "    }),",
      "  ],",
      "});",
      "",
      "export const rules = defineRuleModules([rule]);",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(project, "src", "rules-helper.ts"),
    'export const packedRuleMessage = "R-ts packed finding";\n',
    "utf8",
  );
  const packedHelperSpecifier = "./rules-helper.js";
  // Fixture import for the packed TS rule module, composed at runtime so the
  // pre-install scanner does not read this fixture as an import of this script.
  const packedHelperImport = `import { packedRuleMessage } from ${JSON.stringify(packedHelperSpecifier)};`;
  writeFileSync(
    join(project, "src", "rules.ts"),
    [
      'import { createDiagnostic, defineRuleModule, type RuleModule } from "@mountain/arch";',
      packedHelperImport,
      "",
      "const rule: RuleModule = defineRuleModule({",
      '  id: "R-ts",',
      '  appliesTo: "per-tree",',
      "  run: (_graph, manifest) => [",
      '    createDiagnostic(manifest, "R-ts", {',
      '      file: "src/core/owner/owner.ts" as string,',
      "      line: 1,",
      "      column: 1,",
      '      target: "packed helper",',
      "      message: packedRuleMessage,",
      "    }),",
      "  ],",
      "});",
      "",
      "export const rules: readonly RuleModule[] = [rule];",
      "",
    ].join("\n"),
    "utf8",
  );

  const result = spawnSync(process.execPath, [cliPath, "--root", project, "--check", "--json"], {
    cwd: project,
    encoding: "utf8",
    timeout: CLI_TIMEOUT_MS,
  });
  const childFailure = [
    result.error === undefined ? "" : result.error.message,
    result.signal === null ? "" : `signal ${result.signal}`,
    result.stderr === "" ? "" : result.stderr,
    result.stdout === "" ? "" : result.stdout,
  ]
    .filter((part) => part !== "")
    .join("\n");
  assert.equal(
    result.error,
    undefined,
    `mountain-arch bin failed or exceeded the ${CLI_TIMEOUT_MS}ms timeout: ${childFailure}`,
  );
  assert.equal(
    result.signal,
    null,
    `mountain-arch bin was terminated by signal ${String(result.signal)}: ${childFailure}`,
  );
  assert.equal(
    result.status,
    1,
    `mountain-arch bin should exit 1 on the strict packed rule module: ${childFailure}`,
  );
  assert.equal(result.stderr, "", `mountain-arch bin wrote stderr: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout) as {
    diagnostics: {
      rule: string;
      severity: string;
      file: string;
      fix: string;
      anchor: string;
      set: string;
      message: string;
    }[];
  };
  const jsDiagnostic = parsed.diagnostics.find((diagnostic) => diagnostic.rule === "R-js");
  assert.deepEqual(
    jsDiagnostic === undefined
      ? null
      : {
          severity: jsDiagnostic.severity,
          file: jsDiagnostic.file,
          message: jsDiagnostic.message,
          fix: jsDiagnostic.fix,
          anchor: jsDiagnostic.anchor,
          set: jsDiagnostic.set,
        },
    {
      severity: "strict",
      file: "src/core/consumer.ts",
      message: "R-js packed finding",
      fix: "Apply the packed js fix.",
      anchor: "R-js | packed helper import",
      set: "hard",
    },
    "packed JS rule module importing @mountain/arch helpers must run",
  );
  const tsDiagnostic = parsed.diagnostics.find((diagnostic) => diagnostic.rule === "R-ts");
  assert.deepEqual(
    tsDiagnostic === undefined
      ? null
      : {
          severity: tsDiagnostic.severity,
          file: tsDiagnostic.file,
          message: tsDiagnostic.message,
          fix: tsDiagnostic.fix,
          anchor: tsDiagnostic.anchor,
          set: tsDiagnostic.set,
        },
    {
      severity: "report",
      file: "src/core/owner/owner.ts",
      message: "R-ts packed finding",
      fix: "Apply the packed ts fix.",
      anchor: "R-ts | packed helper import",
      set: "report",
    },
    "packed TypeScript rule module importing @mountain/arch helpers must run",
  );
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
      'const flows = await import("@mountain/flows");',
      'const alias = await import("@trailstep/create-flows");',
      'const subAgents = await import("@trailstep/sub-agents");',
      'const arch = await import("@mountain/arch");',
      'const policy = await import("@mountain/policy");',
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
    timeout: INSTALL_TIMEOUT_MS,
  });

  assertInstalledFromTarballs(consumer, packages);
  const scriptPath = writeConsumerScript(consumer);
  execFileSync(process.execPath, [scriptPath], {
    cwd: consumer,
    encoding: "utf8",
    timeout: CLI_TIMEOUT_MS,
  });
  assertPackedArchRuleModuleConsumer(consumer);
  console.log(`Packed-tarball consumer chain verified (${packages.length} packages).`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
