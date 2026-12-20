import type { ArchManifest, ConceptEntry } from "@mountains/policy";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_MANIFEST,
  N3_CONCEPT_FIXTURES,
  N3_FIXTURE_CONCEPTS,
  type RuleFixture,
  runRuleOnFixture,
} from "../shared/shared.js";

const manifest = FIXTURE_MANIFEST;

const OWNER = "src/contracts/owner/owner.ts";

function withConcepts(concepts: readonly ConceptEntry[]): ArchManifest {
  return { ...FIXTURE_MANIFEST, concepts };
}

const ALIGNED: ConceptEntry = {
  concept: "owner identity",
  ownerPath: OWNER,
  symbols: ["Owner", "createOwner"],
  status: "aligned",
};

function fixture(files: Readonly<Record<string, string>>): RuleFixture["pass"] {
  return { files };
}

function run(
  files: Readonly<Record<string, string>>,
  concepts: readonly ConceptEntry[] = [ALIGNED],
) {
  return runRuleOnFixture("N-3", fixture(files), undefined, withConcepts(concepts));
}

describe("N-3 concept ownership", () => {
  it("passes an aligned concept whose module exports every listed symbol", () => {
    expect(runRuleOnFixture("N-3", N3_CONCEPT_FIXTURES.aligned)).toEqual([]);
  });

  it("follows a front door's re-exports when checking the owner's symbols", () => {
    const diagnostics = run({
      [OWNER]:
        'export { createOwner } from "./impl.js";\nexport type { Owner } from "./impl.js";\n',
      "src/contracts/owner/impl.ts":
        'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
    });

    expect(diagnostics).toEqual([]);
  });

  it("reports a concept whose owner module does not exist", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.ownerMissing.files);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      rule: "N-3",
      severity: "strict",
      set: "hard",
      file: OWNER,
      line: 1,
      target: "owner identity",
      fix: manifest.rules["N-3"].fix,
      docAnchor: manifest.rules["N-3"].anchor,
    });
    expect(diagnostics[0]?.message).toContain("concept-owner-missing");
    expect(diagnostics[0]?.message).toContain("owner identity");
  });

  it("accepts an owner in another package when the module is a readable production module", () => {
    const diagnostics = run(
      {
        "packages/sub-agents/src/workflows.ts":
          'export const workflows = { delegate: ["prepare-delegate-turn"] } as const;\n',
      },
      [
        {
          concept: "workflow routing",
          ownerPath: "packages/sub-agents/src/workflows.ts",
          symbols: ["workflows"],
          status: "aligned",
        },
      ],
    );

    expect(diagnostics).toEqual([]);
  });

  it("rejects a test module as an owner outside this tree", () => {
    const diagnostics = run(
      {
        "packages/sub-agents/src/workflows.test.ts":
          'export const workflows = { delegate: ["prepare-delegate-turn"] } as const;\n',
      },
      [
        {
          concept: "workflow routing",
          ownerPath: "packages/sub-agents/src/workflows.test.ts",
          symbols: ["workflows"],
          status: "aligned",
        },
      ],
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("concept-owner-missing");
  });

  it("reports a listed symbol the owner does not export", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.missingSymbol.files);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toBe(OWNER);
    expect(diagnostics[0]?.message).toContain("concept-symbol-missing");
    expect(diagnostics[0]?.message).toContain('"createOwner"');
    expect(diagnostics[0]?.message).toContain("owner identity");
  });

  it("reports an unowned concept once, without pretending a module exists", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.aligned.files, [
      {
        concept: "unowned fixture concept",
        ownerPath: null,
        symbols: [],
        status: "unowned",
        note: "No owner module exists yet.",
      },
    ]);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("concept-unowned");
    expect(diagnostics[0]?.message).toContain("unowned fixture concept");
    expect(diagnostics[0]?.message).toContain("No owner module exists yet.");
  });

  it("reports a needs-move concept with its current and target paths", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.aligned.files, [
      {
        ...ALIGNED,
        status: "needs-move",
        targetPath: "src/contracts/moved/owner.ts",
      },
    ]);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toBe(OWNER);
    expect(diagnostics[0]?.message).toContain("concept-owner-needs-move");
    expect(diagnostics[0]?.message).toContain(`owned by ${OWNER}`);
    expect(diagnostics[0]?.message).toContain("src/contracts/moved/owner.ts");
  });

  it("reports two exported types with the same name in different modules", () => {
    const diagnostics = runRuleOnFixture("N-3", N3_CONCEPT_FIXTURES.duplicateName);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("duplicate-type-name");
    expect(diagnostics[0]?.message).toContain('"Owner"');
    expect(diagnostics[0]?.message).toContain(OWNER);
    expect(diagnostics[0]?.message).toContain("src/contracts/other/other.ts");
    expect(diagnostics[0]?.target).toBe("Owner");
  });

  it("reports a shape overlap at the declared threshold and prints the score", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.overlap.files);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toBe(OWNER);
    expect(diagnostics[0]?.message).toContain("duplicate-type-shape");
    expect(diagnostics[0]?.message).toContain('"Owner"');
    expect(diagnostics[0]?.message).toContain('"OwnerCopy"');
    expect(diagnostics[0]?.message).toContain("share 3 member names");
    expect(diagnostics[0]?.message).toContain("overlap score 1.00");
  });

  it("reports a 0.75 overlap with the measured score", () => {
    const diagnostics = run({
      [OWNER]:
        'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
      "src/contracts/other/other.ts":
        "export interface OwnerCopy {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n  readonly extra: string;\n}\n",
    });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("share 3 member names");
    expect(diagnostics[0]?.message).toContain("overlap score 0.75");
  });

  it("never compares two variants declared by the same module", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.sameModuleVariants.files, [
      { ...ALIGNED, symbols: ["createOwner"] },
    ]);

    expect(diagnostics).toEqual([]);
  });

  it("keeps a below-threshold overlap quiet", () => {
    const diagnostics = run({
      [OWNER]:
        'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
      "src/contracts/other/other.ts":
        "export interface OwnerCopy {\n  readonly id: string;\n  readonly name: string;\n  readonly left: string;\n  readonly right: string;\n}\n",
    });

    // 2 shared / 4 members = 0.50, below the manifest's 0.70 threshold.
    expect(diagnostics).toEqual([]);
  });

  it("stops reporting an overlap the roster declares distinct, with its reason", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.overlap.files, [
      {
        ...ALIGNED,
        distinctFrom: [
          {
            types: ["Owner", "OwnerCopy"],
            reason: "the mirror is deliberate; merging would cross a layer boundary",
          },
        ],
      },
    ]);

    // The fixture is the 1.00 overlap the previous test reports; the roster
    // declaration is what silences it, and it carries the reason.
    expect(diagnostics).toEqual([]);
  });

  it("reports a declaration whose pair no longer overlaps as stale", () => {
    const diagnostics = run(
      {
        [OWNER]:
          'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
        "src/contracts/other/other.ts":
          "export interface OwnerCopy {\n  readonly id: string;\n  readonly name: string;\n  readonly left: string;\n  readonly right: string;\n}\n",
      },
      [
        {
          ...ALIGNED,
          distinctFrom: [
            { types: ["Owner", "OwnerCopy"], reason: "a declaration that outlived its pair" },
          ],
        },
      ],
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("distinct-declaration-stale");
    expect(diagnostics[0]?.message).toContain("no longer overlaps");
    expect(diagnostics[0]?.target).toBe("Owner / OwnerCopy");
  });

  it("reports a declaration naming a type the tree does not export as stale", () => {
    const diagnostics = run(N3_CONCEPT_FIXTURES.aligned.files, [
      {
        ...ALIGNED,
        distinctFrom: [{ types: ["Owner", "OwnerMoved"], reason: "a renamed countertype" }],
      },
    ]);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("distinct-declaration-stale");
    expect(diagnostics[0]?.message).toContain('"OwnerMoved"');
    expect(diagnostics[0]?.message).toContain("not an exported object type");
  });

  it("uses the fixture roster only when a manifest supplies it", () => {
    expect(N3_FIXTURE_CONCEPTS).toHaveLength(1);
    expect(FIXTURE_MANIFEST.concepts).toEqual(N3_FIXTURE_CONCEPTS);
    expect(runRuleOnFixture("N-3", N3_CONCEPT_FIXTURES.aligned)).toEqual([]);
  });
});
