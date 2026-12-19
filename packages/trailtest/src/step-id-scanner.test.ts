import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { tmpProject } from "./sandbox.js";
import { discoverStepIds } from "./step-id-scanner.js";

function writeSource(root: string, relativePath: string, source: string): void {
  const full = path.join(root, relativePath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, source, "utf8");
}

describe("discoverStepIds", () => {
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
