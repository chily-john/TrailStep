import { CliCommandError, CliUsageError } from "../../command-contract/command-contract.js";
import {
  PIPE_REF_PREFIX,
  parsePipeReference,
  SAVED_FLOW_REF_PREFIX,
} from "../reference/reference.js";
import {
  compileSavedFlowComposition,
  listSavedFlows,
  loadSavedFlow,
  SAVED_FLOW_NAME_PATTERN,
  savedFlowDescriptorDigest,
  savedFlowInvalidError,
  validateSavedFlowDescriptor,
} from "../saved-flows/saved-flows.js";
import { WorkflowResolutionError } from "./resolution-error.js";
import type {
  ResolvedWorkflowReference,
  ResolveWorkflowReferenceOptions,
} from "./resolution-types.js";

type NestedResolver = (
  ref: string,
  options: ResolveWorkflowReferenceOptions,
  savedFlowStack: readonly string[],
) => Promise<ResolvedWorkflowReference | undefined>;

type RefSuggester = (
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
) => Promise<readonly string[]>;

const SAVED_FLOW_NOT_FOUND_HINT = "Run trailstep workflows to see available workflows.";
const MAX_SUGGESTIONS = 5;
const PIPE_DESCRIPTION_LIMIT = 4000;

export function isSavedFlowReference(rawRef: string): boolean {
  return rawRef.startsWith(SAVED_FLOW_REF_PREFIX);
}

export function isPipeReference(rawRef: string): boolean {
  return rawRef.startsWith(PIPE_REF_PREFIX);
}

export async function resolveSavedFlowReference(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
  savedFlowStack: readonly string[],
  resolveNested: NestedResolver,
  suggestRefs: RefSuggester,
): Promise<ResolvedWorkflowReference> {
  const rawName = rawRef.slice(SAVED_FLOW_REF_PREFIX.length);
  if (!SAVED_FLOW_NAME_PATTERN.test(rawName)) {
    throw savedFlowInvalidError(
      `Invalid saved flow reference "${rawRef}": expected flow://<name> where <name> matches ${SAVED_FLOW_NAME_PATTERN.source}.`,
      { reason: "malformed_saved_flow_ref", ref: rawRef },
    );
  }
  const name = rawName;
  assertNotSavedFlowCycle(savedFlowStack, name);

  const entry = await loadSavedFlow(options.projectRoot, name);
  if (entry === undefined) {
    throw await savedFlowNotFoundError(rawRef, name, options, suggestRefs);
  }

  const descriptor = entry.descriptor;
  const compositionId = `${SAVED_FLOW_REF_PREFIX}${name}`;
  const stepIdByRef = new Map<string, string>();
  for (const step of descriptor.steps) {
    if (!stepIdByRef.has(step.use)) {
      stepIdByRef.set(step.use, step.id);
    }
  }
  const nextStack = [...savedFlowStack, name];
  const compiled = await compileSavedFlowComposition({
    compositionId,
    descriptor,
    resolveStage: async (ref) => {
      const stepId = stepIdByRef.get(ref) ?? ref;
      const resolved = await resolveNestedStageRef(
        ref,
        stepId,
        options,
        nextStack,
        resolveNested,
        suggestRefs,
      );
      const nestedDescriptorDigest =
        resolved.workflowRef.kind === "saved-flow"
          ? await digestNestedSavedFlow(options, resolved.workflowRef.name)
          : undefined;
      return {
        id: resolved.id,
        workflow: resolved.workflow,
        ...(nestedDescriptorDigest === undefined ? {} : { nestedDescriptorDigest }),
      };
    },
  });

  return {
    id: compositionId,
    workflow: compiled.workflow,
    workflowRef: { kind: "saved-flow", name, exportName: name },
    composition: compiled.composition,
  };
}

export async function resolvePipeReference(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
  savedFlowStack: readonly string[],
  resolveNested: NestedResolver,
  suggestRefs: RefSuggester,
): Promise<ResolvedWorkflowReference> {
  const parsed = parsePipeReference(rawRef);
  if (!parsed.ok) {
    throw new CliCommandError("pipe_ref_invalid", `Invalid pipe reference: ${parsed.reason}.`, {
      details: { reason: parsed.reason, ref: rawRef },
    });
  }
  const segments = parsed.refs;
  const compositionId = rawRef;
  const stageByRef = new Map<
    string,
    {
      readonly id: string;
      readonly workflow: ResolvedWorkflowReference["workflow"];
      readonly nestedDescriptorDigest?: string;
    }
  >();

  for (const [index, segment] of segments.entries()) {
    const resolved = await resolveNestedStageRef(
      segment,
      `segment ${index + 1}`,
      options,
      savedFlowStack,
      resolveNested,
      suggestRefs,
    );
    if (stageByRef.has(segment)) {
      continue;
    }
    const nestedDescriptorDigest =
      resolved.workflowRef.kind === "saved-flow"
        ? await digestNestedSavedFlow(options, resolved.workflowRef.name)
        : undefined;
    stageByRef.set(segment, {
      id: resolved.id,
      workflow: resolved.workflow,
      ...(nestedDescriptorDigest === undefined ? {} : { nestedDescriptorDigest }),
    });
  }

  const rawDescription = `Composition of ${segments.length} stages: ${segments.join(" | ")}`;
  const description =
    rawDescription.length <= PIPE_DESCRIPTION_LIMIT
      ? rawDescription
      : `Composition of ${segments.length} stages`;
  const descriptor = validateSavedFlowDescriptor({
    schemaVersion: 1,
    description,
    steps: segments.map((use, index) => ({ id: `step-${index + 1}`, use })),
  });

  const compiled = await compileSavedFlowComposition({
    compositionId,
    descriptor,
    resolveStage: (ref) => {
      const resolved = stageByRef.get(ref);
      if (resolved === undefined) {
        throw new CliCommandError(
          "composition_ref_unresolved",
          `Pipe composition ${compositionId} could not resolve workflow ref ${ref}.`,
          { details: { ref } },
        );
      }
      return {
        id: resolved.id,
        workflow: resolved.workflow,
        ...(resolved.nestedDescriptorDigest === undefined
          ? {}
          : { nestedDescriptorDigest: resolved.nestedDescriptorDigest }),
      };
    },
  });

  return {
    id: compositionId,
    workflow: compiled.workflow,
    workflowRef: { kind: "pipe", refs: [...segments], exportName: "pipe" },
    composition: compiled.composition,
  };
}

