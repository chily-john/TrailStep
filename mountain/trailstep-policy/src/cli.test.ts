import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ArchReport,
  ArchReportPaths,
  DeadCodeCliOptions,
  GitResult,
  GitRunner,
} from "@mountain/arch";
import {
  type ArchGraph,
  type ArchManifest,
  type ArchRegistry,
  type ArchTree,
  buildFixtureGraph,
  buildScorecard,
  buildTreeScorecard,
  type CliDeps,
  type CliIo,
  createDiagnostic,
  createRepoRuleContext,
  createRuleRegistry,
  type EngineLanguageAdapter,
  FIXTURE_MANIFEST,
  isEntrypoint,
  measurePlacement,
  RULE_FIXTURES,
  runCli,
  runPackageRule,
  runRepoRules,
  runRules,
  treeManifest,
} from "@mountain/arch";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROMPT_ARTIFACT_PATH,
  renderPrompt,
  renderSkill,
  SKILL_ARTIFACT_PATH,
  writePrompt,
  writeSkill,
} from "./artifacts/artifacts.js";
import { TRAILSTEP_RULES } from "./rules/rules.js";
import { CORE_TREE, manifest } from "./trailstep-manifest.js";

const OWNER_MODULE =
  'import { writeFile } from "node:fs/promises";\nexport interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  void writeFile("owner.json", "{}");\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n';

const BASE_TREE = {
  "src/json/json.ts": "export const json = 1;\n",
  "src/contracts/contracts.ts": "export const contracts = 1;\n",
  "src/contracts/owner/owner.ts": OWNER_MODULE,
  "src/contracts/owner/private.ts": "export const privateValue = 1;\n",
  "src/authoring/authoring.ts": "export const authoring = 1;\n",
  "src/authoring/consumer.ts":
    'import { createOwner } from "../contracts/owner/owner.js";\nexport const consumer = createOwner();\n',
} as const;

const REACH_IN_TREE = {
  ...BASE_TREE,
  "src/authoring/consumer.ts":
    'import { privateValue } from "../contracts/owner/private.js";\nexport const consumer = privateValue;\n',
} as const;

const MISSING_IMPORT_TREE = {
  ...BASE_TREE,
  "src/authoring/broken.ts":
    'import { missing } from "./does-not-exist.js";\nexport const broken = missing;\n',
} as const;

/** A tree-declared `.svelte` component adapter (PF9 S2). */
const SVELTE_COMPONENT_ADAPTERS: readonly EngineLanguageAdapter[] = [
  { id: "svelte", extension: ".svelte", role: "component", parser: "script-block" },
];

/** A tree-declared path-only adapter for non-TS source inventory. */
const PATH_ONLY_ADAPTERS: readonly EngineLanguageAdapter[] = [
  { id: "python", extension: ".py", role: "path-only" },
];

/** A source importing a component, and the component importing a TS owner. */
const COMPONENT_TREE = {
  ...BASE_TREE,
  "src/guard/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
  "src/guard/App.svelte":
    '<script lang="ts">\nimport { owner } from "../contracts/owner/owner.js";\nvoid owner;\n</script>\n\n<main>{owner}</main>\n',
} as const;

/** 13 direct files + one subfolder put `src/runtime` over the G5 gate (12). */
const RUNTIME_DEBT_FILES: Record<string, string> = {};
for (let index = 1; index <= 13; index += 1) {
  RUNTIME_DEBT_FILES[`src/runtime/a${index}.ts`] = `export const a${index} = ${index};\n`;
}

/**
 * A deliberately red tree: `src/runtime` is over the G5 gate, `src/runtime/
 * clean` has V-6 debt, and `src/json`/`src/contracts` form a G1 group cycle.
 * The clean files used by the probes live inside that debt and must not block.
 */
const DEBT_TREE = {
  ...RUNTIME_DEBT_FILES,
  "src/runtime/clean/harmless.ts": "export const harmless = 1;\n",
  "src/json/json.ts":
    'import { contracts } from "../contracts/contracts.js";\nexport const json = contracts;\n',
  "src/json/clean-file.ts": "export const cleanFile = 1;\n",
  "src/contracts/contracts.ts":
    'import { json } from "../json/json.js";\nexport const contracts = json;\n',
  "src/contracts/owner/owner.ts": OWNER_MODULE,
  "src/contracts/owner/private.ts": "export const privateValue = 1;\n",
  "src/authoring/authoring.ts": "export const authoring = 1;\n",
} as const;

const DEBT_REACH_IN_TREE = {
  ...DEBT_TREE,
  "src/authoring/consumer.ts":
    'import { privateValue } from "../contracts/owner/private.js";\nexport const consumer = privateValue;\n',
} as const;

const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const dispose of cleanup.splice(0)) {
    dispose();
  }
});

function firstTree(report: ArchReport): ArchReport["trees"][number] {
  const tree = report.trees[0];
  if (tree === undefined) {
    throw new Error("the fixture report has no tree");
  }
  return tree;
}

interface Harness {
  readonly report: ArchReport;
  readonly repoRoot: string;
  readonly deps: (options: {
    git?: GitRunner;
    repoRoot?: string;
    env?: CliDeps["env"];
    validateManifest?: CliDeps["validateManifest"];
  }) => CliDeps;
  readonly stdout: () => string;
  readonly stderr: () => string;
}

interface HarnessOptions {
  /** The fixture tree's gate; block is the default (the core-like baseline). */
  readonly gate?: "block" | "report";
  /** The fixture tree's root; the empty root makes every fixture path a match. */
  readonly root?: string;
  readonly sourceOutOfScope?: ArchRegistry["sourceOutOfScope"];
  readonly coverageExemptions?: ArchRegistry["coverageExemptions"];
  /** Overrides the fixture tree's test-file convention (A3 per-tree scoping). */
  readonly testSuffix?: string;
  /** Tree-declared adapters (PF9); absent keeps the fixture TS-only. */
  readonly adapters?: readonly EngineLanguageAdapter[];
  /** Tree-relative reasoned exclusions. */
  readonly exclude?: ArchTree["exclude"];
  /** Overrides the fixture manifest facts table (N-5 probes). */
  readonly facts?: typeof FIXTURE_MANIFEST.facts;
  /** Declared package model; absent keeps the synthetic fixture tree-only. */
  readonly packageModel?: ArchRegistry["packageModel"];
}

function harness(files: Readonly<Record<string, string>>, options: HarnessOptions = {}): Harness {
  const policy =
    options.facts === undefined ? FIXTURE_MANIFEST : { ...FIXTURE_MANIFEST, facts: options.facts };
  const fixture = buildFixtureGraph(
    options.adapters === undefined ? { files } : { files, adapters: options.adapters },
    policy,
  );
  cleanup.push(fixture.cleanup);
  const diagnostics = runRules(fixture.graph, policy);
  const info = {
    id: "fixture",
    layer: "fixture",
    gate: options.gate ?? "block",
    root: options.root ?? "",
  } as const;
  const treeScorecard = buildTreeScorecard(fixture.graph, policy, diagnostics, info);
  // The fixture project root is the tree root, so the changed-mode mapping can
  // resolve `src/...` files without a fake workspace layout. The registry is a
  // fixture registry, not the real one, and the harness stubs coverage.
  const fixtureTree = {
    ...CORE_TREE,
    ...info,
    tsconfig: "tsconfig.json",
    include: [],
    exclude: options.exclude ?? [],
    ...(options.adapters === undefined ? {} : { adapters: options.adapters }),
    conventions:
      options.testSuffix === undefined
        ? CORE_TREE.conventions
        : { ...CORE_TREE.conventions, testSuffix: options.testSuffix },
  };
  const registry: ArchRegistry = {
    ...manifest,
    // The fixture registry is synthetic and tree-only unless a test declares a
    // package model; consumer rule-module loading is proved through the generic
    // launcher tests, not this harness.
    packageModel: options.packageModel,
    ruleModules: [],
    trees: [fixtureTree],
    coverageExemptions: options.coverageExemptions ?? [],
    sourceOutOfScope: options.sourceOutOfScope ?? [],
  };
  const report: ArchReport = {
    trees: [
      {
        tree: fixtureTree,
        graph: fixture.graph,
        diagnostics,
        scorecard: treeScorecard,
        placement: measurePlacement(fixture.graph, policy),
      },
    ],
    packages: { diagnostics: [] },
    scorecard: buildScorecard(policy, [treeScorecard]),
  };
  let out = "";
  let err = "";
  const io: CliIo = {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    cwd: fixture.projectRoot,
  };
  return {
    report,
    repoRoot: fixture.projectRoot,
    deps: (options) => ({
      io,
      repoRoot: options.repoRoot ?? fixture.projectRoot,
      env: options.env,
      git: options.git,
      report: () => report,
      registry,
      loadPolicy: () => ({ trees: registry.trees, registry }),
      validateManifest: options.validateManifest ?? (() => {}),
      artifactWriters: {
        renderSkill: (registry, target) => writeSkill(registry, target),
        renderPrompt: (registry, target) => writePrompt(registry, target),
        skillArtifactPath: SKILL_ARTIFACT_PATH,
        promptArtifactPath: PROMPT_ARTIFACT_PATH,
      },
      // The fixture root is not a workspace; coverage is unit-tested separately
      // against purpose-built temp trees.
      coverage: () => [],
    }),
    stdout: () => out,
    stderr: () => err,
  };
}

