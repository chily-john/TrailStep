/**
 * The single wait-request/wait-answer artifact seam.
 *
 * Wait requests are written atomically next to the answer they describe, and
 * answers are validated against the request's persisted outputSchema before a
 * single byte reaches disk. Both CLI and MCP answer adapters persist through
 * `persistWaitAnswer`; wait/replay phases share `readWaitRequest` /
 * `writeWaitRequest` and `readWaitAnswer`. Containment uses
 * `isSafeEvidenceArtifactPath` plus the reserved-run-artifact guard so an
 * event-supplied path can never escape the run directory or overwrite durable
 * run artifacts such as `events.jsonl`.
 */
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isSafeEvidenceArtifactPath } from "../../../contracts/evidence/evidence.js";
import { readFailureCode } from "../../../contracts/failures/failures.js";
import { errorMessage, isNodeError, isPlainObject, type PlainObject } from "../../../json/json.js";
import { jsonSchema } from "../../authoring/shape/shape.js";
import { resolveContainedRunArtifactPath } from "../run-identifier.js";
import { atomicWriteJson } from "./json-store.js";

/** Wait kind carried by requests, events, and resumed wait details. */
export type WaitKind = "input" | "check";

/** True when `value` is a non-empty single path-safe wait-id segment. */
export function isWaitIdSegment(value: string): boolean {
  return (
    value.trim().length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}

/**
 * The one typed wait contract shared by request artifacts, wait event payloads
 * and resumed wait details. `message` and `retryAfterSeconds` are optional
 * because check waits only carry them while pending.
 */
export interface WaitContract {
  readonly stepId: string;
  readonly waitId: string;
  readonly kind: WaitKind;
  readonly message?: string;
  readonly phaseIndex: number;
  readonly retryAfterSeconds?: number;
  readonly outputSchema: Record<string, unknown>;
}

/**
 * The validation-relevant view of a wait request artifact: the full typed
 * {@link WaitContract}. This is the deliberate D1 typed-surface strengthening
 * for new writers; legacy minimal request artifacts still read through
 * `readWaitRequest`, which normalizes missing contract fields.
 */
export type WaitRequestArtifact = WaitContract;

/** Durable run artifact files a wait answer/request path must never target. */
const RESERVED_RUN_ARTIFACT_FILES: ReadonlySet<string> = new Set([
  "events.jsonl",
  "state.json",
  "global-state.json",
  "run.lock",
  "cancel.json",
  ".trailstep-pin.json",
]);

function basenameOf(relativePath: string): string {
  return relativePath.split("/").at(-1) ?? "";
}

/**
 * True when `value` is a safe run-relative path that cannot target a reserved
 * run artifact. This is an enumerated blocklist plus a `steps/` shape check,
 * not a general top-level allowlist: the six durable artifact files and
 * everything under `branches/` are reserved, and under `steps/` only the wait
 * artifact shape (`steps/<step>/waits/<wait>/answer.json|request.json`) is
 * allowed; other run-relative paths remain permitted for compatibility.
 */
function isWaitArtifactPath(value: unknown): value is string {
  if (!isSafeEvidenceArtifactPath(value)) {
    return false;
  }
  const segments = value.split("/");
  const first = segments[0];
  if (first === undefined) {
    return false;
  }
  if (RESERVED_RUN_ARTIFACT_FILES.has(first)) {
    return false;
  }
  if (first === "branches") {
    return false;
  }
  if (first === "steps") {
    return (
      segments.length === 5 &&
      segments[2] === "waits" &&
      (segments[4] === "answer.json" || segments[4] === "request.json")
    );
  }
  return true;
}

/** True when `value` is a wait artifact path that can hold an answer (never a request artifact). */
export function isWaitAnswerArtifactPath(value: unknown): value is string {
  return isWaitArtifactPath(value) && basenameOf(value) !== "request.json";
}

/** Canonical wait contract builder: fixed field order and absent optional keys omitted. */
export function createWaitRequest(request: WaitContract): WaitRequestArtifact {
  return {
    stepId: request.stepId,
    waitId: request.waitId,
    kind: request.kind,
    ...(request.message === undefined ? {} : { message: request.message }),
    phaseIndex: request.phaseIndex,
    ...(request.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: request.retryAfterSeconds }),
    outputSchema: request.outputSchema,
  };
}

/** Outcome of reading a run-relative wait request artifact. */
export type WaitRequestReadResult =
  | { readonly status: "found"; readonly request: WaitRequestArtifact }
  | { readonly status: "missing" }
  | {
      readonly status: "invalid";
      readonly reason: "invalid-path" | "unreadable" | "missing-output-schema";
      readonly message: string;
    };

