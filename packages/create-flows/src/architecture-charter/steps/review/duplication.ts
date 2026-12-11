/**
 * Deterministic cross-field near-duplicate prose check.
 *
 * The independent reviewer judges paraphrase-level redundancy. This module
 * only proves the mechanical case: the same long paragraph copied into two or
 * more distinct proposal fields. It is deliberately conservative so shared
 * product nouns ("run store", "architecture charter") and short guarantees
 * never block a review. Evidence blocks, rule ids and `ruleRefs` are not
 * compared at all; only the prose fields that carry normative claims are.
 */

import type { ArchitectureProposal, ArchitectureReviewFinding } from "../../shared/schemas.js";

/** Shortest normalized field worth comparing; below this a shared phrase is not a claim. */
const MIN_DUPLICATION_WORDS = 25;

/** Consecutive normalized words treated as one shared long phrase. */
const DUPLICATE_SHINGLE_SIZE = 10;

/**
 * Share of the shorter field's shingles that must also appear in the longer
 * field. 0.5 is conservative: two 30-word fields must share at least a
 * ~17-word run before this trips, and generic overlap never comes close.
 */
const DUPLICATE_SHINGLE_CONTAINMENT = 0.5;

/** Near-verbatim paragraph fallback for the same word bag in a different order. */
const DUPLICATE_WORD_JACCARD = 0.8;

const DUPLICATION_REQUIRED_CHANGE =
  "Single-home this claim in the owning decision and cite it with `Related decisions`; remove the restatement from the other section.";

interface ProseField {
  readonly location: string;
  readonly text: string;
  readonly wordSet: ReadonlySet<string>;
  readonly shingles: ReadonlySet<string>;
}

/**
 * Normalizes prose for comparison: lowercase, drop fenced/inline code, URLs,
 * repository paths, rule ids, section anchors and punctuation, then collapse
 * whitespace. Quoted doc anchors in evidence blocks are never collected here.
 */
