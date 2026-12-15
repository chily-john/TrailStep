/**
 * Deterministic coverage/authority checks shared by drafting and review
 * routing. They are intentionally mechanical: the reviewer judges semantics,
 * while unresolvable identifiers, uncited coverage and verbatim rule
 * restatement are contract violations the workflow can prove.
 */

import type {
  ArchitectureDecisionProposal,
  ArchitectureInventory,
  ArchitectureProposal,
  CoverageCell,
} from "../../shared/shared.js";
import { canonicalRuleId, knownManifestGroups, knownRuleIds } from "./inventory.js";

export interface CoverageReferenceValidation {
  readonly valid: boolean;
  readonly diagnostics: readonly string[];
  readonly invalidRuleRefs: readonly string[];
  readonly invalidManifestGroups: readonly string[];
}

/**
 * Validates `decisions[].ruleRefs` and `boundaries[].manifestGroups` against
 * the inventory's closed vocabularies. Greenfield runs and replayed payloads
 * without an inventory are exempt: they cannot assert a manifest reference.
 */
export function validateCoverageReferences(
  proposal: ArchitectureProposal,
  inventory: ArchitectureInventory | undefined,
): CoverageReferenceValidation {
  if (inventory === undefined) {
    return { valid: true, diagnostics: [], invalidRuleRefs: [], invalidManifestGroups: [] };
  }

  const ruleIds = knownRuleIds(inventory);
  const groupNames = knownManifestGroups(inventory);
  const diagnostics: string[] = [];
  const invalidRuleRefs = new Set<string>();
  const invalidManifestGroups = new Set<string>();

  for (const decision of proposal.decisions) {
    for (const ref of decision.ruleRefs ?? []) {
      const canonical = canonicalRuleId(ref);
      if (!ruleIds.has(canonical)) {
        invalidRuleRefs.add(ref);
        diagnostics.push(
          `decision ${decision.id} ruleRef "${ref}" does not resolve to a manifest or doc rule id`,
        );
      }
    }
  }

  for (const boundary of proposal.charter.boundaries) {
    for (const group of boundary.manifestGroups ?? []) {
      if (!groupNames.has(group)) {
        invalidManifestGroups.add(group);
        diagnostics.push(
          `boundary "${boundary.name}" manifestGroup "${group}" does not resolve to a manifest group or target group`,
        );
      }
    }
  }

  return {
    valid: diagnostics.length === 0,
    diagnostics,
    invalidRuleRefs: [...invalidRuleRefs].sort(),
    invalidManifestGroups: [...invalidManifestGroups].sort(),
  };
}

export interface RuleRestatement {
  readonly decisionId: string;
  readonly ruleId: string;
  readonly anchor: string;
}

/** A decision that reproduces a rule's anchor verbatim without citing it. */
export function findRuleRestatements(
  proposal: ArchitectureProposal,
  inventory: ArchitectureInventory | undefined,
): readonly RuleRestatement[] {
  if (inventory === undefined) {
    return [];
  }

  const restatements: RuleRestatement[] = [];
  for (const decision of proposal.decisions) {
    const cited = new Set((decision.ruleRefs ?? []).map(canonicalRuleId));
    const prose = decisionProse(decision);
    for (const rule of inventory.rules) {
      const anchor = rule.anchor?.trim();
      if (anchor === undefined || anchor.length < 8 || cited.has(rule.id)) {
        continue;
      }
      if (prose.includes(anchor)) {
        restatements.push({ decisionId: decision.id, ruleId: rule.id, anchor });
      }
    }
  }
  return restatements;
}

/**
 * Covered subjects must be used by the proposal, not merely claimed by
 * discovery. Source-level cells are excluded: the inventory step itself
 * establishes that it read the manifest and package manifests.
 */
export function findUncitedCoveredCells(
  proposal: ArchitectureProposal,
  cells: readonly CoverageCell[] | undefined,
): readonly CoverageCell[] {
  if (cells === undefined) {
    return [];
  }

  const proposalText = collectStringValues(proposal).join("\n");
  const citedRules = new Set(
    proposal.decisions.flatMap((decision) =>
      (decision.ruleRefs ?? []).map((ref) => canonicalRuleId(ref)),
    ),
  );
  const citedGroups = new Set(
    proposal.charter.boundaries.flatMap((boundary) => boundary.manifestGroups ?? []),
  );

  return cells.filter((cell) => {
    if (cell.status !== "covered" || cell.source === "source") {
      return false;
    }
    if (cell.source === "rule") {
      return !citedRules.has(cell.subject) && !proposalText.includes(cell.subject);
    }
    if (cell.source === "group") {
      return !citedGroups.has(cell.subject) && !proposalText.includes(cell.subject);
    }
    if (cell.source === "peer") {
      const [from, to] = cell.subject.split("\u2194");
      const names = [from, to].filter((name): name is string => Boolean(name));
      const cited = names.every((name) => citedGroups.has(name) || proposalText.includes(name));
      return !cited;
    }
    if (cell.ref !== undefined && proposalText.includes(cell.ref)) {
      return false;
    }
    return !proposalText.includes(cell.subject);
  });
}

