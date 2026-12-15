import type { RuleFixture } from "./rule-fixtures.js";

/**
 * N-5's fixture pair (charter P3-D): the shared fixture fact owns `owner.json`
 * with `owner.ts` as its writer and reader. The pass side mentions that
 * declared artifact; the fail side mentions `stray.json`, a durable artifact
 * literal no fact declares.
 */
export const FACTS_FIXTURES: Readonly<Record<"N-5", RuleFixture>> = {
  "N-5": {
    pass: {
      files: {
        "src/contracts/owner/owner.ts":
          'import { writeFile } from "node:fs/promises";\nexport const owner = (): Promise<void> => writeFile("owner.json", "{}");\n',
      },
    },
    fail: {
      files: {
        "src/contracts/owner/owner.ts":
          'import { writeFile } from "node:fs/promises";\nexport const owner = (): Promise<void> => writeFile("stray.json", "{}");\n',
      },
    },
  },
};
