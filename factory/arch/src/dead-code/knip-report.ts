/**
 * Knip's JSON reporter, normalized into this lane's findings.
 *
 * Knip owns detection (the checker never reimplements it); this module owns the
 * reading of its output. Two buckets come out of an `issues` array:
 *
 * - **symbol findings** — unbacked `exports` and `types`. These are V-10's
 *   shape: an exported symbol with no production consumer. They are the only
 *   findings the allowlist can join against, because an entry keys on
 *   `(file, symbol)`.
 * - **other findings** — unused files, dependencies, duplicate-export groups,
 *   enum/namespace members, unresolved/unlisted imports, and any future knip
 *   key this module does not know yet. They join the `other` allowlist surface
 *   by `(kind, file, symbol)`, so whole-file, dependency and duplicate classes
 *   are gated with the same expiry discipline as symbols.
 *
 * Malformed input throws: a knip report this module cannot read is an
 * operational error (exit 2), never a silently smaller backlog.
 */

/** The only symbol kinds V-10 measures. */
type DeadCodeFindingKind = "export" | "type";

/** One exported symbol with no production consumer. */
export interface DeadCodeFinding {
  readonly file: string;
  readonly symbol: string;
  readonly kind: DeadCodeFindingKind;
}

/** One non-symbol knip finding, kept for the backlog report. */
export interface OtherFinding {
  readonly kind: string;
  readonly file: string;
  readonly symbol: string;
}

/** The two buckets a knip JSON report normalizes into. */
export interface KnipFindings {
  readonly findings: readonly DeadCodeFinding[];
  readonly other: readonly OtherFinding[];
}

/**
 * The knip issue keys this module reads. `exports`/`types` become symbol
 * findings; the rest become other findings. A key outside this set is still
 * read generically so a knip upgrade cannot silently drop a finding class.
 */
const OTHER_ISSUE_KEYS: readonly { readonly key: string; readonly kind: string }[] = [
  { key: "files", kind: "file" },
  { key: "dependencies", kind: "dependency" },
  { key: "duplicates", kind: "duplicate" },
  { key: "enumMembers", kind: "enum-member" },
  { key: "namespaceMembers", kind: "namespace-member" },
  { key: "unlisted", kind: "unlisted" },
  { key: "unresolved", kind: "unresolved" },
  { key: "binaries", kind: "binary" },
  { key: "owners", kind: "owner" },
  { key: "optionalPeerDependencies", kind: "optional-peer-dependency" },
];

const KNOWN_ISSUE_KEYS = new Set([
  "file",
  "exports",
  "types",
  ...OTHER_ISSUE_KEYS.map(({ key }) => key),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `namespaceMembers` → `namespace-members`: a generic key becomes a report kind. */
function kebabCase(key: string): string {
  return key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * One issue key's symbol names. A malformed shape throws with the file and key
 * in the message, so a broken report is diagnosable without the raw JSON.
 */
function namesIn(value: unknown, key: string, file: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`knip report: ${file} "${key}" must be an array`);
  }

  return value.map((item) => {
    const name = isRecord(item) ? item.name : undefined;
    if (typeof name !== "string" || name === "") {
      throw new Error(`knip report: ${file} "${key}" has an entry without a name`);
    }

    return name;
  });
}

/** A duplicate-export group becomes one finding; its members are the symbol. */
function duplicatesIn(value: unknown, file: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`knip report: ${file} "duplicates" must be an array`);
  }

  return value.flatMap((group) => {
    if (!Array.isArray(group)) {
      throw new Error(`knip report: ${file} "duplicates" must group names in arrays`);
    }
    const names = namesIn(group, "duplicates", file);

    return names.length === 0 ? [] : [names.join("|")];
  });
}

/**
 * Reads one knip `--reporter json` document. Findings are deduplicated and
 * sorted by file, symbol and kind, so the backlog artifact is byte-stable for
 * the same repo state and never depends on knip's issue order.
 */
export function readKnipReport(json: unknown): KnipFindings {
  if (!isRecord(json) || !Array.isArray(json.issues)) {
    throw new Error('knip report must be a JSON object with an "issues" array');
  }

  const findings: DeadCodeFinding[] = [];
  const other: OtherFinding[] = [];

  for (const issue of json.issues) {
    if (!isRecord(issue)) {
      throw new Error("knip report: every issue must be an object");
    }
    const file = issue.file;
    if (typeof file !== "string" || file === "") {
      throw new Error("knip report: every issue must name its file");
    }

    for (const kind of ["export", "type"] as const) {
      const key = kind === "export" ? "exports" : "types";
      for (const symbol of namesIn(issue[key], key, file)) {
        findings.push({ file, symbol, kind });
      }
    }

    for (const { key, kind } of OTHER_ISSUE_KEYS) {
      const symbols =
        key === "duplicates" ? duplicatesIn(issue[key], file) : namesIn(issue[key], key, file);
      for (const symbol of symbols) {
        other.push({ kind, file, symbol });
      }
    }

    for (const [key, value] of Object.entries(issue)) {
      if (KNOWN_ISSUE_KEYS.has(key) || !Array.isArray(value) || value.length === 0) {
        continue;
      }
      for (const symbol of namesIn(value, key, file)) {
        other.push({ kind: kebabCase(key), file, symbol });
      }
    }
  }

  const uniqueFindings = new Map<string, DeadCodeFinding>();
  for (const finding of findings) {
    uniqueFindings.set(`${finding.file}\u0000${finding.symbol}\u0000${finding.kind}`, finding);
  }
  const uniqueOther = new Map<string, OtherFinding>();
  for (const finding of other) {
    uniqueOther.set(`${finding.kind}\u0000${finding.file}\u0000${finding.symbol}`, finding);
  }

  return {
    findings: [...uniqueFindings.values()].sort(
      (left, right) =>
        compareText(left.file, right.file) ||
        compareText(left.symbol, right.symbol) ||
        compareText(left.kind, right.kind),
    ),
    other: [...uniqueOther.values()].sort(
      (left, right) =>
        compareText(left.kind, right.kind) ||
        compareText(left.file, right.file) ||
        compareText(left.symbol, right.symbol),
    ),
  };
}