interface PackageGitFixture {
  /** Repo-relative package root. */
  readonly root: string;
  readonly name: string;
  readonly layer: string;
  readonly dependencies?: readonly string[];
  readonly devDependencies?: readonly string[];
  readonly source: string;
}

/** Writes a real two-package workspace; G9 reads its package.json files. */
function packageWorkspace(
  packages: readonly PackageGitFixture[],
  treeLayers: readonly string[],
): {
  readonly root: string;
  readonly registry: ArchRegistry;
  readonly filesByTree: ReadonlyMap<string, readonly string[]>;
} {
  const root = mkdtempSync(path.join(tmpdir(), "arch-g9-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const filesByTree = new Map<string, readonly string[]>();
  const trees = packages.map((pkg): ArchTree => {
    mkdirSync(path.join(root, pkg.root, "src"), { recursive: true });
    writeFileSync(
      path.join(root, pkg.root, "package.json"),
      `${JSON.stringify(
        {
          name: pkg.name,
          dependencies: Object.fromEntries(
            (pkg.dependencies ?? []).map((dependency) => [dependency, "workspace:*"]),
          ),
          devDependencies: Object.fromEntries(
            (pkg.devDependencies ?? []).map((dependency) => [dependency, "workspace:*"]),
          ),
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(
      path.join(root, pkg.root, "tsconfig.json"),
      '{"compilerOptions":{},"include":["src/**/*.ts"]}\n',
    );
    const sourcePath = `${pkg.root}/src/index.ts`;
    writeFileSync(path.join(root, pkg.root, "src", "index.ts"), pkg.source);
    const id = pkg.root.split("/")[1] ?? pkg.name;
    filesByTree.set(id, [sourcePath]);
    return {
      ...CORE_TREE,
      id,
      layer: pkg.layer,
      root: pkg.root,
      tsconfig: `${pkg.root}/tsconfig.json`,
      include: ["src/**/*.ts"],
      gate: "report",
      ranks: [],
      unrankedGroups: [],
      typeOnlyFamilies: [],
      contractFamilyRoots: [],
    };
  });
  return {
    root,
    registry: {
      ...manifest,
      packageModel: { packages: packages.map((pkg) => pkg.root) },
      ruleModules: [],
      treeLayers,
      trees,
    } as ArchRegistry,
    filesByTree,
  };
}

/** A real G9 report; per-tree graphs stay empty because only G9 is under test. */
function realG9Report(
  filesByTree: ReadonlyMap<string, readonly string[]>,
): (paths: ArchReportPaths) => ArchReport {
  return (paths) => {
    const policy = paths.registry ?? manifest;
    const packages = { diagnostics: runPackageRule(policy, paths.repoRoot, policy) };
    const trees = paths.trees.map((tree) => {
      const files = filesByTree.get(tree.id) ?? [];
      const graph: ArchGraph = {
        projectRoot: paths.repoRoot,
        files: files.map((filePath) => ({
          path: filePath,
          language: "typescript",
          group: null,
          rank: null,
          layerIndex: null,
          targetGroup: null,
        })),
        edges: [],
        components: [],
        componentEdges: [],
        groups: [],
        recordedImports: [],
        resolutionErrors: [],
        parseErrors: [],
        stats: {
          files: files.length,
          edges: 0,
          valueEdges: 0,
          typeEdges: 0,
          recordedImports: 0,
          resolutionErrors: 0,
        },
      };
      return {
        tree,
        graph,
        diagnostics: [],
        scorecard: buildTreeScorecard(graph, treeManifest(policy, tree), [], tree),
        placement: measurePlacement(graph, treeManifest(policy, tree)),
      };
    });
    return {
      trees,
      packages,
      scorecard: buildScorecard(
        policy,
        trees.map((tree) => tree.scorecard),
        packages.diagnostics,
      ),
    };
  };
}

function commitPackageWorkspace(root: string): void {
  const git = (args: readonly string[]): void => {
    const result = spawnSync("git", [...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Arch Test",
        GIT_AUTHOR_EMAIL: "arch@example.test",
        GIT_COMMITTER_NAME: "Arch Test",
        GIT_COMMITTER_EMAIL: "arch@example.test",
      },
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
  };
  git(["init", "-q"]);
  git(["add", "-A"]);
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "initial"]);
}

/** A report carrying one seeded repo-level G9 finding at `file`. */
function withPackageFinding(test: Harness, file: string): ArchReport {
  const diagnostic = createDiagnostic(FIXTURE_MANIFEST, "G9", {
    file,
    line: 1,
    column: 1,
    target: "src/contracts/contracts.ts",
    message: "package-layer-upward: seeded fixture finding.",
  });
  return {
    ...test.report,
    packages: { diagnostics: [diagnostic] },
    scorecard: buildScorecard(
      FIXTURE_MANIFEST,
      test.report.trees.map((tree) => tree.scorecard),
      [diagnostic],
    ),
  };
}

function gitResult(stdout: string, ok = true): GitResult {
  return { ok, stdout, stderr: "" };
}

function fakeGit(handler: (command: string) => GitResult): GitRunner {
  return (args) => handler(args.join(" "));
}

function dirtyGit(touched: readonly string[]): GitRunner {
  const status = touched.map((file) => ` M ${file}\0`).join("");
  const diff = touched.map((file) => `M\0${file}\0`).join("");
  return fakeGit((command) => {
    if (command === "status --porcelain=v1 -z --untracked-files=normal") {
      return gitResult(status);
    }
    if (command === "diff --name-status -z HEAD --") {
      return gitResult(diff);
    }
    if (command === "ls-files --others --exclude-standard -z") {
      return gitResult("");
    }
    return gitResult(`unexpected: ${command}`, false);
  });
}

function cleanGit(): GitRunner {
  return fakeGit((command) => {
    if (command === "status --porcelain=v1 -z --untracked-files=normal") {
      return gitResult("");
    }
    if (command === "rev-parse --verify --quiet origin/main^{commit}") {
      return gitResult("base-sha\n");
    }
    if (command === "merge-base HEAD origin/main") {
      return gitResult("abcdef1234567890\n");
    }
    if (command === "diff --name-status -z abcdef1234567890...HEAD --") {
      return gitResult("");
    }
    return gitResult("", false);
  });
}

function explicitBaseGit(touched: readonly string[]): GitRunner {
  const diff = touched.map((file) => `M\0${file}\0`).join("");
  return fakeGit((command) => {
    if (command === "status --porcelain=v1 -z --untracked-files=normal") {
      return gitResult("");
    }
    if (command === "rev-parse --verify --quiet origin/main^{commit}") {
      return gitResult("base-sha\n");
    }
    if (command === "merge-base HEAD origin/main") {
      return gitResult("abcdef1234567890\n");
    }
    if (command === "diff --name-status -z abcdef1234567890...HEAD --") {
      return gitResult(diff);
    }
    return gitResult(`unexpected: ${command}`, false);
  });
}

const RATCHET_BASE_SHA = "abcdef1234567890abcdef1234567890abcdef12";
const RATCHET_HEAD_SHA = "1234567890abcdef1234567890abcdef12345678";

/**
 * The two-sha git contract the ratchet needs. `worktrees` collects the paths
 * `git worktree add` created so a test can prove the cleanup removed them.
 */
function ratchetGit(worktrees: string[]): GitRunner {
  return fakeGit((command) => {
    if (command.startsWith("rev-parse --verify --quiet ")) {
      return gitResult(`${RATCHET_BASE_SHA}\n`);
    }
    if (command === `merge-base HEAD ${RATCHET_BASE_SHA}`) {
      return gitResult(`${RATCHET_BASE_SHA}\n`);
    }
    if (command === "rev-parse HEAD") {
      return gitResult(`${RATCHET_HEAD_SHA}\n`);
    }
    if (command.startsWith("worktree add --detach --quiet ")) {
      const target = command.split(" ")[4] ?? "";
      mkdirSync(target, { recursive: true });
      writeFileSync(`${target}/base.ts`, "export const base = 1;\n");
      worktrees.push(target);
      return gitResult("");
    }
    if (command.startsWith("worktree remove --force ")) {
      return gitResult("");
    }
    return gitResult(`unexpected: ${command}`, false);
  });
}

/* The real-registry/G9 workspace cases below build or spawn against the whole
 * repository; they opt in to 120s explicitly because they are process-heavy. */
describe("architecture CLI", () => {
  it("prints help and exits 0", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--help"], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain("architecture gate");
    expect(test.stderr()).toBe("");
  });

  it("validates the manifest once against the repo root before any mode runs", () => {
    const test = harness(BASE_TREE);
    const calls: { registry: ArchRegistry; root: string }[] = [];
    const deps: CliDeps = {
      ...test.deps({}),
      validateManifest: (registry, root) => calls.push({ registry, root }),
    };

    expect(runCli(["--check", "--out", `${test.repoRoot}/validated.json`], deps)).toBe(0);
    expect(calls).toEqual([{ registry: deps.registry, root: test.repoRoot }]);
  });

  it("fails closed with exit 2 when manifest validation rejects", () => {
    const test = harness(BASE_TREE);
    let reported = false;
    const deps: CliDeps = {
      ...test.deps({}),
      validateManifest: () => {
        throw new Error("Architecture manifest is invalid (1 problem) against /repo:");
      },
      report: () => {
        reported = true;
        return test.report;
      },
    };

    expect(runCli(["--check"], deps)).toBe(2);
    expect(test.stderr()).toContain("Architecture manifest is invalid (1 problem)");
    expect(reported).toBe(false);
  });

  it("passes every tree to report and check, and only touched trees to changed", () => {
    const test = harness(BASE_TREE);
    const seen: string[][] = [];
    const deps: CliDeps = {
      ...test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }),
      report: (paths) => {
        seen.push(paths.trees.map((tree) => tree.id));
        return test.report;
      },
    };

    expect(runCli(["--report"], deps)).toBe(0);
    expect(runCli(["--check"], deps)).toBe(0);
    expect(runCli(["--changed"], deps)).toBe(0);
    expect(seen).toEqual([["fixture"], ["fixture"], ["fixture"]]);
  });

  it("check mode exits 0 on a clean tree and writes the scorecard", () => {
    const test = harness(BASE_TREE);
    const out = `${test.repoRoot}/check-scorecard.json`;

    expect(runCli(["--check", "--out", out], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain("Mode: check (blocking; exit 1 on a strict violation)");
    expect(test.stdout()).toContain("Total strict violations: 0");
    expect(test.stdout()).toContain(
      "Verdict: no strict violations in blocking tree(s) (fixture) — clean.",
    );
    expect(readFileSync(out, "utf8")).toContain('"schemaVersion": 3');
    // Tree-aware check: the artifact is honest from its own fields. Core's gate
    // is `block`, and no transitional marker exists.
    const written = JSON.parse(readFileSync(out, "utf8")) as {
      verdictMode?: string;
      trees: { gate: string; strictViolations: number }[];
    };
    expect(written.verdictMode).toBeUndefined();
    expect(Object.hasOwn(written, "verdictMode")).toBe(false);
    expect(written.trees[0]?.gate).toBe("block");
    expect(written.trees[0]?.strictViolations).toBe(0);
  });

  it("check mode exits 1 on a red tree and prints the full diagnostics", () => {
    const test = harness(REACH_IN_TREE);
    const out = `${test.repoRoot}/check-scorecard.json`;

    expect(runCli(["--check", "--out", out], test.deps({}))).toBe(1);
    expect(test.stdout()).toContain("Mode: check (blocking; exit 1 on a strict violation)");
    expect(test.stdout()).toContain("Total strict violations: 1");
    expect(test.stdout()).toContain("G8  src/authoring/consumer.ts:1");
    expect(test.stdout()).toContain(
      "Verdict: 1 strict violation(s) in blocking tree(s) (fixture) — blocking.",
    );
    expect(readFileSync(out, "utf8")).toContain('"schemaVersion": 3');
  });

  it("check --json emits a valid scorecard-plus-diagnostics object", () => {
    const test = harness(REACH_IN_TREE);
    const out = `${test.repoRoot}/check-scorecard.json`;

    expect(runCli(["--check", "--json", "--out", out], test.deps({}))).toBe(1);
    const parsed = JSON.parse(test.stdout()) as {
      scorecard: { schemaVersion: number; verdictMode?: string };
      diagnostics: { rule: string; file: string; set: string; treeId: string }[];
    };
    expect(parsed.scorecard.schemaVersion).toBe(3);
    expect(Object.hasOwn(parsed.scorecard, "verdictMode")).toBe(false);
    expect(parsed.diagnostics).toHaveLength(1);
    expect(parsed.diagnostics[0]).toMatchObject({
      rule: "G8",
      file: "src/authoring/consumer.ts",
      set: "hard",
      treeId: "fixture",
    });
  });

  it("check --sarif emits the same full diagnostics as SARIF", () => {
    const test = harness(REACH_IN_TREE);
    const out = `${test.repoRoot}/check-scorecard.json`;

    expect(runCli(["--check", "--sarif", "--out", out], test.deps({}))).toBe(1);
    const parsed = JSON.parse(test.stdout()) as {
      runs: {
        tool: { driver: { name: string } };
        results: { ruleId: string; level: string; properties?: { treeId?: string } }[];
      }[];
    };
    expect(parsed.runs[0]?.tool.driver.name).toBe("trailstep-arch");
    expect(parsed.runs[0]?.results).toEqual([
      expect.objectContaining({
        ruleId: "G8",
        level: "error",
        properties: { treeId: "fixture" },
      }),
    ]);
  });

  it("check mode blocks a repo-level G9 finding even when every tree is clean", () => {
    const test = harness(BASE_TREE);
    const report = withPackageFinding(test, "src/authoring/consumer.ts");
    const deps: CliDeps = { ...test.deps({}), report: () => report };
    const out = `${test.repoRoot}/check-packages.json`;

    expect(runCli(["--check", "--out", out], deps)).toBe(1);
    expect(test.stdout()).toContain("Packages (repo-level, not tree-scoped)");
    expect(test.stdout()).toContain("G9  src/authoring/consumer.ts:1");
    expect(test.stdout()).toContain("Verdict: 1 package-level violation(s) — blocking.");
    expect(JSON.parse(readFileSync(out, "utf8")).rules.G9.violations).toBe(1);
  });

  it("tags G9 as the packages namespace in check JSON and SARIF", () => {
    const test = harness(BASE_TREE);
    const report = withPackageFinding(test, "src/authoring/consumer.ts");
    const deps: CliDeps = { ...test.deps({}), report: () => report };

    expect(runCli(["--check", "--json"], deps)).toBe(1);
    const json = JSON.parse(test.stdout()) as {
      diagnostics: { rule: string; treeId: string }[];
    };
    expect(json.diagnostics).toEqual([expect.objectContaining({ rule: "G9", treeId: "packages" })]);

    const sarifRun = harness(BASE_TREE);
    expect(runCli(["--check", "--sarif"], { ...sarifRun.deps({}), report: () => report })).toBe(1);
    const sarif = JSON.parse(sarifRun.stdout()) as {
      runs: { results: { ruleId: string; properties?: { treeId?: string } }[] }[];
    };
    expect(sarif.runs[0]?.results).toEqual([
      expect.objectContaining({ ruleId: "G9", properties: { treeId: "packages" } }),
    ]);
  });

  it("drives a real G9 violation through check, changed and the packages namespace", () => {
    const workspace = packageWorkspace(
      [
        {
          root: "packages/low",
          name: "@fixture/low",
          layer: "runtime",
          dependencies: ["@fixture/high"],
          source: 'import type { High } from "@fixture/high";\nexport const value: High = 1;\n',
        },
        {
          root: "packages/high",
          name: "@fixture/high",
          layer: "products",
          source: "export type High = number;\n",
        },
      ],
      ["runtime", "products"],
    );
    commitPackageWorkspace(workspace.root);

    let out = "";
    let err = "";
    const deps: CliDeps = {
      io: {
        stdout: (text) => {
          out += text;
        },
        stderr: (text) => {
          err += text;
        },
        cwd: workspace.root,
      },
      repoRoot: workspace.root,
      registry: workspace.registry,
      validateManifest: () => {},
      coverage: () => [],
      report: realG9Report(workspace.filesByTree),
    };
    const scorecardPath = path.join(workspace.root, "scorecard.json");

    // --check: the declaration is the report site, aggregate count is real.
    expect(runCli(["--check", "--json", "--out", scorecardPath], deps)).toBe(1);
    const checked = JSON.parse(out) as {
      scorecard: { rules: Record<string, { violations: number }> };
      diagnostics: { rule: string; file: string; treeId: string }[];
    };
    expect(checked.scorecard.rules.G9?.violations).toBe(1);
    expect(checked.diagnostics).toEqual([
      expect.objectContaining({
        rule: "G9",
        file: "packages/low/package.json",
        treeId: "packages",
      }),
    ]);
    expect(err).toBe("");

    // --check --sarif carries the same repo-level namespace.
    out = "";
    expect(runCli(["--check", "--sarif"], deps)).toBe(1);
    const checkedSarif = JSON.parse(out) as {
      runs: { results: { ruleId: string; properties?: { treeId?: string } }[] }[];
    };
    expect(checkedSarif.runs[0]?.results).toEqual([
      expect.objectContaining({ ruleId: "G9", properties: { treeId: "packages" } }),
    ]);

    // --changed: touch the source import, NOT package.json. The declaration
    // still names the report site; the source origin is what makes it block.
    writeFileSync(
      path.join(workspace.root, "packages/low/src/index.ts"),
      'import type { High } from "@fixture/high";\n// touched\nexport const value: High = 1;\n',
    );
    out = "";
    expect(runCli(["--changed", "--json"], deps)).toBe(1);
    const changed = JSON.parse(out) as { rule: string; file: string; treeId: string }[];
    expect(changed).toEqual([
      expect.objectContaining({
        rule: "G9",
        file: "packages/low/package.json",
        treeId: "packages",
      }),
    ]);
  }, 120_000);

  it("blocks a type-only production import of a dev-only package through --check", () => {
    const workspace = packageWorkspace(
      [
        {
          root: "packages/base",
          name: "@fixture/base",
          layer: "runtime",
          source: "export type Base = number;\n",
        },
        {
          root: "packages/consumer",
          name: "@fixture/consumer",
          layer: "products",
          devDependencies: ["@fixture/base"],
          source: 'import type { Base } from "@fixture/base";\nexport const value: Base = 1;\n',
        },
      ],
      ["runtime", "products"],
    );
    commitPackageWorkspace(workspace.root);

    let out = "";
    const deps: CliDeps = {
      io: {
        stdout: (text) => {
          out += text;
        },
        stderr: () => {},
        cwd: workspace.root,
      },
      repoRoot: workspace.root,
      registry: workspace.registry,
      validateManifest: () => {},
      coverage: () => [],
      report: realG9Report(workspace.filesByTree),
    };

    expect(
      runCli(["--check", "--json", "--out", path.join(workspace.root, "scorecard.json")], deps),
    ).toBe(1);
    const parsed = JSON.parse(out) as {
      diagnostics: { rule: string; file: string; message: string; treeId: string }[];
    };
    // The edge points downward, so only the type-only declaration check fires.
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({
        rule: "G9",
        file: "packages/consumer/src/index.ts",
        treeId: "packages",
      }),
    ]);
    expect(parsed.diagnostics[0]?.message).toContain("package-undeclared-dependency");
  }, 120_000);

  it("changed mode blocks a touched G9 finding and scopes it like any other finding", () => {
    const test = harness(BASE_TREE);
    const report = withPackageFinding(test, "src/authoring/consumer.ts");
    const deps: CliDeps = {
      ...test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }),
      report: () => report,
    };

    expect(runCli(["--changed"], deps)).toBe(1);
    expect(test.stdout()).toContain("Packages (repo-level, not tree-scoped)");
    expect(test.stdout()).toContain("G9  src/authoring/consumer.ts:1");
    expect(test.stdout()).toContain("Verdict: 1 package-level finding(s) — blocking.");

    // The same pre-existing finding does not block an unrelated touched file.
    const untouched = harness(BASE_TREE);
    const untouchedDeps: CliDeps = {
      ...untouched.deps({ git: dirtyGit(["src/json/json.ts"]) }),
      report: () => report,
    };
    expect(runCli(["--changed"], untouchedDeps)).toBe(0);
    expect(untouched.stdout()).not.toContain("G9  ");
  });

  it("check mode prints a report tree's strict findings and still exits 0", () => {
    const test = harness(REACH_IN_TREE, { gate: "report" });
    const out = `${test.repoRoot}/check-report-gate.json`;

    expect(runCli(["--check", "--out", out], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain("Tree fixture (layer: fixture, gate: report)");
    expect(test.stdout()).toContain("G8  src/authoring/consumer.ts:1");
    expect(test.stdout()).toContain("Report trees: 1 strict finding(s), visible but not blocking.");
    expect(test.stdout()).toContain("Verdict: no blocking tree is declared — clean.");

    const written = JSON.parse(readFileSync(out, "utf8")) as {
      trees: { gate: string; strictViolations: number }[];
    };
    expect(written.trees[0]).toMatchObject({ gate: "report", strictViolations: 1 });
  });

  it("check --sarif tags every report-tree result and keeps the run clean", () => {
    const test = harness(REACH_IN_TREE, { gate: "report" });
    expect(runCli(["--check", "--sarif"], test.deps({}))).toBe(0);
    const parsed = JSON.parse(test.stdout()) as {
      runs: { results: { ruleId: string; properties?: { treeId?: string } }[] }[];
    };
    expect(parsed.runs[0]?.results).toEqual([
      expect.objectContaining({ ruleId: "G8", properties: { treeId: "fixture" } }),
    ]);
  });

  it("exits 2 on a declared unlisted package in report, check and changed", () => {
    const root = mkdtempSync(path.join(tmpdir(), "arch-unlisted-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(path.join(root, "packages", "unlisted"), { recursive: true });
    writeFileSync(path.join(root, "packages", "unlisted", "package.json"), "{}\n");

    const test = harness(BASE_TREE, { packageModel: { packages: ["packages/unlisted"] } });
    // Drop the harness's coverage stub: this test exercises the real guard.
    const deps: CliDeps = { ...test.deps({ repoRoot: root }), coverage: undefined };

    for (const mode of ["--report", "--check", "--changed"] as const) {
      expect(runCli([mode], deps), mode).toBe(2);
    }
    expect(test.stderr()).toContain("architecture coverage is incomplete");
    expect(test.stderr()).toContain("package-unlisted");
    expect(test.stderr()).toContain("packages/unlisted");
  });

  it("skips the TrailStep package policy rules when no package model is declared", () => {
    const root = mkdtempSync(path.join(tmpdir(), "trailstep-policy-model-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(path.join(root, "scripts"), { recursive: true });
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "@fixture/root",
        exports: { ".": "./index.js", "./deep": "./deep.js" },
      }),
    );
    writeFileSync(path.join(root, "turbo.json"), "{}\n");
    writeFileSync(path.join(root, "scripts", "evil.mjs"), "export const evil = 1;\n");

    const treeOnly: ArchRegistry = { ...manifest, packageModel: undefined };
    const trailstepOrder = TRAILSTEP_RULES.map((rule) => rule.id);
    const trailstepOnly: ArchManifest = {
      ...manifest,
      ruleOrder: trailstepOrder,
      rules: Object.fromEntries(
        trailstepOrder.map((ruleId) => [ruleId, manifest.rules[ruleId] ?? manifest.rules.G1]),
      ),
    };
    const ruleRegistry = createRuleRegistry(TRAILSTEP_RULES);
    const skipped = runRepoRules(
      trailstepOnly,
      createRepoRuleContext(treeOnly, root),
      ruleRegistry,
    );
    expect(skipped).toEqual([]);

    const declaredRegistry: ArchRegistry = {
      ...manifest,
      packageModel: { packages: ["."] },
    };
    const declared = runRepoRules(
      trailstepOnly,
      createRepoRuleContext(declaredRegistry, root),
      ruleRegistry,
    );
    const rules = new Set(declared.map((diagnostic) => diagnostic.rule));
    expect(rules.has("R-package-exports")).toBe(true);
    expect(rules.has("R-preinstall-scripts")).toBe(true);
    expect(rules.has("R-turbo-cache-inputs")).toBe(true);
  });

  it("check mode exits 2 on an operational error", () => {
    const test = harness(BASE_TREE);
    const deps: CliDeps = {
      ...test.deps({}),
      report: () => {
        throw new Error("graph build failed");
      },
    };

    expect(runCli(["--check"], deps)).toBe(2);
    expect(test.stderr()).toContain("arch:check: graph build failed");
  });

  it("rejects --check combined with any other mode", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--check", "--report"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("mutually exclusive");
    expect(runCli(["--check", "--changed"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("mutually exclusive");
    expect(runCli(["--check", "--explain", "G8"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("cannot be combined");
    expect(runCli(["--check", "--emit-skill", "x.md"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("cannot be combined");
  });

  it("ratchet requires --base and refuses another mode or a SARIF format", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--ratchet"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("--ratchet requires --base");
    expect(runCli(["--ratchet", "--base", "HEAD", "--check"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("mutually exclusive");
    expect(runCli(["--ratchet", "--base", "HEAD", "--sarif"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("not valid with --ratchet");
  });

  it("ratchet --base HEAD prints the no-delta line and exits 0", () => {
    const test = harness(BASE_TREE);
    const git = fakeGit((command) => {
      if (command.startsWith("rev-parse --verify --quiet ")) {
        return gitResult(`${RATCHET_HEAD_SHA}\n`);
      }
      if (command === `merge-base HEAD ${RATCHET_HEAD_SHA}`) {
        return gitResult(`${RATCHET_HEAD_SHA}\n`);
      }
      if (command === "rev-parse HEAD") {
        return gitResult(`${RATCHET_HEAD_SHA}\n`);
      }
      return gitResult(`unexpected: ${command}`, false);
    });

    expect(runCli(["--ratchet", "--base", "HEAD"], test.deps({ git }))).toBe(0);
    expect(test.stdout()).toBe("no architecture delta (base is HEAD)\n");
    expect(test.stderr()).toBe("");
  });

  it("ratchet --base HEAD --json emits the comparison JSON object", () => {
    const test = harness(BASE_TREE);
    const git = fakeGit((command) => {
      if (command.startsWith("rev-parse --verify --quiet ")) {
        return gitResult(`${RATCHET_HEAD_SHA}\n`);
      }
      if (command === `merge-base HEAD ${RATCHET_HEAD_SHA}`) {
        return gitResult(`${RATCHET_HEAD_SHA}\n`);
      }
      if (command === "rev-parse HEAD") {
        return gitResult(`${RATCHET_HEAD_SHA}\n`);
      }
      return gitResult(`unexpected: ${command}`, false);
    });

    expect(runCli(["--ratchet", "--base", "HEAD", "--json"], test.deps({ git }))).toBe(0);
    expect(JSON.parse(test.stdout())).toEqual({
      base: `merge-base HEAD HEAD (${RATCHET_HEAD_SHA.slice(0, 12)})`,
      compared: 0,
      clean: true,
      changes: [],
      failures: [],
    });
    expect(test.stderr()).toBe("");
  });

  it("check mode blocks an unresolved import and renders the operational finding", () => {
    const test = harness(MISSING_IMPORT_TREE);
    const out = `${test.repoRoot}/check-missing-import.json`;

    expect(runCli(["--check", "--out", out], test.deps({}))).toBe(1);
    expect(test.stdout()).toContain("ARCH-RESOLVE  src/authoring/broken.ts:1");
    expect(test.stdout()).toContain("operational finding, not a manifest rule");
    expect(test.stdout()).toContain(
      "Verdict: 1 operational finding(s) in blocking tree(s) (fixture) — blocking.",
    );
  });

  it("check --json and --sarif include operational resolution findings", () => {
    const jsonTest = harness(MISSING_IMPORT_TREE);
    expect(runCli(["--check", "--json"], jsonTest.deps({}))).toBe(1);
    const parsed = JSON.parse(jsonTest.stdout()) as {
      diagnostics: Record<string, unknown>[];
    };
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({
        kind: "operational",
        code: "ARCH-RESOLVE",
        file: "src/authoring/broken.ts",
        set: "error",
        treeId: "fixture",
      }),
    ]);

    const sarifTest = harness(MISSING_IMPORT_TREE);
    expect(runCli(["--check", "--sarif"], sarifTest.deps({}))).toBe(1);
    const sarif = JSON.parse(sarifTest.stdout()) as {
      runs: {
        tool: { driver: { rules: { id: string }[] } };
        results: { ruleId: string; level: string; properties?: { treeId?: string } }[];
      }[];
    };
    expect(sarif.runs[0]?.tool.driver.rules).toEqual([
      expect.objectContaining({ id: "ARCH-RESOLVE" }),
    ]);
    expect(sarif.runs[0]?.results).toEqual([
      expect.objectContaining({
        ruleId: "ARCH-RESOLVE",
        level: "error",
        properties: { treeId: "fixture" },
      }),
    ]);
  });

  it("check mode includes a component parse error as an operational finding", () => {
    const test = harness(
      {
        ...COMPONENT_TREE,
        "src/guard/guard.ts": "export const guard = 1;\n",
        "src/guard/App.svelte":
          '<script lang="ts">\nimport { owner } from "../contracts/owner/owner.js";\n',
      },
      { adapters: SVELTE_COMPONENT_ADAPTERS },
    );

    expect(runCli(["--check"], test.deps({}))).toBe(1);
    expect(test.stdout()).toContain("ARCH-PARSE  src/guard/App.svelte:1");
    expect(test.stdout()).toContain(
      "Verdict: 1 operational finding(s) in blocking tree(s) (fixture) — blocking.",
    );
  });

  it("keeps a check-mode operational finding in a report tree visible but non-blocking", () => {
    const test = harness(MISSING_IMPORT_TREE, { gate: "report" });

    expect(runCli(["--check"], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain("ARCH-RESOLVE  src/authoring/broken.ts:1");
    expect(test.stdout()).toContain(
      "Report trees: 1 operational finding(s), visible but not blocking.",
    );
    expect(test.stdout()).toContain("Verdict: no blocking tree is declared — clean.");
  });

  it("changed mode clears a touched file excluded by its tree", () => {
    const test = harness(
      {
        ...BASE_TREE,
        "src/authoring/generated.ts": "export const generated = 1;\n",
      },
      {
        exclude: [{ glob: "src/authoring/generated.ts", reason: "generated fixture source" }],
      },
    );

    const code = runCli(
      ["--changed"],
      test.deps({ git: dirtyGit(["src/authoring/generated.ts"]) }),
    );
    expect(code).toBe(0);
    expect(test.stdout()).toContain("analyzed by tree: 0 in none");
    expect(test.stdout()).toContain("recorded out of scope: 1");
    expect(test.stdout()).toContain("No strict violations in touched files.");
  });

  it("ratchet compares the base report with HEAD and fails on a strict rise", () => {
    const base = harness(BASE_TREE);
    const head = harness(REACH_IN_TREE);
    const worktrees: string[] = [];
    const deps: CliDeps = {
      ...head.deps({ git: ratchetGit(worktrees) }),
      report: (paths: ArchReportPaths): ArchReport =>
        paths.repoRoot === head.repoRoot ? head.report : base.report,
    };

    expect(runCli(["--ratchet", "--base", "origin/main"], deps)).toBe(1);
    expect(head.stdout()).toContain(
      "arch:check --ratchet  base: merge-base HEAD origin/main (abcdef123456)",
    );
    expect(head.stdout()).toContain("fixture: strict 0 -> 1, gate block -> block");
    expect(head.stdout()).toContain("[strict-rise] fixture: strict violations rose 0 -> 1");
    expect(worktrees).toHaveLength(1);
    expect(existsSync(path.dirname(worktrees[0] ?? ""))).toBe(false);

    expect(runCli(["--ratchet", "--base", "origin/main", "--json"], deps)).toBe(1);
    expect(head.stdout()).toContain('"base": "merge-base HEAD origin/main (abcdef123456)"');
    expect(head.stdout()).toContain('"code": "strict-rise"');
    expect(worktrees).toHaveLength(2);
    expect(existsSync(path.dirname(worktrees[1] ?? ""))).toBe(false);
  });

  it("report mode prints the scorecard and always exits 0, even when red", () => {
    const test = harness(REACH_IN_TREE);
    const out = `${test.repoRoot}/scorecard.json`;
    expect(runCli(["--report", "--out", out], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain("Architecture scorecard — 1 tree");
    expect(test.stdout()).toContain("Total strict violations: 1");
  });

  it("report --json emits the Story 105 scorecard", () => {
    const test = harness(BASE_TREE);
    const out = `${test.repoRoot}/scorecard.json`;
    expect(runCli(["--report", "--json", "--out", out], test.deps({}))).toBe(0);
    const parsed = JSON.parse(test.stdout()) as {
      schemaVersion: number;
      rules: Record<string, unknown>;
    };
    expect(parsed.schemaVersion).toBe(3);
    expect(Object.hasOwn(parsed.rules, "G8")).toBe(true);
    // The check-mode marker never leaks into report mode's artifact.
    expect(Object.hasOwn(parsed, "verdictMode")).toBe(false);
  });

  it("report --sarif emits a SARIF driver", () => {
    const test = harness(REACH_IN_TREE);
    const out = `${test.repoRoot}/scorecard.json`;
    expect(runCli(["--report", "--sarif", "--out", out], test.deps({}))).toBe(0);
    const parsed = JSON.parse(test.stdout()) as {
      runs: {
        tool: { driver: { name: string } };
        results: { ruleId: string; level: string; properties?: { treeId?: string } }[];
      }[];
    };
    expect(parsed.runs[0]?.tool.driver.name).toBe("trailstep-arch");
    // The report renderer must tag results via the group path; a regression to
    // the single-tree renderer would drop `properties.treeId` here.
    expect(parsed.runs[0]?.results[0]).toMatchObject({
      ruleId: "G8",
      level: "error",
      properties: { treeId: "fixture" },
    });
  });

  it("changed mode analyzes a report tree, prints its findings and exits 0", () => {
    const test = harness(REACH_IN_TREE, { gate: "report" });
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }));
    expect(code).toBe(0);
    expect(test.stdout()).toContain("analyzed by tree: 1 in fixture");
    expect(test.stdout()).toContain("Tree fixture (layer: fixture, gate: report)");
    expect(test.stdout()).toContain(
      "Report gate: these findings are visible and do not fail the command.",
    );
    expect(test.stdout()).toContain("G8  src/authoring/consumer.ts:1");
    expect(test.stdout()).toContain("Verdict: no blocking findings (1 in report trees).");
  });

  it("changed --sarif keeps a report tree's finding visible but non-blocking", () => {
    const test = harness(REACH_IN_TREE, { gate: "report" });
    expect(
      runCli(["--changed", "--sarif"], test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) })),
    ).toBe(0);
    const parsed = JSON.parse(test.stdout()) as {
      runs: { results: { ruleId: string; level: string; properties?: { treeId?: string } }[] }[];
    };
    expect(parsed.runs[0]?.results).toEqual([
      expect.objectContaining({
        ruleId: "G8",
        level: "error",
        properties: { treeId: "fixture" },
      }),
    ]);
  });

  it("changed mode blocks a touched N-5 duplicate-writer fact and ignores untouched ones", () => {
    const duplicatedFacts = [
      {
        name: "owner record",
        artifact: "owner.json",
        writers: ["src/contracts/owner/owner.ts", "src/contracts/owner/owner.ts"],
        readers: ["src/contracts/owner/owner.ts"],
      },
    ];
    const blocking = harness(BASE_TREE, { facts: duplicatedFacts });
    expect(
      runCli(
        ["--changed", "--json"],
        blocking.deps({ git: dirtyGit(["src/contracts/owner/owner.ts"]) }),
      ),
    ).toBe(1);
    const diagnostics = JSON.parse(blocking.stdout()) as {
      rule: string;
      file: string;
      message: string;
    }[];
    expect(diagnostics).toEqual([
      expect.objectContaining({ rule: "N-5", file: "src/contracts/owner/owner.ts" }),
    ]);
    expect(diagnostics[0]?.message).toContain("fact-multiple-writers");

    const untouched = harness(BASE_TREE, { facts: duplicatedFacts });
    expect(
      runCli(["--changed"], untouched.deps({ git: dirtyGit(["src/contracts/owner/private.ts"]) })),
    ).toBe(0);
  });

  it("changed mode fails closed on a touched source file outside every tree", () => {
    const test = harness(BASE_TREE, { root: "src" });
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["docs/note.ts"]) }));
    expect(code).toBe(2);
    expect(test.stderr()).toContain("[changed-file-outside-trees]");
    expect(test.stderr()).toContain('"docs/note.ts"');
    expect(test.stdout()).toBe("");
  });

  it("changed mode reports a touched deferred package and exits 0", () => {
    const test = harness(BASE_TREE, {
      root: "src",
      coverageExemptions: [
        {
          root: "engine/cli",
          reason: "Deferred to S3: CLI tree not declared yet.",
          deferredTo: "S3",
        },
      ],
    });
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["engine/cli/src/run.ts"]) }));
    expect(code).toBe(0);
    expect(test.stdout()).toContain("analyzed by tree: 0 in none");
    expect(test.stdout()).toContain("exempt: 1 package deferred to S3 (cli)");
    expect(test.stdout()).toContain("No strict violations in touched files.");
  });

  it("changed mode still fails closed on an unlisted package beside a deferred one", () => {
    const test = harness(BASE_TREE, {
      root: "src",
      coverageExemptions: [
        {
          root: "engine/cli",
          reason: "Deferred to S3: CLI tree not declared yet.",
          deferredTo: "S3",
        },
      ],
    });
    const code = runCli(
      ["--changed"],
      test.deps({ git: dirtyGit(["packages/unknown-pkg/src/run.ts"]) }),
    );
    expect(code).toBe(2);
    expect(test.stderr()).toContain("[changed-file-outside-trees]");
    expect(test.stderr()).toContain('"packages/unknown-pkg/src/run.ts"');
  });

  it("changed mode scopes with the touched tree's conventions, not core's", () => {
    const test = harness(
      {
        "src/runtime/scope/alpha/alpha.ts": "export const alpha = 1;\n",
        "src/runtime/scope/alpha/a.probe.ts":
          'import { beta } from "../beta/beta.js";\nexport const a = beta;\n',
        "src/runtime/scope/beta/beta.ts":
          'import { a } from "../alpha/a.probe.js";\nexport const beta = a;\n',
      },
      { testSuffix: ".probe.ts" },
    );
    // The fixture report was built with the shared convention, so the graph
    // carries the owner-folder G1 cycle through `a.probe.ts`...
    expect(firstTree(test.report).diagnostics.map((diagnostic) => diagnostic.rule)).toContain("G1");

    // ...but the touched tree's `.probe.ts` convention makes that file a test
    // edge, so it is not a cycle participant in changed mode. Core's
    // `.test.ts` would count it as production and block.
    const code = runCli(
      ["--changed"],
      test.deps({ git: dirtyGit(["src/runtime/scope/alpha/a.probe.ts"]) }),
    );
    expect(code).toBe(0);
    expect(test.stdout()).toContain("No strict violations in touched files.");
  });

  it("changed mode fails closed on a touched file its tree does not analyze", () => {
    const test = harness(BASE_TREE);
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/notes.tsx"]) }));
    expect(code).toBe(2);
    expect(test.stderr()).toContain("[changed-file-uncovered]");
    expect(test.stderr()).toContain('"src/notes.tsx"');
    expect(test.stderr()).toContain('tree "fixture"');
  });

  it("changed mode clears a touched root-config edit recorded out of scope", () => {
    const test = harness(BASE_TREE, {
      root: "src",
      sourceOutOfScope: [{ path: "vitest.config.ts", reason: "root test-runner config" }],
    });
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["vitest.config.ts"]) }));
    expect(code).toBe(0);
    expect(test.stdout()).toContain("analyzed by tree: 0 in none");
    expect(test.stdout()).toContain("recorded out of scope: 1");
    expect(test.stdout()).toContain("No strict violations in touched files.");
  });

  it("analyzes a touched component through its tree's declared adapter", () => {
    const adapters = SVELTE_COMPONENT_ADAPTERS;
    const test = harness(COMPONENT_TREE, { adapters });
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/guard/App.svelte"]) }));

    expect(code).toBe(0);
    expect(test.stdout()).toContain("touched source files: 1");
    expect(test.stdout()).toContain("analyzed by tree: 1 in fixture");
    expect(test.stdout()).toContain("No strict violations in touched files.");
  });

  it("analyzes a touched path-only file through its tree's declared adapter", () => {
    const test = harness(
      { ...BASE_TREE, "src/authoring/tool.py": 'import not_a_module\nprint("tool")\n' },
      { adapters: PATH_ONLY_ADAPTERS },
    );
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/authoring/tool.py"]) }));

    expect(code).toBe(0);
    expect(test.stdout()).toContain("touched source files: 1");
    expect(test.stdout()).toContain("analyzed by tree: 1 in fixture");
    expect(test.stdout()).toContain("No strict violations in touched files.");
    expect(test.stdout()).not.toContain("ARCH-RESOLVE");
  });

  it("blocks a touched component with a parse error in a blocking tree", () => {
    const test = harness(
      {
        ...COMPONENT_TREE,
        "src/guard/App.svelte":
          '<script lang="ts">\nimport { owner } from "../contracts/owner/owner.js";\n',
      },
      { adapters: SVELTE_COMPONENT_ADAPTERS },
    );
    const code = runCli(
      ["--changed", "--json"],
      test.deps({ git: dirtyGit(["src/guard/App.svelte"]) }),
    );

    expect(code).toBe(1);
    const parsed = JSON.parse(test.stdout()) as {
      code: string;
      file: string;
      line: number;
      set: string;
      message: string;
    }[];
    expect(parsed).toEqual([
      expect.objectContaining({
        kind: "operational",
        code: "ARCH-PARSE",
        file: "src/guard/App.svelte",
        line: 1,
        set: "error",
      }),
    ]);
    expect(parsed[0]?.message).toContain("unclosed <script> block");
  });

  it("keeps a touched component parse error visible but non-blocking in a report tree", () => {
    const test = harness(
      {
        ...COMPONENT_TREE,
        "src/guard/App.svelte":
          '<script lang="ts">\nimport { owner } from "../contracts/owner/owner.js";\n',
      },
      { adapters: SVELTE_COMPONENT_ADAPTERS, gate: "report" },
    );
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/guard/App.svelte"]) }));

    expect(code).toBe(0);
    expect(test.stdout()).toContain(
      "Report gate: these findings are visible and do not fail the command.",
    );
    expect(test.stdout()).toContain("ARCH-PARSE  src/guard/App.svelte:1");
    expect(test.stdout()).toContain("Verdict: no blocking findings (1 in report trees).");
  });

  it("fails closed on a touched component nothing imports", () => {
    const test = harness(
      {
        ...COMPONENT_TREE,
        "src/guard/Orphan.svelte": "<template-only />\n",
      },
      { adapters: SVELTE_COMPONENT_ADAPTERS },
    );
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/guard/Orphan.svelte"]) }));

    expect(code).toBe(2);
    expect(test.stderr()).toContain("[changed-file-uncovered]");
    expect(test.stderr()).toContain('"src/guard/Orphan.svelte"');
  });

  it("changed mode analyzes a touched mountain/arch file instead of ignoring it", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    let out = "";
    let err = "";
    const deps: CliDeps = {
      io: {
        stdout: (text) => {
          out += text;
        },
        stderr: (text) => {
          err += text;
        },
        cwd: repoRoot,
      },
      repoRoot,
      ruleRegistry: createRuleRegistry(TRAILSTEP_RULES),
      git: dirtyGit(["mountain/arch/src/cli/cli.ts"]),
      coverage: () => [],
    };

    expect(runCli(["--changed"], deps)).toBe(0);
    expect(out).toContain("analyzed by tree: 1 in arch");
    expect(out).toContain("No strict violations in touched files.");
    expect(out).not.toContain("outside coverage");
    expect(err).toBe("");
  }, 120_000);

  it("analyzes a touched dashboard component through the real registry", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    let out = "";
    let err = "";
    const deps: CliDeps = {
      io: {
        stdout: (text) => {
          out += text;
        },
        stderr: (text) => {
          err += text;
        },
        cwd: repoRoot,
      },
      repoRoot,
      ruleRegistry: createRuleRegistry(TRAILSTEP_RULES),
      git: dirtyGit(["engine/dashboard/src/App.svelte"]),
    };

    expect(runCli(["--changed"], deps)).toBe(0);
    expect(out).toContain("touched source files: 1");
    expect(out).toContain("analyzed by tree: 1 in dashboard");
    expect(out).toContain("No strict violations in touched files.");
    expect(err).toBe("");
  }, 120_000);

  it("changed mode exits 0 and says so for a touched clean file", () => {
    const test = harness(BASE_TREE);
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }));
    expect(code).toBe(0);
    expect(test.stdout()).toContain("base: HEAD (dirty working tree)");
    expect(test.stdout()).toContain("No strict violations in touched files.");
    expect(test.stdout()).not.toContain("G8  ");
  });

  it("changed mode exits 1 with exactly the G8 diagnostic contract for a reach-in", () => {
    const test = harness(REACH_IN_TREE);
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }));
    expect(code).toBe(1);
    const output = test.stdout();
    expect(output).toContain("G8  src/authoring/consumer.ts:1");
    expect(output).toContain("Target: src/contracts/owner/private.ts");
    expect(output).toContain("Rule: G8 (G8 | Reach-ins)");
    expect(output).toContain("Set: hard (blocking)");
    expect(output).toContain(`Fix: ${FIXTURE_MANIFEST.rules.G8.fix}`);
  });

  it("changed mode fails closed on a touched unresolved import with a human diagnostic", () => {
    const test = harness(MISSING_IMPORT_TREE);
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/authoring/broken.ts"]) }));
    expect(code).toBe(1);
    const output = test.stdout();
    expect(output).toContain("ARCH-RESOLVE  src/authoring/broken.ts:1");
    expect(output).toContain('module "./does-not-exist.js" did not resolve (value import)');
    expect(output).toContain("Target: ./does-not-exist.js");
    expect(output).toContain("Fix: Correct the import path");
    expect(output).toContain("operational finding, not a manifest rule");
    expect(output).not.toContain("No strict violations in touched files.");
  });

  it("changed mode emits an unresolved import as an operational JSON finding", () => {
    const test = harness(MISSING_IMPORT_TREE);
    const code = runCli(
      ["--changed", "--json"],
      test.deps({ git: dirtyGit(["src/authoring/broken.ts"]) }),
    );
    expect(code).toBe(1);
    const parsed = JSON.parse(test.stdout()) as Record<string, unknown>[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      kind: "operational",
      code: "ARCH-RESOLVE",
      severity: "error",
      file: "src/authoring/broken.ts",
      line: 1,
      target: "./does-not-exist.js",
      set: "error",
    });
    expect(parsed[0]?.message).toContain("did not resolve");
    expect(parsed[0]?.fix).toContain("Correct the import path");
  });

  it("changed mode emits an unresolved import as a blocking SARIF result", () => {
    const test = harness(MISSING_IMPORT_TREE);
    const code = runCli(
      ["--changed", "--sarif"],
      test.deps({ git: dirtyGit(["src/authoring/broken.ts"]) }),
    );
    expect(code).toBe(1);
    const parsed = JSON.parse(test.stdout()) as {
      runs: {
        tool: { driver: { rules: { id: string; properties?: { kind?: string } }[] } };
        results: { ruleId: string; ruleIndex: number; level: string; message: { text: string } }[];
      }[];
    };
    expect(parsed.runs[0]?.tool.driver.rules).toEqual([
      expect.objectContaining({ id: "ARCH-RESOLVE", properties: { kind: "operational" } }),
    ]);
    expect(parsed.runs[0]?.results).toEqual([
      expect.objectContaining({ ruleId: "ARCH-RESOLVE", ruleIndex: 0, level: "error" }),
    ]);
    expect(parsed.runs[0]?.results[0]?.message.text).toContain("Fix: Correct the import path");
  });

  it("changed mode ignores an unresolved import outside the touched set", () => {
    const test = harness(MISSING_IMPORT_TREE);
    const code = runCli(
      ["--changed", "--json"],
      test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }),
    );
    expect(code).toBe(0);
    expect(JSON.parse(test.stdout())).toEqual([]);
  });

  it("report --sarif includes unresolved imports but stays report-only", () => {
    const test = harness(MISSING_IMPORT_TREE);
    const out = `${test.repoRoot}/scorecard.json`;
    expect(runCli(["--report", "--sarif", "--out", out], test.deps({}))).toBe(0);
    const parsed = JSON.parse(test.stdout()) as {
      runs: { results: { ruleId: string; level: string }[] }[];
    };
    expect(parsed.runs[0]?.results).toEqual([
      expect.objectContaining({ ruleId: "ARCH-RESOLVE", level: "error" }),
    ]);
  });

  it("changed mode surfaces G1 when the touched file's own edge is on the cycle", () => {
    const test = harness(RULE_FIXTURES.G1.fail.files);
    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/json/json.ts"]) }));
    expect(code).toBe(1);
    expect(test.stdout()).toContain("G1  ");
    expect(test.stdout()).toContain("folder cycle");
  });

  it("changed mode exits 0 for a clean file in a V-6 folder under a G5-red ancestor", () => {
    const test = harness(DEBT_TREE);
    expect(
      firstTree(test.report).diagnostics.some(
        (diagnostic) => diagnostic.rule === "G5" && diagnostic.file === "src/runtime",
      ),
    ).toBe(true);
    expect(
      firstTree(test.report).diagnostics.some(
        (diagnostic) => diagnostic.rule === "V-6" && diagnostic.file === "src/runtime/clean",
      ),
    ).toBe(true);

    const code = runCli(
      ["--changed"],
      test.deps({ git: dirtyGit(["src/runtime/clean/harmless.ts"]) }),
    );
    expect(code).toBe(0);
    expect(test.stdout()).toContain("No strict violations in touched files.");
    expect(test.stdout()).not.toContain("G5  ");
    expect(test.stdout()).not.toContain("V-6  ");
  });

  it("changed mode does not block G1 for a file that only lives in a cyclic group", () => {
    const test = harness(DEBT_TREE);
    expect(firstTree(test.report).diagnostics.some((diagnostic) => diagnostic.rule === "G1")).toBe(
      true,
    );

    const code = runCli(["--changed"], test.deps({ git: dirtyGit(["src/json/clean-file.ts"]) }));
    expect(code).toBe(0);
    expect(test.stdout()).toContain("No strict violations in touched files.");
    expect(test.stdout()).not.toContain("G1  ");
  });

  it("changed mode blocks exactly one G8 for a reach-in in a debt-carrying tree", () => {
    const test = harness(DEBT_REACH_IN_TREE);
    const code = runCli(
      ["--changed", "--json"],
      test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }),
    );
    expect(code).toBe(1);
    const parsed = JSON.parse(test.stdout()) as {
      rule: string;
      file: string;
      line: number;
      target: string;
      message: string;
      fix: string;
      set: string;
    }[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      rule: "G8",
      file: "src/authoring/consumer.ts",
      line: 1,
      target: "src/contracts/owner/private.ts",
      fix: FIXTURE_MANIFEST.rules.G8.fix,
      set: "hard",
    });
    expect(parsed[0]?.message).toContain("import the front door owner.ts");
  });

  it("changed mode excludes deleted and non-source paths from the touched set", () => {
    const test = harness(DEBT_TREE);
    const git = fakeGit((command) => {
      if (command === "status --porcelain=v1 -z --untracked-files=normal") {
        return gitResult(" M src/runtime/clean/harmless.ts\0D  src/json/json.ts\0?? README.md\0");
      }
      if (command === "diff --name-status -z HEAD --") {
        return gitResult("M\0src/runtime/clean/harmless.ts\0D\0src/json/json.ts\0");
      }
      if (command === "ls-files --others --exclude-standard -z") {
        return gitResult("README.md\0");
      }
      return gitResult(`unexpected: ${command}`, false);
    });

    const code = runCli(["--changed"], test.deps({ git }));
    expect(code).toBe(0);
    expect(test.stdout()).toContain(
      "touched source files: 1 (deleted excluded: 1; non-source excluded: 1)",
    );
    expect(test.stdout()).toContain("No strict violations in touched files.");
  });

  it("changed mode is silent when zero files are touched", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--changed"], test.deps({ git: cleanGit() }))).toBe(0);
    expect(test.stdout()).toBe("");
    expect(test.stderr()).toBe("");
  });

  it("changed mode honors an explicit --base and prints the resolved base", () => {
    const test = harness(REACH_IN_TREE);
    const code = runCli(
      ["--changed", "--base", "origin/main"],
      test.deps({ git: explicitBaseGit(["src/authoring/consumer.ts"]) }),
    );
    expect(code).toBe(1);
    expect(test.stdout()).toContain("base: merge-base HEAD origin/main (abcdef123456)");
    expect(test.stdout()).toContain("G8  src/authoring/consumer.ts:1");
  });

  it("changed mode selects the base from GITHUB_BASE_REF and maps the branch via origin", () => {
    const test = harness(REACH_IN_TREE);
    const code = runCli(
      ["--changed"],
      test.deps({
        git: explicitBaseGit(["src/authoring/consumer.ts"]),
        env: { GITHUB_BASE_REF: "main" },
      }),
    );
    expect(code).toBe(1);
    expect(test.stdout()).toContain("base: merge-base HEAD origin/main (abcdef123456)");
    expect(test.stdout()).toContain("G8  src/authoring/consumer.ts:1");
  });

  it("changed mode fails closed when an explicit --base cannot be resolved", () => {
    const test = harness(BASE_TREE);
    const git = fakeGit((command) => {
      if (command === "status --porcelain=v1 -z --untracked-files=normal") {
        return gitResult("");
      }
      return gitResult("", false);
    });

    expect(runCli(["--changed", "--base", "origin/main"], test.deps({ git }))).toBe(2);
    expect(test.stdout()).toBe("");
    expect(test.stderr()).toContain("does not resolve to a commit");
    expect(test.stderr()).toContain("refusing a HEAD-only diff");
  });

  it("changed --json emits the scoped diagnostics", () => {
    const test = harness(REACH_IN_TREE);
    const code = runCli(
      ["--changed", "--json"],
      test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }),
    );
    expect(code).toBe(1);
    const parsed = JSON.parse(test.stdout()) as { rule: string; file: string; fix: string }[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      rule: "G8",
      file: "src/authoring/consumer.ts",
      fix: FIXTURE_MANIFEST.rules.G8.fix,
    });
  });

  it("changed --sarif emits a blocking result", () => {
    const test = harness(REACH_IN_TREE);
    const code = runCli(
      ["--changed", "--sarif"],
      test.deps({ git: dirtyGit(["src/authoring/consumer.ts"]) }),
    );
    expect(code).toBe(1);
    const parsed = JSON.parse(test.stdout()) as {
      runs: { results: { ruleId: string; level: string }[] }[];
    };
    expect(parsed.runs[0]?.results).toEqual([
      expect.objectContaining({ ruleId: "G8", level: "error" }),
    ]);
  });

  it("explains a known rule and rejects an unknown one with the known list", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--explain", "G8"], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain("G8 — G8 | Reach-ins");
    expect(test.stdout()).toContain("Good (fixture tree, no G8 diagnostic):");

    expect(runCli(["--explain", "BADID"], test.deps({}))).toBe(1);
    expect(test.stderr()).toContain('unknown rule "BADID"');
    expect(test.stderr()).toContain("G1, G2, G3");
  });

  it("emits the generated skill from the manifest without building the graph", () => {
    const test = harness(BASE_TREE);
    const target = "nested/emitted-skill.md";
    const code = runCli(["--emit-skill", target], test.deps({}));
    expect(code).toBe(0);
    expect(test.stderr()).toBe("");
    expect(test.stdout()).toContain("arch:skill: wrote nested/emitted-skill.md");
    expect(readFileSync(`${test.repoRoot}/${target}`, "utf8")).toBe(
      renderSkill(test.deps({}).registry as ArchRegistry),
    );
  });

  it("tags the sanctioned artifact path and keeps --emit-skill out of the other modes", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--emit-skill", SKILL_ARTIFACT_PATH], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain(`wrote ${SKILL_ARTIFACT_PATH} (the sanctioned artifact)`);

    expect(runCli(["--emit-skill", "x.md", "--json"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("not valid with --emit-skill");
    expect(runCli(["--changed", "--emit-skill", "x.md"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("cannot be combined");
  });

  it("emits the mechanical-rule prompt snippet from the manifest without building the graph", () => {
    const test = harness(BASE_TREE);
    const target = "nested/emitted-prompt.md";
    const code = runCli(["--emit-prompt", target], test.deps({}));
    expect(code).toBe(0);
    expect(test.stderr()).toBe("");
    expect(test.stdout()).toContain("arch:prompt: wrote nested/emitted-prompt.md");
    expect(readFileSync(`${test.repoRoot}/${target}`, "utf8")).toBe(
      renderPrompt(test.deps({}).registry as ArchManifest),
    );
  });

  it("tags the sanctioned prompt path and keeps --emit-prompt out of the other modes", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--emit-prompt", PROMPT_ARTIFACT_PATH], test.deps({}))).toBe(0);
    expect(test.stdout()).toContain(`wrote ${PROMPT_ARTIFACT_PATH} (the sanctioned artifact)`);

    expect(runCli(["--emit-prompt", "x.md", "--json"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("not valid with --emit-prompt");
    expect(runCli(["--changed", "--emit-prompt", "x.md"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("cannot be combined");
  });

  it("exits 2 for a usage error and shows the help", () => {
    const test = harness(BASE_TREE);
    expect(runCli(["--report", "--changed"], test.deps({}))).toBe(2);
    expect(test.stderr()).toContain("mutually exclusive");
    expect(test.stderr()).toContain("Usage:");
  });

  it("dispatches the dead-code lane with resolved paths and its switches", () => {
    const test = harness(BASE_TREE);
    const received: DeadCodeCliOptions[] = [];
    const deadCode = (options: DeadCodeCliOptions): number => {
      received.push(options);
      return 3;
    };

    expect(
      runCli(["--dead-code", "--gate", "--fail-on-unallowlisted", "--out", "out/backlog.json"], {
        ...test.deps({}),
        deadCode,
      }),
    ).toBe(3);
    expect(received[0]).toMatchObject({
      repoRoot: test.repoRoot,
      cwd: test.repoRoot,
      out: "out/backlog.json",
      gate: true,
      failOnUnallowlisted: true,
      json: false,
    });
    expect(received[0]?.registry).toBeDefined();

    expect(runCli(["--dead-code"], { ...test.deps({}), deadCode })).toBe(3);
    expect(received[1]?.out).toBeNull();
    expect(received[1]?.gate).toBe(false);
  });

  it("prints active demotions in --check output and omits expired ones", () => {
    const test = harness(BASE_TREE);
    const baseRegistry = test.deps({}).registry;
    if (baseRegistry === undefined) throw new Error("fixture registry missing");
    const demotion = {
      rule: "G8",
      scope: { include: ["src/**"] },
      from: "strict" as const,
      to: "report" as const,
      noiseCount: baseRegistry.demotionProtocol.minimumNoiseCount,
      reason: "fixture: measured noise",
      reviewedCommit: "0000000",
      expiresAt: "2027-01-31",
    };
    const activeRegistry = {
      ...baseRegistry,
      demotions: [demotion],
    };
    const activeCode = runCli(["--check"], {
      ...test.deps({}),
      registry: activeRegistry,
    });
    expect(activeCode).toBe(0);
    expect(test.stdout()).toContain("Active demotions:");
    expect(test.stdout()).toContain("G8 -> report scope");
    expect(test.stdout()).toContain("expires 2027-01-31");

    const expiredTest = harness(BASE_TREE);
    const expiredRegistry = {
      ...baseRegistry,
      demotions: [{ ...demotion, expiresAt: "2020-01-01" }],
    };
    const expiredCode = runCli(["--check"], {
      ...expiredTest.deps({}),
      registry: expiredRegistry,
    });
    expect(expiredCode).toBe(0);
    expect(expiredTest.stdout()).toContain("Active demotions:\n  none");
  });

  it("canonicalizes the entrypoint and fails closed on an unreadable path", () => {
    const self = fileURLToPath(import.meta.url);
    expect(isEntrypoint(import.meta.url, self)).toBe(true);
    expect(isEntrypoint(import.meta.url, `${self}.missing`)).toBe(false);
    expect(isEntrypoint(import.meta.url, undefined)).toBe(false);
  });

  it("runs as the entrypoint when invoked through a symlink", () => {
    const packageRoot = path.resolve(import.meta.dirname, "../../arch");
    const require = createRequire(import.meta.url);
    const typescriptRoot = path.dirname(require.resolve("typescript"));
    const tscPath = path.resolve(typescriptRoot, "..", "bin", "tsc");
    const build = spawnSync(process.execPath, [tscPath, "-p", "tsconfig.json"], {
      cwd: packageRoot,
      encoding: "utf8",
    });
    if (build.status !== 0) {
      throw new Error(`tsc build failed:\n${build.stderr || build.stdout}`);
    }

    const cliPath = path.join(packageRoot, "dist", "cli", "cli.js");
    const linkDirectory = mkdtempSync(path.join(tmpdir(), "arch-cli-symlink-"));
    cleanup.push(() => rmSync(linkDirectory, { recursive: true, force: true }));
    const linkPath = path.join(linkDirectory, "arch-cli.js");
    symlinkSync(cliPath, linkPath);

    const result = spawnSync(process.execPath, [linkPath, "--help"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).toBe("");
  }, 120_000);
});
