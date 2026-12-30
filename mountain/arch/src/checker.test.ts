import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ArchRegistry,
  createAdapterRegistry,
  createDiagnostic,
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  defaultDeps,
  type RepoRuleModule,
  type RuleSpec,
  runArchCheck,
  runCli,
} from "./index.js";

const roots: string[] = [];
const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "launch.mjs");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function runCliLauncher(cwd: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [LAUNCHER, "--check", "--json"], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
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

function runCliLauncherArgs(
  cwd: string,
  args: readonly string[],
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [LAUNCHER, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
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

interface ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: Readonly<Record<string, unknown>>;
  };
}

function errorEnvelope(stderr: string): ErrorEnvelope {
  return JSON.parse(stderr) as ErrorEnvelope;
}

const CLEAN_FILES: Record<string, string> = {
  "src/core/owner/owner.ts": "export const owner = 1;\n",
  "src/core/owner/private.ts": "export const privateValue = 1;\n",
  "src/core/consumer.ts":
    'import { owner } from "./owner/owner.js";\nexport const consumer = owner;\n',
};

const REACH_IN_CONSUMER =
  'import { privateValue } from "./owner/private.js";\nexport const consumer = privateValue;\n';
const REACH_IN_FILES: Record<string, string> = {
  ...CLEAN_FILES,
  "src/core/consumer.ts": REACH_IN_CONSUMER,
};

function manifestRegistry(extraRules: Record<string, RuleSpec> = {}): ArchRegistry {
  const ranks = [
    {
      rank: 0,
      docGroups: ["core"],
      forbiddenPeers: [],
      groups: [{ name: "core", root: "src/core", targetGroup: "core" }],
    },
  ] as const;
  return {
    schemaVersion: 1,
    treeLayers: ["fixture"],
    trees: [
      {
        id: "app",
        layer: "fixture",
        root: ".",
        tsconfig: "tsconfig.json",
        include: [],
        gate: "block",
        ranks,
        unrankedGroups: [],
        typeOnlyFamilies: [],
        contractFamilyRoots: [],
        concepts: [],
        facts: [],
        ruleHomes: [],
        conventions: DEFAULT_TREE_CONVENTIONS,
      },
    ],
    ranks,
    unrankedGroups: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    docUri: "fixture://architecture",
    conventions: DEFAULT_TREE_CONVENTIONS,
    rules: { G8: DEFAULT_RULE_PACK.G8, ...extraRules },
    ruleOrder: ["G8", ...Object.keys(extraRules)],
    concepts: [],
    facts: [],
    ruleHomes: [],
    budgets: DEFAULT_BUDGETS,
    exemptions: [],
    testQuality: { reviewedOn: "2026-12-14", declarations: [] },
    demotionProtocol: { ...DEFAULT_DEMOTION_PROTOCOL, reviewedOn: "2026-12-14" },
    demotions: [],
    coverageExemptions: [],
    sourceOutOfScope: [],
    placementCounters: { exportsDenominator: "fixture exports", omitted: [] },
  } as ArchRegistry;
}

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    stdio: "pipe",
  });
}

function commitRatchetFixture(root: string): void {
  runGit(root, ["init", "-q"]);
  runGit(root, ["config", "user.name", "Arch Fixture"]);
  runGit(root, ["config", "user.email", "arch-fixture@example.com"]);
  runGit(root, ["add", "-A"]);
  runGit(root, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "clean base"]);
  writeFileSync(join(root, "src", "core", "consumer.ts"), REACH_IN_CONSUMER, "utf8");
  runGit(root, ["add", "-A"]);
  runGit(root, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "seed reach-in"]);
}

