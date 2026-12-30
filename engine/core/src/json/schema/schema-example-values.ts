import { isPlainObject, type PlainObject } from "../guards/guards.js";

/**
 * Candidate combination and cloning helpers shared by `schema-example`.
 *
 * Rank-0 support for the json schema-example primitive; not public API.
 */
export const MAX_CANDIDATES = 64;

export function combineCandidateSets(
  left: readonly unknown[],
  right: readonly unknown[],
): unknown[] {
  const combined: unknown[] = [];
  for (const leftValue of left) {
    for (const rightValue of right) {
      combined.push(...combineCandidateValues(leftValue, rightValue));
      if (combined.length >= MAX_CANDIDATES) {
        return dedupe(combined).slice(0, MAX_CANDIDATES);
      }
    }
  }
  return dedupe(combined);
}

function combineCandidateValues(left: unknown, right: unknown): unknown[] {
  if (isPlainObject(left) && isPlainObject(right)) {
    return mergePlainObjects([left, right]);
  }
  if (stableKey(left) === stableKey(right)) {
    return [left];
  }
  return [left, right];
}

function mergePlainObjects(inputs: readonly PlainObject[]): PlainObject[] {
  const keys = new Set<string>();
  for (const input of inputs) {
    for (const key of Object.keys(input)) {
      keys.add(key);
    }
  }

  let partials: PlainObject[] = [{}];
  for (const key of keys) {
    const present = inputs.filter((input) => Object.hasOwn(input, key)).map((input) => input[key]);
    let valueVariants: unknown[];
    if (present.length === 1) {
      valueVariants = [present[0]];
    } else if (present.every((value) => isPlainObject(value))) {
      valueVariants = mergePlainObjects(
        present.filter((value): value is PlainObject => isPlainObject(value)),
      );
    } else {
      valueVariants = dedupe(present);
    }

    const next: PlainObject[] = [];
    for (const partial of partials) {
      for (const value of valueVariants) {
        next.push({ ...partial, [key]: value });
        if (next.length >= MAX_CANDIDATES) {
          break;
        }
      }
      if (next.length >= MAX_CANDIDATES) {
        break;
      }
    }
    partials = next;
    if (partials.length === 0) {
      break;
    }
  }
  return partials;
}

export function dedupe(values: readonly unknown[]): unknown[] {
  const seen = new Set<string>();
  const result: unknown[] = [];
  for (const value of values) {
    if (value === undefined) {
      continue;
    }
    const key = stableKey(value);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(value);
  }
  return result;
}

export function stableKey(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableKey).join(",")}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableKey(value[key])}`)
      .join(",")}}`;
  }
  return `${typeof value}:${JSON.stringify(value)}`;
}

export function cloneValue(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}
