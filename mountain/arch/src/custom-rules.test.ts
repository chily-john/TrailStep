import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadArchRegistry, ManifestError } from "@mountain/policy";
import { afterEach, describe, expect, it } from "vitest";
import { ruleRegistryForManifest } from "./arch/arch.js";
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

/* Rule-module fixtures spawn the real arch CLI (and sometimes tsc) in temp
 * projects; the explicit per-test timeouts are justified slow opt-ins over the
 * shared 10s default. */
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

  it("loads a .ts manifest rule module importing a sibling .ts via .js without any source loader", () => {
    const manifest = manifestWithRules(
      ["rules.ts"],
      {
        "R-helper": {
          severity: "report",
          anchor: "R-helper | sibling .js import",
          fix: "Keep the sibling helper.",
        },
      },
      ["R-helper"],
    );
    const root = writeProject(
      {
        "package.json": JSON.stringify({ type: "module" }),
        "helper.ts": `export const helperRule = {
  id: "R-helper",
  appliesTo: "per-tree",
  run: () => [],
};
`,
        "rules.ts": `import { helperRule } from "./helper.js";

export const rules = [helperRule];
`,
      },
      manifest,
    );
    // This test runs inside Vitest with no launch.mjs or typescript-loader.mjs
    // registered: the registry must redirect only its own manifest load.
    const registry = ruleRegistryForManifest(loadArchRegistry(root), root);
    expect(registry.has("R-helper")).toBe(true);

    // The hook must be gone after a successful load: a fresh .js require whose
    // target exists only as .ts must fail rather than silently redirect.
    writeFileSync(join(root, "leak-after-success.ts"), "export const leaked = 1;\n", "utf8");
    const requireFromRoot = createRequire(join(root, "anchor.cjs"));
    expect(() => requireFromRoot(join(root, "leak-after-success.js"))).toThrow();

    // Symlinked project roots resolve through their canonical path too.
    const linkRoot = `${root}-link`;
    symlinkSync(root, linkRoot, "dir");
    try {
      expect(ruleRegistryForManifest(loadArchRegistry(linkRoot), linkRoot).has("R-helper")).toBe(
        true,
      );
    } finally {
      rmSync(linkRoot, { recursive: true, force: true });
    }
  });

  it("deregisters the manifest redirect hook after failed and unsupported loads", () => {
    const rules = {
      "R-helper": {
        severity: "report",
        anchor: "R-helper | failed load",
        fix: "Keep the module valid.",
      },
    };
    const unsupportedRoot = writeProject(
      {
        "package.json": JSON.stringify({ type: "module" }),
        "rules.ts": "export enum Color { Red = 1 }\nexport const rules = [];\n",
      },
      manifestWithRules(["rules.ts"], rules, ["R-helper"]),
    );
    expect(() =>
      ruleRegistryForManifest(loadArchRegistry(unsupportedRoot), unsupportedRoot),
    ).toThrow(ManifestError);
    writeFileSync(join(unsupportedRoot, "leak-after-failure.ts"), "export const leaked = 1;\n");
    expect(() =>
      createRequire(join(unsupportedRoot, "anchor.cjs"))(
        join(unsupportedRoot, "leak-after-failure.js"),
      ),
    ).toThrow();

    const missingNestedRoot = writeProject(
      {
        "package.json": JSON.stringify({ type: "module" }),
        "rules.ts": 'import { missing } from "./missing-helper.js";\nexport const rules = [];\n',
      },
      manifestWithRules(["rules.ts"], rules, ["R-helper"]),
    );
    expect(() =>
      ruleRegistryForManifest(loadArchRegistry(missingNestedRoot), missingNestedRoot),
    ).toThrow(ManifestError);
    writeFileSync(join(missingNestedRoot, "leak-after-nested.ts"), "export const leaked = 1;\n");
    expect(() =>
      createRequire(join(missingNestedRoot, "anchor.cjs"))(
        join(missingNestedRoot, "leak-after-nested.js"),
      ),
    ).toThrow();
  });

  it("classifies missing declared modules and nested missing imports distinctly", () => {
    const rules = {
      "R-helper": {
        severity: "report",
        anchor: "R-helper | classification",
        fix: "Point at a real module.",
      },
    };
    const topMissingRoot = writeProject(
      CLEAN_FILES,
      manifestWithRules(["missing-rules.mjs"], rules, ["R-helper"]),
    );
    let topMissing: unknown;
    try {
      ruleRegistryForManifest(loadArchRegistry(topMissingRoot), topMissingRoot);
    } catch (error) {
      topMissing = error;
    }
    expect(topMissing).toBeInstanceOf(ManifestError);
    expect((topMissing as ManifestError).code).toBe("rule-module-missing");
    expect((topMissing as ManifestError).message).toContain("missing-rules.mjs");

    const nonFileRoot = writeProject(
      CLEAN_FILES,
      manifestWithRules(["rules.mjs"], rules, ["R-helper"]),
    );
    mkdirSync(join(nonFileRoot, "rules.mjs"));
    let nonFile: unknown;
    try {
      ruleRegistryForManifest(loadArchRegistry(nonFileRoot), nonFileRoot);
    } catch (error) {
      nonFile = error;
    }
    expect(nonFile).toBeInstanceOf(ManifestError);
    expect((nonFile as ManifestError).code).toBe("rule-module-missing");

    const nestedRoot = writeProject(
      {
        "package.json": JSON.stringify({ type: "module" }),
        "rules.ts": 'import { missing } from "./missing-helper.js";\nexport const rules = [];\n',
      },
      manifestWithRules(["rules.ts"], rules, ["R-helper"]),
    );
    let nested: unknown;
    try {
      ruleRegistryForManifest(loadArchRegistry(nestedRoot), nestedRoot);
    } catch (error) {
      nested = error;
    }
    expect(nested).toBeInstanceOf(ManifestError);
    const structured = nested as ManifestError;
    expect(structured.code).toBe("rule-module-load-failed");
    expect(structured.message).toContain("missing-helper.js");
    expect(structured.details.module).toBe("rules.ts");
  });

  it("documents ESM-in-CJS .ts rule module failures with a safe module-type hint", () => {
    const rules = {
      "R-helper": {
        severity: "report",
        anchor: "R-helper | esm hint",
        fix: "Use an ES module package or .mts.",
      },
    };
    const cases = [
      {
        label: "import-led",
        source: 'import { helperRule } from "./helper.js";\nexport const rules = [helperRule];\n',
        syntax: "Cannot use import statement outside a module",
      },
      {
        label: "export-led",
        source: `export const rules = [{ id: "R-helper", appliesTo: "per-tree", run: () => [] }];\n`,
        syntax: "Unexpected token 'export'",
      },
    ] as const;
    for (const { label, source, syntax } of cases) {
      const root = writeProject(
        {
          "package.json": JSON.stringify({ type: "commonjs" }),
          "helper.ts": `export const helperRule = { id: "R-helper", appliesTo: "per-tree", run: () => [] };\n`,
          "rules.ts": source,
        },
        manifestWithRules(["rules.ts"], rules, ["R-helper"]),
      );
      const result = runCli(root, ["--root", root, "--check", "--json"]);
      expect(result.status, label).toBe(2);
      expect(result.stdout, label).toBe("");
      const lines = result.stderr.trim().split("\n");
      const envelope = JSON.parse(lines.at(-1) ?? "") as {
        error: { code: string; message: string; details: Record<string, unknown> };
      };
      expect(envelope.error.code, label).toBe("rule-module-load-failed");
      expect(envelope.error.message, label).toContain(syntax);
      expect(envelope.error.message, label).toContain('"type": "module"');
      expect(envelope.error.message, label).toContain(".mts/.mjs");
      expect(envelope.error.details.module, label).toBe("rules.ts");
    }

    for (const type of ["module", undefined] as const) {
      const root = writeProject(
        {
          ...CLEAN_FILES,
          ...(type === undefined ? {} : { "package.json": JSON.stringify({ type }) }),
          "src/helper.ts": `export const helperRule = { id: "R-helper", appliesTo: "per-tree", run: () => [] };\n`,
          "src/rules.ts":
            'import { helperRule } from "./helper.js";\nexport const rules = [helperRule];\n',
        },
        manifestWithRules(["src/rules.ts"], rules, ["R-helper"]),
      );
      const result = runCli(root, ["--root", root, "--check"]);
      expect(result.status, String(type)).toBe(0);
      expect(result.stderr, String(type)).toBe("");
    }

    const arbitraryRoot = writeProject(
      {
        "package.json": JSON.stringify({ type: "module" }),
        "rules.ts": 'JSON.parse("{");\nexport const rules = [];\n',
      },
      manifestWithRules(["rules.ts"], rules, ["R-helper"]),
    );
    const arbitrary = runCli(arbitraryRoot, ["--root", arbitraryRoot, "--check", "--json"]);
    expect(arbitrary.status).toBe(2);
    const arbitraryEnvelope = JSON.parse(arbitrary.stderr.trim().split("\n").at(-1) ?? "") as {
      error: { code: string; message: string };
    };
    expect(arbitraryEnvelope.error.code).toBe("rule-module-load-failed");
    expect(arbitraryEnvelope.error.message).not.toContain(
      "Hint: Node loaded this module as CommonJS",
    );
    expect(arbitraryEnvelope.error.message).not.toContain('"type": "module"');
  }, 60_000);

  it("warns on stderr for a typeless nearest package.json while still succeeding", () => {
    const root = writeProject(
      {
        ...CLEAN_FILES,
        "package.json": JSON.stringify({ name: "typeless", private: true }),
        "src/helper.ts":
          'export const helperRule = { id: "R-helper", appliesTo: "per-tree", run: () => [] };\n',
        "src/rules.ts":
          'import { helperRule } from "./helper.js";\nexport const rules = [helperRule];\n',
      },
      manifestWithRules(
        ["src/rules.ts"],
        {
          "R-helper": {
            severity: "report",
            anchor: "R-helper | typeless package",
            fix: "Keep the helper import.",
          },
        },
        ["R-helper"],
      ),
    );
    const result = spawnSync(process.execPath, [LAUNCHER, "--root", root, "--check"], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("MODULE_TYPELESS_PACKAGE_JSON");
  }, 120_000);

  it("loads commonjs-syntax .ts rule modules under type commonjs", () => {
    const root = writeProject(
      {
        ...CLEAN_FILES,
        "package.json": JSON.stringify({ type: "commonjs" }),
        "src/rules.ts": `const rule = { id: "R-helper", appliesTo: "per-tree", run: () => [] };
module.exports = [rule];
`,
      },
      manifestWithRules(
        ["src/rules.ts"],
        {
          "R-helper": {
            severity: "report",
            anchor: "R-helper | commonjs ts",
            fix: "Keep CJS syntax in CJS packages.",
          },
        },
        ["R-helper"],
      ),
    );
    const result = runCli(root, ["--root", root, "--check"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});
