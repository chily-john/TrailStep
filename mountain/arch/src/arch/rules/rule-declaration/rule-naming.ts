import path from "node:path";
import type { ArchManifest } from "@mountain/policy";
import type { ArchGraph } from "../../engine/engine.js";
import {
  buildRuleIndex,
  createDiagnostic,
  type Diagnostic,
  isFixturePath,
  type RuleIndex,
  typeDoorFamily,
} from "../kernel/kernel.js";

function productionDirectFiles(index: RuleIndex, folder: string): readonly string[] {
  return (index.children.get(folder)?.files ?? []).filter(
    (file) => !file.endsWith(index.manifest.conventions.testSuffix),
  );
}

/** Direct production files that are TypeScript-language graph inputs. */
function typescriptProductionDirectFiles(index: RuleIndex, folder: string): readonly string[] {
  return productionDirectFiles(index, folder).filter((file) => index.typescriptPathSet.has(file));
}

/** A crude singular/stem form: `agents` → `agent`, `policies` → `policy`. */
function singularStem(name: string): string {
  if (name.endsWith("ies")) {
    return `${name.slice(0, -3)}y`;
  }
  if (name.endsWith("ses") || name.endsWith("xes") || name.endsWith("zes")) {
    return name.slice(0, -2);
  }
  if (name.endsWith("s") && !name.endsWith("ss")) {
    return name.slice(0, -1);
  }
  return name;
}

/**
 * V-4's relation test: the containing folder already carries the repeated
 * prefix when its own name equals the prefix, starts with `<prefix>-`, or its
 * singular/stem does (`agents`/`agent-*`, `providers`/`provider-*`,
 * `sub-prompts`/`sub-*`). Creating `<prefix>/` inside such a folder would
 * create `agents/agent/`, so the missing-folder reading is wrong there. The
 * doc's literal case (`scheduler-*.ts` in `run-workflow/`) names an unrelated
 * folder and still fires.
 */
function folderCarriesPrefix(folderName: string, prefix: string): boolean {
  return [folderName, singularStem(folderName)].some(
    (candidate) => candidate === prefix || candidate.startsWith(`${prefix}-`),
  );
}

/** V-4: three same-prefix files in one folder mean the folder is missing. */
export function v4RepeatedPrefixes(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const threshold = manifest.conventions.repeatedPrefixThreshold;
  const diagnostics: Diagnostic[] = [];

  for (const folder of index.folders) {
    if (isFixturePath(index, folder)) {
      continue;
    }
    const folderName = path.posix.basename(folder);
    const counts = new Map<string, number>();
    for (const file of productionDirectFiles(index, folder)) {
      const name = path.posix.basename(file);
      const separator = name.indexOf("-");
      if (separator <= 0) {
        continue;
      }
      const prefix = name.slice(0, separator);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
    for (const prefix of [...counts.keys()].sort()) {
      const count = counts.get(prefix) ?? 0;
      if (count < threshold) {
        continue;
      }
      if (folderCarriesPrefix(folderName, prefix)) {
        continue;
      }
      diagnostics.push(
        createDiagnostic(manifest, "V-4", {
          file: folder,
          target: `${prefix}-*`,
          message: `has ${count} files sharing the "${prefix}-" prefix; create "${prefix}/" and move them.`,
        }),
      );
    }
  }

  return diagnostics;
}

/** V-6: every owner folder exposes `<owner>.ts`, or a declared `<owner>.types.ts`. */
export function v6FrontDoorPresence(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const conventions = manifest.conventions;
  const diagnostics: Diagnostic[] = [];

  for (const folder of index.folders) {
    if (folder === index.packageRoot || isFixturePath(index, folder)) {
      continue;
    }
    const ownerName = path.posix.basename(folder);
    if (ownerName === conventions.publicSurfaceFolder) {
      continue;
    }
    const files = typescriptProductionDirectFiles(index, folder);
    if (files.length === 0) {
      continue;
    }
    const names = new Set(files.map((file) => path.posix.basename(file)));
    const valueFrontDoor = `${ownerName}.ts`;
    const typeFrontDoor = `${ownerName}${conventions.typeOnlySuffix}`;
    const family = typeDoorFamily(index, folder);

    // A type-door family's door is `<folder>.types.ts`, materialized or W6's
    // declared target. Naming `<folder>.ts` here would send W6 to the wrong file.
    if (family !== null) {
      if (names.has(typeFrontDoor)) {
        continue;
      }
      diagnostics.push(
        createDiagnostic(manifest, "V-6", {
          file: folder,
          target: typeFrontDoor,
          message:
            family === "pending"
              ? `has no declared front door ${typeFrontDoor} (W6 target; create it and declare the family).`
              : `has no declared front door ${typeFrontDoor}.`,
        }),
      );
      continue;
    }

    if (names.has(valueFrontDoor)) {
      continue;
    }
    diagnostics.push(
      createDiagnostic(manifest, "V-6", {
        file: folder,
        target: valueFrontDoor,
        message: `has no front door ${valueFrontDoor}.`,
      }),
    );
  }

  return diagnostics;
}

/** N-1: reserved catch-all basenames are banned below the package root. */
export function n1ReservedFilenames(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const reserved = new Set(manifest.conventions.reservedFilenames);
  const diagnostics: Diagnostic[] = [];

  for (const file of graph.files) {
    if (path.posix.dirname(file.path) === index.packageRoot) {
      continue;
    }
    if (isFixturePath(index, file.path)) {
      continue;
    }
    const name = path.posix.basename(file.path);
    if (reserved.has(name)) {
      diagnostics.push(
        createDiagnostic(manifest, "N-1", {
          file: file.path,
          target: name,
          message: `"${name}" is a catch-all name; use a kebab-case file named for its owner.`,
        }),
      );
    }
  }

  return diagnostics;
}

/** The shortest shared run a hint needs; below this every short word matches. */
const MIN_HINT_LENGTH = 4;

/**
 * How strongly two names resemble each other: the shared prefix, or the length
 * of the shorter name when one contains the other (`agent-process` inside
 * `process`). Deliberately crude — the result is printed as a hint, never used
 * to license a name.
 */
function hintScore(name: string, term: string): number {
  const left = name.toLowerCase();
  const right = term.toLowerCase();
  const shorter = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < shorter && left[prefix] === right[prefix]) {
    prefix += 1;
  }
  const contained = left.includes(right) ? right.length : right.includes(left) ? left.length : 0;
  return Math.max(prefix, contained);
}