/**
 * Charter P3-D: a covered `fact` or `rule-home` cell must be owned by a
 * decision.
 *
 * Ownership is deliberately prose-substring based today, not a structured
 * citation: a cell is owned when any decision's text fields (`decision`,
 * `rationale`, consequences, evidence, ruleRefs, or an optional
 * `relatedDecisionIds`) contain the cell's subject (or the inventory fact
 * artifact / rule-home path) as a lowercased substring, or when a
 * `charter.aspects` entry naming the subject has an owner and cites at least
 * one real decision in `relatedDecisionIds`. Prose ownership is what the
 * check proves; it does not verify that the naming decision is the semantic
 * owner. Uncovered cells are not findings here; the reviewer marks those
 * unchecked with a reason.
 */
export function findUnownedFacts(
  proposal: ArchitectureProposal,
  inventory: ArchitectureInventory | undefined,
  cells: readonly CoverageCell[] | undefined,
): readonly CoverageCell[] {
  if (inventory === undefined || cells === undefined) {
    return [];
  }
  const decisionIds = new Set(proposal.decisions.map((decision) => decision.id));
  const decisionTexts = proposal.decisions.map((decision) =>
    [
      decision.id,
      decision.title,
      decision.decision,
      decision.rationale,
      ...decision.evidence,
      ...decision.implementationConsequences,
      ...decision.migrationConsequences,
      ...decision.relatedGuarantees,
      ...decision.rejectedAlternatives.flatMap((entry) => [entry.alternative, entry.reason]),
      ...(decision.ruleRefs ?? []),
      ...((decision as { readonly relatedDecisionIds?: readonly string[] }).relatedDecisionIds ??
        []),
    ]
      .join("\n")
      .toLowerCase(),
  );
  const aspects = proposal.charter.aspects ?? [];
  const ownedSubjects = new Set<string>();
  for (const aspect of aspects) {
    if (!aspect.relatedDecisionIds.some((id) => decisionIds.has(id))) {
      continue;
    }
    ownedSubjects.add(aspect.name.toLowerCase());
    ownedSubjects.add(aspect.owner.toLowerCase());
  }

  const extraTokens = new Map<string, readonly string[]>();
  for (const fact of inventory.facts ?? []) {
    extraTokens.set(fact.name, [fact.artifact]);
  }
  for (const home of inventory.ruleHomes ?? []) {
    extraTokens.set(home.rule, [home.home]);
  }

  return cells.filter((cell) => {
    if (cell.status !== "covered" || (cell.source !== "fact" && cell.source !== "rule-home")) {
      return false;
    }
    const subject = cell.subject.toLowerCase();
    if (ownedSubjects.has(subject)) {
      return false;
    }
    const tokens = [
      subject,
      ...(extraTokens.get(cell.subject) ?? []).map((token) => token.toLowerCase()),
    ];
    return !decisionTexts.some((text) => tokens.some((token) => text.includes(token)));
  });
}

/** Cells discovery never mentioned; the merge marks them with this reason. */
const UNLISTED_COVERAGE_REASON = "not covered by discovery";

export function findUnlistedCoverage(
  cells: readonly CoverageCell[] | undefined,
): readonly CoverageCell[] {
  if (cells === undefined) {
    return [];
  }
  return cells.filter(
    (cell) => cell.status === "unchecked" && cell.reason === UNLISTED_COVERAGE_REASON,
  );
}

function countCovered(cells: readonly CoverageCell[] | undefined): number {
  // Source-level cells are covered by the inventory step itself; they do not
  // show that the charter used any repository evidence.
  return cells?.filter((cell) => cell.status === "covered" && cell.source !== "source").length ?? 0;
}

/**
 * A brownfield proposal that covers no repository cell at all is a coverage
 * gap even when every cell was explicitly marked unchecked. It is the
 * deterministic answer to a passing review with an empty ledger.
 */