/** Outcome of reading a wait answer artifact. */
export type WaitAnswerReadResult =
  | { readonly status: "missing" }
  | { readonly status: "found"; readonly output: PlainObject };

/** Why a wait answer was rejected before any file was written. */
export type WaitAnswerRejectionReason =
  | "invalid-answer-path"
  | "missing-request"
  | "invalid-request"
  | "invalid-answer";

/** Outcome of `persistWaitAnswer`. */
export type WaitAnswerPersistence =
  | { readonly status: "persisted"; readonly answerFile: string; readonly answerPath: string }
  | {
      readonly status: "rejected";
      readonly reason: WaitAnswerRejectionReason;
      readonly message: string;
    };

/**
 * Atomically write a wait request artifact. The JSON shape is exactly the
 * caller's request object (pretty-printed with a trailing newline), matching
 * the historical bare `writeFile` bytes.
 */
export async function writeWaitRequest(
  requestFile: string,
  request: WaitRequestArtifact,
): Promise<void> {
  await atomicWriteJson(requestFile, request);
}

/**
 * Resolve a run-relative wait artifact path and verify that neither its
 * lexical form nor any symlinked component escapes `runDir`. Uses the shared
 * run-artifact containment home, then rejects symlink components (including
 * dangling links, which a later write would follow outside the run directory).
 * A symlinked run root itself is allowed because containment is measured
 * against the resolved run directory.
 */
async function resolveContainedWaitArtifactPath(
  runDir: string,
  relativePath: string,
): Promise<string | undefined> {
  let resolvedPath: string;
  try {
    resolvedPath = await resolveContainedRunArtifactPath(runDir, relativePath);
  } catch (error) {
    if (readFailureCode(error) === "run_name_reserved") {
      return undefined;
    }
    throw error;
  }

  let current = resolve(runDir);
  for (const segment of relativePath.split("/")) {
    current = join(current, segment);
    let entry: Awaited<ReturnType<typeof lstat>>;
    try {
      entry = await lstat(current);
    } catch (error) {
      if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        return resolvedPath;
      }
      throw error;
    }
    if (!entry.isSymbolicLink()) {
      continue;
    }
    try {
      await realpath(current);
    } catch (error) {
      if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        return undefined;
      }
      throw error;
    }
  }
  return resolvedPath;
}

/**
 * Read a run-relative wait request artifact under `runDir`.
 *
 * The path must be a safe wait-artifact-relative reference whose resolved
 * target stays inside `runDir`; unreadable or schema-less requests are
 * reported as invalid instead of being guessed at. Every written contract
 * field is preserved; legacy minimal requests (only `outputSchema`) get
 * empty/zero canonical defaults so older runs keep reading.
 */