function writeFixture(
  files: Record<string, string>,
  manifest: ArchRegistry,
  configDirectory = ".mountain",
): string {
  const root = mkdtempSync(join(tmpdir(), "arch-consumer-fixture-"));
  roots.push(root);
  mkdirSync(join(root, configDirectory), { recursive: true });
  writeFileSync(
    join(root, configDirectory, "arch.manifest.json"),
    JSON.stringify(manifest),
    "utf8",
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "@fixture/app", private: true }),
    "utf8",
  );
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: {}, include: ["src/**/*.ts"] }),
    "utf8",
  );
  for (const [path, source] of Object.entries(files)) {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source, "utf8");
  }
  return root;
}

/* tsc/CLI consumer fixtures: each test drives child processes and compiles
 * temporary projects, so the process-heavy cases carry explicit 60-120s
 * per-test opt-ins instead of the shared 10s default. */
describe("consumer-loaded generic checker", () => {
  it("loads .mountain/arch.manifest.json and passes a clean non-TrailStep fixture", () => {
    const root = writeFixture(CLEAN_FILES, manifestRegistry());
    const result = runArchCheck({ root });
    expect(result.blocking).toBe(false);
    expect(result.manifest.trees[0]?.id).toBe("app");
    expect(result.report.trees[0]?.tree.root).toBe(".");
    expect(result.report.scorecard.strictViolations).toBe(0);
  });

  it("validates every tree body uniformly and rejects a seeded non-core tree violation", () => {
    const base = manifestRegistry();
    const tree = base.trees[0];
    if (tree === undefined) throw new Error("fixture registry must declare a tree");
    const brokenRoot = writeFixture(CLEAN_FILES, {
      ...base,
      trees: [
        {
          ...tree,
          ranks: tree.ranks.map((layer) => ({
            ...layer,
            groups: layer.groups.map((group) => ({ ...group, root: "src/missing-core" })),
          })),
        },
      ],
    } as ArchRegistry);
    expect(() => runArchCheck({ root: brokenRoot })).toThrow(/rank-root-missing/);
  });

  it("blocks a seeded reach-in in the fixture tree", () => {
    const root = writeFixture(REACH_IN_FILES, manifestRegistry());
    const result = runArchCheck({ root });
    expect(result.blocking).toBe(true);
    expect(result.report.trees[0]?.diagnostics.some((d) => d.rule === "G8")).toBe(true);
  });

  it("honors an injected adapter readSource in per-tree rule contexts", () => {
    const root = writeFixture(
      { "src/core/internal/read.ts": "export const value = 1;\n" },
      manifestRegistry({ "M-6": DEFAULT_RULE_PACK["M-6"] }),
    );
    const result = runArchCheck({
      root,
      adapterRegistry: createAdapterRegistry({
        readSource: (filePath) =>
          filePath.endsWith("src/core/internal/read.ts")
            ? "export const value = process.env.HOME;\n"
            : undefined,
      }),
    });
    expect(
      result.report.trees[0]?.diagnostics.some((diagnostic) => diagnostic.rule === "M-6"),
    ).toBe(true);
  });

  it("evaluates RuleSpec.scope centrally from the manifest", () => {
    const base = manifestRegistry();
    const g8 = base.rules.G8 as RuleSpec;
    const scoped = (scope: NonNullable<RuleSpec["scope"]>): ArchRegistry => ({
      ...base,
      rules: { ...base.rules, G8: { ...g8, scope } },
    });
    const root = writeFixture(REACH_IN_FILES, scoped({ include: ["src/core/owner/**"] }));
    expect(runArchCheck({ root }).blocking).toBe(false);

    const includedRoot = writeFixture(REACH_IN_FILES, scoped({ groups: ["core"] }));
    expect(runArchCheck({ root: includedRoot }).blocking).toBe(true);

    const excludedRoot = writeFixture(
      REACH_IN_FILES,
      scoped({ exclude: ["src/core/consumer.ts"] }),
    );
    expect(runArchCheck({ root: excludedRoot }).blocking).toBe(false);
  });

  it("runs consumer-added repo rules through the open registry", () => {
    const customRule: RepoRuleModule = {
      id: "R-fixture",
      appliesTo: "repo-level",
      run: (manifest) => [
        createDiagnostic(manifest, "R-fixture", {
          file: "package.json",
          target: "fixture",
          message: "seeded custom finding",
        }),
      ],
    };
    const root = writeFixture(
      CLEAN_FILES,
      manifestRegistry({
        "R-fixture": {
          severity: "strict",
          anchor: "R-fixture | fixture rule",
          fix: "Apply the fixture fix.",
        },
      }),
    );
    const result = runArchCheck({ root, rules: [customRule] });
    expect(result.blocking).toBe(true);
    expect(result.report.packages.diagnostics.map((d) => d.rule)).toEqual(["R-fixture"]);
  });

  it("rejects duplicate rule module ids and unknown manifest rules", () => {
    const root = writeFixture(CLEAN_FILES, manifestRegistry());
    const module = { id: "R-dup", appliesTo: "declarative" as const };
    expect(() => runArchCheck({ root, rules: [module, module] })).toThrow(/duplicate rule id/);

    const unknownRoot = writeFixture(CLEAN_FILES, {
      ...manifestRegistry(),
      ruleOrder: ["G8", "NOPE"],
      rules: { ...manifestRegistry().rules, NOPE: DEFAULT_RULE_PACK.G1 },
    } as ArchRegistry);
    expect(() => runArchCheck({ root: unknownRoot })).toThrow(
      /not registered in the rule registry/,
    );
  });

  it("rejects malformed manifest ruleModules through the shared policy validation", () => {
    const base = manifestRegistry();
    for (const [ruleModules, pattern] of [
      ["rules.mjs", /project-relative module paths/],
      [["/absolute.mjs"], /project-relative/],
      [["../escape.mjs"], /project-relative/],
      [["rules.mjs", "rules.mjs"], /more than once/],
    ] as const) {
      const root = writeFixture(CLEAN_FILES, { ...base, ruleModules } as unknown as ArchRegistry);
      expect(() => runArchCheck({ root })).toThrow(pattern);
    }
  });

  it("loads manifest-declared consumer rule modules and fails closed on bad modules", () => {
    const rulesSource = `export const rules = [{
  id: "R-fixture",
  appliesTo: "repo-level",
  run: (manifest) => {
    const spec = manifest.rules["R-fixture"];
    return [{
      rule: "R-fixture",
      severity: spec.severity,
      file: "package.json",
      line: null,
      column: null,
      target: "fixture",
      message: "seeded custom finding",
      fix: spec.fix,
      docAnchor: spec.anchor,
      docUri: manifest.docUri,
      set: spec.severity === "strict" ? "hard" : "report",
    }];
  },
}];\n`;
    const base = manifestRegistry({
      "R-fixture": {
        severity: "strict",
        anchor: "R-fixture | fixture rule",
        fix: "Apply the fixture fix.",
      },
    });
    const withModule = { ...base, ruleModules: ["rules.mjs"] } as ArchRegistry;
    const okRoot = writeFixture(CLEAN_FILES, withModule);
    writeFileSync(join(okRoot, "rules.mjs"), rulesSource, "utf8");
    const seeded = runCliLauncher(okRoot);
    expect(seeded.status).toBe(1);
    const seededParsed = JSON.parse(seeded.stdout) as { diagnostics: { rule: string }[] };
    expect(seededParsed.diagnostics.some((diagnostic) => diagnostic.rule === "R-fixture")).toBe(
      true,
    );

    const missingRoot = writeFixture(CLEAN_FILES, {
      ...base,
      ruleModules: ["missing-rules.mjs"],
    } as ArchRegistry);
    const missing = runCliLauncher(missingRoot);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe("");
    const missingError = errorEnvelope(missing.stderr);
    expect(missingError.error.code).toBe("rule-module-missing");
    expect(missingError.error.message).toContain("missing-rules.mjs");
    expect(missingError.error.details.module).toBe("missing-rules.mjs");

    const invalidRoot = writeFixture(CLEAN_FILES, withModule);
    writeFileSync(
      join(invalidRoot, "rules.mjs"),
      'export const rules = [{ id: "R-fixture" }];\n',
      "utf8",
    );
    const invalid = runCliLauncher(invalidRoot);
    expect(invalid.status).toBe(2);
    const invalidError = errorEnvelope(invalid.stderr);
    expect(invalidError.error.code).toBe("rule-module-malformed");
    expect(invalidError.error.message).toContain("appliesTo");
    expect(invalidError.error.details.module).toBe("rules.mjs");
  }, 120_000);

  it("runs the generic CLI from nested cwd without package.json, workspace or git", () => {
    const root = writeFixture(CLEAN_FILES, manifestRegistry());
    rmSync(join(root, "package.json"));
    const nested = join(root, "not-source", "deep");
    mkdirSync(nested, { recursive: true });
    expect(existsSync(join(root, "package.json"))).toBe(false);
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(false);
    expect(existsSync(join(root, ".git"))).toBe(false);
    expect(existsSync(join(root, "knip.jsonc"))).toBe(false);
    expect(existsSync(join(root, "dead-code.allowlist.json"))).toBe(false);

    const check = runCliLauncher(nested);
    expect(check.status).toBe(0);
    expect(
      (JSON.parse(check.stdout) as { scorecard: { strictViolations: number } }).scorecard
        .strictViolations,
    ).toBe(0);
    expect(existsSync(join(root, ".mountain", "arch", "architecture-scorecard.json"))).toBe(true);
    expect(existsSync(join(root, "knip.jsonc"))).toBe(false);
    expect(existsSync(join(root, "dead-code.allowlist.json"))).toBe(false);

    const report = execFileSync(process.execPath, [LAUNCHER, "--report", "--json"], {
      cwd: nested,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect((JSON.parse(report) as { strictViolations: number }).strictViolations).toBe(0);
  }, 60_000);

  it("fails loudly with the searched path when no manifest is found", () => {
    const empty = mkdtempSync(join(tmpdir(), "arch-consumer-empty-"));
    roots.push(empty);
    const nested = join(empty, "a", "b");
    mkdirSync(nested, { recursive: true });
    const result = runCliLauncher(nested);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    const envelope = errorEnvelope(result.stderr);
    expect(envelope.error.code).toBe("manifest-not-found");
    expect(envelope.error.message).toContain("architecture manifest not found walking up");
    expect(envelope.error.details.searchedPaths).toEqual(
      expect.arrayContaining([join(nested, ".mountain", "arch.manifest.json")]),
    );
    expect(envelope.error.details.origin).toBe(nested);
    expect(envelope.error.details).not.toHaveProperty("manifestPath");
  }, 30_000);

  it("honors explicit --root, --config-dir and --manifest overrides", () => {
    const root = writeFixture(CLEAN_FILES, manifestRegistry());
    const elsewhere = mkdtempSync(join(tmpdir(), "arch-consumer-elsewhere-"));
    roots.push(elsewhere);
    const withRoot = runCliLauncherArgs(elsewhere, ["--root", root, "--check", "--json"]);
    expect(withRoot.status).toBe(0);
    expect(
      (JSON.parse(withRoot.stdout) as { scorecard: { strictViolations: number } }).scorecard
        .strictViolations,
    ).toBe(0);

    const customRoot = writeFixture(CLEAN_FILES, manifestRegistry(), "config");
    const nested = join(customRoot, "not-source", "deep");
    mkdirSync(nested, { recursive: true });
    const missingDefault = runCliLauncher(nested);
    expect(missingDefault.status).toBe(2);
    const withConfigDir = runCliLauncherArgs(nested, [
      "--config-dir",
      "config",
      "--check",
      "--json",
    ]);
    expect(withConfigDir.status).toBe(0);
    expect(
      (JSON.parse(withConfigDir.stdout) as { scorecard: { strictViolations: number } }).scorecard
        .strictViolations,
    ).toBe(0);

    const manifestRoot = writeFixture(CLEAN_FILES, manifestRegistry());
    const customManifest = join(manifestRoot, ".mountain", "custom.json");
    renameSync(join(manifestRoot, ".mountain", "arch.manifest.json"), customManifest);
    const manifestNested = join(manifestRoot, "not-source", "deep");
    mkdirSync(manifestNested, { recursive: true });
    const withManifest = runCliLauncherArgs(manifestNested, [
      "--manifest",
      customManifest,
      "--check",
      "--json",
    ]);
    expect(withManifest.status).toBe(0);
    expect(
      (JSON.parse(withManifest.stdout) as { scorecard: { strictViolations: number } }).scorecard
        .strictViolations,
    ).toBe(0);

    const withRootRelativeManifest = runCliLauncherArgs(elsewhere, [
      "--root",
      manifestRoot,
      "--manifest",
      ".mountain/custom.json",
      "--check",
      "--json",
    ]);
    expect(withRootRelativeManifest.status).toBe(0);
    expect(
      (JSON.parse(withRootRelativeManifest.stdout) as { scorecard: { strictViolations: number } })
        .scorecard.strictViolations,
    ).toBe(0);
  }, 60_000);

  it("loads the base worktree policy through the same manifest override for --ratchet", () => {
    const rootManifest = manifestRegistry();
    const rootLevel = writeFixture(CLEAN_FILES, rootManifest, ".");
    writeFileSync(join(rootLevel, "..arch.manifest.json"), JSON.stringify(rootManifest), "utf8");
    commitRatchetFixture(rootLevel);
    const rootNested = join(rootLevel, "not-source", "deep");
    mkdirSync(rootNested, { recursive: true });

    const viaManifest = runCliLauncherArgs(rootNested, [
      "--manifest",
      join(rootLevel, "arch.manifest.json"),
      "--ratchet",
      "--base",
      "HEAD~1",
      "--json",
    ]);
    expect(viaManifest.status).toBe(1);
    expect(viaManifest.stderr).toBe("");
    const manifestComparison = JSON.parse(viaManifest.stdout) as {
      clean: boolean;
      failures: { code: string; treeId: string }[];
    };
    expect(manifestComparison.clean).toBe(false);
    expect(manifestComparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "app" }),
    ]);

    const viaDotDotBasename = runCliLauncherArgs(rootNested, [
      "--manifest",
      join(rootLevel, "..arch.manifest.json"),
      "--ratchet",
      "--base",
      "HEAD~1",
      "--json",
    ]);
    expect(viaDotDotBasename.status).toBe(1);
    expect(viaDotDotBasename.stderr).toBe("");
    const dotDotComparison = JSON.parse(viaDotDotBasename.stdout) as {
      failures: { code: string; treeId: string }[];
    };
    expect(dotDotComparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "app" }),
    ]);

    const viaConfigDirDot = runCliLauncherArgs(rootNested, [
      "--config-dir",
      ".",
      "--ratchet",
      "--base",
      "HEAD~1",
    ]);
    expect(viaConfigDirDot.status).toBe(1);
    expect(viaConfigDirDot.stderr).toBe("");
    expect(viaConfigDirDot.stdout).toContain("app: strict 0 -> 1, gate block -> block");

    const customRoot = writeFixture(CLEAN_FILES, manifestRegistry(), "config");
    commitRatchetFixture(customRoot);
    const customNested = join(customRoot, "not-source", "deep");
    mkdirSync(customNested, { recursive: true });
    const viaConfigDir = runCliLauncherArgs(customNested, [
      "--config-dir",
      "config",
      "--ratchet",
      "--base",
      "HEAD~1",
    ]);
    expect(viaConfigDir.status).toBe(1);
    expect(viaConfigDir.stderr).toBe("");
    expect(viaConfigDir.stdout).toContain("app: strict 0 -> 1, gate block -> block");

    const outside = runCliLauncherArgs(rootNested, [
      "--root",
      rootLevel,
      "--manifest",
      join(customRoot, "config", "arch.manifest.json"),
      "--ratchet",
      "--base",
      "HEAD~1",
    ]);
    expect(outside.status).toBe(2);
    expect(outside.stderr).toContain("live inside the project root");

    // Lexical containment alone accepts this path; its real target is outside
    // the declared root, so --ratchet must fail closed instead of returning 0.
    symlinkSync(join(customRoot, "config"), join(rootLevel, "escape-link"), "dir");
    const escaped = runCliLauncherArgs(rootNested, [
      "--root",
      rootLevel,
      "--manifest",
      join(rootLevel, "escape-link", "arch.manifest.json"),
      "--ratchet",
      "--base",
      "HEAD",
      "--json",
    ]);
    expect(escaped.status).toBe(2);
    const escapedEnvelope = errorEnvelope(escaped.stderr);
    expect(escapedEnvelope.error.code).toBe("operational-error");
    expect(escapedEnvelope.error.message).toContain("live inside the project root");
    expect(escapedEnvelope.error.details.manifestPath).toContain("escape-link");
  }, 120_000);

  it("runs the generic CLI from a non-TrailStep fixture working directory", () => {
    const cleanRoot = writeFixture(CLEAN_FILES, manifestRegistry());
    const clean = execFileSync(process.execPath, [LAUNCHER, "--check", "--json"], {
      cwd: cleanRoot,
      encoding: "utf8",
      timeout: 30_000,
    });
    const cleanParsed = JSON.parse(clean) as {
      scorecard: { strictViolations: number };
    };
    expect(cleanParsed.scorecard.strictViolations).toBe(0);

    const reachRoot = writeFixture(REACH_IN_FILES, manifestRegistry());
    let status = 0;
    let output = "";
    try {
      output = execFileSync(process.execPath, [LAUNCHER, "--check", "--json"], {
        cwd: reachRoot,
        encoding: "utf8",
        timeout: 30_000,
      });
    } catch (error) {
      const failed = error as { status?: number; stdout?: string };
      status = failed.status ?? 0;
      output = failed.stdout ?? "";
    }
    expect(status).toBe(1);
    const parsed = JSON.parse(output) as { diagnostics: { rule: string }[] };
    expect(parsed.diagnostics.some((d) => d.rule === "G8")).toBe(true);

    // displayPath keeps inside-root names that start with `..` relative while
    // an actually outside path stays absolute.
    const promptRoot = writeFixture(CLEAN_FILES, manifestRegistry());
    const insideOut: string[] = [];
    const insideErr: string[] = [];
    const insideStatus = runCli(["--root", promptRoot, "--emit-prompt", "..prompt.md"], {
      ...defaultDeps(),
      io: {
        cwd: promptRoot,
        stdout: (text) => insideOut.push(text),
        stderr: (text) => insideErr.push(text),
      },
      artifactWriters: { renderPrompt: () => 1 },
    });
    expect(insideStatus).toBe(0);
    expect(insideErr).toEqual([]);
    expect(insideOut.join("")).toContain("wrote ..prompt.md");

    const outsideOut: string[] = [];
    const outsideStatus = runCli(["--root", promptRoot, "--emit-prompt", "../outside.md"], {
      ...defaultDeps(),
      io: {
        cwd: promptRoot,
        stdout: (text) => outsideOut.push(text),
        stderr: () => undefined,
      },
      artifactWriters: { renderPrompt: () => 1 },
    });
    expect(outsideStatus).toBe(0);
    expect(outsideOut.join("")).toContain(`wrote ${resolve(promptRoot, "../outside.md")}`);
  }, 60_000);
});
