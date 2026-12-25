import { statSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ArchRegistry,
  ManifestError,
  manifestSchemaVersionProblem,
  normalizeArchRegistry,
  type RuleId,
} from "../schema/schema.js";
import {
  type RegistryValidationOptions,
  registryProblems,
  treeBodyProblems,
} from "./manifest-tree-validation.js";
import { manifestShapeProblems } from "./shape-validation.js";

/** One reason a manifest cannot be trusted; the self-tests fail on any entry. */
export interface ManifestProblem {
  readonly code: string;
  readonly message: string;
}

/** Optional run context: registered component parser kinds from the adapter registry. */
export type ManifestValidationOptions = RegistryValidationOptions;

const SEVERITIES = new Set(["strict", "report", "review"]);

const _GLOB_FORBIDDEN = new Set([""]);

function scopeProblems(scope: unknown, label: string): ManifestProblem[] {
  if (scope === null || typeof scope !== "object" || Array.isArray(scope)) {
    return [{ code: "rule-scope-invalid", message: `${label} scope must be an object` }];
  }
  const value = scope as Record<string, unknown>;
  const problems: ManifestProblem[] = [];
  for (const key of Object.keys(value)) {
    if (!["include", "exclude", "groups", "ranks"].includes(key)) {
      problems.push({
        code: "rule-scope-invalid",
        message: `${label} scope has unknown key "${key}"`,
      });
    }
  }
  const globLists = ["include", "exclude"] as const;
  for (const field of globLists) {
    const list = value[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
      problems.push({
        code: "rule-scope-invalid",
        message: `${label} scope.${field} must be an array of strings`,
      });
      continue;
    }
    for (const glob of list as string[]) {
      if (
        glob.trim() === "" ||
        glob.startsWith("/") ||
        glob.split("/").includes("..") ||
        glob.includes("\\")
      ) {
        problems.push({
          code: "rule-scope-glob-invalid",
          message: `${label} scope.${field} glob "${glob}" must be project-root-relative and non-empty`,
        });
      }
    }
  }
  const groups = value.groups;
  if (
    groups !== undefined &&
    (!Array.isArray(groups) ||
      groups.some((item) => typeof item !== "string" || String(item).trim() === ""))
  ) {
    problems.push({
      code: "rule-scope-invalid",
      message: `${label} scope.groups must be an array of non-empty strings`,
    });
  }
  const ranks = value.ranks;
  if (
    ranks !== undefined &&
    (!Array.isArray(ranks) ||
      ranks.some((item) => typeof item !== "number" || !Number.isInteger(item) || item < 0))
  ) {
    problems.push({
      code: "rule-scope-invalid",
      message: `${label} scope.ranks must be an array of non-negative integers`,
    });
  }
  return problems;
}

function isoDateDay(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return Number.NaN;
  return Math.floor(date.getTime() / 86_400_000);
}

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
 * is checked with the same validator.
 *
 * `root` is injected so a self-test can point at a temp fixture (or a copy with
 * one folder deleted) without touching the real tree — T-4.
 */
