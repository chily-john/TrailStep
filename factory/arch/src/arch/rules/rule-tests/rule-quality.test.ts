import { describe, expect, it } from "vitest";
import { manifest, type TestQualityDeclaration } from "../../manifest.js";
import { FIXTURE_MANIFEST, type FixtureCase, runRuleOnFixture } from "../shared/shared.js";

/**
 * T-3/T-4 semantics, pinned per check. Every case is a graph fixture, so the
 * read seam is in-memory and the assertions never touch the real tree. The
 * design's seeds are here literally: the T-3b tautology, the empty callback,
 * and AS2-5's `spawnErrorCode` (one reader, no writer).
 */

const OWNER = "src/runtime/owner/owner.ts";
const OWNER_TEST = "src/runtime/owner/owner.test.ts";

function fixture(testSource: string, production = "export const owner = 1;\n"): FixtureCase {
  return { includeTests: true, files: { [OWNER]: production, [OWNER_TEST]: testSource } };
}

function t3(fixtureCase: FixtureCase, override = FIXTURE_MANIFEST) {
  return runRuleOnFixture("T-3", fixtureCase, undefined, override);
}

function codes(diagnostics: readonly { readonly message: string }[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.message.split(":")[0] ?? "");
}

const IMPORT_OWNER = 'import { owner } from "./owner.js";\n';

describe("T-3a: a test file with no assertion call", () => {
  it("reports a file whose body declares no assertion", () => {
    const diagnostics = t3(
      fixture(`import { it } from "vitest";\n${IMPORT_OWNER}it("owner", () => {\n  owner;\n});\n`),
    );

    expect(codes(diagnostics)).toContain("test-no-assertion");
    const [diagnostic] = diagnostics.filter((entry) =>
      entry.message.startsWith("test-no-assertion"),
    );
    expect(diagnostic).toMatchObject({
      rule: "T-3",
      severity: "strict",
      set: "hard",
      file: OWNER_TEST,
      target: "no assertion call",
      fix: manifest.rules["T-3"].fix,
      docAnchor: manifest.rules["T-3"].anchor,
    });
  });

  it("accepts every name in the closed vocabulary", () => {
    for (const call of [
      "expect(owner).toBe(1);",
      'assert.ok(owner, "ok");',
      "expect.soft(owner).toBe(1);",
      "expect.poll(() => owner).toBe(1);",
      "assert.strictEqual(owner, 1);",
      "strictEqual(owner, 1);",
      "deepEqual(owner, 1);",
      "deepStrictEqual(owner, 1);",
      "equal(owner, 1);",
    ]) {
      const diagnostics = t3(
        fixture(
          `import { it } from "vitest";\n${IMPORT_OWNER}it("owner", () => {\n  ${call}\n});\n`,
        ),
      );
      expect(codes(diagnostics), call).not.toContain("test-no-assertion");
    }
  });

  it("does not treat an unrelated call as an assertion", () => {
    const diagnostics = t3(
      fixture(
        `import { it } from "vitest";\n${IMPORT_OWNER}it("owner", () => {\n  console.log(owner);\n});\n`,
      ),
    );
    expect(codes(diagnostics)).toContain("test-no-assertion");
  });
});

