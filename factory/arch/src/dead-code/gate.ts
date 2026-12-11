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
 */

import { type AllowlistEntry, dayNumber } from "./allowlist.js";
import type { DeadCodeFinding } from "./knip-report.js";

/** Everything the report needs from the join. */
export interface DeadCodeEvaluation {
  readonly allowed: readonly DeadCodeFinding[];
  readonly unallowlisted: readonly DeadCodeFinding[];
  readonly expired: readonly AllowlistEntry[];
  readonly stale: readonly AllowlistEntry[];
}

function entryKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}

function compareEntries(left: AllowlistEntry, right: AllowlistEntry): number {
  return (
    compareText(left.file, right.file) ||
    compareText(left.symbol, right.symbol) ||
    compareText(left.expires, right.expires)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Splits findings and entries by coverage and expiry; no I/O, no clock. */
export function evaluateDeadCode(
  findings: readonly DeadCodeFinding[],
  allowlist: readonly AllowlistEntry[],
  today: string,
): DeadCodeEvaluation {
  const todayDay = dayNumber(today);
  if (Number.isNaN(todayDay)) {
    throw new Error(`today must be an ISO date (YYYY-MM-DD), got ${JSON.stringify(today)}`);
  }

  const byKey = new Map<string, AllowlistEntry>();
  for (const entry of allowlist) {
    byKey.set(entryKey(entry.file, entry.symbol), entry);
  }

  const matched = new Set<string>();
  const allowed: DeadCodeFinding[] = [];
  const unallowlisted: DeadCodeFinding[] = [];
  for (const finding of findings) {
    const key = entryKey(finding.file, finding.symbol);
    const entry = byKey.get(key);
    if (entry === undefined) {
      unallowlisted.push(finding);
      continue;
    }
    matched.add(key);
    if (dayNumber(entry.expires) < todayDay) {
      unallowlisted.push(finding);
    } else {
      allowed.push(finding);
    }
  }

  const expired = allowlist
    .filter((entry) => dayNumber(entry.expires) < todayDay)
    .sort(compareEntries);
  const stale = allowlist
    .filter(
      (entry) =>
        dayNumber(entry.expires) >= todayDay && !matched.has(entryKey(entry.file, entry.symbol)),
    )
    .sort(compareEntries);

  return { allowed, unallowlisted, expired, stale };
}
