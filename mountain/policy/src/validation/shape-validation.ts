/**
 * Structural fail-closed validation for a normalized architecture manifest.
 *
 * Minimal-profile normalization fills only omitted (`undefined`) fields. A
 * declared `null` or wrong container type survives to validation, so these
 * checks reject malformed declared shapes with a structured `ManifestProblem`
 * (code plus field location) before the semantic validators dereference them.
 */

import type { ManifestProblem } from "./manifest-validation.js";

type ProblemList = ManifestProblem[];

const CONVENTION_STRINGS = [
  "internalFolder",
  "publicSurfaceFolder",
  "crossCuttingTestFolder",
  "testSuffix",
  "typeOnlySuffix",
  "schemaSuffix",
  "packageRootBucket",
] as const;
const CONVENTION_LISTS = ["fixtureFolderNames", "bannedFolderNames", "reservedFilenames"] as const;
const CONVENTION_NUMBERS = ["repeatedPrefixThreshold", "ncaCandidateDepth"] as const;
const RULE_SPEC_STRINGS = ["severity", "anchor", "fix"] as const;
const ADAPTER_FIELDS = new Set(["id", "extension", "role", "query", "parser", "include"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function kind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function invalid(path: string, expected: string, value: unknown): ManifestProblem {
  return {
    code: "manifest-field-invalid",
    message: `manifest field "${path}" must be ${expected}; received ${kind(value)}`,
  };
}

function requireRecord(
  problems: ProblemList,
  path: string,
  value: unknown,
): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  problems.push(invalid(path, "an object", value));
  return null;
}

function requireString(problems: ProblemList, path: string, value: unknown): void {
  if (typeof value !== "string") problems.push(invalid(path, "a string", value));
}

function requireStringOrNull(problems: ProblemList, path: string, value: unknown): void {
  if (value !== null && typeof value !== "string") {
    problems.push(invalid(path, "a string or null", value));
  }
}

function requireNumber(problems: ProblemList, path: string, value: unknown): void {
  if (typeof value !== "number") problems.push(invalid(path, "a number", value));
}

function requireBoolean(problems: ProblemList, path: string, value: unknown): void {
  if (typeof value !== "boolean") problems.push(invalid(path, "a boolean", value));
}

function requireStringArray(problems: ProblemList, path: string, value: unknown): void {
  if (!Array.isArray(value)) {
    problems.push(invalid(path, "an array", value));
    return;
  }
  for (const [index, entry] of value.entries()) {
    requireString(problems, `${path}[${index}]`, entry);
  }
}

function requireNumberArray(problems: ProblemList, path: string, value: unknown): void {
  if (!Array.isArray(value)) {
    problems.push(invalid(path, "an array", value));
    return;
  }
  for (const [index, entry] of value.entries()) {
    requireNumber(problems, `${path}[${index}]`, entry);
  }
}

function requireOptionalString(problems: ProblemList, path: string, value: unknown): void {
  if (value !== undefined) requireString(problems, path, value);
}

function checkObjectArray(
  problems: ProblemList,
  path: string,
  value: unknown,
  checkEntry: (record: Record<string, unknown>, entryPath: string) => void,
): void {
  if (!Array.isArray(value)) {
    problems.push(invalid(path, "an array", value));
    return;
  }
  for (const [index, entry] of value.entries()) {
    const entryPath = `${path}[${index}]`;
    const record = requireRecord(problems, entryPath, entry);
    if (record !== null) checkEntry(record, entryPath);
  }
}

function checkConventions(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  for (const field of CONVENTION_STRINGS) {
    requireString(problems, `${path}.${field}`, record[field]);
  }
  for (const field of CONVENTION_LISTS) {
    requireStringArray(problems, `${path}.${field}`, record[field]);
  }
  for (const field of CONVENTION_NUMBERS) {
    requireNumber(problems, `${path}.${field}`, record[field]);
  }
  const overlap = requireRecord(problems, `${path}.conceptOverlap`, record.conceptOverlap);
  if (overlap !== null) {
    requireNumber(problems, `${path}.conceptOverlap.threshold`, overlap.threshold);
    requireNumber(problems, `${path}.conceptOverlap.minimumMembers`, overlap.minimumMembers);
  }
}

function checkBudgets(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  const folderWidth = requireRecord(problems, `${path}.folderWidth`, record.folderWidth);
  if (folderWidth !== null) {
    for (const role of ["owner", "bandRoot"] as const) {
      const roleRecord = requireRecord(problems, `${path}.folderWidth.${role}`, folderWidth[role]);
      if (roleRecord !== null) {
        requireNumber(problems, `${path}.folderWidth.${role}.gate`, roleRecord.gate);
      }
    }
  }
  const fileLines = requireRecord(problems, `${path}.fileLines`, record.fileLines);
  if (fileLines !== null) {
    for (const key of Object.keys(fileLines)) {
      if (!["limit", "owner", "rule"].includes(key)) {
        problems.push({
          code: "manifest-field-invalid",
          message: `manifest field "${path}.fileLines" has unknown key "${key}"`,
        });
      }
    }
    requireNumber(problems, `${path}.fileLines.limit`, fileLines.limit);
    requireString(problems, `${path}.fileLines.owner`, fileLines.owner);
    requireString(problems, `${path}.fileLines.rule`, fileLines.rule);
  }
}

function checkRules(problems: ProblemList, path: string, value: unknown): void {
  const rules = requireRecord(problems, path, value);
  if (rules === null) return;
  for (const [ruleId, spec] of Object.entries(rules)) {
    const specPath = `${path}.${ruleId}`;
    const record = requireRecord(problems, specPath, spec);
    if (record === null) continue;
    for (const field of RULE_SPEC_STRINGS) {
      requireString(problems, `${specPath}.${field}`, record[field]);
    }
    requireOptionalString(problems, `${specPath}.owner`, record.owner);
    requireOptionalString(problems, `${specPath}.notes`, record.notes);
  }
}

function checkRankLayers(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (layer, layerPath) => {
    requireNumber(problems, `${layerPath}.rank`, layer.rank);
    requireStringArray(problems, `${layerPath}.docGroups`, layer.docGroups);
    checkObjectArray(
      problems,
      `${layerPath}.forbiddenPeers`,
      layer.forbiddenPeers,
      (peer, peerPath) => {
        requireString(problems, `${peerPath}.from`, peer.from);
        requireString(problems, `${peerPath}.to`, peer.to);
      },
    );
    checkObjectArray(problems, `${layerPath}.groups`, layer.groups, (group, groupPath) => {
      requireString(problems, `${groupPath}.name`, group.name);
      requireString(problems, `${groupPath}.root`, group.root);
      requireString(problems, `${groupPath}.targetGroup`, group.targetGroup);
    });
  });
}