/** The nearest lexicon term, or null when nothing resembles the basename. */
function nearestLexiconTerm(name: string, terms: readonly string[]): string | null {
  let best: string | null = null;
  let bestScore = MIN_HINT_LENGTH - 1;
  for (const term of terms) {
    const score = hintScore(name, term);
    if (score > bestScore || (score === bestScore && best !== null && term < best)) {
      best = term;
      bestScore = score;
    }
  }
  return best;
}

/** The hint clause every N-4 message carries, labelled as a hint. */
function hintClause(name: string, terms: readonly string[]): string {
  const nearest = nearestLexiconTerm(name, terms);
  return nearest === null
    ? "no lexicon term resembles it"
    : `nearest lexicon term "${nearest}" is a hint, not a decision`;
}

/**
 * N-4: the folder-name lexicon (placement-doctrine amendment §6, PA6).
 *
 * A folder basename under the internal layer passes when one of three things
 * holds: it is a lexicon term; a DIRECT child folder's basename is a lexicon
 * term (a band/group name such as `agents` over `agent-process`); or a
 * per-folder declaration licenses it. Declarations follow V-10's expiring
 * discipline: `expires` is judged against the lexicon's own `reviewedOn` date,
 * so the rule never reads the wall clock, and a mechanism word is silenced only
 * by a declaration that carries a finding id.
 *
 * An expired declaration is reported AND stops licensing, so an expired
 * mechanism declaration produces both diagnostics — the same way V-10 keeps an
 * expired entry visible while returning the symbol to the backlog. The hint in
 * each message is a case/prefix/substring match that names a candidate; it is
 * never the decision.
 *
 * The rule is inert for a tree without a lexicon: a tree opts in only by
 * declaring one.
 */
export function n4FolderLexicon(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  const lexicon = manifest.folderLexicon;
  if (lexicon === undefined) {
    return [];
  }
  const index = buildRuleIndex(graph, manifest);
  const scope = `${index.packageRoot}/${manifest.conventions.internalFolder}`;
  const terms = lexicon.terms.flatMap((term) => term.names);
  const licensed = new Set(terms);
  const mechanisms = new Set([
    ...manifest.conventions.bannedFolderNames,
    ...lexicon.extraMechanismNames,
  ]);
  const declarations = new Map(lexicon.declarations.map((entry) => [entry.path, entry]));

  const diagnostics: Diagnostic[] = [];
  for (const folder of index.folders) {
    if (!folder.startsWith(`${scope}/`) || isFixturePath(index, folder)) {
      continue;
    }
    const name = path.posix.basename(folder);
    const declaration = declarations.get(folder);
    // The stored name is the rename guard: a renamed folder no longer matches,
    // so the declaration silently stops licensing instead of following it.
    const declared = declaration !== undefined && declaration.name === name;
    const expired = declared && declaration.expires < lexicon.reviewedOn;

    if (expired) {
      diagnostics.push(
        createDiagnostic(manifest, "N-4", {
          file: folder,
          target: name,
          message: `declaration-expired: the declaration for "${name}" expired ${declaration.expires} (lexicon reviewed ${lexicon.reviewedOn}); an expired declaration no longer licenses the name.`,
        }),
      );
    }

    if (licensed.has(name)) {
      continue;
    }
    const childFolders = index.children.get(folder)?.folders ?? [];
    if (childFolders.some((child) => licensed.has(child))) {
      continue;
    }

    const mechanism = mechanisms.has(name);
    if (declared && !expired && (declaration.finding !== null || !mechanism)) {
      continue;
    }

    if (mechanism) {
      const missingFinding =
        declared && !expired ? ", and its declaration carries no finding id" : "";
      diagnostics.push(
        createDiagnostic(manifest, "N-4", {
          file: folder,
          target: name,
          message: `folder-name-mechanism: "${name}" names a mechanism, not a capability${missingFinding}; ${hintClause(name, terms)}.`,
        }),
      );
      continue;
    }

    diagnostics.push(
      createDiagnostic(manifest, "N-4", {
        file: folder,
        target: name,
        message: `folder-name-undeclared: "${name}" is not a licensed folder name; ${hintClause(name, terms)}.`,
      }),
    );
  }

  return diagnostics;
}
