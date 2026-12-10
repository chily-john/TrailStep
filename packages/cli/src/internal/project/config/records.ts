import { isRecord } from "@trailstep/core";

export { isRecord };

export function toMutableRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    return {};
  }
  return { ...value };
}

/**
 * The shape-on-object predicate the `add` flow used: any non-null object that
 * declares a `code`, including a rejected plain object that is not an `Error`.
 */
export function hasErrorCode(error: unknown): error is { readonly code: string } {
  return typeof error === "object" && error !== null && "code" in error;
}

/**
 * The shape-on-`Error` predicate the providers flow used. Kept separate from
 * `hasErrorCode` on purpose: the two match different values, and collapsing
 * them would change which filesystem errors are swallowed.
 */
export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