export async function readWaitRequest(options: {
  readonly runDir: string;
  readonly requestFile: string;
}): Promise<WaitRequestReadResult> {
  const { runDir, requestFile } = options;
  if (!isWaitArtifactPath(requestFile)) {
    return {
      status: "invalid",
      reason: "invalid-path",
      message: `Wait request path is outside the run directory or targets a reserved run artifact: ${requestFile}`,
    };
  }

  const requestPath = await resolveContainedWaitArtifactPath(runDir, requestFile);
  if (requestPath === undefined) {
    return {
      status: "invalid",
      reason: "invalid-path",
      message: `Wait request path resolves outside the run directory through a symlink: ${requestFile}`,
    };
  }
  let source: string;
  try {
    source = await readFile(requestPath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { status: "missing" };
    }
    return {
      status: "invalid",
      reason: "unreadable",
      message: `Wait request artifact is unreadable: ${requestFile}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return {
      status: "invalid",
      reason: "unreadable",
      message: `Wait request artifact is unreadable: ${requestFile}`,
    };
  }

  if (!isPlainObject(parsed) || !isPlainObject(parsed.outputSchema)) {
    return {
      status: "invalid",
      reason: "missing-output-schema",
      message: `Wait request artifact is missing outputSchema: ${requestFile}`,
    };
  }

  const message = typeof parsed.message === "string" ? parsed.message : undefined;
  const retryAfterSeconds =
    typeof parsed.retryAfterSeconds === "number" && Number.isFinite(parsed.retryAfterSeconds)
      ? parsed.retryAfterSeconds
      : undefined;
  const phaseIndex =
    typeof parsed.phaseIndex === "number" && Number.isFinite(parsed.phaseIndex)
      ? parsed.phaseIndex
      : 0;

  return {
    status: "found",
    request: createWaitRequest({
      stepId: typeof parsed.stepId === "string" ? parsed.stepId : "",
      waitId: typeof parsed.waitId === "string" ? parsed.waitId : "",
      kind: parsed.kind === "check" ? "check" : "input",
      ...(message === undefined ? {} : { message }),
      phaseIndex,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      outputSchema: parsed.outputSchema,
    }),
  };
}

/**
 * The single answer read/parse/schema-assert path shared by input and resumed
 * wait phases. Returns `missing` when no answer file exists yet; parse and
 * schema failures throw with the caller's label so the phase can emit one
 * `wait.failed` and rethrow.
 */
export async function readWaitAnswer(options: {
  readonly runDir: string;
  readonly answerFile: string;
  readonly outputSchema: Record<string, unknown>;
  readonly label: string;
}): Promise<WaitAnswerReadResult> {
  const { runDir, answerFile, outputSchema, label } = options;
  if (!isWaitAnswerArtifactPath(answerFile)) {
    throw new TypeError(
      `Wait answer path is not a wait answer artifact inside the run directory: ${answerFile}`,
    );
  }

  const answerPath = await resolveContainedWaitArtifactPath(runDir, answerFile);
  if (answerPath === undefined) {
    throw new TypeError(
      `Wait answer path resolves outside the run directory through a symlink: ${answerFile}`,
    );
  }
  let source: string;
  try {
    source = await readFile(answerPath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { status: "missing" };
    }
    throw error;
  }

  const parsed: unknown = JSON.parse(source);
  if (!isPlainObject(parsed)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const output = jsonSchema<PlainObject>(outputSchema).assert(parsed, label);
  return { status: "found", output };
}

/**
 * Validate an answer against the wait's recorded outputSchema and persist it
 * atomically into the run's answer artifact.
 *
 * Rejection happens before any write: an unsafe/reserved answer path, a
 * missing or unreadable request, or a schema-invalid answer leaves the run
 * directory untouched.
 */
export async function persistWaitAnswer(options: {
  readonly runDir: string;
  readonly answerFile: string;
  readonly requestFile?: string;
  readonly answer: unknown;
}): Promise<WaitAnswerPersistence> {
  const { runDir, answerFile, requestFile, answer } = options;

  if (!isSafeEvidenceArtifactPath(answerFile)) {
    return {
      status: "rejected",
      reason: "invalid-answer-path",
      message: `Wait answer path is outside the run directory: ${answerFile}`,
    };
  }
  if (!isWaitAnswerArtifactPath(answerFile)) {
    return {
      status: "rejected",
      reason: "invalid-answer-path",
      message: `Wait answer path targets a reserved run artifact or non-answer artifact: ${answerFile}`,
    };
  }
  const answerPath = await resolveContainedWaitArtifactPath(runDir, answerFile);
  if (answerPath === undefined) {
    return {
      status: "rejected",
      reason: "invalid-answer-path",
      message: `Wait answer path resolves outside the run directory through a symlink: ${answerFile}`,
    };
  }

  if (requestFile === undefined) {
    return {
      status: "rejected",
      reason: "missing-request",
      message: `Wait answer cannot be validated: no wait request artifact is recorded for ${answerFile}.`,
    };
  }

  const requestRead = await readWaitRequest({ runDir, requestFile });
  if (requestRead.status === "missing") {
    return {
      status: "rejected",
      reason: "missing-request",
      message: `Wait answer cannot be validated: wait request artifact is missing: ${requestFile}.`,
    };
  }
  if (requestRead.status === "invalid") {
    return {
      status: "rejected",
      reason: "invalid-request",
      message: requestRead.message,
    };
  }

  let diagnostics: ReturnType<typeof validateAnswer>;
  try {
    diagnostics = validateAnswer(answer, requestRead.request.outputSchema);
  } catch (error) {
    return {
      status: "rejected",
      reason: "invalid-request",
      message: `Wait request outputSchema is invalid: ${errorMessage(error)}`,
    };
  }
  if (diagnostics.length > 0) {
    return {
      status: "rejected",
      reason: "invalid-answer",
      message: `Wait answer failed schema validation: ${diagnostics
        .map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`)
        .join("; ")}`,
    };
  }

  await atomicWriteJson(answerPath, answer);
  return { status: "persisted", answerFile, answerPath };
}

function validateAnswer(
  answer: unknown,
  outputSchema: Record<string, unknown>,
): readonly { readonly path: string; readonly message: string }[] {
  return jsonSchema<PlainObject>(outputSchema).diagnostics(answer);
}
