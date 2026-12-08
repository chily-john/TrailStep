/**
 * The workflow's view of the repo-local `scripts/arch-inventory.ts` output.
 *
 * The published package cannot import the private `factory/arch` package, so
 * this module duplicates the serialized shape (not the manifest data). The
 * inventory is read from the target project at run time; it is never bundled
 * into `create-flows`.
 */

import type { CoverageCell, CoverageStatus } from "../shared/schemas.js";

export interface InventoryPackage {
  readonly name: string;
  readonly path: string;
  readonly private: boolean;
  readonly exports: readonly string[];
  readonly workspaceDependencies: readonly string[];
}

export interface InventoryManifestGroup {
  readonly name: string;
  readonly root: string;
  readonly targetGroup: string;
}

export interface InventoryForbiddenPeer {
  readonly from: string;
  readonly to: string;
}

export interface InventoryManifestRank {
  readonly rank: number;
  readonly docGroups: readonly string[];
  readonly forbiddenPeers: readonly InventoryForbiddenPeer[];
  readonly groups: readonly InventoryManifestGroup[];
}

export interface InventoryRule {
  readonly id: string;
  readonly severity: "strict" | "report" | "review" | "doc";
  readonly owner: string;
  readonly implemented: boolean;
  readonly source: "manifest" | "delegated" | "doc";
  readonly anchor?: string;
}

export interface InventoryDurableArtifact {
  readonly name: string;
  readonly source: string;
}

/**
 * A root that was declared or matched but could not be enumerated or read.
 * The coverage matrix must show it as unchecked, never omit it.
 */
export interface InventoryUnavailableRoot {
  readonly path: string;
  readonly reason: string;
}

/** Where the inventory came from. A fallback has no TrailStep manifest. */
export type InventorySource = "script" | "cache" | "fallback";

export interface ArchitectureInventory {
  readonly schemaVersion: 1;
  readonly packages: readonly InventoryPackage[];
  /**
   * Top-level source roots in a project that is not package-shaped. Older
   * inventories omit the field; a missing list means no such roots, not an
   * unavailable source.
   */
  readonly sourceRoots?: readonly string[];
  /**
   * Declared or matched roots the inventory could not enumerate: an
   * unsupported deep glob, a workspace member without a package manifest, or
   * a member whose manifest cannot be parsed. They are coverage cells, never
   * silent omissions.
   */
  readonly unavailableRoots?: readonly InventoryUnavailableRoot[];
  readonly manifest: {
    readonly docUri: string;
    /**
     * False when the workflow's generic fallback could not read a TrailStep
     * manifest. Older inventories omit the field and are treated as available.
     */
    readonly available?: boolean;
    readonly ranks: readonly InventoryManifestRank[];
    readonly unrankedGroups: readonly InventoryManifestGroup[];
    readonly typeOnlyFamilies: readonly string[];
  };
  readonly rules: readonly InventoryRule[];
  readonly docRules: readonly string[];
  readonly scorecard: {
    readonly present: boolean;
    readonly path: string;
    readonly schemaVersion?: number;
    readonly files?: Readonly<Record<string, number>>;
    readonly edges?: Readonly<Record<string, unknown>>;
    readonly resolutionErrors?: number;
    readonly rules?: Readonly<Record<string, unknown>>;
    readonly metrics?: Readonly<Record<string, unknown>>;
  };
  readonly analyzedRoots: readonly string[];
  readonly analyzedPackages: readonly string[];
  readonly durableArtifacts: readonly InventoryDurableArtifact[];
  readonly docAnchors: readonly string[];
  readonly wiring: {
    readonly ci: { readonly present: boolean; readonly path: string; readonly archCheck: boolean };
    readonly knip: {
      readonly present: boolean;
      readonly path: string;
      readonly wired: boolean;
      /** DevDependency availability; telemetry, not an execution signal. */
      readonly installed?: boolean;
    };
    readonly eventsContract: { readonly present: boolean; readonly path: string };
  };
}

export interface InventoryValidation {
  readonly valid: boolean;
  readonly diagnostics: readonly string[];
}

