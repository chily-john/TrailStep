import type { RuleFixture } from "./rule-fixtures.js";

/**
 * The test-quality fixture pair (W1-A): T-3's seeded tautology. It lives beside
 * `RULE_FIXTURES` rather than inside it because that module owns the placement
 * rules and had reached the file-line budget; the naming suffix keeps these
 * sources in the same structural exemption fixtures get.
 */
export const TEST_QUALITY_FIXTURES: Readonly<Record<"T-3", RuleFixture>> = {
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
};
