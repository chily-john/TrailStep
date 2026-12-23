/**
 * N-4 lexicon validation: is the declared name policy usable data?
 *
 * The lexicon is a silencing surface — a term licenses a folder name, and a
 * declaration licenses one more — so a malformed entry must fail closed before
 * the rule runs. The checks are deliberately narrow: kebab-case, uniqueness,
 * no mechanism word as a term, a concept that is actually in this tree's roster,
 * and declarations whose path, name, finding and expiry can be honoured. That a
 * folder is still undeclared is the rule's report, never a validation problem.
 *
 * Expiry is validated against the lexicon's own `reviewedOn` date (never the
 * wall clock), so validation and the rule agree on what "expired" means.
 */

import { statSync } from "node:fs";
import { basename, join } from "node:path";
import type { ArchTree, FolderLexicon, FolderNameDeclaration } from "../schema/schema.js";
import type { ManifestProblem } from "./manifest-validation.js";

const NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** V-10's ceiling: a declaration may not outlive its review by more than this. */
const MAX_EXPIRY_DAYS = 90;
const DAY_MS = 86_400_000;

function dayNumber(value: string): number {
  return Math.floor(Date.parse(`${value}T00:00:00Z`) / DAY_MS);
}

/** A real calendar date in `YYYY-MM-DD` form (`2026-02-30` is not). */
function isIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A tree-root-relative folder path: no absolute prefix, no escape, `/`-separated. */
function isTreeRelative(path: string): boolean {
  return (
    path.trim() !== "" &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").includes("..")
  );
}

function termProblems(
  lexicon: FolderLexicon,
  tree: ArchTree,
  add: (code: string, message: string) => void,
): void {
  const concepts = new Set((tree.concepts ?? []).map((entry) => entry.concept));
  const seen = new Map<string, number>();
  const mechanisms = new Set([
    ...tree.conventions.bannedFolderNames,
    ...lexicon.extraMechanismNames,
  ]);

  if (lexicon.terms.length === 0) {
    add(
      "lexicon-terms-empty",
      "declares a lexicon with no terms; every folder would be unlicensed",
    );
  }

  for (const [index, term] of lexicon.terms.entries()) {
    const label = `term ${index} (${term.concept ?? "capability noun"})`;
    if (term.names.length === 0) {
      add("lexicon-term-name-empty", `${label} licenses no folder names`);
    }
    if (term.concept !== null && !concepts.has(term.concept)) {
      add(
        "lexicon-term-concept-unknown",
        `${label} names "${term.concept}", which the tree's N-3 roster does not declare (${[...concepts].join(", ") || "no concepts"})`,
      );
    }
    for (const name of term.names) {
      if (!NAME_PATTERN.test(name)) {
        add(
          "lexicon-term-name-invalid",
          `${label} name "${name}" must be non-empty kebab-case folder basename`,
        );
      }
      if (mechanisms.has(name)) {
        add(
          "lexicon-term-name-mechanism",
          `${label} licenses the mechanism name "${name}"; a lexicon term must name a capability, so the rule would silently accept a decoy`,
        );
      }
      const previous = seen.get(name);
      if (previous !== undefined) {
        add(
          "lexicon-term-name-duplicate",
          `term ${previous} and ${label} both license "${name}"; a name has one meaning`,
        );
      }
      seen.set(name, index);
    }
  }
}

function mechanismProblems(
  lexicon: FolderLexicon,
  tree: ArchTree,
  add: (code: string, message: string) => void,
): void {
  const banned = new Set(tree.conventions.bannedFolderNames);
  const seen = new Set<string>();
  for (const name of lexicon.extraMechanismNames) {
    if (!NAME_PATTERN.test(name)) {
      add(
        "lexicon-mechanism-name-invalid",
        `extraMechanismNames entry "${name}" must be non-empty kebab-case`,
      );
    }
    if (banned.has(name)) {
      add(
        "lexicon-mechanism-name-repeated",
        `extraMechanismNames repeats S-5's banned name "${name}"; the rule unions both lists`,
      );
    }
    if (seen.has(name)) {
      add("lexicon-mechanism-name-duplicate", `extraMechanismNames lists "${name}" twice`);
    }
    seen.add(name);
  }
}

function declarationProblems(
  declaration: FolderNameDeclaration,
  lexicon: FolderLexicon,
  root: string,
  add: (code: string, message: string) => void,
): void {
  const label = `declaration for "${declaration.path}"`;
  if (!isTreeRelative(declaration.path)) {
    add(
      "lexicon-declaration-path-invalid",
      `${label} must be a tree-root-relative '/'-separated folder path`,
    );
    return;
  }
  if (!isDirectory(join(root, declaration.path))) {
    add("lexicon-declaration-folder-missing", `${label} is not a folder under ${root}`);
  }
  if (declaration.name !== basename(declaration.path)) {
    add(
      "lexicon-declaration-name-mismatch",
      `${label} licenses "${declaration.name}", but the folder's basename is "${basename(declaration.path)}"; a rename invalidates the declaration, so the entry must be updated`,
    );
  }
  if (declaration.reason.trim() === "") {
    add("lexicon-declaration-reason-missing", `${label} has no reason`);
  }
  if (declaration.finding !== null && declaration.finding.trim() === "") {
    add(
      "lexicon-declaration-finding-invalid",
      `${label} has an empty finding id; use null for a deliberate name or an open finding id`,
    );
  }
  if (!isIsoDate(declaration.expires)) {
    add(
      "lexicon-declaration-expires-invalid",
      `${label} expiry "${declaration.expires}" must be an ISO date (YYYY-MM-DD)`,
    );
    return;
  }
  if (!isIsoDate(lexicon.reviewedOn)) {
    return;
  }
  const horizon = dayNumber(lexicon.reviewedOn) + MAX_EXPIRY_DAYS;
  if (dayNumber(declaration.expires) > horizon) {
    add(
      "lexicon-declaration-expires-too-far",
      `${label} expires ${declaration.expires}, more than ${MAX_EXPIRY_DAYS} days after the lexicon review (${lexicon.reviewedOn}); an allowlist entry must be renewed by a reviewed policy edit`,
    );
  }
}

/** Every problem in one tree's folder lexicon, or an empty list for a tree without one. */
export function folderLexiconProblems(tree: ArchTree, root: string): readonly ManifestProblem[] {
  const lexicon = tree.folderLexicon;
  if (lexicon === undefined) {
    return [];
  }
  const problems: ManifestProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message: `tree "${tree.id}" folder lexicon ${message}` });
  };

  if (!isIsoDate(lexicon.reviewedOn)) {
    add("lexicon-review-date-invalid", `reviewedOn "${lexicon.reviewedOn}" must be an ISO date`);
  }
  termProblems(lexicon, tree, add);
  mechanismProblems(lexicon, tree, add);

  const seen = new Set<string>();
  for (const declaration of lexicon.declarations) {
    if (seen.has(declaration.path)) {
      add("lexicon-declaration-duplicate", `declares "${declaration.path}" more than once`);
    }
    seen.add(declaration.path);
    declarationProblems(declaration, lexicon, root, add);
  }

  return problems;
}
