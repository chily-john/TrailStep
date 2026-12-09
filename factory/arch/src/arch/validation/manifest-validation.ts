import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { ArchRegistry, RuleId } from "../manifest.js";
import { registryProblems, treeBodyProblems } from "./manifest-tree-validation.js";

/** One reason a manifest cannot be trusted; the self-tests fail on any entry. */
export interface ManifestProblem {
  readonly code: string;
  readonly message: string;
}

const SEVERITIES = new Set(["strict", "report", "review"]);

function pathExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates the registry against a tree root. Pure over the manifest object
 * plus small filesystem reads: the shared rule table must be internally closed,
 * every declared folder and exemption path must resolve, and every tree's body
 * is checked with the same validator as core.
 *
 * `root` is injected so a self-test can point at a temp fixture (or a copy with
 * one folder deleted) without touching the real tree — T-4.
 */
export function manifestProblems(manifest: ArchRegistry, root: string): readonly ManifestProblem[] {
  const problems: ManifestProblem[] = [
    ...treeBodyProblems(manifest, root, ""),
    ...registryProblems(manifest, root),
  ];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };

  // Exemptions are documented exceptions; a path that does not resolve is stale
  // or invented, and either way a lie.
  for (const exemption of manifest.exemptions) {
    if (!pathExists(resolve(root, exemption.path))) {
      add(
        "exemption-path-missing",
        `exemption for ${exemption.rule}: "${exemption.path}" does not exist under ${root}`,
      );
    }
    if (exemption.reason.trim() === "") {
      add(
        "exemption-reason-missing",
        `exemption for ${exemption.rule} at "${exemption.path}" has no reason`,
      );
    }
  }

  // The rule table is closed: ruleOrder and the record keys describe the same
  // set, and every rule carries a usable severity/anchor/fix.
  const seenRuleIds = new Set<RuleId>();
  for (const ruleId of manifest.ruleOrder) {
    if (seenRuleIds.has(ruleId)) {
      add("rule-duplicate", `rule "${ruleId}" appears more than once in ruleOrder`);
    }
    seenRuleIds.add(ruleId);
    if (!Object.hasOwn(manifest.rules, ruleId)) {
      add("rule-missing", `ruleOrder lists "${ruleId}", but the rule table does not define it`);
    }
  }
  for (const ruleId of Object.keys(manifest.rules) as RuleId[]) {
    if (!seenRuleIds.has(ruleId)) {
      add("rule-unlisted", `rule "${ruleId}" is in the rule table but not in ruleOrder`);
    }
    const rule = manifest.rules[ruleId];
    if (!SEVERITIES.has(rule.severity)) {
      add("rule-severity-invalid", `rule "${ruleId}" has unknown severity "${rule.severity}"`);
    }
    if (rule.anchor.trim() === "") {
      add("rule-anchor-missing", `rule "${ruleId}" has no doc anchor`);
    }
    if (rule.fix.trim() === "") {
      add("rule-fix-missing", `rule "${ruleId}" has no fix recipe`);
    } else if (rule.fix.includes("\n")) {
      add(
        "rule-fix-not-one-line",
        `rule "${ruleId}" has a multi-line fix recipe; it must be one line`,
      );
    }
  }

  // Conventions are the rule layer's data. A missing or malformed entry would
  // silently disable a rule (an empty banned-name list makes S-5 vacuous), so
  // every list and threshold is checked here.
  if (manifest.docUri.trim() === "") {
    add("doc-uri-missing", "docUri must name the normative architecture document");
  }
  const conventions = manifest.conventions;
  const conventionNames: readonly [string, string][] = [
    ["internalFolder", conventions.internalFolder],
    ["publicSurfaceFolder", conventions.publicSurfaceFolder],
    ["crossCuttingTestFolder", conventions.crossCuttingTestFolder],
    ["testSuffix", conventions.testSuffix],
    ["typeOnlySuffix", conventions.typeOnlySuffix],
    ["schemaSuffix", conventions.schemaSuffix],
    ["packageRootBucket", conventions.packageRootBucket],
  ];
  for (const [name, value] of conventionNames) {
    if (value.trim() === "") {
      add("convention-empty", `conventions.${name} must be a non-empty string`);
    }
  }
  for (const name of ["internalFolder", "publicSurfaceFolder", "crossCuttingTestFolder"] as const) {
    if (conventions[name].includes("/")) {
      add("convention-not-a-name", `conventions.${name} must be a folder name, not a path`);
    }
  }
  if (!conventions.testSuffix.startsWith(".")) {
    add("convention-suffix-invalid", "conventions.testSuffix must start with a dot");
  }
  if (!conventions.typeOnlySuffix.startsWith(".")) {
    add("convention-suffix-invalid", "conventions.typeOnlySuffix must start with a dot");
  }
  if (!conventions.schemaSuffix.startsWith(".")) {
    add("convention-suffix-invalid", "conventions.schemaSuffix must start with a dot");
  }
  const conventionLists: readonly [string, readonly string[]][] = [
    ["fixtureFolderNames", conventions.fixtureFolderNames],
    ["bannedFolderNames", conventions.bannedFolderNames],
    ["reservedFilenames", conventions.reservedFilenames],
  ];
  for (const [name, values] of conventionLists) {
    if (values.length === 0) {
      add("convention-list-empty", `conventions.${name} must not be empty`);
    }
    if (new Set(values).size !== values.length) {
      add("convention-list-duplicate", `conventions.${name} contains a duplicate entry`);
    }
    for (const value of values) {
      if (value.trim() === "") {
        add("convention-list-entry-empty", `conventions.${name} contains an empty entry`);
      }
    }
  }
  for (const reserved of conventions.reservedFilenames) {
    if (reserved.includes("/")) {
      add("convention-not-a-name", `reserved filename "${reserved}" must be a bare filename`);
    }
  }
  // The folder-name lists are compared against a basename; an entry containing
  // `/` can never match and would silently disable S-5 or the fixture exemption.
  for (const listName of ["bannedFolderNames", "fixtureFolderNames"] as const) {
    for (const folderName of conventions[listName]) {
      if (folderName.includes("/")) {
        add(
          "convention-not-a-name",
          `conventions.${listName} entry "${folderName}" must be a bare folder name`,
        );
      }
    }
  }
  if (conventions.repeatedPrefixThreshold < 2) {
    add("convention-threshold-invalid", "conventions.repeatedPrefixThreshold must be at least 2");
  }
  if (conventions.ncaCandidateDepth < 1) {
    add("convention-threshold-invalid", "conventions.ncaCandidateDepth must be at least 1");
  }

  // Budgets are consumed by G5/G6 and rendered by `arch:explain`. G5 has two
  // classes, so both gates must be usable and the band root may not be strictly
  // tighter than an owner folder (a group root is the wider §8.1 boundary).
  if (manifest.budgets.folderWidth.owner.gate <= 0) {
    add("budget-invalid", "folderWidth.owner.gate must be positive");
  }
  if (manifest.budgets.folderWidth.bandRoot.gate <= 0) {
    add("budget-invalid", "folderWidth.bandRoot.gate must be positive");
  }
  if (manifest.budgets.folderWidth.bandRoot.gate < manifest.budgets.folderWidth.owner.gate) {
    add(
      "budget-invalid",
      "folderWidth.bandRoot.gate must be greater than or equal to folderWidth.owner.gate",
    );
  }
  if (manifest.budgets.fileLines.limit <= 0) {
    add("budget-invalid", "fileLines.limit must be positive");
  }
  if (manifest.budgets.fileLines.owner !== "biome") {
    add("budget-invalid", "fileLines is owned by Biome; the checker only reports it");
  }

  // Demotion records must be admissible under the recorded protocol.
  if (manifest.demotionProtocol.minimumNoiseCount < 1) {
    add("demotion-protocol-invalid", "demotionProtocol.minimumNoiseCount must be at least 1");
  }
  if (manifest.demotionProtocol.requiresReviewedCommit !== true) {
    add("demotion-protocol-invalid", "a demotion must require a reviewed commit");
  }
  for (const demotion of manifest.demotions) {
    if (!Object.hasOwn(manifest.rules, demotion.rule) || !seenRuleIds.has(demotion.rule)) {
      add("demotion-unknown-rule", `demotion names unknown rule "${demotion.rule}"`);
    }
    if (demotion.from !== "strict" || demotion.to !== "report") {
      add(
        "demotion-direction-invalid",
        `demotion of "${demotion.rule}" must move strict → report, not ${demotion.from} → ${demotion.to}`,
      );
    }
    if (demotion.noiseCount < manifest.demotionProtocol.minimumNoiseCount) {
      add(
        "demotion-noise-below-threshold",
        `demotion of "${demotion.rule}" cites ${demotion.noiseCount} noise diagnostics; the threshold is ${manifest.demotionProtocol.minimumNoiseCount}`,
      );
    }
    if (demotion.reason.trim() === "") {
      add("demotion-reason-missing", `demotion of "${demotion.rule}" has no reason`);
    }
    if (demotion.reviewedCommit.trim() === "") {
      add("demotion-commit-missing", `demotion of "${demotion.rule}" has no reviewed commit`);
    }
  }

  return problems;
}

/** Throws one loud, itemised error when the manifest is invalid. */
export function assertManifestValid(manifest: ArchRegistry, root: string): void {
  const problems = manifestProblems(manifest, root);
  if (problems.length === 0) {
    return;
  }

  const header = `Architecture manifest is invalid (${problems.length} problem${
    problems.length === 1 ? "" : "s"
  }) against ${root}:`;
  throw new Error(
    [header, ...problems.map((problem) => `  - [${problem.code}] ${problem.message}`)].join("\n"),
  );
}
