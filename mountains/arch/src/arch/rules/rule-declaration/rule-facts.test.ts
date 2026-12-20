import type { FactDeclaration, RuleHomeEntry } from "@mountains/policy";
import { describe, expect, it } from "vitest";
import { FIXTURE_MANIFEST, type FixtureCase, runRuleOnFixture } from "../shared/shared.js";

const manifest = FIXTURE_MANIFEST;

/**
 * N-5 semantics (charter P3-D): strict since D5, one diagnostic per drift
 * shape. The writer path is the fixture's existing owner module, so the pass
 * case is silent; each fail case mutates the facts table or the source literal
 * while keeping the rest of the fixture valid.
 */

const OWNER = "src/contracts/owner/owner.ts";
const SECOND = "src/contracts/owner/private.ts";
const NON_WRITING = "src/contracts/owner/plain.ts";

const BASE_FACT: FactDeclaration = {
  name: "owner record",
  artifact: "owner.json",
  writers: [OWNER],
  readers: [OWNER],
};

function factsManifest(facts: readonly FactDeclaration[]) {
  return { ...FIXTURE_MANIFEST, facts };
}

function run(fixture: FixtureCase, facts: readonly FactDeclaration[]) {
  return runRuleOnFixture("N-5", fixture, undefined, factsManifest(facts));
}

function codes(diagnostics: readonly { readonly message: string }[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.message.split(":")[0] ?? "");
}

const CLEAN_FIXTURE: FixtureCase = {
  files: {
    [OWNER]:
      'import { writeFile } from "node:fs/promises";\nexport const owner = (): Promise<void> => writeFile("owner.json", "{}");\n',
    [SECOND]:
      'import { writeFile } from "node:fs/promises";\nexport const second = (): Promise<void> => writeFile("fixture.txt", "x");\n',
    [NON_WRITING]: "export const second = 1;\n",
  },
};

describe("N-5: one writer per durable fact", () => {
  it("passes when every declared writer and reader is in the tree", () => {
    expect(run(CLEAN_FIXTURE, [BASE_FACT])).toEqual([]);
  });

  it("reports fact-multiple-writers when a fact declares two writers or repeats one", () => {
    const twoWriters = run(CLEAN_FIXTURE, [{ ...BASE_FACT, writers: [OWNER, SECOND] }]);
    expect(codes(twoWriters)).toEqual(["fact-multiple-writers"]);
    expect(twoWriters[0]).toMatchObject({ rule: "N-5", severity: "strict", set: "hard" });

    const repeated = run(CLEAN_FIXTURE, [{ ...BASE_FACT, writers: [OWNER, OWNER] }]);
    expect(codes(repeated)).toEqual(["fact-multiple-writers"]);
  });

  it("ignores project config files, template placeholders, and declared-artifact suffix fragments", () => {
    const fixture: FixtureCase = {
      files: {
        [OWNER]:
          'import { writeFile } from "node:fs/promises";\n' +
          'export const owner = (): Promise<void> => writeFile("owner.json", "{}");\n' +
          'export const config = "config.json";\n' +
          'export const localConfig = "config-local.json";\n' +
          "export const template = `branches/$" +
          "{id}.state.json`;\n" +
          'export const suffix = ".manifest.json";\n',
      },
    };
    const facts: FactDeclaration[] = [
      BASE_FACT,
      {
        name: "archive manifest",
        artifact: "<runId>.manifest.json",
        writers: [OWNER],
        readers: [OWNER],
      },
    ];
    expect(run(fixture, facts)).toEqual([]);
  });

  it("reports fact-writer-missing for a declared writer that is not in the tree", () => {
    const diagnostics = run(CLEAN_FIXTURE, [
      { ...BASE_FACT, writers: ["src/contracts/owner/deleted.ts"] },
    ]);
    expect(codes(diagnostics)).toEqual(["fact-writer-missing"]);
  });

  it("reports fact-writer-not-writing for a declared writer that resolves a path without writing", () => {
    const diagnostics = run(CLEAN_FIXTURE, [{ ...BASE_FACT, writers: [NON_WRITING] }]);
    expect(codes(diagnostics)).toEqual(["fact-writer-not-writing"]);
  });

  it("reports fact-no-readers when no declared reader is in the tree", () => {
    expect(codes(run(CLEAN_FIXTURE, [{ ...BASE_FACT, readers: [] }]))).toEqual(["fact-no-readers"]);
    expect(
      codes(run(CLEAN_FIXTURE, [{ ...BASE_FACT, readers: ["src/contracts/owner/gone.ts"] }])),
    ).toContain("fact-no-readers");
  });

  it("reports every declared reader missing from the tree", () => {
    const diagnostics = run(CLEAN_FIXTURE, [
      { ...BASE_FACT, readers: [OWNER, "src/contracts/owner/gone.ts"] },
    ]);
    expect(codes(diagnostics)).toEqual(["fact-reader-missing"]);
  });

  it("still flags a bare filename even when a declared artifact ends with it", () => {
    const fixture: FixtureCase = {
      files: {
        [OWNER]:
          'import { writeFile } from "node:fs/promises";\n' +
          'export const owner = (): Promise<void> => writeFile("state.json", "{}");\n',
      },
    };
    const facts: FactDeclaration[] = [
      {
        name: "owner run state",
        artifact: "<runId>.state.json",
        writers: [OWNER],
        readers: [OWNER],
      },
    ];
    // `.state.json` is a path fragment, but bare `state.json` names an artifact.
    expect(codes(run(fixture, facts))).toEqual(["fact-artifact-unowned"]);
  });

  it("reports fact-artifact-unowned for an undeclared durable artifact and for a writer-less fact", () => {
    const stray: FixtureCase = {
      files: {
        [OWNER]:
          'import { writeFile } from "node:fs/promises";\nexport const owner = (): Promise<void> => writeFile("stray.json", "{}");\n',
      },
    };
    expect(codes(run(stray, [BASE_FACT]))).toEqual(["fact-artifact-unowned"]);

    const unowned = run(CLEAN_FIXTURE, [{ ...BASE_FACT, writers: [] }]);
    expect(codes(unowned)).toContain("fact-artifact-unowned");
  });

  it("stays inert when the tree declares no facts", () => {
    const stray: FixtureCase = {
      files: {
        [OWNER]:
          'import { writeFile } from "node:fs/promises";\nexport const owner = (): Promise<void> => writeFile("stray.json", "{}");\n',
      },
    };
    expect(runRuleOnFixture("N-5", stray, undefined, factsManifest([]))).toEqual([]);
  });

  it("seeds a duplicate writer as a hard diagnostic under the strict manifest", () => {
    expect(manifest.rules["N-5"].severity).toBe("strict");
    const diagnostics = run(CLEAN_FIXTURE, [{ ...BASE_FACT, writers: [OWNER, SECOND] }]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ rule: "N-5", severity: "strict", set: "hard" });
  });
});