export function hasZeroCoveredCells(
  inventory: ArchitectureInventory | undefined,
  cells: readonly CoverageCell[] | undefined,
): boolean {
  return inventory !== undefined && cells !== undefined && countCovered(cells) === 0;
}

/**
 * Residual: this is a paraphrase net, not a semantics checker. It covers the
 * cleanliness/gate phrasings observed so far; a new wording still depends on
 * the independent reviewer. Widen the alternation when a new miss is recorded.
 */
const GATE_CLAIM = new RegExp(
  [
    String.raw`\b0\s+strict\s+violations\b`,
    String.raw`\b(?:tree|repository|repo|codebase)\s+is\s+(?:currently\s+)?clean\b`,
    String.raw`\bpass(?:es)?\s+the\s+architecture\s+gate\b`,
    String.raw`\barchitecture\s+gate\s+(?:is\s+)?(?:green|clean)\b`,
    String.raw`\bgate\s+is\s+(?:green|clean)\b`,
    String.raw`\bno\s+(?:strict\s+|architecture\s+)?violations\b`,
    String.raw`\bclean\s+gate\b`,
    String.raw`\barchitecture\s+check\s+pass(?:es)?\b`,
  ].join("|"),
  "iu",
);
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * The gate-scope names come from the run's inventory, not from this repo's
 * folder layout: analyzed roots, package paths, source roots and unavailable
 * roots are all valid tree scopes. When no inventory is supplied (replay or
 * an older caller), keep the TrailStep literal for compatibility.
 */
function gateScopePattern(inventory: ArchitectureInventory | undefined): RegExp {
  const scopes = new Set<string>();
  for (const root of inventory?.analyzedRoots ?? []) {
    scopes.add(root);
  }
  for (const pkg of inventory?.packages ?? []) {
    if (pkg.path !== ".") {
      scopes.add(pkg.path);
    }
  }
  for (const root of inventory?.sourceRoots ?? []) {
    scopes.add(root);
  }
  for (const root of inventory?.unavailableRoots ?? []) {
    scopes.add(root.path);
  }
  if (inventory === undefined) {
    scopes.add("packages/core/src");
  }
  const names = [...scopes]
    .map((scope) => scope.trim())
    .filter((scope) => scope !== "")
    .sort()
    .map(escapeRegExp);
  return new RegExp(
    [
      String.raw`\banaly[sz]ed\b`,
      String.raw`\bunchecked\b`,
      String.raw`\banalyzed roots\b`,
      ...names,
    ].join("|"),
    "iu",
  );
}

/**
 * A cleanliness/gate verdict must carry its analyzed-tree scope. This is the
 * narrow mechanical form of the miss that produced "the tree is clean" with no
 * statement that only the analyzed roots were checked.
 */
export function findUnscopedGateClaims(
  proposal: ArchitectureProposal,
  inventory?: ArchitectureInventory,
): readonly { readonly location: string; readonly text: string }[] {
  const gateScope = gateScopePattern(inventory);
  const claims: { location: string; text: string }[] = [];
  proposal.charter.guarantees.forEach((guarantee, index) => {
    if (GATE_CLAIM.test(guarantee) && !gateScope.test(guarantee)) {
      claims.push({ location: `charter.guarantees[${index}]`, text: guarantee });
    }
  });
  for (const decision of proposal.decisions) {
    for (const [field, texts] of [
      ["decision", [decision.decision]],
      ["rationale", [decision.rationale]],
      ["implementationConsequences", decision.implementationConsequences],
      ["migrationConsequences", decision.migrationConsequences],
    ] as const) {
      for (const text of texts) {
        if (GATE_CLAIM.test(text) && !gateScope.test(text)) {
          claims.push({ location: `${decision.id}.${field}`, text });
        }
      }
    }
  }
  return claims;
}

/**
 * Collects only string values, never object keys. `JSON.stringify` would make
 * the group name `evidence` match the `evidence` field key in every proposal.
 */
function collectStringValues(value: unknown, values: string[] = []): string[] {
  if (typeof value === "string") {
    values.push(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      collectStringValues(entry, values);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) {
      collectStringValues(entry, values);
    }
  }
  return values;
}

function decisionProse(decision: ArchitectureDecisionProposal): string {
  return [
    decision.decision,
    decision.rationale,
    ...decision.implementationConsequences,
    ...decision.migrationConsequences,
  ].join("\n");
}
