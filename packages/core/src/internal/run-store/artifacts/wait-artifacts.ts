/**
 * The single wait-request/wait-answer artifact seam.
 *
 * Wait requests are written atomically next to the answer they describe, and
 * answers are validated against the request's persisted outputSchema before a
 * single byte reaches disk. Both CLI and MCP answer adapters persist through
 * `persistWaitAnswer`; wait/replay phases share `readWaitRequest` /
 * `writeWaitRequest`. Containment uses `isSafeEvidenceArtifactPath` so an
 * event-supplied run-relative path can never escape the run directory.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isSafeEvidenceArtifactPath } from "../../../contracts/evidence/evidence.js";
import { errorMessage, isNodeError, isPlainObject, type PlainObject } from "../../../json/json.js";
import { jsonSchema } from "../../authoring/shape/shape.js";
import { atomicWriteJson } from "./json-store.js";

/** The validation-relevant view of a wait request artifact. */
export interface WaitRequestArtifact {
  readonly kind: "input" | "check";
  readonly outputSchema: Record<string, unknown>;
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
  request: Record<string, unknown>,
): Promise<void> {
  await atomicWriteJson(requestFile, request);
}

/**
 * Read a run-relative wait request artifact under `runDir`.
 *
 * The path must be a safe artifact-relative reference; unreadable or
 * schema-less requests are reported as invalid instead of being guessed at.
 */
export async function readWaitRequest(options: {
  readonly runDir: string;
  readonly requestFile: string;
}): Promise<WaitRequestReadResult> {
  const { runDir, requestFile } = options;
  if (!isSafeEvidenceArtifactPath(requestFile)) {
    return {
      status: "invalid",
      reason: "invalid-path",
      message: `Wait request path is outside the run directory: ${requestFile}`,
    };
  }

  const requestPath = join(runDir, ...requestFile.split("/"));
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

  return {
    status: "found",
    request: {
      kind: parsed.kind === "check" ? "check" : "input",
      outputSchema: parsed.outputSchema,
    },
  };
}

/**
 * Validate an answer against the wait's recorded outputSchema and persist it
 * atomically into the run's answer artifact.
 *
 * Rejection happens before any write: an unsafe answer path, a missing or
 * unreadable request, or a schema-invalid answer leaves the run directory
 * untouched.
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

  const answerPath = join(runDir, ...answerFile.split("/"));
  await atomicWriteJson(answerPath, answer);
  return { status: "persisted", answerFile, answerPath };
}

function validateAnswer(
  answer: unknown,
  outputSchema: Record<string, unknown>,
): readonly { readonly path: string; readonly message: string }[] {
  return jsonSchema<PlainObject>(outputSchema).diagnostics(answer);
}
