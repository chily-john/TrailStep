import { resolve } from "node:path";

import { isDirectWorkflowFileReference } from "@trailstep/core";

import { CliUsageError } from "../../command-contract/command-contract.js";
import type { BundleWorkflowReference, WorkflowReference } from "./workflow-reference.types.js";

export { isDirectWorkflowFileReference };

/**
 * Resolves the path part of a local workflow source (relative/absolute path,
 * optionally followed by `#exportName`) against the invocation cwd while
 * preserving the export suffix. Non-local sources are returned unchanged.
 */
export function resolveLocalWorkflowSourceRef(source: string, cwd: string): string {
  if (!isDirectWorkflowFileReference(source)) {
    return source;
  }

  const hashIndex = source.lastIndexOf("#");
  const pathRef = hashIndex > 0 ? source.slice(0, hashIndex) : source;
  const exportSuffix = hashIndex > 0 ? source.slice(hashIndex) : "";
  return `${resolve(cwd, pathRef)}${exportSuffix}`;
}
export type {
  BundleWorkflowReference,
  PipeWorkflowReference,
  SavedFlowWorkflowReference,
  WorkflowReference,
} from "./workflow-reference.types.js";

export const SAVED_FLOW_REF_PREFIX = "flow://";
export const PIPE_REF_PREFIX = "pipe://";
export const PIPE_REF_MAX_SEGMENTS = 64;
const PIPE_REF_MAX_SEGMENT_LENGTH = 2048;

export type ParsedPipeReference =
  | { readonly ok: true; readonly refs: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** Canonical `pipe://<base64url>` ref for already-trimmed workflow ref segments. */
export function encodePipeReference(refs: readonly string[]): string {
  const payload = Buffer.from(JSON.stringify([...refs]), "utf8").toString("base64url");
  return `${PIPE_REF_PREFIX}${payload}`;
}

/**
 * Decodes and validates a `pipe://<base64url>` ref. The payload must be a
 * canonical base64url encoding of a bounded JSON array of non-empty trimmed
 * workflow ref strings.
 */
export function parsePipeReference(raw: string): ParsedPipeReference {
  if (!raw.startsWith(PIPE_REF_PREFIX)) {
    return { ok: false, reason: "missing_pipe_prefix" };
  }
  const payload = raw.slice(PIPE_REF_PREFIX.length);
  if (payload.length === 0 || !/^[A-Za-z0-9_-]+$/u.test(payload)) {
    return { ok: false, reason: "malformed_pipe_ref" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
  } catch {
    return { ok: false, reason: "invalid_json_payload" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, reason: "invalid_pipe_payload" };
  }
  if (parsed.length === 0 || parsed.length > PIPE_REF_MAX_SEGMENTS) {
    return { ok: false, reason: "invalid_pipe_segment_count" };
  }

  const segments: string[] = [];
  for (const value of parsed) {
    if (typeof value !== "string") {
      return { ok: false, reason: "invalid_pipe_segment" };
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > PIPE_REF_MAX_SEGMENT_LENGTH) {
      return { ok: false, reason: "invalid_pipe_segment" };
    }
    segments.push(trimmed);
  }
  if (encodePipeReference(segments) !== raw) {
    return { ok: false, reason: "non_canonical_pipe_ref" };
  }
  return { ok: true, refs: segments };
}

export function parseWorkflowId(workflowId: string): WorkflowReference {
  const bundleRef = parseBundleWorkflowId(workflowId);
  if (bundleRef) {
    return bundleRef;
  }

  const separatorIndex = workflowId.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex === workflowId.length - 1) {
    throw new CliUsageError(
      "Workflow id must include either package:workflowExport or package-or-path#workflowName.",
    );
  }
  return {
    kind: "legacy-package-export",
    packageName: workflowId.slice(0, separatorIndex),
    exportName: workflowId.slice(separatorIndex + 1),
  };
}

export function parseBundleWorkflowId(workflowId: string): BundleWorkflowReference | undefined {
  const separatorIndex = workflowId.lastIndexOf("#");
  if (separatorIndex === -1) {
    return undefined;
  }

  if (separatorIndex <= 0 || separatorIndex === workflowId.length - 1) {
    throw new CliUsageError(
      "Bundle workflow refs must use package-or-path#workflowName with both parts present.",
    );
  }

  const packageName = workflowId.slice(0, separatorIndex);
  const workflowName = workflowId.slice(separatorIndex + 1);
  return {
    kind: "bundle",
    packageName,
    workflowName,
    exportName: workflowName,
  };
}