export function validateInventory(value: unknown): InventoryValidation {
  const diagnostics: string[] = [];
  if (typeof value !== "object" || value === null) {
    return { valid: false, diagnostics: ["inventory is not an object"] };
  }

  const inventory = value as Partial<ArchitectureInventory>;
  if (inventory.schemaVersion !== 1) {
    diagnostics.push("inventory.schemaVersion must be 1");
  }
  const manifestUnavailable = inventory.manifest?.available === false;
  if (!Array.isArray(inventory.manifest?.ranks)) {
    diagnostics.push("inventory.manifest.ranks is missing");
  } else if (inventory.manifest.ranks.length === 0 && !manifestUnavailable) {
    diagnostics.push("inventory.manifest.ranks is missing or empty");
  }
  if (!Array.isArray(inventory.analyzedRoots)) {
    diagnostics.push("inventory.analyzedRoots is missing");
  } else if (inventory.analyzedRoots.length === 0 && !manifestUnavailable) {
    diagnostics.push("inventory.analyzedRoots is missing or empty");
  }
  if (!Array.isArray(inventory.packages)) {
    diagnostics.push("inventory.packages is missing");
  }
  if (!Array.isArray(inventory.rules)) {
    diagnostics.push("inventory.rules is missing");
  }

  return { valid: diagnostics.length === 0, diagnostics };
}

/**
 * Cell keys are the merge key for the deterministic coverage ledger. They use
 * `source/subject`, never free text, so a later agent cannot mint a synonym.
 */
export function coverageKey(cell: Pick<CoverageCell, "source" | "subject">): string {
  return `${cell.source}/${cell.subject}`;
}

/** `G-7` and `G7` name the same rule; every other rule id keeps its dash. */
export function canonicalRuleId(id: string): string {
  return /^G-\d+$/u.test(id) ? id.replace("-", "") : id;
}

export function knownRuleIds(inventory: ArchitectureInventory): ReadonlySet<string> {
  return new Set([
    ...inventory.rules.map((rule) => rule.id),
    ...inventory.docRules.map((rule) => canonicalRuleId(rule)),
    ...DOC_ONLY_G_RULES,
  ]);
}

const DOC_ONLY_G_RULES = ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"] as const;

/** Every manifest group name a boundary may claim to own or split. */
export function knownManifestGroups(inventory: ArchitectureInventory): ReadonlySet<string> {
  const groups = new Set<string>();
  for (const rank of inventory.manifest.ranks) {
    for (const docGroup of rank.docGroups) {
      groups.add(docGroup);
    }
    for (const group of rank.groups) {
      groups.add(group.name);
      groups.add(group.targetGroup);
    }
  }
  for (const group of inventory.manifest.unrankedGroups) {
    groups.add(group.name);
    groups.add(group.targetGroup);
  }
  return groups;
}

export interface CoverageMatrix {
  readonly cells: readonly CoverageCell[];
  /** Cells the discovery agent never mentioned; these are never silently covered. */
  readonly unlisted: readonly CoverageCell[];
}

export interface CoverageMatrixOptions {
  /** Where the inventory came from, so the manifest cell carries a citation. */
  readonly inventoryRef: string;
}

function cell(
  source: string,
  subject: string,
  status: CoverageStatus,
  reason?: string,
  ref?: string,
): CoverageCell {
  return {
    source,
    subject,
    status,
    ...(reason === undefined ? {} : { reason }),
    ...(ref === undefined ? {} : { ref }),
  };
}

/**
 * The deterministic denominator: every package, manifest group/rank, forbidden
 * peer, rule (including G7), durable artifact, doc anchor and named source gets
 * exactly one unchecked cell. Nothing starts `covered`; only a discovery
 * citation can cover a cell.
 */