function checkUnrankedGroups(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (group, groupPath) => {
    requireString(problems, `${groupPath}.name`, group.name);
    requireString(problems, `${groupPath}.root`, group.root);
    requireString(problems, `${groupPath}.targetGroup`, group.targetGroup);
    requireNumberArray(problems, `${groupPath}.allowedImportRanks`, group.allowedImportRanks);
  });
}

function checkConcepts(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (concept, conceptPath) => {
    requireString(problems, `${conceptPath}.concept`, concept.concept);
    requireStringOrNull(problems, `${conceptPath}.ownerPath`, concept.ownerPath);
    requireStringArray(problems, `${conceptPath}.symbols`, concept.symbols);
    requireString(problems, `${conceptPath}.status`, concept.status);
    requireOptionalString(problems, `${conceptPath}.targetPath`, concept.targetPath);
    requireOptionalString(problems, `${conceptPath}.note`, concept.note);
    if (concept.distinctFrom !== undefined) {
      checkObjectArray(
        problems,
        `${conceptPath}.distinctFrom`,
        concept.distinctFrom,
        (pair, pairPath) => {
          requireStringArray(problems, `${pairPath}.types`, pair.types);
          requireString(problems, `${pairPath}.reason`, pair.reason);
        },
      );
    }
  });
}

function checkFacts(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (fact, factPath) => {
    requireString(problems, `${factPath}.name`, fact.name);
    requireString(problems, `${factPath}.artifact`, fact.artifact);
    requireStringArray(problems, `${factPath}.writers`, fact.writers);
    requireStringArray(problems, `${factPath}.readers`, fact.readers);
    requireOptionalString(problems, `${factPath}.note`, fact.note);
  });
}

function checkRuleHomes(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (home, homePath) => {
    requireString(problems, `${homePath}.home`, home.home);
    requireOptionalString(problems, `${homePath}.note`, home.note);
  });
}

function checkFolderLexicon(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  requireString(problems, `${path}.reviewedOn`, record.reviewedOn);
  checkObjectArray(problems, `${path}.terms`, record.terms, (term, termPath) => {
    requireStringOrNull(problems, `${termPath}.concept`, term.concept);
    requireStringArray(problems, `${termPath}.names`, term.names);
    requireOptionalString(problems, `${termPath}.note`, term.note);
  });
  checkObjectArray(
    problems,
    `${path}.declarations`,
    record.declarations,
    (declaration, declarationPath) => {
      requireString(problems, `${declarationPath}.path`, declaration.path);
      requireString(problems, `${declarationPath}.name`, declaration.name);
      requireString(problems, `${declarationPath}.reason`, declaration.reason);
      requireStringOrNull(problems, `${declarationPath}.finding`, declaration.finding);
      requireString(problems, `${declarationPath}.expires`, declaration.expires);
    },
  );
  requireStringArray(problems, `${path}.extraMechanismNames`, record.extraMechanismNames);
}

