/**
 * N-4's fixture data: the lexicon every fixture tree shares, and the folder
 * shapes the rule's own tests and `--explain` render.
 *
 * The lexicon lives beside the rule fixtures (not inside `rule-fixtures.ts`)
 * because that file is at its 600-line budget. `FIXTURE_FOLDER_LEXICON` is
 * installed on `FIXTURE_MANIFEST`, so the shared pass/fail pair and every
 * explain example use the same policy the per-diagnostic tests override.
 */

import type { FolderLexicon } from "@mountains/policy";
import type { FixtureCase } from "./rule-fixtures.js";

/** Terms every fixture tree may use; `events` also proves a licensed leaf. */
const FIXTURE_TERMS = [{ concept: "owner identity", names: ["owner", "events"] }] as const;

/**
 * The shared fixture lexicon. `targeting` is a declared capability (no finding,
 * deliberate name); the mechanism words come from `extraMechanismNames`; an
 * expiry is dated inside the 90-day horizon of `reviewedOn`.
 */
export const FIXTURE_FOLDER_LEXICON: FolderLexicon = {
  reviewedOn: "2026-12-11",
  terms: FIXTURE_TERMS,
  declarations: [
    {
      path: "src/internal/targeting",
      name: "targeting",
      reason: "fixture: a deliberate capability name, not a decoy",
      finding: null,
      expires: "2027-01-10",
    },
  ],
  extraMechanismNames: ["shared", "types"],
};

/** A lexicon with one extra declaration; tests vary the mechanism/expiry rules with it. */
export function fixtureLexicon(
  declarations: FolderLexicon["declarations"],
  reviewedOn = "2026-12-11",
): FolderLexicon {
  return {
    reviewedOn,
    terms: FIXTURE_TERMS,
    declarations,
    extraMechanismNames: ["shared", "types"],
  };
}

function folderFile(folder: string): Record<string, string> {
  const name = folder.split("/").at(-1) ?? folder;
  return { [`${folder}/${name}.ts`]: `export const ${name.replaceAll("-", "_")} = 1;\n` };
}

function caseWith(...folders: readonly string[]): FixtureCase {
  return { files: Object.assign({}, ...folders.map(folderFile)) };
}

/**
 * The six required folder shapes, plus the two sides of the mechanism rule and
 * the pilot's scope boundary. The shared pass/fail pair uses `lexiconHit` and
 * `undeclared`; the rest are asserted by `rule-naming.test.ts`.
 */
export const N4_FOLDER_FIXTURES = {
  /** A basename that is a lexicon term. */
  lexiconHit: caseWith("src/internal/events"),
  /** A band name whose direct child is a lexicon term. */
  parentHit: caseWith("src/internal/execution", "src/internal/execution/events"),
  /** A declared, non-mechanism name. */
  declaredHit: caseWith("src/internal/targeting"),
  /** An unlicensed basename that resembles the `owner` term (the hint case). */
  undeclared: caseWith("src/internal/owned"),
  /** A mechanism word with no declaration. */
  mechanismWord: caseWith("src/internal/shared"),
  /** `types` as a folder is a mechanism name too. */
  typesFolder: caseWith("src/internal/types"),
  /** A mechanism word silenced by a declaration that carries a finding id. */
  mechanismDeclared: caseWith("src/internal/shared"),
  /** A declaration whose expiry predates the lexicon review, on a licensed name. */
  expiredDeclaration: caseWith("src/internal/events"),
  /** A licence outside the pilot scope: `internal/` under a band, not the package's own. */
  outsideScope: caseWith("src/runtime/internal/utils"),
} as const satisfies Readonly<Record<string, FixtureCase>>;
