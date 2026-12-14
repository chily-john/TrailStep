/**
 * The join: knip's symbol findings against the allowlist, on UTC day numbers.
 *
 * Three counts come out, and they are meant to be readable together:
 * - `allowed` — findings covered by an entry that has not expired.
 * - `unallowlisted` — findings with no entry *or* with an expired one. An
 *   expired exception is no exception, so it lands in the backlog again; that
 *   keeps `allowed + unallowlisted === findings` true by construction.
 * - `expired` — the entries themselves, which is what gate mode fails on.
 *
 * `stale` is the fourth, informational bucket: unexpired entries that matched
 * no current finding. They are not a gate failure yet (the amendment gives
 * closed-finding detection to `check:allowlist`), but the report shows them so
 * the fix pass can delete an exception whose symbol is gone.
 *
 * PA3 adds the surface to the match key: a `public` entry never suppresses an
 * `internal` finding (or the reverse), so the V-10 lists stay separate. PA4
 * adds `test`; a permanent test entry has no expiry (`expires: null`) and is
 * therefore never expired. A finding with no surface is internal — the
 * pre-PA3 meaning of every entry.
 */

import { type AllowlistEntry, type AllowlistSurface, dayNumber } from "./allowlist.js";
import type { DeadCodeFinding } from "./knip-report.js";
import type { ClassificationSurface } from "./public-surface/public-surface.js";

/** A finding carrying the list it belongs to. */
export interface SurfaceFinding extends DeadCodeFinding {
  readonly surface: ClassificationSurface;
}

/** Everything the report needs from the join. */
export interface DeadCodeEvaluation {
  readonly allowed: readonly SurfaceFinding[];
  readonly unallowlisted: readonly SurfaceFinding[];
  readonly expired: readonly AllowlistEntry[];
  readonly stale: readonly AllowlistEntry[];
}

function entryKey(
  surface: AllowlistSurface | ClassificationSurface,
  file: string,
  symbol: string,
): string {
  return `${surface}\u0000${file}\u0000${symbol}`;
}

function compareEntries(left: AllowlistEntry, right: AllowlistEntry): number {
  return (
    compareText(left.file, right.file) ||
    compareText(left.symbol, right.symbol) ||
    compareText(left.expires ?? "", right.expires ?? "")
  );
}

/** A permanent entry (`expires: null`) is never expired. */
function isExpired(entry: AllowlistEntry, todayDay: number): boolean {
  return entry.expires !== null && dayNumber(entry.expires) < todayDay;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Splits findings and entries by coverage and expiry; no I/O, no clock. */
export function evaluateDeadCode(
  findings: readonly (DeadCodeFinding & { readonly surface?: ClassificationSurface })[],
  allowlist: readonly AllowlistEntry[],
  today: string,
): DeadCodeEvaluation {
  const todayDay = dayNumber(today);
  if (Number.isNaN(todayDay)) {
    throw new Error(`today must be an ISO date (YYYY-MM-DD), got ${JSON.stringify(today)}`);
  }

  const byKey = new Map<string, AllowlistEntry>();
  for (const entry of allowlist) {
    byKey.set(entryKey(entry.surface, entry.file, entry.symbol), entry);
  }

  const matched = new Set<string>();
  const allowed: SurfaceFinding[] = [];
  const unallowlisted: SurfaceFinding[] = [];
  for (const finding of findings) {
    const surface = finding.surface ?? "internal";
    const key = entryKey(surface, finding.file, finding.symbol);
    const entry = byKey.get(key);
    if (entry === undefined) {
      unallowlisted.push({ ...finding, surface });
      continue;
    }
    matched.add(key);
    if (isExpired(entry, todayDay)) {
      unallowlisted.push({ ...finding, surface });
    } else {
      allowed.push({ ...finding, surface });
    }
  }

  const expired = allowlist.filter((entry) => isExpired(entry, todayDay)).sort(compareEntries);
  const stale = allowlist
    .filter(
      (entry) =>
        !isExpired(entry, todayDay) &&
        !matched.has(entryKey(entry.surface, entry.file, entry.symbol)),
    )
    .sort(compareEntries);

  return { allowed, unallowlisted, expired, stale };
}