function checkExemptions(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (exemption, exemptionPath) => {
    requireString(problems, `${exemptionPath}.rule`, exemption.rule);
    requireString(problems, `${exemptionPath}.path`, exemption.path);
    requireString(problems, `${exemptionPath}.reason`, exemption.reason);
  });
}

function checkCoverageExemptions(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (exemption, exemptionPath) => {
    requireString(problems, `${exemptionPath}.root`, exemption.root);
    requireString(problems, `${exemptionPath}.reason`, exemption.reason);
    requireOptionalString(problems, `${exemptionPath}.deferredTo`, exemption.deferredTo);
  });
}

function checkSourceOutOfScope(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (entry, entryPath) => {
    requireString(problems, `${entryPath}.path`, entry.path);
    requireString(problems, `${entryPath}.reason`, entry.reason);
  });
}

function checkDemotions(problems: ProblemList, path: string, value: unknown): void {
  if (!Array.isArray(value)) {
    problems.push(invalid(path, "an array", value));
    return;
  }
  for (const [index, entry] of value.entries()) {
    requireRecord(problems, `${path}[${index}]`, entry);
  }
}

function checkTestQuality(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  requireString(problems, `${path}.reviewedOn`, record.reviewedOn);
  checkObjectArray(problems, `${path}.declarations`, record.declarations, (entry, entryPath) => {
    requireString(problems, `${entryPath}.path`, entry.path);
    requireString(problems, `${entryPath}.check`, entry.check);
    requireString(problems, `${entryPath}.reason`, entry.reason);
    requireString(problems, `${entryPath}.finding`, entry.finding);
    requireString(problems, `${entryPath}.expires`, entry.expires);
  });
}

function checkDemotionProtocol(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  requireNumber(problems, `${path}.minimumNoiseCount`, record.minimumNoiseCount);
  requireBoolean(problems, `${path}.requiresReviewedCommit`, record.requiresReviewedCommit);
  requireBoolean(problems, `${path}.requiresScorecardTelemetry`, record.requiresScorecardTelemetry);
  requireOptionalString(problems, `${path}.reviewedOn`, record.reviewedOn);
}

function checkPlacementCounters(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  requireString(problems, `${path}.exportsDenominator`, record.exportsDenominator);
  checkObjectArray(problems, `${path}.omitted`, record.omitted, (entry, entryPath) => {
    requireString(problems, `${entryPath}.counter`, entry.counter);
    requireString(problems, `${entryPath}.reason`, entry.reason);
  });
}

function checkAdapters(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (adapter, adapterPath) => {
    for (const key of Object.keys(adapter)) {
      if (!ADAPTER_FIELDS.has(key)) {
        problems.push({
          code: "manifest-field-invalid",
          message: `manifest field "${adapterPath}" has unknown key "${key}"`,
        });
      }
    }
    requireString(problems, `${adapterPath}.id`, adapter.id);
    requireString(problems, `${adapterPath}.extension`, adapter.extension);
    requireString(problems, `${adapterPath}.role`, adapter.role);
    requireOptionalString(problems, `${adapterPath}.query`, adapter.query);
    requireOptionalString(problems, `${adapterPath}.parser`, adapter.parser);
    if (adapter.include !== undefined) {
      requireStringArray(problems, `${adapterPath}.include`, adapter.include);
    }
  });
}

function checkPackageModel(problems: ProblemList, path: string, value: unknown): void {
  const record = requireRecord(problems, path, value);
  if (record === null) return;
  for (const key of Object.keys(record)) {
    if (key !== "packages") {
      problems.push({
        code: "manifest-field-invalid",
        message: `manifest field "${path}" has unknown key "${key}"`,
      });
    }
  }
  requireStringArray(problems, `${path}.packages`, record.packages);
}

function checkExcludes(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (entry, entryPath) => {
    requireString(problems, `${entryPath}.glob`, entry.glob);
    requireString(problems, `${entryPath}.reason`, entry.reason);
  });
}

