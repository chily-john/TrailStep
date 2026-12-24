/**
 * The dead-code allowlist: V-10's expiring exception list.
 *
 * The committed data lives at `dead-code.allowlist.json` in the repo root,
 * beside the configured knip config (default `knip.jsonc`). That is placement,
 * not an accident: the list is repo-wide policy for the knip lane, and the
 * config's header comment is the config-side entry point a reader finds first.
 * The checker reads the file and
 * never owns a copy, so the fix pass edits one data file instead of checking
 * source out of the tool.
 *
 * Shape: `{ file, symbol, surface?, finding, reason, expires }`.
 * - `file` is a normalized repo-relative POSIX path (`./`, `..`, a leading
 *   slash, a backslash or a duplicate slash is malformed, not normalized away:
 *   a sloppy path silently never matches a finding).
 * - `symbol` is the exported name knip reported.
 * - `surface` says which V-10 list the entry suppresses: `internal` (the fix
 *   backlog, the default when omitted), `test` (test-support API, never a
 *   deletion candidate), `public` (the declared public surface), or `other`
 *   (non-symbol knip classes — files, dependencies, duplicates, ...). The
 *   default keeps every pre-PA3 entry meaning what it meant; an entry that
 *   targets one list never suppresses a finding in another.
 * - `kind` names the knip class for an `other` entry (for example `file` or
 *   `dependency`); it is required there and forbidden on symbol entries.
 * - `finding` is an OI/BH id from `.mountain/open-issues.md` or the bug hunt,
 *   or an AS sweep finding id. It may be empty only for
 *   `reason: "test-only fixture"`, which is permanent by definition.
 * - `expires` is an ISO calendar date no more than 90 days out (the amendment's
 *   anti-gaming ceiling). Comparing UTC day numbers makes the check
 *   timezone-safe: a machine west of UTC cannot buy an extra day, and an
 *   entry is valid through the end of its own UTC date. It is required for
 *   `internal`, `public` and `other` entries; a `test` entry (or a whole-file
 *   `other` entry of kind `file`) with reason exactly `test-only fixture` may
 *   omit it and is then permanent. An explicit date always expires.
 *
 * Parsing is fail-closed but never throws on bad entries: it returns the valid
 * entries plus one problem per defect. Gate mode fails on any problem, report
 * mode prints them and keeps measuring the backlog.
 */

import path from "node:path";

/** The only reason that may omit a finding id. */
const TEST_ONLY_FIXTURE_REASON = "test-only fixture";

/** The amendment's §3.1/§4.1 ceiling for an exception's lifetime. */
const MAX_EXPIRY_DAYS = 90;

const MILLISECONDS_PER_DAY = 86_400_000;

/** `YYYY-MM-DD`, the only accepted expiry form. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** The finding ids this repo uses: `OI-003`, `BH4-1`, or a sweep id like `AS13-5`. */
const FINDING_ID = /^(?:OI-\d+|BH\d+(?:-\d+)?|AS\d+-\d+)$/u;

/** A knip class name for `other` entries, e.g. `file`, `dependency`, `duplicate`. */
const OTHER_KIND = /^[a-z][a-z0-9-]*$/u;

const REQUIRED_FIELDS = ["file", "symbol", "finding", "reason"] as const;
const OPTIONAL_FIELDS = ["surface", "kind", "expires"] as const;

/** The four V-10 lists an entry can suppress. */
export type AllowlistSurface = "public" | "test" | "internal" | "other";

/** One allowlist entry after validation. */
export interface AllowlistEntry {
  readonly file: string;
  readonly symbol: string;
  /** `internal` when the entry omits the optional field. */
  readonly surface: AllowlistSurface;
  /** The knip finding class for an `other` entry; absent on symbol entries. */
  readonly kind?: string;
  readonly finding: string;
  readonly reason: string;
  /** `YYYY-MM-DD` (inclusive in UTC), or `null` when permanent. */
  readonly expires: string | null;
}

/** One defect in the allowlist file, with the entry index when it has one. */
export interface AllowlistProblem {
  /** `null` for a file-level problem (not an array, invalid JSON). */
  readonly index: number | null;
  readonly message: string;
}

