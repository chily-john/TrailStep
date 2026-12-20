import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { tmpProject } from "./sandbox.js";
import { discoverStepIds } from "./step-id-scanner.js";

function writeSource(root: string, relativePath: string, source: string): void {
  const full = path.join(root, relativePath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, source, "utf8");
}

describe("discoverStepIds", () => {
  it("resolves typescript from the scanned fixture project before the tool location", () => {
    const root = tmpProject("trailtest-step-ids-fixture-typescript-");
    const realTypescript = createRequire(import.meta.url).resolve("typescript");
    const marker = path.join(root, "fixture-typescript-loaded.txt");
    writeSource(
      root,
      "node_modules/typescript/package.json",
      JSON.stringify({ name: "typescript", version: "0.0.0-fixture", main: "index.cjs" }),
    );
    writeSource(
      root,
      "node_modules/typescript/index.cjs",
      [
        'const fs = require("node:fs");',
        `const realTypescript = require(${JSON.stringify(realTypescript)});`,
        `fs.writeFileSync(${JSON.stringify(marker)}, "loaded");`,
        "module.exports = realTypescript;",
      ].join("\n"),
    );
    writeSource(root, "src/step.ts", 'step({ id: "fixture-step" });\n');

    const discovery = discoverStepIds(root);

    expect(readFileSync(marker, "utf8")).toBe("loaded");
    expect(discovery).toEqual({
      literals: [{ id: "fixture-step", where: "src/step.ts:0" }],
      unreadable: [],
    });
  });

  it("falls back to the typescript available alongside @trailstep/trailtest", () => {
    const root = tmpProject("trailtest-step-ids-fallback-typescript-");
    writeSource(root, "src/step.ts", 'step({ id: "fallback-step" });\n');

    expect(existsSync(path.join(root, "node_modules"))).toBe(false);
    expect(discoverStepIds(root)).toEqual({
      literals: [{ id: "fallback-step", where: "src/step.ts:0" }],
      unreadable: [],
    });
  });

  it("fails with a helpful error when neither the project nor the tool location provides typescript", () => {
    const toolRoot = tmpProject("trailtest-step-ids-no-typescript-tool-");
    const projectRoot = tmpProject("trailtest-step-ids-no-typescript-project-");
    writeSource(projectRoot, "src/step.ts", 'step({ id: "x" });\n');
    const copiedScanner = path.join(toolRoot, "step-id-scanner.ts");
    copyFileSync(fileURLToPath(new URL("./step-id-scanner.ts", import.meta.url)), copiedScanner);
    const script = [
      `import { discoverStepIds } from ${JSON.stringify(pathToFileURL(copiedScanner).href)};`,
      "try {",
      `  discoverStepIds(${JSON.stringify(projectRoot)});`,
      "  console.log(JSON.stringify({ ok: true }));",
      "} catch (error) {",
      "  console.log(JSON.stringify({ message: error.message, causeCode: error.cause?.code }));",
      "}",
    ].join("\n");
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
    });

    expect(JSON.parse(stdout.trim().split("\n").at(-1) ?? "")).toEqual({
      message:
        'discoverStepIds requires the "typescript" package; install it in the scanned project or alongside @trailstep/trailtest to parse production sources.',
      causeCode: "MODULE_NOT_FOUND",
    });
  });

  it("reads literal and same-file const string ids from production sources only", () => {
    const root = tmpProject("trailtest-step-ids-");
    writeSource(
      root,
      "src/steps/literal.ts",
      '// step({ id: "commented-out" })\nstep({ id: "literal-step" });\n',
    );
    writeSource(
      root,
      "src/steps/const.ts",
      'const CONST_STEP_ID = "const-step";\nexport const s = step({ id: CONST_STEP_ID });\n',
    );
    writeSource(
      root,
      "src/steps/template.ts",
      "const TEMPLATE_STEP_ID = `template-step`;\nstep({ id: TEMPLATE_STEP_ID });\n",
    );
    writeSource(root, "src/steps/literal.test.ts", 'step({ id: "test-only-step" });\n');
    writeSource(root, "src/steps/notes.txt", 'step({ id: "not-typescript" });\n');

    const discovery = discoverStepIds(root);

    expect(discovery.unreadable).toEqual([]);
    expect(discovery.literals).toEqual([
      { id: "const-step", where: "src/steps/const.ts:1" },
      { id: "literal-step", where: "src/steps/literal.ts:1" },
      { id: "template-step", where: "src/steps/template.ts:1" },
    ]);
  });

  it("reports dynamic, non-const and non-inline ids as unreadable", () => {
    const root = tmpProject("trailtest-step-ids-dynamic-");
    writeSource(
      root,
      "src/dynamic.ts",
      [
        'const PREFIX = "step";',
        "step({ id: `" + "$" + "{PREFIX}-" + "$" + "{suffix}` });",
        "step({ id: dynamicId });",
        'let mutableId = "mutable";',
        "step({ id: mutableId });",
        "step(buildConfig());",
        'step({ title: "no id" });',
      ].join("\n"),
    );

    const discovery = discoverStepIds(root);

    expect(discovery.literals).toEqual([]);
    expect(discovery.unreadable).toEqual([
      {
        where: "src/dynamic.ts:1",
        reason: "step() `id` is not a statically readable string literal",
      },
      {
        where: "src/dynamic.ts:2",
        reason: "step() `id` references dynamicId, which is not a declared const string literal",
      },
      {
        where: "src/dynamic.ts:4",
        reason: "step() `id` references mutableId, which is not a declared const string literal",
      },
      {
        where: "src/dynamic.ts:5",
        reason: "step() was not called with an inline object literal",
      },
      {
        where: "src/dynamic.ts:6",
        reason: "step() config has no `id` property",
      },
    ]);
  });
});
