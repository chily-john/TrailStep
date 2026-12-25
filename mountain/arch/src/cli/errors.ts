/**
 * Machine-readable CLI failure rendering.
 *
 * One owner for the `--json` error envelope while the human/SARIF paths keep
 * their existing `arch:check: <message>` stderr line byte-for-byte. The
 * envelope is one compact JSON line on stderr:
 *
 *   {"error":{"code":"<kebab-case>","message":"...","details":{...}}}
 *
 * `details` is always an object (never undefined). This package uses
 * kebab-case codes aligned with the manifest/problem vocabulary (for example
 * `manifest-not-found`, `manifest-validation-failed`, `rule-module-load-failed`,
 * `coverage-incomplete`); consumer CLI packages keep their own snake_case
 * command error codes and do not share this envelope. The error path writes
 * nothing to stdout.
 */

import { ManifestError } from "@mountain/policy";

interface CodedErrorShape {
  readonly code?: unknown;
  readonly details?: unknown;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface NormalizedCliError {
  readonly code: string;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

function normalizeCliError(error: unknown, manifestPath: string | undefined): NormalizedCliError {
  let code = "operational-error";
  let details: Record<string, unknown> = {};
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ManifestError) {
    code = error.code;
    details = { ...error.details };
  } else if (isRecord(error)) {
    const shaped = error as CodedErrorShape;
    if (typeof shaped.code === "string" && isRecord(shaped.details)) {
      code = shaped.code;
      details = { ...shaped.details };
    }
  }
  if (manifestPath !== undefined && details.manifestPath === undefined) {
    details.manifestPath = manifestPath;
  }
  return { code, message, details };
}

/**
 * Writes the failure to stderr in the active format. `--json` emits the
 * structured envelope; human and SARIF modes preserve the existing text line.
 * Returns nothing because every caller exits 2.
 */
export function reportCliFailure(
  format: "human" | "json" | "sarif",
  stderr: (text: string) => void,
  error: unknown,
  manifestPath?: string,
): void {
  const normalized = normalizeCliError(error, manifestPath);
  if (format === "json") {
    stderr(`${JSON.stringify({ error: normalized })}\n`);
    return;
  }
  stderr(`arch:check: ${normalized.message}\n`);
}

/**
 * Builds the shared "N problem(s): bullet list" ManifestError used by the
 * coverage and changed-coverage exit-2 branches. The message keeps the exact
 * existing text (the caller's title, count, optional suffix and bullet list).
 */
export function problemListManifestError(
  code: string,
  title: string,
  problems: readonly { readonly code: string; readonly message: string }[],
  root?: string,
  suffix = "",
): ManifestError {
  const count = `${problems.length} problem${problems.length === 1 ? "" : "s"}`;
  const bullets = problems.map((problem) => `  - [${problem.code}] ${problem.message}`);
  const details = root === undefined ? { problems } : { root, problems };
  return new ManifestError(code, `${title} (${count})${suffix}:\n${bullets.join("\n")}`, details);
}