function checkTree(problems: ProblemList, path: string, value: unknown): void {
  const tree = requireRecord(problems, path, value);
  if (tree === null) return;
  requireString(problems, `${path}.id`, tree.id);
  requireString(problems, `${path}.layer`, tree.layer);
  requireString(problems, `${path}.root`, tree.root);
  requireString(problems, `${path}.gate`, tree.gate);
  requireOptionalString(problems, `${path}.tsconfig`, tree.tsconfig);
  requireOptionalString(problems, `${path}.docUri`, tree.docUri);
  requireStringArray(problems, `${path}.include`, tree.include);
  requireStringArray(problems, `${path}.dispatchers`, tree.dispatchers);
  requireStringArray(problems, `${path}.typeOnlyFamilies`, tree.typeOnlyFamilies);
  requireStringArray(problems, `${path}.contractFamilyRoots`, tree.contractFamilyRoots);
  if (tree.sourceExtensions !== undefined) {
    requireStringArray(problems, `${path}.sourceExtensions`, tree.sourceExtensions);
  }
  checkExcludes(problems, `${path}.exclude`, tree.exclude);
  checkAdapters(problems, `${path}.adapters`, tree.adapters);
  checkRankLayers(problems, `${path}.ranks`, tree.ranks);
  checkUnrankedGroups(problems, `${path}.unrankedGroups`, tree.unrankedGroups);
  checkConventions(problems, `${path}.conventions`, tree.conventions);
  if (tree.concepts !== undefined) {
    checkConcepts(problems, `${path}.concepts`, tree.concepts);
  }
  if (tree.facts !== undefined) checkFacts(problems, `${path}.facts`, tree.facts);
  if (tree.ruleHomes !== undefined) {
    checkRuleHomes(problems, `${path}.ruleHomes`, tree.ruleHomes);
  }
  if (tree.folderLexicon !== undefined) {
    checkFolderLexicon(problems, `${path}.folderLexicon`, tree.folderLexicon);
  }
}

function checkTrees(problems: ProblemList, path: string, value: unknown): void {
  checkObjectArray(problems, path, value, (tree, treePath) => {
    checkTree(problems, treePath, tree);
  });
}

/** All structural shape problems in a normalized manifest, in field order. */
export function manifestShapeProblems(manifest: unknown): readonly ManifestProblem[] {
  const problems: ProblemList = [];
  if (!isRecord(manifest)) {
    problems.push({
      code: "manifest-shape-invalid",
      message: `architecture manifest must be an object; received ${kind(manifest)}`,
    });
    return problems;
  }
  checkRankLayers(problems, "ranks", manifest.ranks);
  checkUnrankedGroups(problems, "unrankedGroups", manifest.unrankedGroups);
  requireStringArray(problems, "dispatchers", manifest.dispatchers);
  requireStringArray(problems, "typeOnlyFamilies", manifest.typeOnlyFamilies);
  requireStringArray(problems, "contractFamilyRoots", manifest.contractFamilyRoots);
  requireString(problems, "docUri", manifest.docUri);
  checkConventions(problems, "conventions", manifest.conventions);
  checkRules(problems, "rules", manifest.rules);
  requireStringArray(problems, "ruleOrder", manifest.ruleOrder);
  checkConcepts(problems, "concepts", manifest.concepts);
  checkFacts(problems, "facts", manifest.facts);
  checkRuleHomes(problems, "ruleHomes", manifest.ruleHomes);
  if (manifest.folderLexicon !== undefined) {
    checkFolderLexicon(problems, "folderLexicon", manifest.folderLexicon);
  }
  checkBudgets(problems, "budgets", manifest.budgets);
  checkExemptions(problems, "exemptions", manifest.exemptions);
  checkTestQuality(problems, "testQuality", manifest.testQuality);
  checkDemotionProtocol(problems, "demotionProtocol", manifest.demotionProtocol);
  checkDemotions(problems, "demotions", manifest.demotions);
  requireStringArray(problems, "treeLayers", manifest.treeLayers);
  checkTrees(problems, "trees", manifest.trees);
  checkCoverageExemptions(problems, "coverageExemptions", manifest.coverageExemptions);
  checkSourceOutOfScope(problems, "sourceOutOfScope", manifest.sourceOutOfScope);
  checkPlacementCounters(problems, "placementCounters", manifest.placementCounters);
  if (manifest.packageModel !== undefined) {
    checkPackageModel(problems, "packageModel", manifest.packageModel);
  }
  if (manifest.coverageDeferralSlices !== undefined) {
    requireStringArray(problems, "coverageDeferralSlices", manifest.coverageDeferralSlices);
  }
  if (manifest.ruleHomeVocabulary !== undefined && !Array.isArray(manifest.ruleHomeVocabulary)) {
    problems.push(invalid("ruleHomeVocabulary", "an array", manifest.ruleHomeVocabulary));
  }
  requireOptionalString(problems, "toolName", manifest.toolName);
  requireOptionalString(problems, "scorecardPath", manifest.scorecardPath);
  return problems;
}
