/**
 * Tree-body and registry validation for `manifestProblems`.
 *
 * Split out of `manifest-validation.ts` to keep both files under the 600-line
 * budget (G6, owned by the configured external tool). Body checks are shared; registry checks are the
 * fail-closed tree/coverage invariants.
 */

import { statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type ArchManifest,
  type ArchRegistry,
  coverageExemptionProblem,
  sourceOutOfScopeProblem,
  treeAdapterProblems,
  treeAllowsMissingTsconfig,
  treeExcludeProblem,
  treeLayerProblems,
  treeManifest,
} from "../schema/schema.js";
import { ruleHomeVocabularyProblems, treeFactProblems } from "./fact-validation.js";
import { folderLexiconProblems } from "./lexicon-validation.js";
import type { ManifestProblem } from "./manifest-validation.js";
import {
  canonicalProjectRoot,
  isProjectRelativeRoot,
  packageModelProblems,
} from "./package-model-validation.js";

export interface RuleModuleProblem {
  readonly code: string;
  readonly message: string;
}
export interface RuleModuleValidation {
  readonly specifiers: readonly string[];
  readonly problems: readonly RuleModuleProblem[];
}
/** Shared fail-closed validator for manifest-declared consumer rule modules. */
export function validateRuleModules(rawRuleModules: unknown): RuleModuleValidation {
  if (rawRuleModules === undefined) return { specifiers: [], problems: [] };
  if (!Array.isArray(rawRuleModules)) {
    return {
      specifiers: [],
      problems: [
        {
          code: "rule-modules-invalid",
          message: "ruleModules must be an array of project-relative module paths",
        },
      ],
    };
  }
  const specifiers: string[] = [];
  const problems: RuleModuleProblem[] = [];
  const seen = new Set<string>();
  for (const entry of rawRuleModules) {
    const specifier = typeof entry === "string" ? entry.trim() : "";
    const validPath =
      specifier !== "" &&
      !specifier.startsWith("/") &&
      !specifier.includes("\\") &&
      !specifier.includes("\u0000") &&
      !specifier.split("/").includes("..");
    if (!validPath) {
      problems.push({
        code: "rule-module-path-invalid",
        message: `ruleModules entry "${String(entry)}" must be a non-empty project-relative '/'-separated path`,
      });
      continue;
    }
    if (seen.has(specifier)) {
      problems.push({
        code: "rule-module-duplicate",
        message: `ruleModules declares "${specifier}" more than once`,
      });
      continue;
    }
    seen.add(specifier);
    specifiers.push(specifier);
  }
  return { specifiers, problems };
}
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The per-tree body checks: ranks, unranked groups, declared families, and the
 * root/name/target relations among them. Kept separate from the shared rule
 * table so the registry validates every tree with the same checks, regardless
 * of its id.
 *
 * `label` prefixes diagnostics for a tree; the top-level manifest body passes
 * the empty label.
 */