describe("N-5: declared rule homes are owned and shaped", () => {
  const RULE_HOME_FIXTURE: FixtureCase = {
    files: {
      ...CLEAN_FIXTURE.files,
      "src/contracts/owner/paths.ts":
        "export const resolveOwnerPath = (runDir: string) => runDir;\nexport const defaultOwnerRoot = (runDir: string) => runDir;\n",
      "src/contracts/owner/identity.ts": "export const validateOwnerId = (id: string) => id;\n",
      "src/contracts/owner/plain.ts": "export const plain = 1;\n",
    },
  };

  function runWithRuleHomes(ruleHomes: readonly RuleHomeEntry[]) {
    return runRuleOnFixture("N-5", RULE_HOME_FIXTURE, undefined, {
      ...factsManifest([BASE_FACT]),
      ruleHomes,
    });
  }

  it("accepts a rule home that exists and contains a consumer-declared owning symbol", () => {
    const diagnostics = runWithRuleHomes([
      {
        rule: "owner-paths",
        home: "src/contracts/owner/paths.ts",
        symbols: ["resolveOwnerPath", "defaultOwnerRoot"],
      },
      {
        rule: "owner-identity",
        home: "src/contracts/owner/identity.ts",
        symbols: ["validateOwnerId"],
      },
    ]);
    expect(diagnostics).toEqual([]);
  });

  it("skips the shape check for a rule home with no declared symbols", () => {
    expect(
      runWithRuleHomes([{ rule: "owner-plain", home: "src/contracts/owner/plain.ts" }]),
    ).toEqual([]);
  });

  it("reports rule-home-missing for a nonexistent home and rule-home-shape-invalid for a wrong module", () => {
    expect(
      codes(
        runWithRuleHomes([
          {
            rule: "owner-paths",
            home: "src/contracts/owner/missing.ts",
            symbols: ["resolveOwnerPath"],
          },
        ]),
      ),
    ).toEqual(["rule-home-missing"]);

    expect(
      codes(
        runWithRuleHomes([
          {
            rule: "owner-paths",
            home: "src/contracts/owner/plain.ts",
            symbols: ["resolveOwnerPath", "defaultOwnerRoot"],
          },
        ]),
      ),
    ).toEqual(["rule-home-shape-invalid"]);
  });

  it("reports duplicate rule entries and duplicate home paths", () => {
    expect(
      codes(
        runWithRuleHomes([
          { rule: "owner-paths", home: "src/contracts/owner/paths.ts" },
          { rule: "owner-paths", home: "src/contracts/owner/identity.ts" },
        ]),
      ),
    ).toContain("rule-home-duplicate-rule");

    expect(
      codes(
        runWithRuleHomes([
          { rule: "owner-paths", home: "src/contracts/owner/paths.ts" },
          { rule: "owner-identity", home: "src/contracts/owner/paths.ts" },
        ]),
      ),
    ).toContain("rule-home-duplicate-path");
  });

  it("allows a declared cross-tree home only when allowOutsideTree is true", () => {
    const EXTERNAL_HOME = "other/cli/src/config/transaction.ts";
    const externalSource = "export const applyOwnerConfig = async () => undefined;\n";
    const externalContext = {
      readSource: (filePath: string) =>
        filePath === EXTERNAL_HOME || filePath === "external/config.ts"
          ? externalSource
          : RULE_HOME_FIXTURE.files[filePath],
    };
    const runExternal = (ruleHomes: readonly RuleHomeEntry[]) =>
      runRuleOnFixture("N-5", RULE_HOME_FIXTURE, externalContext, {
        ...factsManifest([BASE_FACT]),
        ruleHomes,
      } as typeof manifest);

    const home = {
      rule: "owner-config",
      home: EXTERNAL_HOME,
      symbols: ["applyOwnerConfig"],
    };
    expect(runExternal([{ ...home, allowOutsideTree: true }])).toEqual([]);
    expect(codes(runExternal([home]))).toEqual(["rule-home-not-in-tree"]);

    const outsideSource = {
      ...home,
      home: "external/config.ts",
      allowOutsideTree: true,
    };
    expect(codes(runExternal([outsideSource]))).toEqual(["rule-home-not-in-tree"]);
  });
});
