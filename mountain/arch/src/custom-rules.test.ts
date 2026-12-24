import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ArchRegistry,
  createRuleRegistry,
  defineRuleModule,
  defineRuleModules,
  runArchCheck,
} from "./index.js";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAUNCHER = join(PACKAGE_ROOT, "launch.mjs");
const CLI_ENTRY = join(PACKAGE_ROOT, "src", "cli", "cli.ts");
const TYPESCRIPT_LOADER = join(PACKAGE_ROOT, "typescript-loader.mjs");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CLEAN_FILES: Record<string, string> = {
  "src/core/owner/owner.ts": "export const owner = 1;\n",
  "src/core/consumer.ts":
    'import { owner } from "./owner/owner.js";\nexport const consumer = owner;\n',
};

function writeProject(files: Record<string, string>, manifest: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "arch-custom-rules-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  writeFileSync(join(root, ".mountain", "arch.manifest.json"), JSON.stringify(manifest), "utf8");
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

function runProcess(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  try {
    const stdout = execFileSync(command, args, {
      cwd: options.cwd,
      env: options.env,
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

function runCli(
  cwd: string,
  args: readonly string[],
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  return runProcess(process.execPath, [LAUNCHER, ...args], { cwd });
}

function runSourceEntryCli(
  cwd: string,
  args: readonly string[],
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  return runProcess(
    process.execPath,
    ["--import", pathToFileURL(TYPESCRIPT_LOADER).href, CLI_ENTRY, ...args],
    { cwd, env: { ...process.env, ARCH_SOURCE_MODE: "1" } },
  );
}

function linkArchPackage(root: string): void {
  const link = join(root, "node_modules", "@mountain", "arch");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(PACKAGE_ROOT, link, "junction");
}

function diagnosticSource(id: string, file: string): string {
  return `(graph, manifest) => {
    const spec = manifest.rules[${JSON.stringify(id)}];
    return [{
      rule: ${JSON.stringify(id)},
      severity: spec.severity,
      file: ${JSON.stringify(file)},
      line: 1,
      column: 1,
      target: "custom",
      message: ${JSON.stringify(`${id} custom finding`)},
      fix: spec.fix,
      docAnchor: spec.anchor,
      docUri: manifest.docUri,
      set: spec.severity === "strict" ? "hard" : "report",
    }];
  }`;
}

function manifestWithRules(
  ruleModules: readonly string[] | undefined,
  rules: Record<string, unknown>,
  ruleOrder: readonly string[],
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    trees: [{ id: "app", root: "." }],
    rules,
    ruleOrder,
    ...(ruleModules === undefined ? {} : { ruleModules }),
  };
}

const JS_RULE = `export const rules = [{
  id: "R-js",
  appliesTo: "per-tree",
  run: ${diagnosticSource("R-js", "src/core/consumer.ts")},
}];\n`;

const TS_RULE = `interface RuleSpecLike {
  severity: "strict" | "report" | "review";
  anchor: string;
  fix: string;
}

const buildRule = (manifest: { rules: Record<string, RuleSpecLike>; docUri: string }): unknown => {
  const spec: RuleSpecLike = manifest.rules["R-ts"] as RuleSpecLike;
  return {
    rule: "R-ts",
    severity: spec.severity,
    file: "src/core/owner/owner.ts" as string,
    line: 1,
    column: 1,
    target: "custom",
    message: "R-ts custom finding",
    fix: spec.fix,
    docAnchor: spec.anchor,
    docUri: manifest.docUri,
    set: spec.severity === "strict" ? "hard" : "report",
  };
};

export const rules = [
  {
    id: "R-ts",
    appliesTo: "per-tree",
    run: (_graph: unknown, manifest: ManifestLike) => [buildRule(manifest)],
  },
];\n`;

describe("custom rule module authoring", () => {
  it("loads compiled JS and erasable TS rule modules from a temp consumer project", () => {
    const manifest = manifestWithRules(
      ["rules.mjs", "src/rules.ts"],
      {
        "R-js": {
          severity: "strict",
          anchor: "R-js | js module rule",
          fix: "Apply the js module fix.",
          scope: { include: ["src/core/consumer.ts"] },
        },
        "R-ts": {
          severity: "report",
          anchor: "R-ts | ts module rule",
          fix: "Apply the ts module fix.",
          scope: { include: ["src/core/owner/**"] },
        },
      },
      ["R-js", "R-ts"],
    );
    const root = writeProject(
      { ...CLEAN_FILES, "rules.mjs": JS_RULE, "src/rules.ts": TS_RULE },
      manifest,
    );

    const result = runCli(root, ["--check", "--json"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout) as {
      diagnostics: {
        rule: string;
        severity: string;
        file: string;
        fix: string;
        anchor: string;
        set: string;
      }[];
    };
    expect(parsed.diagnostics.find((d) => d.rule === "R-js")).toMatchObject({
      severity: "strict",
      file: "src/core/consumer.ts",
      fix: "Apply the js module fix.",
      anchor: "R-js | js module rule",
      set: "hard",
    });
    expect(parsed.diagnostics.find((d) => d.rule === "R-ts")).toMatchObject({
      severity: "report",
      file: "src/core/owner/owner.ts",
      fix: "Apply the ts module fix.",
      anchor: "R-ts | ts module rule",
      set: "report",
    });
  }, 120_000);

  it("loads manifest rule modules that import @mountain/arch helpers through the CLI entrypoint", () => {
    const manifest = manifestWithRules(
      ["rules.mjs", "src/rules.ts"],
      {
        "R-js": {
          severity: "strict",
          anchor: "R-js | helper import",
          fix: "Apply the js helper fix.",
          scope: { include: ["src/core/consumer.ts"] },
        },
        "R-ts": {
          severity: "report",
          anchor: "R-ts | helper import",
          fix: "Apply the ts helper fix.",
          scope: { include: ["src/core/owner/**"] },
        },
      },
      ["R-js", "R-ts"],
    );
    const jsRule = `import { createDiagnostic, defineRuleModule, defineRuleModules } from "@mountain/arch";

const rule = defineRuleModule({
  id: "R-js",
  appliesTo: "per-tree",
  run: (_graph, manifest) => [
    createDiagnostic(manifest, "R-js", {
      file: "src/core/consumer.ts",
      line: 1,
      column: 1,
      target: "helper import",
      message: "R-js custom finding",
    }),
  ],
});

export const rules = defineRuleModules([rule]);
`;
    const tsRule = `import { createDiagnostic, defineRuleModule, type RuleModule } from "@mountain/arch";

const rule: RuleModule = defineRuleModule({
  id: "R-ts",
  appliesTo: "per-tree",
  run: (_graph, manifest) => [
    createDiagnostic(manifest, "R-ts", {
      file: "src/core/owner/owner.ts" as string,
      line: 1,
      column: 1,
      target: "helper import",
      message: "R-ts custom finding",
    }),
  ],
});

export const rules: readonly RuleModule[] = [rule];
`;
    const root = writeProject(
      { ...CLEAN_FILES, "rules.mjs": jsRule, "src/rules.ts": tsRule },
      manifest,
    );
    linkArchPackage(root);

    const result = runSourceEntryCli(root, ["--root", root, "--check", "--json"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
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
    expect(parsed.diagnostics.find((d) => d.rule === "R-js")).toMatchObject({
      severity: "strict",
      file: "src/core/consumer.ts",
      message: "R-js custom finding",
      fix: "Apply the js helper fix.",
      anchor: "R-js | helper import",
      set: "hard",
    });
    expect(parsed.diagnostics.find((d) => d.rule === "R-ts")).toMatchObject({
      severity: "report",
      file: "src/core/owner/owner.ts",
      message: "R-ts custom finding",
      fix: "Apply the ts helper fix.",
      anchor: "R-ts | helper import",
      set: "report",
    });
  }, 120_000);

  it("runs a typed custom rule override through programmatic rules and ruleRegistry", () => {
    const override = defineRuleModule({
      id: "G8",
      appliesTo: "per-tree",
      run: (_graph, manifest) => {
        const spec = manifest.rules.G8;
        if (spec === undefined) return [];
        return [
          {
            rule: "G8",
            severity: spec.severity,
            file: "src/core/consumer.ts",
            line: 1,
            column: 1,
            target: "custom override",
            message: "custom G8 override finding",
            fix: spec.fix,
            docAnchor: spec.anchor,
            docUri: manifest.docUri,
            set: spec.severity === "strict" ? "hard" : "report",
          },
        ];
      },
    });
    const modules = defineRuleModules([override]);
    const manifest = manifestWithRules(
      undefined,
      {
        G8: {
          severity: "strict",
          anchor: "G8 | authored override",
          fix: "Apply the authored override fix.",
          scope: { include: ["src/core/consumer.ts"] },
        },
      },
      ["G8"],
    ) as unknown as ArchRegistry;
    const root = writeProject(CLEAN_FILES, manifest as unknown as Record<string, unknown>);

    for (const result of [
      runArchCheck({ root, rules: modules }),
      runArchCheck({ root, ruleRegistry: createRuleRegistry(modules) }),
    ]) {
      expect(result.blocking).toBe(true);
      const diagnostic = result.report.trees[0]?.diagnostics.find((d) => d.rule === "G8");
      expect(diagnostic).toMatchObject({
        rule: "G8",
        severity: "strict",
        file: "src/core/consumer.ts",
        fix: "Apply the authored override fix.",
        docAnchor: "G8 | authored override",
      });
      expect(diagnostic?.message).toBe("custom G8 override finding");
    }

    const scopedOut = {
      ...manifest,
      rules: {
        G8: {
          severity: "strict",
          anchor: "G8 | authored override",
          fix: "Apply the authored override fix.",
          scope: { exclude: ["src/core/consumer.ts"] },
        },
      },
    } as unknown as ArchRegistry;
    const scopedRoot = writeProject(CLEAN_FILES, scopedOut as unknown as Record<string, unknown>);
    const scopedResult = runArchCheck({ root: scopedRoot, rules: modules });
    expect(scopedResult.blocking).toBe(false);
    expect(scopedResult.report.trees[0]?.diagnostics).toEqual([]);
  });

  it("rejects runArchCheck when both rules and ruleRegistry are supplied", () => {
    const modules = defineRuleModules([
      defineRuleModule({ id: "R-both", appliesTo: "per-tree", run: () => [] }),
    ]);
    const manifest = manifestWithRules(
      undefined,
      {
        "R-both": {
          severity: "strict",
          anchor: "R-both | mutual exclusion",
          fix: "Supply either rules or ruleRegistry.",
        },
      },
      ["R-both"],
    );
    const root = writeProject(CLEAN_FILES, manifest);

    expect(() =>
      runArchCheck({
        root,
        rules: modules,
        ruleRegistry: createRuleRegistry(modules),
      }),
    ).toThrow(/rules.*ruleRegistry.*mutually exclusive/u);
  });

  it("overrides a built-in rule id from a manifest ruleModules module (genuine replacement)", () => {
    const reachIn = {
      "src/app.ts": 'import { secret } from "./ui/private.js";\nexport const app = secret;\n',
      "src/ui/ui.ts": "export const ui = 1;\n",
      "src/ui/private.ts": "export const secret = 2;\n",
    };
    const rules = {
      G8: {
        severity: "strict",
        anchor: "G8 | manifest override",
        fix: "Apply the manifest override fix.",
      },
    };

    // Control: the built-in G8 fires on this reach-in fixture.
    const controlRoot = writeProject(reachIn, manifestWithRules(undefined, rules, ["G8"]));
    const control = runCli(controlRoot, ["--check", "--json"]);
    expect(control.status).toBe(1);
    const controlDiagnostics = (
      JSON.parse(control.stdout) as { diagnostics: { rule: string; message: string }[] }
    ).diagnostics.filter((diagnostic) => diagnostic.rule === "G8");
    expect(controlDiagnostics.length).toBeGreaterThan(0);
    expect(controlDiagnostics[0]?.message).not.toBe("G8 custom finding");

    // Manifest ruleModules replaces the built-in implementation for the same id.
    const overrideRoot = writeProject(
      {
        ...reachIn,
        "rules.mjs": `export const rules = [{\n  id: "G8",\n  appliesTo: "per-tree",\n  run: ${diagnosticSource("G8", "src/app.ts")},\n}];\n`,
      },
      manifestWithRules(["rules.mjs"], rules, ["G8"]),
    );
    const override = runCli(overrideRoot, ["--check", "--json"]);
    expect(override.status).toBe(1);
    const diagnostics = (
      JSON.parse(override.stdout) as {
        diagnostics: { rule: string; file: string; message: string; anchor: string }[];
      }
    ).diagnostics.filter((diagnostic) => diagnostic.rule === "G8");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      rule: "G8",
      file: "src/app.ts",
      message: "G8 custom finding",
      anchor: "G8 | manifest override",
    });
  }, 120_000);

  it("fails closed with a structured problem code for unsupported TypeScript enum rule modules", () => {
    const manifest = manifestWithRules(
      ["rules.ts"],
      { "R-enum": { severity: "strict", anchor: "R-enum | enum", fix: "Compile rules to JS." } },
      ["R-enum"],
    );
    const root = writeProject(
      {
        ...CLEAN_FILES,
        "rules.ts": "export enum Color { Red = 1 }\nexport const rules = [];\n",
      },
      manifest,
    );
    const result = runCli(root, ["--check"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("rule-module-unsupported-syntax");
    expect(result.stderr).toContain("rules.ts");
  }, 120_000);

  it("fails closed with structured errors for traversal and malformed modules", () => {
    const rules = {
      "R-js": { severity: "strict", anchor: "R-js | rule", fix: "Fix it." },
    };
    const traversal = writeProject(
      CLEAN_FILES,
      manifestWithRules(["nested/../escape.mjs"], rules, ["R-js"]),
    );
    const traversalResult = runCli(traversal, ["--check"]);
    expect(traversalResult.status).toBe(2);
    expect(traversalResult.stderr).toContain("rule-module-path-invalid");
    expect(traversalResult.stderr).toContain("nested/../escape.mjs");

    // A filename that starts with `..` is still inside the project root.
    const dotDotBasename = writeProject(
      { ...CLEAN_FILES, "..rules.mjs": JS_RULE },
      manifestWithRules(["..rules.mjs"], rules, ["R-js"]),
    );
    const dotDotResult = runCli(dotDotBasename, ["--check", "--json"]);
    expect(dotDotResult.status).toBe(1);
    expect(dotDotResult.stderr).toBe("");
    const dotDotDiagnostics = (
      JSON.parse(dotDotResult.stdout) as { diagnostics: { rule: string }[] }
    ).diagnostics;
    expect(dotDotDiagnostics.some((diagnostic) => diagnostic.rule === "R-js")).toBe(true);

    const malformed = writeProject(
      { ...CLEAN_FILES, "rules.mjs": "export const rules = [{ id: 'R-js' }];\n" },
      manifestWithRules(["rules.mjs"], rules, ["R-js"]),
    );
    const malformedResult = runCli(malformed, ["--check"]);
    expect(malformedResult.status).toBe(2);
    expect(malformedResult.stderr).toContain("rule-module-malformed");
    expect(malformedResult.stderr).toContain("appliesTo");

    const missing = writeProject(
      CLEAN_FILES,
      manifestWithRules(["missing-rules.mjs"], rules, ["R-js"]),
    );
    const missingResult = runCli(missing, ["--check"]);
    expect(missingResult.status).toBe(2);
    expect(missingResult.stderr).toContain("rule-module-missing");
    expect(missingResult.stderr).toContain('rule module "missing-rules.mjs"');
  }, 120_000);
});
