/**
 * The knip configuration's silencing surfaces, read and reviewed.
 *
 * The configured knip config (default `knip.jsonc`) carries three kinds of
 * exemption: global `ignore` globs, `ignoreDependencies`, and bare `project`
 * entries that re-include one file inside a package's `src/` (a
 * workspace-level exception). The amendment's §3.1 asks the report to say which
 * of these should migrate into the expiring allowlist and which are permanent
 * by nature. This module is that record: the
 * committed table below names every exemption, the review joins it against the
 * real file, and a repo test fails when a new exemption appears without a
 * verdict or when a table row outlives its config entry.
 *
 * Why the whole-file exceptions stay where they are: the allowlist keys on
 * `(file, symbol)`, so it can only retire a symbol finding. A file that is
 * reachable only from tests is an unused *file* to `knip --production`; moving
 * it into the allowlist would not make the finding go away, and removing the
 * ignore would add a finding the allowlist cannot express. They stay ignores
 * until V-10's allowlist grows a file-level shape, and `migrate` names the
 * entries that should move when it does.
 *
 * The reader is deliberately small: knip's config is JSONC, and the only
 * syntax the committed file uses beyond JSON is `//` comments. Block comments
 * and trailing commas are accepted too, because hand edits add them.
 */

/** The committed config path, relative to the repo root. */
export const KNIP_CONFIG_PATH = "knip.jsonc";

/** Where an exemption is declared. */
export type KnipConfigScope = "ignore" | "ignore-dependencies" | "project-exception";

/** What kind of thing the exemption hides. */
export type KnipConfigCategory =
  | "generated-output"
  | "local-runtime"
  | "test-only-fixture"
  | "dev-tooling"
  | "runtime-resolved";

/** One reviewed exemption: the record the backlog carries. */
export interface KnipConfigReviewEntry {
  /** The workspace key (`.` for the root workspace and global lists). */
  readonly workspace: string;
  readonly scope: KnipConfigScope;
  readonly pattern: string;
  readonly category: KnipConfigCategory;
  /** `keep` today; `migrate` marks an entry the allowlist should absorb later. */
  readonly verdict: "keep" | "migrate";
  readonly reason: string;
}

/** A config entry with no review row, or a review row with no config entry. */
export interface KnipConfigRef {
  readonly workspace: string;
  readonly scope: KnipConfigScope;
  readonly pattern: string;
}

/** The joined result: what the config declares and what the review knows about it. */
export interface KnipConfigReview {
  readonly configPath: string;
  /** Every reviewed exemption the config still declares. */
  readonly entries: readonly KnipConfigReviewEntry[];
  /** Reviewed exemptions destined for the allowlist (empty while only file findings exist). */
  readonly migrate: readonly KnipConfigReviewEntry[];
  /** Exemptions the config declares without a recorded verdict. */
  readonly unreviewed: readonly KnipConfigRef[];
  /** Review rows whose config entry is gone: the table must not outlive the config. */
  readonly missing: readonly KnipConfigRef[];
}

interface KnipConfigShape {
  readonly ignore: readonly string[];
  readonly ignoreDependencies: readonly string[];
  readonly projectExceptions: readonly { readonly workspace: string; readonly pattern: string }[];
}

const SCOPE_ORDER: readonly KnipConfigScope[] = [
  "ignore",
  "ignore-dependencies",
  "project-exception",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * JSONC in, JSON out: removes `//` and block comments outside strings and drops
 * a comma whose next non-whitespace character closes an object or array. String
 * state is tracked explicitly so a URL in a reason string is never treated as a
 * comment.
 */
function stripJsonc(text: string): string {
  let output = "";
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);

    if (inString) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text.charAt(index) !== "\n") {
        index += 1;
      }
      output += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (
        index < text.length &&
        !(text.charAt(index) === "*" && text.charAt(index + 1) === "/")
      ) {
        index += 1;
      }
      index += 1;
      continue;
    }
    if (char === ",") {
      let lookahead = index + 1;
      while (lookahead < text.length && /\s/u.test(text.charAt(lookahead))) {
        lookahead += 1;
      }
      const closing = text.charAt(lookahead);
      if (closing === "}" || closing === "]") {
        continue;
      }
    }
    output += char;
  }

  return output;
}