/** The valid entries plus every defect found while reading them. */
export interface ParsedAllowlist {
  readonly entries: readonly AllowlistEntry[];
  readonly problems: readonly AllowlistProblem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The UTC day number for an ISO date, or `null` when the string is not a real
 * calendar date. `Date.UTC` rolls `2026-02-30` into March, so the round-trip
 * check is what rejects it.
 */
function calendarDay(isoDate: string): number | null {
  const match = ISO_DATE.exec(isoDate);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const millis = Date.UTC(year, month - 1, day);
  const date = new Date(millis);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return Math.floor(millis / MILLISECONDS_PER_DAY);
}

/** The UTC day number for an ISO date; `NaN` when the date is not a calendar date. */
export function dayNumber(isoDate: string): number {
  const day = calendarDay(isoDate);
  return day === null ? Number.NaN : day;
}

/** The UTC calendar date of `now`, as `YYYY-MM-DD`: the injected clock's reading. */
export function todayIso(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * A normalized repo-relative POSIX path. Rejecting non-normalized input is
 * deliberate: `./src/x.ts` and `src/x.ts` name one file, and a normalizing
 * loader would let a typo look like a working exception.
 */
function repoRelativeProblem(file: string): string | null {
  if (file === "" || file.includes("\\") || file.includes("\u0000")) {
    return "file must be a non-empty repo-relative POSIX path";
  }
  if (path.posix.isAbsolute(file)) {
    return "file must be repo-relative, not absolute";
  }
  if (
    file !== path.posix.normalize(file) ||
    file === "." ||
    file === ".." ||
    file.startsWith("../")
  ) {
    return "file must be normalized (no leading `./`, `..`, `//` or trailing `/`)";
  }

  return null;
}

function entryProblems(value: Record<string, unknown>, today: string): string[] {
  const problems: string[] = [];
  const keys = Object.keys(value);
  const known = new Set<string>([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
  const missing = REQUIRED_FIELDS.filter((field) => !keys.includes(field));
  const unknown = keys.filter((key) => !known.has(key));
  if (missing.length > 0) {
    problems.push(`missing field(s): ${missing.join(", ")}`);
  }
  if (unknown.length > 0) {
    problems.push(`unknown field(s): ${unknown.join(", ")}`);
  }

  if (
    value.surface !== undefined &&
    value.surface !== "public" &&
    value.surface !== "test" &&
    value.surface !== "internal" &&
    value.surface !== "other"
  ) {
    problems.push(
      `surface must be "public", "test", "internal" or "other" (omitted means "internal")`,
    );
  }

  const kind = typeof value.kind === "string" ? value.kind : null;
  if (value.surface === "other") {
    if (kind === null) {
      problems.push('kind must be a string naming the knip class when surface is "other"');
    } else if (!OTHER_KIND.test(kind)) {
      problems.push(
        `kind ${JSON.stringify(kind)} must be a lowercase knip class name (e.g. file, dependency)`,
      );
    }
  } else if (value.kind !== undefined) {
    problems.push('kind is only allowed with surface "other"');
  }

  const file = typeof value.file === "string" ? value.file : null;
  if (file === null) {
    problems.push("file must be a string");
  } else {
    const problem = repoRelativeProblem(file);
    if (problem !== null) {
      problems.push(problem);
    }
  }

  const symbol = typeof value.symbol === "string" ? value.symbol : null;
  if (symbol === null) {
    problems.push("symbol must be a string");
  } else if (symbol.trim() === "" || symbol.trim() !== symbol) {
    problems.push("symbol must be the exported name, trimmed and non-empty");
  }

  const reason = typeof value.reason === "string" ? value.reason : null;
  if (reason === null || reason.trim() === "") {
    problems.push("reason must say why the exception exists");
  }

  const finding = typeof value.finding === "string" ? value.finding : null;
  if (finding === null) {
    problems.push("finding must be a string");
  } else if (finding === "") {
    if (reason !== TEST_ONLY_FIXTURE_REASON) {
      problems.push(
        `finding must name an OI/BH id; an empty finding is allowed only with reason ${JSON.stringify(TEST_ONLY_FIXTURE_REASON)}`,
      );
    }
  } else if (!FINDING_ID.test(finding)) {
    problems.push(`finding ${JSON.stringify(finding)} is not an OI/BH id (e.g. OI-003 or BH4-1)`);
  }

  const permanent =
    reason === TEST_ONLY_FIXTURE_REASON &&
    value.expires === undefined &&
    (value.surface === "test" || (value.surface === "other" && value.kind === "file"));
  if (value.expires === undefined) {
    if (!permanent) {
      problems.push(
        `expires is required unless surface is "test" (or an other file entry) and reason is ${JSON.stringify(TEST_ONLY_FIXTURE_REASON)}`,
      );
    }
  } else if (typeof value.expires !== "string") {
    problems.push("expires must be an ISO date string");
  } else {
    const expiresDay = calendarDay(value.expires);
    if (expiresDay === null) {
      problems.push(
        `expires ${JSON.stringify(value.expires)} is not an ISO calendar date (YYYY-MM-DD)`,
      );
    } else {
      const todayDay = dayNumber(today);
      if (expiresDay - todayDay > MAX_EXPIRY_DAYS) {
        problems.push(
          `expires ${JSON.stringify(value.expires)} is more than ${MAX_EXPIRY_DAYS} days after ${today}; an exception cannot be renewed for longer than that`,
        );
      }
    }
  }

  return problems;
}

/**
 * Validates one parsed allowlist document. The clock is injected as a UTC ISO
 * date so expiry and the 90-day ceiling are deterministic in tests.
 */
export function parseAllowlist(input: unknown, today: string): ParsedAllowlist {
  if (Number.isNaN(dayNumber(today))) {
    throw new Error(`today must be an ISO date (YYYY-MM-DD), got ${JSON.stringify(today)}`);
  }
  if (!Array.isArray(input)) {
    return {
      entries: [],
      problems: [
        {
          index: null,
          message: "allowlist must be a JSON array of { file, symbol, finding, reason, expires }",
        },
      ],
    };
  }

  const problems: AllowlistProblem[] = [];
  const entries: AllowlistEntry[] = [];
  const firstEntry = new Map<string, number>();

  input.forEach((value, index) => {
    if (!isRecord(value)) {
      problems.push({ index, message: "entry must be a JSON object" });
      return;
    }
    const found = entryProblems(value, today);
    for (const message of found) {
      problems.push({ index, message });
    }
    if (found.length > 0) {
      return;
    }

    const surface = (value.surface ?? "internal") as AllowlistSurface;
    const entry: AllowlistEntry = {
      file: value.file as string,
      symbol: value.symbol as string,
      surface,
      ...(surface === "other" ? { kind: value.kind as string } : {}),
      finding: value.finding as string,
      reason: value.reason as string,
      expires: typeof value.expires === "string" ? value.expires : null,
    };
    const key = `${entry.surface}\u0000${entry.kind ?? ""}\u0000${entry.file}\u0000${entry.symbol}`;
    const earlier = firstEntry.get(key);
    if (earlier !== undefined) {
      problems.push({
        index,
        message: `duplicates entry ${earlier} for ${entry.file} ${entry.symbol} (${entry.surface})`,
      });
      return;
    }
    firstEntry.set(key, index);
    entries.push(entry);
  });

  return { entries, problems };
}