export function manifestProblems(
  manifest: ArchRegistry,
  root: string,
  knownRuleIds?: readonly string[],
  options: ManifestValidationOptions = {},
): readonly ManifestProblem[] {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    return manifestShapeProblems(manifest);
  }
  const versionProblem = manifestSchemaVersionProblem(
    (manifest as unknown as { readonly schemaVersion?: unknown }).schemaVersion,
  );
  if (versionProblem !== null) {
    return [versionProblem];
  }
  const normalized = normalizeArchRegistry(manifest);
  const shapeProblems = manifestShapeProblems(normalized);
  if (shapeProblems.length > 0) {
    return shapeProblems;
  }
  const problems: ManifestProblem[] = [
    ...treeBodyProblems(normalized, root, ""),
    ...registryProblems(normalized, root, options),
  ];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };

  // Exemptions are documented exceptions; a path that does not resolve is stale
  // or invented, and either way a lie.
  for (const exemption of normalized.exemptions) {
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
  for (const ruleId of normalized.ruleOrder) {
    if (seenRuleIds.has(ruleId)) {
      add("rule-duplicate", `rule "${ruleId}" appears more than once in ruleOrder`);
    }
    seenRuleIds.add(ruleId);
    if (!Object.hasOwn(normalized.rules, ruleId)) {
      add("rule-missing", `ruleOrder lists "${ruleId}", but the rule table does not define it`);
    }
  }
  for (const ruleId of Object.keys(normalized.rules) as RuleId[]) {
    if (!seenRuleIds.has(ruleId)) {
      add("rule-unlisted", `rule "${ruleId}" is in the rule table but not in ruleOrder`);
    }
    const rule = normalized.rules[ruleId];
    if (rule === undefined) {
      continue;
    }
    if (!SEVERITIES.has(rule.severity)) {
      add("rule-severity-invalid", `rule "${ruleId}" has unknown severity "${rule.severity}"`);
    }
    const ruleKeys = Object.keys(rule as unknown as Record<string, unknown>);
    for (const key of ruleKeys) {
      if (!["severity", "anchor", "fix", "owner", "notes", "scope"].includes(key)) {
        add("rule-field-unknown", `rule "${ruleId}" has unknown field "${key}"`);
      }
    }
    if (knownRuleIds !== undefined && !knownRuleIds.includes(ruleId)) {
      add("rule-unknown", `rule "${ruleId}" is not registered in the rule registry`);
    }
    if (rule.scope !== undefined) {
      for (const problem of scopeProblems(rule.scope, `rule "${ruleId}"`)) {
        add(problem.code, problem.message);
      }
    }
    if (rule.owner !== undefined && rule.owner.trim() === "") {
      add("rule-owner-invalid", `rule "${ruleId}" owner must be a non-empty tool name`);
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
  if (normalized.docUri.trim() === "") {
    add("doc-uri-missing", "docUri must name the normative architecture document");
  }
  const conventions = normalized.conventions;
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
  if (normalized.budgets.folderWidth.owner.gate <= 0) {
    add("budget-invalid", "folderWidth.owner.gate must be positive");
  }
  if (normalized.budgets.folderWidth.bandRoot.gate <= 0) {
    add("budget-invalid", "folderWidth.bandRoot.gate must be positive");
  }
  if (normalized.budgets.folderWidth.bandRoot.gate < normalized.budgets.folderWidth.owner.gate) {
    add(
      "budget-invalid",
      "folderWidth.bandRoot.gate must be greater than or equal to folderWidth.owner.gate",
    );
  }
  if (normalized.budgets.fileLines.limit <= 0) {
    add("budget-invalid", "fileLines.limit must be positive");
  }
  if (normalized.budgets.fileLines.owner.trim() === "") {
    add("budget-invalid", "fileLines.owner must name the external tool that owns the line cap");
  }
  if (normalized.budgets.fileLines.rule.trim() === "") {
    add("budget-invalid", "fileLines.rule must name the external tool rule that enforces the cap");
  }

  // Demotion records must be admissible under the recorded protocol.
  if (normalized.demotionProtocol.minimumNoiseCount < 1) {
    add("demotion-protocol-invalid", "demotionProtocol.minimumNoiseCount must be at least 1");
  }
  if (normalized.demotionProtocol.requiresReviewedCommit !== true) {
    add("demotion-protocol-invalid", "a demotion must require a reviewed commit");
  }
  const reviewedOn = normalized.demotionProtocol.reviewedOn ?? normalized.testQuality.reviewedOn;
  const reviewedDay = isoDateDay(reviewedOn);
  if (Number.isNaN(reviewedDay)) {
    add(
      "demotion-protocol-invalid",
      `demotion review date "${reviewedOn}" must be an ISO date (YYYY-MM-DD)`,
    );
  }
  const seenDemotions = new Set<string>();
  for (const demotion of normalized.demotions) {
    const label = `demotion of "${demotion.rule}"`;
    if (typeof demotion.rule !== "string" || demotion.rule.trim() === "") {
      add("demotion-rule-missing", "demotion has no rule id");
      continue;
    }
    if (knownRuleIds !== undefined && !knownRuleIds.includes(demotion.rule)) {
      add("demotion-unknown-rule", `${label} names unknown rule "${demotion.rule}"`);
    }
    if (!Object.hasOwn(normalized.rules, demotion.rule) || !seenRuleIds.has(demotion.rule)) {
      add("demotion-unknown-rule", `${label} names unknown rule "${demotion.rule}"`);
    }
    if (demotion.scope === undefined) {
      add("demotion-scope-missing", `${label} has no scope; every demotion names (rule, scope)`);
    } else {
      for (const problem of scopeProblems(demotion.scope, label)) {
        add(problem.code, problem.message);
      }
    }
    if (demotion.from !== "strict" || demotion.to !== "report") {
      add(
        "demotion-direction-invalid",
        `${label} must move strict → report, not ${String(demotion.from)} → ${String(demotion.to)}`,
      );
    }
    if (
      typeof demotion.noiseCount !== "number" ||
      !Number.isInteger(demotion.noiseCount) ||
      demotion.noiseCount < normalized.demotionProtocol.minimumNoiseCount
    ) {
      add(
        "demotion-noise-below-threshold",
        `${label} cites ${String(demotion.noiseCount)} noise diagnostics; the threshold is ${normalized.demotionProtocol.minimumNoiseCount}`,
      );
    }
    if (typeof demotion.reason !== "string" || demotion.reason.trim() === "") {
      add("demotion-reason-missing", `${label} has no reason`);
    }
    if (typeof demotion.reviewedCommit !== "string" || demotion.reviewedCommit.trim() === "") {
      add("demotion-commit-missing", `${label} has no reviewed commit`);
    }
    if (typeof demotion.expiresAt !== "string" || demotion.expiresAt.trim() === "") {
      add("demotion-expiry-missing", `${label} has no expiresAt date`);
    } else {
      const expiresDay = isoDateDay(demotion.expiresAt);
      if (Number.isNaN(expiresDay)) {
        add(
          "demotion-expiry-invalid",
          `${label} expiresAt "${demotion.expiresAt}" is not an ISO date`,
        );
      } else if (!Number.isNaN(reviewedDay) && expiresDay < reviewedDay) {
        add(
          "demotion-expired",
          `${label} expired on ${demotion.expiresAt} (review date ${reviewedOn})`,
        );
      }
    }
    const key = `${demotion.rule}\u0000${JSON.stringify(demotion.scope ?? null)}`;
    if (seenDemotions.has(key)) {
      add("demotion-duplicate", `${label} repeats an open demotion for the same scope`);
    }
    seenDemotions.add(key);
  }

  return problems;
}

/** Throws one loud, itemised error when the manifest is invalid. */
export function assertManifestValid(
  manifest: ArchRegistry,
  root: string,
  knownRuleIds?: readonly string[],
  options: ManifestValidationOptions = {},
): void {
  const problems = manifestProblems(manifest, root, knownRuleIds, options);
  if (problems.length === 0) {
    return;
  }

  const header = `Architecture manifest is invalid (${problems.length} problem${
    problems.length === 1 ? "" : "s"
  }) against ${root}:`;
  throw new ManifestError(
    "manifest-validation-failed",
    [header, ...problems.map((problem) => `  - [${problem.code}] ${problem.message}`)].join("\n"),
    { root, problems },
  );
}