export function treeBodyProblems(
  body: Pick<ArchManifest, "ranks" | "unrankedGroups" | "typeOnlyFamilies" | "contractFamilyRoots">,
  root: string,
  label: string,
): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const prefix = label === "" ? "" : `${label}: `;
  const add = (code: string, message: string): void => {
    problems.push({ code, message: `${prefix}${message}` });
  };

  const rankedGroups = body.ranks.flatMap((layer) =>
    layer.groups.map((group) => ({ ...group, rank: layer.rank })),
  );
  const allGroups = [...rankedGroups, ...body.unrankedGroups];
  const targetGroups = new Set([
    ...body.ranks.flatMap((layer) => layer.docGroups),
    ...body.unrankedGroups.map((group) => group.targetGroup),
  ]);

  // Ranks: non-negative integers, strictly ascending in declared order, and
  // each folder root resolves with the group's name as its final path segment.
  // The ladder is open-ended (no union), so a fifth or twentieth rank is data.
  let previousRank = -1;
  const seenRanks = new Set<number>();
  // A target group belongs to exactly one layer, so a repeat makes G2's order
  // ambiguous. This also catches a duplicate inside one rank's docGroups.
  const seenDocGroups = new Set<string>();
  for (const layer of body.ranks) {
    if (!Number.isInteger(layer.rank) || layer.rank < 0) {
      add("rank-invalid", `rank ${layer.rank} must be a non-negative integer`);
    }
    if (layer.rank <= previousRank) {
      add(
        "rank-order",
        `rank ${layer.rank} appears after rank ${previousRank}; ranks must be strictly ascending`,
      );
    }
    previousRank = layer.rank;
    if (seenRanks.has(layer.rank)) {
      add("rank-duplicate", `rank ${layer.rank} is declared more than once`);
    }
    seenRanks.add(layer.rank);

    if (layer.groups.length === 0) {
      add("rank-groups-empty", `rank ${layer.rank} declares no groups; every rank owns folders`);
    }
    for (const docGroup of layer.docGroups) {
      if (seenDocGroups.has(docGroup)) {
        add(
          "rank-docgroup-duplicate",
          `docGroup "${docGroup}" is declared more than once across ranks`,
        );
      }
      seenDocGroups.add(docGroup);
    }

    // Each group must target a docGroup of its OWN rank: a global membership
    // test would let a group be re-ranked (mcp → execution) without a problem.
    const layerDocGroups = new Set(layer.docGroups);
    // A forbidden pair is a §8.1 band closure: both sides must be groups of THIS
    // rank, distinct, and declared once (unordered). A stale or foreign name
    // would silently stop closing the band.
    const seenPeerPairs = new Set<string>();
    for (const pair of layer.forbiddenPeers) {
      const sides = [pair.from, pair.to];
      for (const side of sides) {
        if (!layerDocGroups.has(side)) {
          add(
            "rank-forbidden-peer-foreign",
            `rank ${layer.rank} forbids a peer import involving "${side}", which rank ${layer.rank} does not declare (docGroups: ${layer.docGroups.join(", ")})`,
          );
        }
      }
      if (pair.from === pair.to) {
        add(
          "rank-forbidden-peer-self",
          `rank ${layer.rank} lists "${pair.from}" as its own forbidden peer; a band closure needs two distinct groups`,
        );
      }
      const key = [pair.from, pair.to].sort().join("\u0000");
      if (seenPeerPairs.has(key)) {
        add(
          "rank-forbidden-peer-duplicate",
          `rank ${layer.rank} declares the forbidden pair ${pair.from}/${pair.to} more than once`,
        );
      }
      seenPeerPairs.add(key);
    }
    for (const group of layer.groups) {
      const folder = join(root, group.root);
      if (!isDirectory(folder)) {
        add(
          "rank-root-missing",
          `rank ${layer.rank} group "${group.name}": folder root "${group.root}" does not exist under ${root}`,
        );
      }
      if (!group.root.endsWith(`/${group.name}`)) {
        add(
          "rank-root-name-mismatch",
          `group "${group.name}" declares root "${group.root}"; the root's final segment must be the group name`,
        );
      }
      if (!layerDocGroups.has(group.targetGroup)) {
        add(
          "rank-target-foreign",
          `group "${group.name}" targets "${group.targetGroup}", which rank ${layer.rank} does not declare (docGroups: ${layer.docGroups.join(", ")})`,
        );
      }
    }
  }

  for (const group of body.unrankedGroups) {
    const folder = join(root, group.root);
    if (!isDirectory(folder)) {
      add(
        "rank-root-missing",
        `unranked group "${group.name}": folder root "${group.root}" does not exist under ${root}`,
      );
    }
    if (!group.root.endsWith(`/${group.name}`)) {
      add(
        "rank-root-name-mismatch",
        `unranked group "${group.name}" declares root "${group.root}"; the root's final segment must be the group name`,
      );
    }
    if (!targetGroups.has(group.targetGroup)) {
      add(
        "rank-target-unknown",
        `unranked group "${group.name}" targets "${group.targetGroup}", which no rank's docGroups declares`,
      );
    }
    for (const rank of group.allowedImportRanks) {
      if (!seenRanks.has(rank)) {
        add(
          "rank-target-unknown",
          `unranked group "${group.name}" may import undeclared rank ${rank}`,
        );
      }
    }
  }

  const seenNames = new Set<string>();
  const seenRoots = new Set<string>();
  for (const group of allGroups) {
    if (seenNames.has(group.name)) {
      add("group-duplicate", `group "${group.name}" is declared more than once`);
    }
    seenNames.add(group.name);
    if (seenRoots.has(group.root)) {
      add("group-root-duplicate", `folder root "${group.root}" is declared by more than one group`);
    }
    seenRoots.add(group.root);
  }

  // The group vocabulary is open at the type level (a new tree declares its own
  // names without a cast), so the runtime closes it: every name and target is
  // non-empty kebab-case, and every docGroup is a real name. A typo still
  // passes compile time; it must not pass validation.
  const groupNamePattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  for (const layer of body.ranks) {
    if (layer.docGroups.length === 0) {
      add("rank-docgroups-empty", `rank ${layer.rank} declares no docGroups`);
    }
    for (const docGroup of layer.docGroups) {
      if (!groupNamePattern.test(docGroup)) {
        add(
          "group-name-invalid",
          `rank ${layer.rank} docGroup "${docGroup}" must be non-empty kebab-case`,
        );
      }
    }
  }
  for (const group of allGroups) {
    if (!groupNamePattern.test(group.name)) {
      add("group-name-invalid", `group name "${group.name}" must be non-empty kebab-case`);
    }
    if (!groupNamePattern.test(group.targetGroup)) {
      add(
        "group-name-invalid",
        `group "${group.name}" targetGroup "${group.targetGroup}" must be non-empty kebab-case`,
      );
    }
  }

  // A group root nested inside another declared group root would silently
  // reclassify the inner tree into the looser band-root budget (G5) and make
  // the class derivation ambiguous. An equality is a duplicate root above,
  // not a nesting, so the prefix requires the `/` segment boundary.
  for (const inner of allGroups) {
    for (const outer of allGroups) {
      if (inner.root.startsWith(`${outer.root}/`)) {
        add(
          "group-root-nested",
          `group root "${inner.root}" is nested inside declared group root "${outer.root}"`,
        );
      }
    }
  }

  // Declared type-only families are owner folders whose front door is derived
  // (`<folder>.types.ts`), so both the folder and that file must resolve.
  // CONTENT purity (a family really exports only types) needs the compiler API
  // and is owned by the engine and rule layer, not by this validator.
  const seenFamilies = new Set<string>();
  for (const family of body.typeOnlyFamilies) {
    const folder = join(root, family);
    const frontDoor = `${basename(family)}.types.ts`;
    if (!isDirectory(folder)) {
      add(
        "family-folder-missing",
        `declared type-only family "${family}" is not a folder under ${root}`,
      );
    } else if (!isFile(join(folder, frontDoor))) {
      add(
        "family-front-door-missing",
        `declared type-only family "${family}" has no front door "${frontDoor}" under ${root}`,
      );
    }
    if (seenFamilies.has(family)) {
      add("family-duplicate", `declared type-only family "${family}" appears more than once`);
    }
    seenFamilies.add(family);
  }

  // Pending contract-family folders have a TARGET `<folder>.types.ts` front
  // door that W6 creates. Only the folder is required here: the door is the
  // documented red target (V-6 names it), not a present file.
  const pendingFamilies = new Set<string>();
  for (const family of body.contractFamilyRoots) {
    if (!isDirectory(join(root, family))) {
      add(
        "contract-family-folder-missing",
        `pending contract family "${family}" is not a folder under ${root}`,
      );
    }
    if (pendingFamilies.has(family)) {
      add(
        "contract-family-duplicate",
        `pending contract family "${family}" appears more than once`,
      );
    }
    if (body.typeOnlyFamilies.includes(family)) {
      add(
        "contract-family-declared-twice",
        `"${family}" is both a materialized type-only family and a pending contract family; a folder has exactly one family declaration`,
      );
    }
    pendingFamilies.add(family);
  }

  return problems;
}

