import type { ArchManifest, FolderLexicon, FolderNameDeclaration } from "@mountains/policy";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_FOLDER_LEXICON,
  FIXTURE_MANIFEST,
  type FixtureCase,
  fixtureLexicon,
  N4_FOLDER_FIXTURES,
  runRuleOnFixture,
} from "../shared/shared.js";

const manifest = FIXTURE_MANIFEST;

function withLexicon(lexicon: FolderLexicon | undefined): ArchManifest {
  return { ...FIXTURE_MANIFEST, folderLexicon: lexicon };
}

function run(fixture: FixtureCase, lexicon: FolderLexicon | null = FIXTURE_FOLDER_LEXICON) {
  return runRuleOnFixture("N-4", fixture, undefined, withLexicon(lexicon ?? undefined));
}

const DECLARED_SHARED: FolderNameDeclaration = {
  path: "src/internal/shared",
  name: "shared",
  reason: "fixture: tracked by an open finding",
  finding: "OI-001",
  expires: "2027-01-10",
};

describe("N-4 folder lexicon", () => {
  it("passes a basename that is a lexicon term", () => {
    expect(run(N4_FOLDER_FIXTURES.lexiconHit)).toEqual([]);
  });

  it("passes a band name whose direct child folder is a lexicon term", () => {
    expect(run(N4_FOLDER_FIXTURES.parentHit)).toEqual([]);
  });

  it("passes a declared, non-mechanism name", () => {
    expect(run(N4_FOLDER_FIXTURES.declaredHit)).toEqual([]);
  });

  it("reports an unlicensed name with the nearest term as a labelled hint", () => {
    const diagnostics = run(N4_FOLDER_FIXTURES.undeclared);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      rule: "N-4",
      severity: "strict",
      set: "hard",
      file: "src/internal/owned",
      line: null,
      target: "owned",
      fix: manifest.rules["N-4"].fix,
      docAnchor: manifest.rules["N-4"].anchor,
    });
    expect(diagnostics[0]?.message).toContain("folder-name-undeclared");
    expect(diagnostics[0]?.message).toContain('"owned"');
    expect(diagnostics[0]?.message).toContain(
      'nearest lexicon term "owner" is a hint, not a decision',
    );
  });

  it("says so when no lexicon term resembles the name", () => {
    const diagnostics = run(N4_FOLDER_FIXTURES.undeclared, {
      ...fixtureLexicon([]),
      terms: [{ concept: null, names: ["telemetry"] }],
    });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("no lexicon term resembles it");
  });

  it("reports an undeclared mechanism word", () => {
    const diagnostics = run(N4_FOLDER_FIXTURES.mechanismWord);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toBe("src/internal/shared");
    expect(diagnostics[0]?.message).toContain("folder-name-mechanism");
    expect(diagnostics[0]?.message).toContain('"shared"');
  });

  it("reports a `types` folder as a mechanism word", () => {
    const diagnostics = run(N4_FOLDER_FIXTURES.typesFolder);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.target).toBe("types");
    expect(diagnostics[0]?.message).toContain("folder-name-mechanism");
  });

  it("does not let a bare declaration silence a mechanism word", () => {
    const diagnostics = run(
      N4_FOLDER_FIXTURES.mechanismDeclared,
      fixtureLexicon([{ ...DECLARED_SHARED, finding: null }]),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("folder-name-mechanism");
    expect(diagnostics[0]?.message).toContain("its declaration carries no finding id");
  });

  it("lets a declaration with a finding id silence a mechanism word", () => {
    expect(run(N4_FOLDER_FIXTURES.mechanismDeclared, fixtureLexicon([DECLARED_SHARED]))).toEqual(
      [],
    );
  });

  it("reports a declaration that expired against the lexicon's review date", () => {
    const diagnostics = run(
      N4_FOLDER_FIXTURES.expiredDeclaration,
      fixtureLexicon(
        [
          {
            path: "src/internal/events",
            name: "events",
            reason: "fixture: renewal is overdue",
            finding: "OI-002",
            expires: "2026-12-01",
          },
        ],
        "2026-12-11",
      ),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toBe("src/internal/events");
    expect(diagnostics[0]?.message).toContain("declaration-expired");
    expect(diagnostics[0]?.message).toContain("expired 2026-12-01");
    expect(diagnostics[0]?.message).toContain("reviewed 2026-12-11");
  });

  it("reports an expired declaration on an unlicensed folder as expired plus undeclared", () => {
    const diagnostics = run(
      N4_FOLDER_FIXTURES.declaredHit,
      fixtureLexicon(
        [
          {
            path: "src/internal/targeting",
            name: "targeting",
            reason: "fixture: renewal is overdue",
            finding: null,
            expires: "2026-12-01",
          },
        ],
        "2026-12-11",
      ),
    );

    expect(diagnostics.map((diagnostic) => diagnostic.message.split(":")[0])).toEqual([
      "declaration-expired",
      "folder-name-undeclared",
    ]);
  });

  it("does not follow a renamed folder: the stored name guards the licence", () => {
    const diagnostics = run(
      N4_FOLDER_FIXTURES.declaredHit,
      fixtureLexicon([{ ...DECLARED_SHARED, path: "src/internal/targeting" }]),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("folder-name-undeclared");
  });

  it("stops at the pilot scope: an internal/ folder under a band is not checked", () => {
    expect(run(N4_FOLDER_FIXTURES.outsideScope)).toEqual([]);
  });

  it("is inert for a tree that declares no lexicon", () => {
    expect(run(N4_FOLDER_FIXTURES.mechanismWord, null)).toEqual([]);
  });
});
