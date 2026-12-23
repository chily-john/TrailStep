/**
 * The coverage model every step threads through its input.
 *
 * Ranking: the ledger is a pipeline I/O shape, not an inventory helper. Five
 * steps build, merge, summarize and cite it, so it lives at the rank the steps
 * share instead of inside `inventory/`. Validation of coverage *against* the
 * inventory stays in `inventory/references.ts`; rendering stays in
 * `shared/render.ts`.
 */

import type { CoverageCell, CoverageStatus } from "./schemas.js";
import type { ArchitectureInventory } from "./step-io.types.js";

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
 * Cell keys are the merge key for the deterministic coverage ledger. They use
 * `source/subject`, never free text, so a later agent cannot mint a synonym.
 */
export function coverageKey(cell: Pick<CoverageCell, "source" | "subject">): string {
  return `${cell.source}/${cell.subject}`;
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

  for (const fact of inventory.facts ?? []) {
    cells.push(cell("fact", fact.name, "unchecked", "awaiting discovery evidence"));
  }

  for (const ruleHome of inventory.ruleHomes ?? []) {
    cells.push(cell("rule-home", ruleHome.rule, "unchecked", "awaiting discovery evidence"));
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