function normalizeProse(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`[^`]*`/gu, " ")
    .replace(/\bhttps?:\/\/\S+/gu, " ")
    .replace(/\barch-q-\d{3,}\b/gu, " ")
    .replace(/\barch-\d{3,}\b/gu, " ")
    .replace(/\b[a-z]{1,3}-\d{1,4}\b/gu, " ")
    .replace(/\b[a-z]{1,3}\d{1,3}\b/gu, " ")
    .replace(/§\s*[0-9.]+/gu, " ")
    .replace(/\b[\w.-]+(?:\/[\w.-]+)+\b/gu, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0);
}

function shingleSet(words: readonly string[]): ReadonlySet<string> {
  const shingles = new Set<string>();
  for (let index = 0; index + DUPLICATE_SHINGLE_SIZE <= words.length; index += 1) {
    shingles.add(words.slice(index, index + DUPLICATE_SHINGLE_SIZE).join(" "));
  }
  return shingles;
}

function collectProseFields(proposal: ArchitectureProposal): readonly ProseField[] {
  const fields: { readonly location: string; readonly text: string }[] = [];
  const add = (location: string, text: string): void => {
    fields.push({ location, text });
  };

  proposal.charter.guarantees.forEach((guarantee, index) => {
    add(`charter.guarantees[${index}]`, guarantee);
  });
  proposal.charter.boundaries.forEach((boundary, index) => {
    add(`charter.boundaries[${index}].ownership`, boundary.ownership);
    add(`charter.boundaries[${index}].dependencyImplications`, boundary.dependencyImplications);
  });
  proposal.charter.determinismAndDurability.forEach((claim, index) => {
    add(`charter.determinismAndDurability[${index}]`, claim);
  });
  proposal.charter.variationAxes.forEach((axis, index) => {
    add(`charter.variationAxes[${index}]`, axis);
  });
  proposal.decisions.forEach((decision, index) => {
    add(`decisions[${index}].decision`, decision.decision);
    add(`decisions[${index}].rationale`, decision.rationale);
  });
  const futureExpansion = proposal.charter.futureExpansion;
  futureExpansion?.likelyChurn.forEach((item, index) => {
    add(`charter.futureExpansion.likelyChurn[${index}].claim`, item.claim);
  });
  futureExpansion?.extensionPoints.forEach((item, index) => {
    add(`charter.futureExpansion.extensionPoints[${index}].claim`, item.claim);
  });
  futureExpansion?.expansionRisks.forEach((item, index) => {
    add(`charter.futureExpansion.expansionRisks[${index}].claim`, item.claim);
  });

  const collected: ProseField[] = [];
  fields.forEach((field) => {
    const words = normalizeProse(field.text);
    if (words.length < MIN_DUPLICATION_WORDS) {
      return;
    }
    collected.push({
      location: field.location,
      text: field.text,
      wordSet: new Set(words),
      shingles: shingleSet(words),
    });
  });
  return collected;
}

function isNearDuplicate(left: ProseField, right: ProseField): boolean {
  const [shorter, longer] =
    left.shingles.size <= right.shingles.size ? [left, right] : [right, left];

  let sharedShingles = 0;
  for (const shingle of shorter.shingles) {
    if (longer.shingles.has(shingle)) {
      sharedShingles += 1;
    }
  }
  if (sharedShingles / shorter.shingles.size >= DUPLICATE_SHINGLE_CONTAINMENT) {
    return true;
  }

  let sharedWords = 0;
  for (const word of shorter.wordSet) {
    if (longer.wordSet.has(word)) {
      sharedWords += 1;
    }
  }
  const union = shorter.wordSet.size + longer.wordSet.size - sharedWords;
  return union > 0 && sharedWords / union >= DUPLICATE_WORD_JACCARD;
}

function rootOf(parent: readonly number[], node: number): number {
  let current = node;
  for (;;) {
    const parentNode = parent[current];
    if (parentNode === undefined || parentNode === current) {
      return current;
    }
    current = parentNode;
  }
}

function truncateExcerpt(text: string): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length <= 160 ? collapsed : `${collapsed.slice(0, 157)}...`;
}

/**
 * Returns one entry per duplicated claim, with every location that repeats it.
 * Union-find groups a claim copied into three sections into one finding rather
 * than one finding per pair.
 */
function findCrossFieldDuplications(
  proposal: ArchitectureProposal,
): readonly { readonly locations: readonly string[]; readonly excerpt: string }[] {
  const fields = collectProseFields(proposal);
  if (fields.length < 2) {
    return [];
  }

  const parent = fields.map((_, index) => index);
  for (let left = 0; left < fields.length; left += 1) {
    const leftField = fields[left];
    if (leftField === undefined) {
      continue;
    }
    for (let right = left + 1; right < fields.length; right += 1) {
      const rightField = fields[right];
      if (rightField === undefined || !isNearDuplicate(leftField, rightField)) {
        continue;
      }
      const leftRoot = rootOf(parent, left);
      const rightRoot = rootOf(parent, right);
      if (leftRoot !== rightRoot) {
        parent[rightRoot] = leftRoot;
      }
    }
  }

  const groups = new Map<number, ProseField[]>();
  fields.forEach((field, index) => {
    const root = rootOf(parent, index);
    const group = groups.get(root) ?? [];
    group.push(field);
    groups.set(root, group);
  });

  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => {
      const shortest = [...group].sort((left, right) => left.text.length - right.text.length)[0];
      return {
        locations: group.map((field) => field.location),
        excerpt: truncateExcerpt(shortest?.text ?? group[0]?.text ?? ""),
      };
    });
}

/**
 * Blocking `unnecessary-content` findings for cross-field near-duplicate prose.
 * They run in the same normalization pass as the coverage checks, so the
 * existing draft/review budget bounds the repair; there is no new step.
 */
export function synthesizeDuplicationFindings(
  proposal: ArchitectureProposal,
): readonly ArchitectureReviewFinding[] {
  return findCrossFieldDuplications(proposal).map((duplication) => ({
    severity: "blocking",
    category: "unnecessary-content",
    location: duplication.locations.join(", "),
    finding: `The same normative claim is repeated near-verbatim across ${duplication.locations.length} proposal fields: ${duplication.locations.join(", ")}. Excerpt: "${duplication.excerpt}"`,
    requiredChange: DUPLICATION_REQUIRED_CHANGE,
  }));
}