function stringArray(value: unknown, label: string, configPath: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${configPath} "${label}" must be an array of strings`);
  }

  return value;
}

/**
 * A bare `project` entry under a package's `src/`: no `!` marker at either end,
 * so it re-includes the named file or folder instead of scoping tests or
 * declaring an entry. `test/**` and root tooling globs are not exemptions.
 */
function isSourceException(pattern: string): boolean {
  return pattern.startsWith("src/") && !pattern.startsWith("!") && !pattern.endsWith("!");
}

function parseKnipConfig(text: string, configPath: string): KnipConfigShape {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(text));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${configPath} is not valid JSON: ${message}`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`${configPath} must be a JSON object`);
  }

  const ignore = stringArray(parsed.ignore, "ignore", configPath);
  const ignoreDependencies = stringArray(
    parsed.ignoreDependencies,
    "ignoreDependencies",
    configPath,
  );
  const projectExceptions: { workspace: string; pattern: string }[] = [];
  if (parsed.workspaces !== undefined) {
    if (!isRecord(parsed.workspaces)) {
      throw new Error(`${configPath} "workspaces" must be an object`);
    }
    for (const [workspace, value] of Object.entries(parsed.workspaces)) {
      if (!isRecord(value)) {
        throw new Error(`${configPath} workspace ${JSON.stringify(workspace)} must be an object`);
      }
      const project = stringArray(value.project, `workspaces[${workspace}].project`, configPath);
      for (const pattern of project) {
        if (isSourceException(pattern)) {
          projectExceptions.push({ workspace, pattern });
        }
      }
    }
  }

  return { ignore, ignoreDependencies, projectExceptions };
}

function refKey(ref: KnipConfigRef): string {
  return `${ref.workspace}\u0000${ref.scope}\u0000${ref.pattern}`;
}

function compareRefs(left: KnipConfigRef, right: KnipConfigRef): number {
  return (
    compareText(left.workspace, right.workspace) ||
    compareText(left.scope, right.scope) ||
    compareText(left.pattern, right.pattern)
  );
}

function compareEntries(left: KnipConfigReviewEntry, right: KnipConfigReviewEntry): number {
  return compareRefs(left, right);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Joins the committed review table against the configured knip config's text.
 * The table is a parameter so fixtures can exercise the join; production calls
 * it with the one measured table. Nothing here reads the filesystem or the
 * clock.
 */
export function reviewKnipConfig(
  text: string,
  review: readonly KnipConfigReviewEntry[] = [],
  configPath: string = KNIP_CONFIG_PATH,
): KnipConfigReview {
  const config = parseKnipConfig(text, configPath);
  const declared: KnipConfigRef[] = [
    ...config.ignore.map((pattern) => ({
      workspace: ".",
      scope: "ignore" as const,
      pattern,
    })),
    ...config.ignoreDependencies.map((pattern) => ({
      workspace: ".",
      scope: "ignore-dependencies" as const,
      pattern,
    })),
    ...config.projectExceptions.map(({ workspace, pattern }) => ({
      workspace,
      scope: "project-exception" as const,
      pattern,
    })),
  ];
  const declaredKeys = new Set(declared.map(refKey));
  const reviewedKeys = new Map(review.map((entry) => [refKey(entry), entry]));

  const entries = review.filter((entry) => declaredKeys.has(refKey(entry))).sort(compareEntries);
  const migrate = entries.filter((entry) => entry.verdict === "migrate");
  const unreviewed = declared
    .filter((ref) => !reviewedKeys.has(refKey(ref)))
    .sort(
      (left, right) =>
        SCOPE_ORDER.indexOf(left.scope) - SCOPE_ORDER.indexOf(right.scope) ||
        compareRefs(left, right),
    );
  const missing = review
    .filter((entry) => !declaredKeys.has(refKey(entry)))
    .map(({ workspace, scope, pattern }) => ({ workspace, scope, pattern }))
    .sort(compareRefs);

  return { configPath, entries, migrate, unreviewed, missing };
}