describe("T-3b: a tautology", () => {
  it("reports a literal asserted against itself", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  expect(true).toBe(true);\n});\n`,
      ),
    );

    const tautologies = diagnostics.filter((entry) => entry.message.startsWith("test-tautology"));
    expect(tautologies).toHaveLength(1);
    expect(tautologies[0]?.message).toContain("literal against the same literal");
    expect(tautologies[0]?.line).toBe(4);
    expect(tautologies[0]?.target).toBe("toBe");
  });

  it("reports a boolean or nullish literal under a truthiness matcher", () => {
    for (const assertion of [
      "expect(false).toBeFalsy();",
      "expect(null).toBeNull();",
      "expect(undefined).toBeUndefined();",
      "expect(true).toBeDefined();",
    ]) {
      const diagnostics = t3(
        fixture(
          `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  ${assertion}\n});\n`,
        ),
      );
      expect(codes(diagnostics), assertion).toContain("test-tautology");
    }
  });

  it("reports a numeric literal asserted against itself", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  expect(1).toBe(1);\n});\n`,
      ),
    );
    const [tautology] = diagnostics.filter((entry) => entry.message.startsWith("test-tautology"));
    expect(tautology?.message).toContain("literal against the same literal");
  });

  it("reports the same expression asserted against itself", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  expect(owner.status).toEqual(owner.status);\n});\n`,
      ),
    );
    const [tautology] = diagnostics.filter((entry) => entry.message.startsWith("test-tautology"));
    expect(tautology?.message).toContain("same expression against itself");
  });

  it("accepts an identical-call determinism assertion", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\nimport { owner } from "./owner.js";\nconst render = (value: number): string => String(value);\nit("x", () => {\n  expect(render(owner)).toBe(render(owner));\n});\n`,
      ),
    );
    expect(diagnostics).toEqual([]);
  });

  it("accepts wrapped identical-call determinism assertions through await and member access", () => {
    const awaited = t3(
      fixture(
        `import { expect, it } from "vitest";\nimport { owner } from "./owner.js";\nconst render = async (value: number): Promise<string> => String(value);\nit("x", async () => {\n  expect(await render(owner)).toBe(await render(owner));\n});\n`,
      ),
    );
    expect(awaited).toEqual([]);

    const member = t3(
      fixture(
        `import { expect, it } from "vitest";\nimport { owner } from "./owner.js";\nconst service = { render: (value: number): string => String(value) };\nit("x", () => {\n  expect(service.render(owner)).toBe(service.render(owner));\n});\n`,
      ),
    );
    expect(member).toEqual([]);
  });

  it("still reports a parenthesized literal asserted against itself", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  expect((1)).toBe((1));\n});\n`,
      ),
    );
    expect(codes(diagnostics)).toContain("test-tautology");
  });

  it("leaves a real assertion alone", () => {
    expect(
      t3(
        fixture(
          `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  expect(owner).toBe(1);\n});\n`,
        ),
      ),
    ).toEqual([]);
  });
});

describe("T-3c: no edge to a production module", () => {
  it("reports a test that imports only the runner", () => {
    const diagnostics = t3(
      fixture('import { expect, it } from "vitest";\nit("x", () => {\n  expect(1).toBe(2);\n});\n'),
    );

    expect(codes(diagnostics)).toContain("test-no-production-call");
    const [diagnostic] = diagnostics.filter((entry) =>
      entry.message.startsWith("test-no-production-call"),
    );
    expect(diagnostic?.target).toBe("no production import edge");
  });

  it("accepts a test with a production edge", () => {
    expect(
      t3(
        fixture(
          `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  expect(owner).toBe(1);\n});\n`,
        ),
      ),
    ).toEqual([]);
  });
});

describe("T-3d: an empty it/test callback", () => {
  it("reports a callback whose block declares no statement", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("empty", () => {\n  // nothing\n});\nexpect(owner).toBe(1);\n`,
      ),
    );

    const [empty] = diagnostics.filter((entry) => entry.message.startsWith("test-empty-body"));
    expect(empty?.target).toBe("empty");
    expect(empty?.line).toBe(3);
  });

  it("reports expression-bodied no-op callbacks such as () => undefined", () => {
    const diagnostics = t3(
      fixture(
        `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("undefined body", () => undefined);\nit("void body", () => void 0);\nexpect(owner).toBe(1);\n`,
      ),
    );

    const emptyBodies = diagnostics.filter((entry) => entry.message.startsWith("test-empty-body"));
    expect(emptyBodies.map((entry) => entry.target)).toEqual(["undefined body", "void body"]);
  });

  it("leaves an expression-bodied callback with a call alone", () => {
    expect(
      t3(
        fixture(
          `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => expect(owner).toBe(1));\n`,
        ),
      ),
    ).toEqual([]);
  });

  it("leaves a callback with a statement alone", () => {
    expect(
      t3(
        fixture(
          `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("x", () => {\n  // a comment plus a statement\n  expect(owner).toBe(1);\n});\n`,
        ),
      ),
    ).toEqual([]);
  });
});

describe("T-3 structural exemptions", () => {
  it("skips a test under a fixture subtree", () => {
    const fixtureCase: FixtureCase = {
      includeTests: true,
      files: {
        [OWNER]: "export const owner = 1;\n",
        "src/runtime/owner/fixtures/seed.test.ts":
          'import { it } from "vitest";\nit("x", () => {});\n',
      },
    };
    expect(t3(fixtureCase)).toEqual([]);
  });

  it("skips a *.test-support.ts helper", () => {
    const fixtureCase: FixtureCase = {
      includeTests: true,
      files: {
        [OWNER]: "export const owner = 1;\n",
        "src/runtime/owner/lifecycle.test-support.ts": "export const seed = 1;\n",
      },
    };
    // The helper is not a test file at all, so no T-3 check reads it.
    expect(t3(fixtureCase)).toEqual([]);
  });
});

