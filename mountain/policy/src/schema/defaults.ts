/**
 * The generic default rule pack and severity presets.
 *
 * These defaults describe the built-in rule IDs with repository-neutral
 * anchors, fix recipes and budgets. A consumer manifest may override any
 * rule's severity/text/scope or add its own registry rules.
 */

import type { RuleSeverity, RuleSpec } from "./manifest.js";
import type { ArchConventions } from "./manifest-types.js";

/** Severity presets a consumer can apply by name. */
export const SEVERITY_PRESETS = {
  strict: "strict",
  report: "report",
  review: "review",
} as const satisfies Record<string, RuleSeverity>;

/** The generic default rule specifications, keyed by built-in rule id. */
export const DEFAULT_RULE_PACK = {
  G1: {
    severity: "strict",
    anchor: "G1 | Group cycles",
    fix: "Break the cycle or move the shared shape to a lower-ranked group.",
  },
  G2: {
    severity: "strict",
    anchor: "G2 | Upward imports",
    fix: "Remove the upward edge; shared shapes belong at the lowest rank.",
  },
  G3: {
    severity: "report",
    anchor: "G3 | Cross-group imports",
    fix: "Keep cross-group edges pointing downward.",
  },
  G4: {
    severity: "strict",
    anchor: "G4 | Nearest common ancestor",
    fix: "Use the owner front door or move shared behavior to the parent.",
  },
  G5: {
    severity: "strict",
    anchor: "G5 | Maximum folder width",
    fix: "Split the folder by flow until it is within its width class gate.",
  },
  G6: {
    severity: "report",
    anchor: "G6 | Maximum file size",
    fix: "Split the file; the configured line budget owns the cap.",
    owner: "biome",
  },
  G8: {
    severity: "strict",
    anchor: "G8 | Reach-ins",
    fix: "Import the owner front door, not a private sibling.",
  },
  G9: {
    severity: "strict",
    anchor: "G9 | Package dependencies point down the layer order",
    fix: "Make package dependencies point down the configured layers and declare workspace imports.",
  },
  "S-3": {
    severity: "review",
    anchor: "S-3 | Thin public surface",
    fix: "Keep the public surface to type re-exports or thin wrappers.",
  },
  "S-5": {
    severity: "strict",
    anchor: "S-5 | Capability folder names",
    fix: "Rename the folder for the capability it owns.",
  },
  "S-6": {
    severity: "strict",
    anchor: "S-6 | Internal layer independence",
    fix: "Move shared shapes into the internal layer.",
  },
  "S-9": {
    severity: "strict",
    anchor: "S-9 | Single-child folder",
    fix: "Fold the single-child folder up unless the name carries a real distinction.",
  },
  "V-4": {
    severity: "strict",
    anchor: "V-4 | Repeated filename prefixes",
    fix: "Create the missing folder and move the same-prefix files into it.",
  },
  "V-6": { severity: "strict", anchor: "V-6 | Front door", fix: "Add the folder's front door." },
  "V-6b": {
    severity: "strict",
    anchor: "V-6b | A door owns its exports",
    fix: "Declare the folder's public surface in its door.",
  },
  "N-1": {
    severity: "strict",
    anchor: "N-1 | Kebab-case filenames",
    fix: "Rename the file to kebab-case with an owner-named front door.",
  },
  "N-3": {
    severity: "strict",
    anchor: "N-3 | One contract per concept",
    fix: "Move the concept declaration into its single roster owner.",
  },
  "N-4": {
    severity: "strict",
    anchor: "N-4 | Folder-name lexicon",
    fix: "Rename the folder for the capability it owns or declare it with an expiry.",
  },
  "N-5": {
    severity: "strict",
    anchor: "N-5 | One writer per durable fact",
    fix: "Declare one writer and at least one reader for each durable fact.",
  },
  "M-2": {
    severity: "review",
    anchor: "M-2 | Boolean-parameter defect",
    fix: "Replace the boolean parameter with a discriminated union or two front doors.",
  },
  "M-6": {
    severity: "strict",
    anchor: "M-6 | Externals are parameters",
    fix: "Pass external effects in as parameters instead of reading them ambiently.",
  },
  "M-7": {
    severity: "review",
    anchor: "M-7 | Mutable module singletons",
    fix: "Pass state in; remove the module-level singleton.",
  },
  "T-1": {
    severity: "strict",
    anchor: "T-1 | Colocated unit tests",
    fix: "Move the test beside its unit as a colocated test.",
  },
  "T-2": {
    severity: "strict",
    anchor: "T-2 | Cross-cutting tests",
    fix: "Move cross-cutting tests into the package's cross-cutting test folder.",
  },
  "T-3": {
    severity: "strict",
    anchor: "T-3 | Tests that can fail",
    fix: "Assert production behavior and exercise a production module.",
  },
} as const satisfies Readonly<Record<string, RuleSpec>>;

/** Suggested default tree conventions; consumers may override any field. */
export const DEFAULT_TREE_CONVENTIONS: ArchConventions = {
  internalFolder: "internal",
  publicSurfaceFolder: "api",
  crossCuttingTestFolder: "test",
  testSuffix: ".test.ts",
  typeOnlySuffix: ".types.ts",
  schemaSuffix: ".schema.ts",
  fixtureFolderNames: ["fixtures", "__fixtures__"],
  bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
  reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
  repeatedPrefixThreshold: 3,
  ncaCandidateDepth: 2,
  packageRootBucket: "(root)",
  conceptOverlap: { threshold: 0.7, minimumMembers: 3 },
};

export const DEFAULT_DEMOTION_PROTOCOL = {
  minimumNoiseCount: 10,
  requiresReviewedCommit: true,
  requiresScorecardTelemetry: true,
} as const;

export const DEFAULT_BUDGETS = {
  folderWidth: { owner: { gate: 8 }, bandRoot: { gate: 12 } },
  fileLines: { limit: 600, owner: "biome", biomeRule: "style/noExcessiveLinesPerFile" },
} as const;

/** Neutral manifest defaults used when a minimal manifest omits optional fields. */
export const DEFAULT_DOC_URI = "mountain://architecture";

/** Neutral review date for policy tables a minimal manifest does not declare. */
export const DEFAULT_POLICY_REVIEWED_ON = "2026-01-01";

/** Neutral default placement-counter policy when a manifest does not override it. */
export const DEFAULT_PLACEMENT_COUNTERS = {
  exportsDenominator:
    "named exports each production file declares or lists in an export clause (`export *` not expanded)",
  omitted: [] as readonly { readonly counter: string; readonly reason: string }[],
} as const;