function assertNotSavedFlowCycle(savedFlowStack: readonly string[], name: string): void {
  const start = savedFlowStack.indexOf(name);
  if (start === -1) {
    return;
  }
  const cycle = [...savedFlowStack.slice(start), name];
  throw new CliCommandError(
    "saved_flow_cycle",
    `Saved flow cycle detected: ${cycle.join(" -> ")}.`,
    {
      details: { cycle },
    },
  );
}

async function resolveNestedStageRef(
  ref: string,
  stepId: string,
  options: ResolveWorkflowReferenceOptions,
  savedFlowStack: readonly string[],
  resolveNested: NestedResolver,
  suggestRefs: RefSuggester,
): Promise<ResolvedWorkflowReference> {
  let resolved: ResolvedWorkflowReference | undefined;
  try {
    resolved = await resolveNested(ref, options, savedFlowStack);
  } catch (error) {
    if (error instanceof CliCommandError) {
      if (
        error.code === "saved_flow_cycle" ||
        error.code === "pipe_ref_invalid" ||
        error.code === "composition_ref_unresolved"
      ) {
        throw error;
      }
      if (error.code === "saved_flow_not_found" || error.code === "saved_flow_invalid") {
        const suggestions = await suggestionList(ref, options, suggestRefs);
        throw await compositionRefUnresolvedError(ref, stepId, suggestions, {
          code: error.code,
          message: error.message,
        });
      }
      throw error;
    }
    if (error instanceof WorkflowResolutionError || error instanceof CliUsageError) {
      const suggestions = await suggestionList(ref, options, suggestRefs);
      throw await compositionRefUnresolvedError(ref, stepId, suggestions, {
        code: "workflow_resolution_failed",
        message: error.message,
      });
    }
    throw error;
  }
  if (resolved === undefined) {
    const suggestions = await suggestionList(ref, options, suggestRefs);
    throw await compositionRefUnresolvedError(ref, stepId, suggestions);
  }
  return resolved;
}

async function compositionRefUnresolvedError(
  ref: string,
  stepId: string,
  suggestions: readonly string[],
  cause?: { readonly code: string; readonly message: string },
): Promise<CliCommandError> {
  const hint =
    suggestions.length > 0
      ? `Suggestions: ${suggestions.join(", ")}. ${SAVED_FLOW_NOT_FOUND_HINT}`
      : SAVED_FLOW_NOT_FOUND_HINT;
  const causeText = cause === undefined ? "" : ` (${cause.code}: ${cause.message})`;
  return new CliCommandError(
    "composition_ref_unresolved",
    `Composition stage ${stepId} could not resolve workflow ref ${ref}${causeText}. ${hint}`,
    {
      details: {
        ref,
        stepId,
        suggestions,
        ...(cause === undefined ? {} : { cause }),
      },
    },
  );
}

async function digestNestedSavedFlow(
  options: ResolveWorkflowReferenceOptions,
  name: string,
): Promise<string | undefined> {
  const nested = await loadSavedFlow(options.projectRoot, name);
  return nested === undefined ? undefined : savedFlowDescriptorDigest(nested.descriptor);
}

async function suggestionList(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
  suggestRefs: RefSuggester,
): Promise<readonly string[]> {
  const candidates = new Set<string>();
  try {
    for (const entry of await listSavedFlows(options.projectRoot)) {
      candidates.add(`${SAVED_FLOW_REF_PREFIX}${entry.name}`);
    }
  } catch {
    // Suggestion lookup is best-effort and must not mask the primary error.
  }
  try {
    for (const suggestion of await suggestRefs(rawRef, options)) {
      candidates.add(suggestion);
    }
  } catch {
    // Existing-ref suggestions are best-effort as well.
  }
  return [...candidates].sort(compareText).slice(0, MAX_SUGGESTIONS);
}

async function savedFlowNotFoundError(
  rawRef: string,
  name: string,
  options: ResolveWorkflowReferenceOptions,
  suggestRefs: RefSuggester,
): Promise<CliCommandError> {
  const suggestions = await suggestionList(rawRef, options, suggestRefs);
  const suggestionText = suggestions.length > 0 ? ` Suggestions: ${suggestions.join(", ")}.` : "";
  return new CliCommandError(
    "saved_flow_not_found",
    `Saved flow not found: ${rawRef}.${suggestionText} ${SAVED_FLOW_NOT_FOUND_HINT}`,
    { details: { name, suggestions, hint: SAVED_FLOW_NOT_FOUND_HINT } },
  );
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