/**
 * A tree's dispatcher declarations: each must be a repo-relative folder path
 * inside that tree, unique, and resolve on disk. A dispatcher outside the tree
 * root is listed under the wrong tree (or escapes it), so the message says so.
 */
function treeDispatcherProblems(
  dispatchers: readonly string[],
  treeId: string,
  treeRoot: string,
  root: string,
): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message: `tree "${treeId}" ${message}` });
  };
  const seen = new Set<string>();

  for (const dispatcher of dispatchers) {
    const insideTree = dispatcher === treeRoot || dispatcher.startsWith(`${treeRoot}/`);
    if (
      dispatcher.trim() === "" ||
      dispatcher.startsWith("/") ||
      dispatcher.includes("\\") ||
      dispatcher.split("/").includes("..")
    ) {
      add(
        "dispatcher-invalid",
        `dispatcher "${dispatcher}" must be a non-empty repo-relative '/'-separated path`,
      );
    } else if (!insideTree) {
      add(
        "dispatcher-root-missing",
        `dispatcher "${dispatcher}" is not inside tree root "${treeRoot}"; a tree may only declare dispatchers it contains`,
      );
    } else if (!isDirectory(join(root, dispatcher))) {
      add(
        "dispatcher-root-missing",
        `dispatcher "${dispatcher}" does not resolve to a folder under ${root}`,
      );
    }
    if (seen.has(dispatcher)) {
      add("dispatcher-duplicate", `dispatcher "${dispatcher}" is declared more than once`);
    }
    seen.add(dispatcher);
  }

  return problems;
}
/**
 * The registry invariants: consumer config vocabularies, tree
 * identity/roots/toolchains/globs/bodies, root disjointness, coverage
 * exemptions and the recorded out-of-scope surfaces. Returns problems in a
 * deterministic order.
 */
