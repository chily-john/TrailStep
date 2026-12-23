import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ArchRegistry,
  createDiagnostic,
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  type RepoRuleModule,
  type RuleSpec,
  runArchCheck,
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

const CLEAN_FILES: Record<string, string> = {
  "src/core/owner/owner.ts": "export const owner = 1;\n",
  "src/core/owner/private.ts": "export const privateValue = 1;\n",
  "src/core/consumer.ts":
    'import { owner } from "./owner/owner.js";\nexport const consumer = owner;\n',
};

const REACH_IN_FILES: Record<string, string> = {
  ...CLEAN_FILES,
  "src/core/consumer.ts":
    'import { privateValue } from "./owner/private.js";\nexport const consumer = privateValue;\n',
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

function writeFixture(files: Record<string, string>, manifest: ArchRegistry): string {
  const root = mkdtempSync(join(tmpdir(), "arch-consumer-fixture-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  writeFileSync(join(root, ".mountain", "arch.manifest.json"), JSON.stringify(manifest), "utf8");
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
    expect(missing.stderr).toContain("missing-rules.mjs");

    const invalidRoot = writeFixture(CLEAN_FILES, withModule);
    writeFileSync(
      join(invalidRoot, "rules.mjs"),
      'export const rules = [{ id: "R-fixture" }];\n',
      "utf8",
    );
    const invalid = runCliLauncher(invalidRoot);
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain("appliesTo");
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
  }, 60_000);
});
