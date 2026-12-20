/**
 * The naming rosters' contract: the N-3 glossary and the N-4 lexicon describe
 * the same concepts.
 *
 * A lexicon term may name a concept only if the roster declares it, and every
 * roster concept must be named by at least one term — otherwise N-3's "where
 * things live" map and N-4's "what may this folder be called" answer different
 * vocabularies. The lexicon itself is pinned value-by-value by the policy pin;
 * this test owns the relation between the two tables.
 */

import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { CONCEPT_ROSTER } from "./concept-roster.js";
import { CORE_TREE } from "./core-trees.js";
import type { FolderLexicon } from "./tree-types.js";

const lexicon: FolderLexicon | undefined = CORE_TREE.folderLexicon;

if (lexicon === undefined) {
  throw new Error("the core tree must declare a folder lexicon");
}

describe("the naming rosters", () => {
  it("names every N-3 concept in the N-4 lexicon", () => {
    const named = new Set(
      lexicon.terms.flatMap((term) => (term.concept === null ? [] : [term.concept])),
    );

    expect([...named].sort()).toEqual(CONCEPT_ROSTER.map((entry) => entry.concept).sort());
  });

  it("licenses no concept the roster does not declare", () => {
    const concepts = new Set<string>(CONCEPT_ROSTER.map((entry) => entry.concept));

    for (const term of lexicon.terms) {
      if (term.concept !== null) {
        expect(concepts.has(term.concept), term.concept).toBe(true);
      }
    }
  });

  it("licenses every name exactly once", () => {
    const names = lexicon.terms.flatMap((term) => term.names);
    expect(new Set(names).size).toBe(names.length);
  });

  it("never licenses a mechanism word as a term", () => {
    const mechanisms = new Set([
      ...manifest.conventions.bannedFolderNames,
      ...lexicon.extraMechanismNames,
    ]);

    for (const name of lexicon.terms.flatMap((term) => term.names)) {
      expect(mechanisms.has(name), name).toBe(false);
    }
  });

  it("records the deliberate addition and why", () => {
    // `workflow` is not in the capability list the lexicon was seeded from; it
    // is licensed because §2's seventh concept needs a name. The note is the
    // justification, so an unexplained extra term fails review here.
    const workflow = lexicon.terms.find((term) => term.names.includes("workflow"));

    expect(workflow?.concept).toBe("workflow routing");
    expect(workflow?.note).toContain("added deliberately");
  });
});
