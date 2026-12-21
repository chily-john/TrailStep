/**
 * Normalizes workflow discovery tags: trim, lowercase, drop empties, dedupe,
 * preserve first-seen order. One owner shared by `defineWorkflow` and CLI
 * discovery so authored and listed tags never drift.
 */
export function normalizeWorkflowTags(tags: readonly string[] | undefined): readonly string[] {
  if (!Array.isArray(tags)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") {
      continue;
    }
    const value = tag.trim().toLowerCase();
    if (value.length === 0 || seen.has(value)) {
      continue;
    }
    seen.add(value);
    normalized.push(value);
  }
  return normalized;
}
