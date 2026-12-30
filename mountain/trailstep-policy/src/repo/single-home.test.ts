import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot, workspacePackageDirectories } from "./root.js";

/**
 * Adoption proofs for the p2 single-home work orders:
 * - W5: `scripts/arch-inventory.ts` is the one workspace package reader, and
 *   `check-public-package-metadata.ts` checks a package the old list missed.
 * - W6: the `.trailstep/.gitignore` body is defined once in core and never
 *   copied into a test-kit mirror.
 */

const repoRoot = findRepoRoot();

const CHECK_PUBLIC_PACKAGE_METADATA_SCRIPT = join(
  repoRoot,
  "scripts",
  "check-public-package-metadata.ts",
);

/** Run the real script against a fixture root (behavioral, no test-only export). */
function runCheckPublicPackageMetadata(root: string, args: readonly string[] = []): string {
  try {
    execFileSync(process.execPath, [CHECK_PUBLIC_PACKAGE_METADATA_SCRIPT, ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return "";
  } catch (error) {
    const failed = error as { readonly stderr?: string; readonly stdout?: string };
    return `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
  }
}

function runCheckPublicPackageMetadataOutput(root: string, args: readonly string[] = []) {
  return spawnSync(process.execPath, [CHECK_PUBLIC_PACKAGE_METADATA_SCRIPT, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

async function workspaceFixture(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-inventory-proof-"));
  createdRoots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

function publicManifest(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name,
    version: "1.2.3",
    license: "Apache-2.0",
    repository: {
      type: "git",
      url: "git+ssh://git@github.com/chily-john/trailstep.git",
    },
    bugs: { url: "https://github.com/chily-john/trailstep/issues" },
    homepage: "https://github.com/chily-john/trailstep#readme",
    publishConfig: { access: "public" },
    files: ["dist", "README.md", "LICENSE"],
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } },
    ...extra,
  });
}

function releaseRootFiles(rootManifestName: string): Record<string, string> {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: rootManifestName, private: true }),
  };
  const packages: Record<string, Record<string, unknown>> = {
    authoring: {
      dependencies: { "@trailstep/core": "workspace:*" },
      peerDependencies: { "@trailstep/core": "^1.2.3" },
    },
    core: {},
    cli: {
      dependencies: { "@trailstep/core": "workspace:*" },
      peerDependencies: { "@trailstep/core": "^1.2.3" },
      files: ["dist", "README.md", "LICENSE", "trailstep-skill", "trailstep-authoring-skill"],
    },
    "create-flows": {
      dependencies: { "@trailstep/authoring": "workspace:*" },
      peerDependencies: { "@trailstep/authoring": "^1.2.3" },
    },
  };
  for (const [directory, extra] of Object.entries(packages)) {
    files[`packages/${directory}/package.json`] = publicManifest(`@trailstep/${directory}`, extra);
    files[`packages/${directory}/README.md`] = "readme\n";
    files[`packages/${directory}/LICENSE`] = "license\n";
  }
  return files;
}

const FIXTURE_ROOT_MANIFEST = JSON.stringify({ name: "fixture-root", private: true });
const FIXTURE_CHANGESET_CONFIG = JSON.stringify({ ignore: [] });
const FIXTURE_WORKSPACE = 'packages:\n  - "packages/*"\n';

describe("W5 single repository inventory reader", () => {
  it("discovers and checks a workspace package that was absent from the old hardcoded list", async () => {
    const root = await workspaceFixture({
      "package.json": FIXTURE_ROOT_MANIFEST,
      ".changeset/config.json": FIXTURE_CHANGESET_CONFIG,
      "pnpm-workspace.yaml": FIXTURE_WORKSPACE,
      "packages/new-provider/package.json": JSON.stringify({
        name: "@trailstep/new-provider",
        version: "1.2.3",
      }),
    });

    expect(runCheckPublicPackageMetadata(root)).toMatch(
      /@trailstep\/new-provider must use Apache-2\.0/u,
    );
  });

  it("checks a package under a new top-level workspace root instead of escaping metadata readiness", async () => {
    const root = await workspaceFixture({
      ...releaseRootFiles("fixture-root"),
      ".changeset/config.json": FIXTURE_CHANGESET_CONFIG,
      "pnpm-workspace.yaml": 'packages: ["packages/*", "tools/*"]\n',
      "tools/new-provider/package.json": publicManifest("@trailstep/new-provider", {
        license: "MIT",
      }),
    });

    expect(runCheckPublicPackageMetadata(root)).toMatch(
      /@trailstep\/new-provider must use Apache-2\.0/u,
    );
  });

  it("fails closed when a workspace package is unlisted (no enumerable manifest)", async () => {
    const root = await workspaceFixture({
      "package.json": FIXTURE_ROOT_MANIFEST,
      ".changeset/config.json": FIXTURE_CHANGESET_CONFIG,
      "pnpm-workspace.yaml": FIXTURE_WORKSPACE,
      "packages/unlisted/README.md": "not a package manifest\n",
    });

    expect(runCheckPublicPackageMetadata(root)).toMatch(/workspace roots must be enumerable/u);
  });

  it("validates one public package in --package mode without needing the rest of the workspace", async () => {
    const root = await workspaceFixture({
      "mountain/flows/package.json": publicManifest("@mountain/flows"),
      "mountain/flows/README.md": "readme\n",
      "mountain/flows/LICENSE": "license\n",
    });

    const result = runCheckPublicPackageMetadataOutput(root, ["--package", "mountain/flows"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Public package metadata verified for mountain/flows.");
  });

  it("fails --package mode on metadata drift and rejects paths outside the root", async () => {
    const root = await workspaceFixture({
      "mountain/flows/package.json": publicManifest("@mountain/flows", { license: "MIT" }),
      "mountain/flows/README.md": "readme\n",
      "mountain/flows/LICENSE": "license\n",
    });

    const drift = runCheckPublicPackageMetadataOutput(root, ["--package", "mountain/flows"]);
    expect(drift.status).toBe(1);
    expect(drift.stderr).toContain("@mountain/flows must use Apache-2.0");

    const escaped = runCheckPublicPackageMetadataOutput(root, ["--package", "../escape"]);
    expect(escaped.status).toBe(1);
    expect(escaped.stderr).toContain("must name a package directory inside");

    const missingValue = runCheckPublicPackageMetadataOutput(root, ["--package"]);
    expect(missingValue.status).toBe(1);
    expect(missingValue.stderr).toContain("--package requires a package directory path");
  });
});

const GITIGNORE_FIRST_LINE = [
  "# Generated by TrailStep.",
  "Run artifacts and machine-local config are not source.",
].join(" ");
const GITIGNORE_OWNER = "engine/core/src/internal/run-store/artifacts/create-run-directory.ts";

interface SourceFile {
  readonly path: string;
  readonly source: string;
}

function collectTypeScriptFiles(directory: string): SourceFile[] {
  if (!existsSync(join(repoRoot, directory))) {
    return [];
  }
  return readdirSync(join(repoRoot, directory), { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".turbo") {
      return [];
    }
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      return collectTypeScriptFiles(path);
    }
    if (!entry.name.endsWith(".ts")) {
      return [];
    }
    return [{ path, source: readFileSync(join(repoRoot, path), "utf8") }];
  });
}

function gitignoreBodyHits(files: readonly SourceFile[]): string[] {
  return files
    .filter((file) => file.source.includes(GITIGNORE_FIRST_LINE))
    .map((file) => file.path)
    .sort();
}

describe("W6 single test-kit home", () => {
  it("copies the .trailstep/.gitignore body in exactly one owner module", () => {
    const files = [...workspacePackageDirectories(repoRoot), "scripts"].flatMap((root) =>
      collectTypeScriptFiles(root),
    );

    expect(files.length).toBeGreaterThan(0);
    expect(gitignoreBodyHits(files)).toEqual([GITIGNORE_OWNER]);
  });

  it("seeded proof: the literal scan rejects a copied gitignore body", () => {
    const seeded: SourceFile[] = [
      {
        path: "packages/example/src/sandbox.ts",
        source: `const mirror = "${GITIGNORE_FIRST_LINE}";`,
      },
    ];

    expect(gitignoreBodyHits(seeded)).toEqual(["packages/example/src/sandbox.ts"]);
  });
});

describe("workspace layout single source seeded proofs", () => {
  it("rejects local-artifact files in a package under a new top-level workspace root", async () => {
    const root = await workspaceFixture({
      "package.json": JSON.stringify({ name: "fixture-root", private: true }),
      ".gitignore": readFileSync(join(repoRoot, ".gitignore"), "utf8"),
      "pnpm-workspace.yaml": 'packages: ["packages/*", "tools/*"]\n',
      "packages/ok/package.json": JSON.stringify({ name: "@trailstep/ok", files: ["dist"] }),
      "tools/bad/package.json": JSON.stringify({
        name: "@trailstep/bad",
        files: [".trailstep/leak"],
      }),
      "engine/cli/trailstep-skill/SKILL.md": "skill\n",
      "engine/cli/trailstep-authoring-skill/SKILL.md": "skill\n",
      ".trailstep/.gitignore": "",
      ".trailstep/config.json": "{}\n",
    });
    execFileSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
    const script = join(repoRoot, "scripts", "check-local-artifact-ignore.ts");
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "tools/bad/package.json files must not include local artifact path .trailstep/leak",
    );
  });

  it("derives refresh sync targets from the workspace declaration for a new root", async () => {
    const fixtureFiles: Record<string, string> = {
      "AGENTS.md": "# fixture\n",
      "scripts/refresh-openviking-index.sh": readFileSync(
        join(repoRoot, "scripts/refresh-openviking-index.sh"),
        "utf8",
      ),
      "scripts/arch-inventory.ts": readFileSync(
        join(repoRoot, "scripts/arch-inventory.ts"),
        "utf8",
      ),
      "mountain/arch/src/workspace/root.ts": readFileSync(
        join(repoRoot, "mountain/arch/src/workspace/root.ts"),
        "utf8",
      ),
      "pnpm-workspace.yaml": 'packages: ["packages/*", "tools/*"]\n',
      "packages/ok/package.json": JSON.stringify({ name: "@trailstep/ok" }),
      "tools/new-package/package.json": JSON.stringify({ name: "@trailstep/new-package" }),
      "bin/ov": "#!/usr/bin/env bash\nexit 0\n",
    };
    const root = await workspaceFixture(fixtureFiles);
    chmodSync(join(root, "bin", "ov"), 0o755);
    const result = spawnSync(
      "bash",
      [join(root, "scripts", "refresh-openviking-index.sh"), "--dry-run"],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}` },
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "syncing ./packages/ok -> viking://resources/trailstep/packages/ok",
    );
    expect(result.stdout).toContain(
      "syncing ./tools/new-package -> viking://resources/trailstep/tools/new-package",
    );
  });

  it("keeps production scripts and tooling free of a second hardcoded workspace-root list", () => {
    const productionScripts = readdirSync(join(repoRoot, "scripts"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => ({
        path: `scripts/${name}`,
        source: readFileSync(join(repoRoot, "scripts", name), "utf8"),
      }));
    const shell = {
      path: "scripts/refresh-openviking-index.sh",
      source: readFileSync(join(repoRoot, "scripts", "refresh-openviking-index.sh"), "utf8"),
    };
    const tooling = [...workspacePackageDirectories(repoRoot)]
      .flatMap((directory) => collectTypeScriptFiles(directory))
      .filter((file) => !file.path.includes(".test.") && !file.path.includes("/fixtures/"));
    const forbidden = [
      /readdirSync\(\s*(?:join\([^,]+,\s*)?["'](?:packages|factory)["']/u,
      /listDirectories\(\s*["'](?:packages|factory)["']/u,
      /startsWith\(\s*["'](?:packages|factory)\//u,
      /\bfor\s+\w+\s+in\s+(?:packages|factory)\/\*/u,
    ];
    const hits = [...productionScripts, shell, ...tooling].flatMap((file) =>
      forbidden
        .filter((pattern) => pattern.test(file.source))
        .map((pattern) => `${file.path}: ${pattern}`),
    );

    expect(hits).toEqual([]);
  });
});