export interface RegistryValidationOptions {
  /** Registered component parser kinds; defaults to the built-ins. */
  readonly componentParsers?: readonly string[];
}

export function registryProblems(
  manifest: ArchRegistry,
  root: string,
  options: RegistryValidationOptions = {},
): readonly ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };

  if (manifest.trees.length === 0) {
    add("trees-empty", "the registry declares no trees; there is nothing to analyze");
  }

  // Layer configuration is project data. An empty ladder, a duplicate or
  // malformed id, or a tree naming an undeclared layer is an operational
  // error: the layer rule must never guess an order.
  for (const problem of treeLayerProblems(manifest)) {
    add(problem.code, problem.message);
  }

  const treeRoots = manifest.trees.map((tree) => tree.root);
  const canonicalTreeRoots = treeRoots.map((treeRoot) =>
    isProjectRelativeRoot(treeRoot) ? canonicalProjectRoot(treeRoot) : treeRoot,
  );
  for (const problem of packageModelProblems(manifest.packageModel, root, canonicalTreeRoots)) {
    add(problem.code, problem.message);
  }

  // Consumer-declared rule-home vocabulary (optional) and manifest rule
  // modules (optional) are project data and must fail closed when malformed.
  for (const problem of ruleHomeVocabularyProblems(manifest.ruleHomeVocabulary)) {
    add(problem.code, problem.message);
  }
  for (const problem of validateRuleModules(manifest.ruleModules).problems) {
    add(problem.code, problem.message);
  }

  // The registry is fail-closed: a tree without its folder or its toolchain is
  // a configuration error, not a silently smaller graph. The `tsconfig` message
  // names the missing adapter in the S0 vocabulary ("no source adapter
  // configured for tree X") even though the current adapter is TypeScript-only.
  const seenTreeIds = new Set<string>();
  const seenTreeRoots = new Set<string>();
  for (const tree of manifest.trees) {
    if (seenTreeIds.has(tree.id)) {
      add("tree-duplicate", `tree id "${tree.id}" is declared more than once`);
    }
    seenTreeIds.add(tree.id);
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(tree.id)) {
      add("tree-id-invalid", `tree id "${tree.id}" must be non-empty kebab-case`);
    }
    if (!isProjectRelativeRoot(tree.root)) {
      add(
        "tree-root-invalid",
        `tree "${tree.id}" root "${tree.root}" must be a repo-relative '/'-separated path`,
      );
    } else {
      const canonical = canonicalProjectRoot(tree.root);
      if (seenTreeRoots.has(canonical)) {
        add(
          "tree-root-duplicate",
          `tree root "${tree.root}" is declared by more than one tree (canonical root "${canonical}")`,
        );
      } else {
        seenTreeRoots.add(canonical);
      }
      if (canonical !== tree.root) {
        add(
          "tree-root-invalid",
          `tree "${tree.id}" root "${tree.root}" is not canonical; use "${canonical}" (a repo-relative '/'-separated path)`,
        );
      } else if (!isDirectory(join(root, tree.root))) {
        add(
          "tree-root-missing",
          `tree "${tree.id}" root "${tree.root}" does not exist under ${root}`,
        );
      }
    }
    const tsconfig = tree.tsconfig ?? `${tree.root}/tsconfig.json`;
    if (!isFile(join(root, tsconfig)) && !treeAllowsMissingTsconfig(tree)) {
      add(
        "tree-tsconfig-missing",
        `no source adapter configured for tree "${tree.id}": "${tsconfig}" does not exist under ${root}`,
      );
    }
    if (tree.gate !== "report" && tree.gate !== "block") {
      add("tree-gate-invalid", `tree "${tree.id}" gate must be "report" or "block"`);
    }
    const extensions = tree.sourceExtensions ?? [".ts"];
    if (extensions.length === 0) {
      add("tree-source-extensions-empty", `tree "${tree.id}" declares no source extensions`);
    }
    for (const extension of extensions) {
      if (!extension.startsWith(".")) {
        add(
          "tree-source-extension-invalid",
          `tree "${tree.id}" source extension "${extension}" must start with a dot`,
        );
      }
    }
    // Adapter declarations are checked for every tree: an adapter is a
    // resolution capability, so a malformed one must fail closed before any
    // import can silently resolve through it.
    for (const problem of treeAdapterProblems(tree, options.componentParsers)) {
      add(problem.code, problem.message);
    }
    // The folder lexicon is a silencing surface (a term or declaration licenses
    // a name), so its entries are validated with the same fail-closed door.
    for (const problem of folderLexiconProblems(tree, root)) {
      add(problem.code, problem.message);
    }
    for (const glob of tree.include ?? []) {
      if (glob.trim() === "") {
        add("tree-glob-empty", `tree "${tree.id}" include contains an empty glob`);
      }
      if (glob.startsWith("/") || glob.split("/").includes("..") || glob.includes("\\")) {
        add(
          "tree-glob-invalid",
          `tree "${tree.id}" include glob "${glob}" must be tree-relative and stay inside the tree`,
        );
      }
    }
    for (const entry of tree.exclude ?? []) {
      const problem = treeExcludeProblem(tree.id, entry);
      if (problem !== null) {
        add(problem.code, problem.message);
      }
    }
    if (tree.docUri !== undefined && tree.docUri.trim() === "") {
      add("tree-doc-uri-empty", `tree "${tree.id}" docUri must be a non-empty URI`);
    }
    for (const problem of treeDispatcherProblems(
      tree.dispatchers ?? [],
      tree.id,
      tree.root,
      root,
    )) {
      add(problem.code, problem.message);
    }
    for (const problem of treeFactProblems(
      tree.facts,
      tree.ruleHomes,
      manifest.ruleHomeVocabulary,
      tree.id,
      tree.root,
    )) {
      add(problem.code, problem.message);
    }
    // Every tree owns its body and is validated identically, regardless of id.
    problems.push(...treeBodyProblems(treeManifest(manifest, tree), root, `tree "${tree.id}"`));
  }

  // Roots must not nest: a tree nested inside another would double-analyze the
  // files and make the scorecard counts ambiguous.
  for (let left = 0; left < treeRoots.length; left += 1) {
    for (let right = left + 1; right < treeRoots.length; right += 1) {
      const first = treeRoots[left] ?? "";
      const second = treeRoots[right] ?? "";
      if (first.startsWith(`${second}/`) || second.startsWith(`${first}/`)) {
        add(
          "tree-root-overlap",
          `tree roots "${first}" and "${second}" overlap; every tree root must be a disjoint folder`,
        );
      }
    }
  }

  for (const exemption of manifest.coverageExemptions) {
    if (exemption.reason.trim() === "") {
      add(
        "coverage-exemption-reason-missing",
        `coverage exemption for "${exemption.root}" has no reason`,
      );
    }
    const deferral = coverageExemptionProblem(exemption, manifest.coverageDeferralSlices ?? []);
    if (deferral !== null) {
      add(deferral.code, deferral.message);
    }
    if (seenTreeRoots.has(exemption.root)) {
      add(
        "coverage-exemption-overlaps-tree",
        `coverage exemption "${exemption.root}" is already a tree root`,
      );
    }
    if (!isDirectory(join(root, exemption.root))) {
      add(
        "coverage-exemption-missing",
        `coverage exemption "${exemption.root}" is not a folder under ${root}`,
      );
    }
  }

  for (const entry of manifest.sourceOutOfScope) {
    const problem = sourceOutOfScopeProblem(entry, treeRoots);
    if (problem !== null) {
      add(problem.code, problem.message);
    }
  }

  return problems;
}