export function buildInitialCoverage(
  inventory: ArchitectureInventory,
  options: CoverageMatrixOptions,
): readonly CoverageCell[] {
  const manifestAvailable =
    inventory.manifest.available !== false && inventory.manifest.ranks.length > 0;
  const packageManifests = inventory.packages
    .map((pkg) => (pkg.path === "." ? "package.json" : `${pkg.path}/package.json`))
    .sort();
  const cells: CoverageCell[] = [
    cell(
      "source",
      "manifest",
      manifestAvailable ? "covered" : "unchecked",
      manifestAvailable ? undefined : "source-unavailable",
      manifestAvailable ? options.inventoryRef : undefined,
    ),
    cell(
      "source",
      "package manifests",
      inventory.packages.length > 0 ? "covered" : "unchecked",
      inventory.packages.length > 0 ? undefined : "source-unavailable",
      inventory.packages.length > 0 ? packageManifests.join(", ") : undefined,
    ),
    cell(
      "source",
      "scorecard",
      inventory.scorecard.present ? "covered" : "unchecked",
      inventory.scorecard.present ? undefined : "source-unavailable",
      inventory.scorecard.present ? inventory.scorecard.path : undefined,
    ),
    cell(
      "source",
      "knip.jsonc",
      inventory.wiring.knip.present ? "covered" : "unchecked",
      inventory.wiring.knip.present ? undefined : "source-unavailable",
      inventory.wiring.knip.present ? inventory.wiring.knip.path : undefined,
    ),
    cell(
      "source",
      ".github/workflows/ci.yml",
      inventory.wiring.ci.present ? "covered" : "unchecked",
      inventory.wiring.ci.present ? undefined : "source-unavailable",
      inventory.wiring.ci.present ? inventory.wiring.ci.path : undefined,
    ),
    cell(
      "source",
      "contracts/events/events.types.ts",
      inventory.wiring.eventsContract.present ? "covered" : "unchecked",
      inventory.wiring.eventsContract.present ? undefined : "source-unavailable",
      inventory.wiring.eventsContract.present ? inventory.wiring.eventsContract.path : undefined,
    ),
    cell(
      "source",
      "durable-artifacts",
      inventory.durableArtifacts.length > 0 ? "covered" : "unchecked",
      inventory.durableArtifacts.length > 0 ? undefined : "source-unavailable",
      inventory.durableArtifacts.length > 0 ? "run-store artifact paths" : undefined,
    ),
  ];

  const sourceRootSubjects = new Set<string>();
  for (const sourceRoot of inventory.sourceRoots ?? []) {
    sourceRootSubjects.add(sourceRoot);
    cells.push(cell("root", sourceRoot, "unchecked", "awaiting discovery evidence"));
  }
  for (const unavailable of inventory.unavailableRoots ?? []) {
    if (sourceRootSubjects.has(unavailable.path)) {
      continue;
    }
    sourceRootSubjects.add(unavailable.path);
    cells.push(cell("root", unavailable.path, "unchecked", unavailable.reason));
  }

  for (const pkg of inventory.packages) {
    const analyzed = inventory.analyzedPackages.includes(pkg.name);
    cells.push(
      cell(
        "package",
        pkg.name,
        "unchecked",
        analyzed
          ? "awaiting discovery evidence"
          : `outside analyzed roots (${inventory.analyzedRoots.join(", ") || "none"}); unchecked until the gate covers it`,
      ),
    );
  }

  const groupNames = new Set<string>();
  for (const rank of inventory.manifest.ranks) {
    for (const docGroup of rank.docGroups) {
      groupNames.add(docGroup);
    }
    for (const group of rank.groups) {
      groupNames.add(group.name);
      groupNames.add(group.targetGroup);
    }
  }
  for (const group of inventory.manifest.unrankedGroups) {
    groupNames.add(group.name);
    groupNames.add(group.targetGroup);
  }
  for (const name of [...groupNames].sort()) {
    cells.push(cell("group", name, "unchecked", "awaiting discovery evidence"));
  }

  for (const rank of inventory.manifest.ranks) {
    for (const peer of rank.forbiddenPeers) {
      cells.push(
        cell("peer", `${peer.from}\u2194${peer.to}`, "unchecked", "awaiting discovery evidence"),
      );
    }
  }

  for (const rule of inventory.rules) {
    cells.push(
      cell(
        "rule",
        rule.id,
        "unchecked",
        rule.implemented
          ? "awaiting discovery evidence"
          : `no checker implementation (owner: ${rule.owner})`,
      ),
    );
  }

  for (const artifact of inventory.durableArtifacts) {
    cells.push(cell("artifact", artifact.name, "unchecked", "awaiting discovery evidence"));
  }

  for (const anchor of inventory.docAnchors) {
    cells.push(cell("anchor", anchor, "unchecked", "awaiting discovery evidence"));
  }

  return cells.sort((left, right) => coverageKey(left).localeCompare(coverageKey(right)));
}

/**
 * Merges the deterministic inventory cells with the discovery agent's cells.
 *
 * - A `covered` cell without a `ref` is downgraded to `unchecked`; a claimed
 *   reading with no citation is not coverage.
 * - A cell the agent omitted stays `unchecked` and is also returned in
 *   `unlisted`, which the review router turns into a blocking finding.
 * - A cell the agent invented is kept as `unchecked` with an explicit reason;
 *   the agent cannot expand the denominator.
 */
