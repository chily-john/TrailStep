import type { RuleFixture } from "./rule-fixtures.js";

/**
 * The session rules' fixture pairs (W1-A): T-3's seeded tautology and T-4's
 * AS2-5 `spawnErrorCode` shape. They live beside `RULE_FIXTURES` rather than
 * inside it because that module owns the placement rules and had reached the
 * file-line budget; the naming suffix keeps these sources out of T-4's producer
 * scan, which is the same structural exemption fixtures already get.
 */
export const TEST_QUALITY_FIXTURES: Readonly<Record<"T-3" | "T-4", RuleFixture>> = {
  // T-3's fixture pair is the design's seeded shape: `expect(true).toBe(true)`
  // with no production call is the tautology the rule must name. The pass side
  // carries both the ordinary assertion and the identical-call determinism
  // idiom (`expect(render(x)).toBe(render(x))`), which T-3b must leave alone.
  "T-3": {
    pass: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts":
          "export const owner = 1;\nexport const render = (value: number): string => String(value);\n",
        "src/runtime/owner/owner.test.ts":
          'import { expect, it } from "vitest";\n' +
          'import { owner, render } from "./owner.js";\n' +
          'it("owner", () => {\n  expect(owner).toBe(1);\n  expect(render(owner)).toBe(render(owner));\n});\n',
      },
    },
    fail: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts": "export const owner = 1;\n",
        "src/runtime/owner/owner.test.ts":
          'import { expect, it } from "vitest";\n' +
          'it("tautology", () => {\n  expect(true).toBe(true);\n});\n',
      },
    },
  },
  // T-4's pair is AS2-5's shape: the test writes `spawnErrorCode`, exactly one
  // production module reads it, and nothing writes it. The pass side writes the
  // key from production, so the heuristic stays silent.
  "T-4": {
    pass: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts": "export const owner = { value: 1 };\n",
        "src/runtime/owner/owner.test.ts":
          'import { expect, it } from "vitest";\n' +
          'import { owner } from "./owner.js";\n' +
          'it("owner", () => {\n  expect({ value: 1 }).toEqual(owner);\n});\n',
      },
    },
    fail: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts":
          "export const readCode = (details: { spawnErrorCode?: unknown }): unknown =>\n" +
          '  typeof details.spawnErrorCode === "string" ? details.spawnErrorCode : undefined;\n',
        "src/runtime/owner/owner.test.ts":
          'import { expect, it } from "vitest";\n' +
          'import { readCode } from "./owner.js";\n' +
          'it("reads the code", () => {\n' +
          '  expect(readCode({ details: { spawnErrorCode: "EAGAIN" } })).toBe("EAGAIN");\n' +
          "});\n",
      },
    },
  },
};