describe("T-3 testQuality allowlist", () => {
  function declaration(overrides: Partial<TestQualityDeclaration> = {}): TestQualityDeclaration {
    return {
      path: OWNER_TEST,
      check: "test-no-assertion",
      reason: "the assertion lives in a shared harness",
      finding: "OI-003",
      expires: "2027-01-01",
      ...overrides,
    };
  }

  function withDeclarations(declarations: readonly TestQualityDeclaration[]) {
    return {
      ...FIXTURE_MANIFEST,
      testQuality: { reviewedOn: "2026-12-14", declarations },
    };
  }

  const NO_ASSERTION = `import { it } from "vitest";\n${IMPORT_OWNER}it("owner", () => {\n  owner;\n});\n`;

  it("licenses exactly the declared path and check", () => {
    expect(t3(fixture(NO_ASSERTION), withDeclarations([declaration()]))).toEqual([]);
    expect(
      t3(fixture(NO_ASSERTION), withDeclarations([declaration({ check: "test-tautology" })])),
    ).not.toEqual([]);
  });

  it("rejects a declaration with no finding id and reports it", () => {
    const diagnostics = t3(fixture(NO_ASSERTION), withDeclarations([declaration({ finding: "" })]));

    expect(codes(diagnostics)).toContain("test-no-assertion");
    const invalid = diagnostics.filter((entry) =>
      entry.message.startsWith("test-quality-allowlist-invalid"),
    );
    expect(invalid).toHaveLength(1);
    expect(invalid[0]?.message).toContain("no finding id");
  });

  it("stops licensing once the declaration is expired", () => {
    const diagnostics = t3(
      fixture(NO_ASSERTION),
      withDeclarations([declaration({ expires: "2026-12-13" })]),
    );

    expect(codes(diagnostics)).toContain("test-no-assertion");
    expect(
      diagnostics.filter((entry) => entry.message.startsWith("test-quality-allowlist-invalid")),
    ).toHaveLength(1);
  });

  it("rejects a malformed expiry instead of treating it as permanent", () => {
    const diagnostics = t3(
      fixture(NO_ASSERTION),
      withDeclarations([declaration({ expires: "soon" })]),
    );
    expect(
      diagnostics.filter((entry) => entry.message.startsWith("test-quality-allowlist-invalid")),
    ).toHaveLength(1);
  });
});

describe("T-4: a fixture field with no producer", () => {
  const READER =
    "export const readCode = (details: { spawnErrorCode?: unknown }): unknown =>\n  details.spawnErrorCode;\n";
  const TEST_WRITES_KEY = `import { expect, it } from "vitest";\nimport { readCode } from "./owner.js";\nit("code", () => {\n  expect(readCode({ spawnErrorCode: "EAGAIN" })).toBeDefined();\n});\n`;

  function t4(fixtureCase: FixtureCase) {
    return runRuleOnFixture("T-4", fixtureCase);
  }

  it("reports AS2-5's shape and names the single reader", () => {
    const diagnostics = t4(fixture(TEST_WRITES_KEY, READER));

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      rule: "T-4",
      severity: "report",
      set: "report",
      file: OWNER_TEST,
      target: OWNER,
      fix: manifest.rules["T-4"].fix,
      docAnchor: manifest.rules["T-4"].anchor,
    });
    expect(diagnostics[0]?.message).toContain('"spawnErrorCode"');
    expect(diagnostics[0]?.message).toContain("no module writes it");
  });

  it("leaves a key the production module writes alone", () => {
    expect(
      t4(fixture(TEST_WRITES_KEY, 'export const owner = { spawnErrorCode: "EAGAIN" };\n')),
    ).toEqual([]);
  });

  it("leaves a key more than one production module mentions alone", () => {
    const fixtureCase: FixtureCase = {
      includeTests: true,
      files: {
        [OWNER]: READER,
        "src/runtime/owner/other.ts":
          "export const alsoReads = (value: { spawnErrorCode: string }) =>\n  value.spawnErrorCode;\n",
        [OWNER_TEST]: TEST_WRITES_KEY,
      },
    };
    expect(t4(fixtureCase)).toEqual([]);
  });

  it("does not treat a string-literal map key as a fixture field", () => {
    const fixtureCase = fixture(
      `import { expect, it } from "vitest";\n${IMPORT_OWNER}it("map", () => {\n  expect({ "./owner.ts": owner }["./owner.ts"]).toBe(1);\n});\n`,
    );
    expect(t4(fixtureCase)).toEqual([]);
  });
});