export function mergeCoverage(
  inventoryCells: readonly CoverageCell[],
  discoveryCells: readonly CoverageCell[],
): CoverageMatrix {
  const inventoryByKey = new Map(inventoryCells.map((entry) => [coverageKey(entry), entry]));
  const discoveryByKey = new Map<string, CoverageCell>();

  for (const entry of discoveryCells) {
    const key = coverageKey(entry);
    if (!discoveryByKey.has(key)) {
      discoveryByKey.set(key, entry);
    }
  }

  const cells: CoverageCell[] = [];
  const unlisted: CoverageCell[] = [];

  for (const base of inventoryCells) {
    const key = coverageKey(base);
    const claimed = discoveryByKey.get(key);
    if (claimed === undefined) {
      // Source-level cells are established by the deterministic inventory
      // step. Discovery may refine them, but omitting one is not a silent
      // coverage gap and must not turn a missing optional source into an
      // unlisted cell.
      if (base.source === "source") {
        cells.push(base);
        continue;
      }
      const entry = cell(base.source, base.subject, "unchecked", "not covered by discovery");
      cells.push(entry);
      unlisted.push(entry);
      continue;
    }

    if (claimed.status === "covered" && (claimed.ref === undefined || claimed.ref.trim() === "")) {
      cells.push(
        cell(
          base.source,
          base.subject,
          "unchecked",
          "covered claim had no citation; downgraded to unchecked",
        ),
      );
      continue;
    }

    cells.push({
      source: base.source,
      subject: base.subject,
      status: claimed.status,
      ...(claimed.reason === undefined ? {} : { reason: claimed.reason }),
      ...(claimed.ref === undefined ? {} : { ref: claimed.ref }),
    });
  }

  for (const claimed of discoveryCells) {
    const key = coverageKey(claimed);
    if (inventoryByKey.has(key)) {
      continue;
    }
    cells.push(
      cell(
        claimed.source,
        claimed.subject,
        "unchecked",
        "subject is not part of the deterministic inventory",
      ),
    );
  }

  cells.sort((left, right) => coverageKey(left).localeCompare(coverageKey(right)));
  unlisted.sort((left, right) => coverageKey(left).localeCompare(coverageKey(right)));
  return { cells, unlisted };
}

export interface CoverageSummary {
  readonly covered: number;
  readonly unchecked: number;
  readonly outOfScope: number;
  readonly total: number;
}

export function summarizeCoverage(cells: readonly CoverageCell[]): CoverageSummary {
  return {
    covered: cells.filter((entry) => entry.status === "covered").length,
    unchecked: cells.filter((entry) => entry.status === "unchecked").length,
    outOfScope: cells.filter((entry) => entry.status === "out-of-scope").length,
    total: cells.length,
  };
}

export function renderCoverageMatrix(
  cells: readonly CoverageCell[],
  options: { readonly inventoryPath?: string } = {},
): string {
  const summary = summarizeCoverage(cells);
  const rows = cells.map((entry) => {
    const citation = entry.ref ? ` — \`${entry.ref}\`` : "";
    const reason = entry.reason ? ` (${entry.reason})` : "";
    return `| \`${entry.source}/${entry.subject}\` | ${entry.status}${reason}${citation} |`;
  });

  return [
    "# Source Coverage Matrix",
    "",
    "> Run artifact. It records which sources were read and which rule IDs own an obligation; it is not a capability index or a second home for rule semantics.",
    "",
    ...(options.inventoryPath ? [`- Inventory: ${options.inventoryPath}`] : []),
    `- Covered: ${summary.covered}`,
    `- Unchecked: ${summary.unchecked}`,
    `- Out of scope: ${summary.outOfScope}`,
    `- Total cells: ${summary.total}`,
    "",
    "| Cell | Status |",
    "| --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

export function renderUnchecked(cells: readonly CoverageCell[]): string {
  const unchecked = cells
    .filter((entry) => entry.status === "unchecked")
    .sort((left, right) => coverageKey(left).localeCompare(coverageKey(right)));

  const body =
    unchecked.length === 0
      ? "_No unchecked cells were recorded._"
      : unchecked
          .map(
            (entry) =>
              `- \`${coverageKey(entry)}\` — ${entry.reason?.trim() || "no reason recorded"}`,
          )
          .join("\n");

  return [
    "# Unchecked Coverage",
    "",
    "> Accepted limits, generated from structured run state. Every cell below is explicitly not verified by this charter; it is not out of scope.",
    "",
    body,
    "",
  ].join("\n");
}
