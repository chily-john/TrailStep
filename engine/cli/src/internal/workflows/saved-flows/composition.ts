import { createHash } from "node:crypto";

import type { authoring, PlainObject } from "@trailstep/core";
import {
  coerceScalarStrings,
  authoring as coreAuthoring,
  isPlainObject,
  TrailStepFailureError,
} from "@trailstep/core";

import { CliCommandError } from "../../command-contract/command-contract.js";
import {
  boundaryInputFailure,
  type WorkflowInputFailure,
  workflowInputFailure,
  workflowInputValidator,
} from "../../commands/input/input.js";
import { compositionStageOutputStatus, stageOutputStatusFailure } from "./composition-failure.js";
import { cloneMappingValue, resolveMapping } from "./mapping.js";
import type {
  CompiledComposition,
  CompiledCompositionStage,
  SavedFlowDescriptor,
  SavedFlowStepDescriptor,
} from "./saved-flow-types.js";

type Workflow = authoring.Workflow<PlainObject, PlainObject>;
type ProxyWorkflow = authoring.DefinedWorkflow<PlainObject, PlainObject>;

const { defineWorkflow, done, step, jsonSchema } = coreAuthoring;
const MAX_DIAGNOSTICS = 8;
const MAX_DIAGNOSTIC_TEXT = 240;
const MAX_MESSAGE_SUMMARY = 400;

export interface ResolvedCompositionStage {
  readonly id: string;
  readonly workflow: Workflow;
  /**
   * Canonical content digest of a nested saved-flow descriptor when this
   * stage resolved a `flow://` saved flow; folded into the stage identity so
   * editing the nested descriptor changes the compiled step graph.
   */
  readonly nestedDescriptorDigest?: string;
}

export type CompositionStageResolver = (
  ref: string,
) => Promise<ResolvedCompositionStage> | ResolvedCompositionStage;

export interface CompileSavedFlowCompositionOptions {
  readonly compositionId: string;
  readonly descriptor: SavedFlowDescriptor;
  readonly resolveStage: CompositionStageResolver;
}

export interface CompiledSavedFlowComposition {
  readonly workflow: Workflow;
  readonly composition: CompiledComposition;
}

interface StageRuntimeContext {
  readonly step: SavedFlowStepDescriptor;
  readonly resolved: ResolvedCompositionStage;
  readonly compiled: CompiledCompositionStage;
  readonly proxyWorkflow: ProxyWorkflow;
}

interface CompositionRuntime {
  readonly descriptor: SavedFlowDescriptor;
  readonly composition: CompiledComposition;
  readonly stageContexts: readonly StageRuntimeContext[];
  readonly outputStepId: string;
}

const runtimeByWorkflow = new WeakMap<Workflow, CompositionRuntime>();

export async function compileSavedFlowComposition(
  options: CompileSavedFlowCompositionOptions,
): Promise<CompiledSavedFlowComposition> {
  const { compositionId, descriptor, resolveStage } = options;
  const stageContexts: StageRuntimeContext[] = [];

  for (const stepDescriptor of descriptor.steps) {
    const resolved = await resolveStage(stepDescriptor.use);
    if (
      resolved === undefined ||
      resolved === null ||
      typeof resolved.id !== "string" ||
      resolved.workflow === undefined ||
      resolved.workflow === null
    ) {
      throw new CliCommandError(
        "composition_ref_unresolved",
        `Composition ${compositionId} stage ${stepDescriptor.id} could not resolve workflow ref ${stepDescriptor.use}.`,
        { details: { ref: stepDescriptor.use, stepId: stepDescriptor.id } },
      );
    }
    const digest = stageIdentityDigest(stepDescriptor, resolved);
    const boundaryStepId = `stage-${stepDescriptor.id}-${digest}-input`;
    const proxyWorkflowId = `${compositionId}#${stepDescriptor.id}@${digest}`;
    const compiled: CompiledCompositionStage = {
      stageId: stepDescriptor.id,
      ref: stepDescriptor.use,
      boundaryStepId,
      proxyWorkflowId,
      resolvedWorkflowId: resolved.id,
      digest,
    };
    stageContexts.push({
      step: stepDescriptor,
      resolved,
      compiled,
      proxyWorkflow: buildStageProxyWorkflow(proxyWorkflowId, resolved),
    });
  }

  const outputStepId = `composition-output-${outputMappingDigest(descriptor.output)}`;
  const composition: CompiledComposition = {
    compositionId,
    stages: stageContexts.map((context) => context.compiled),
  };
  const runtime: CompositionRuntime = {
    descriptor,
    composition,
    stageContexts,
    outputStepId,
  };

  const workflow = defineWorkflow<PlainObject, PlainObject>({
    id: compositionId,
    ...(descriptor.description.length > 0 ? { description: descriptor.description } : {}),
    ...(descriptor.inputSchema === undefined
      ? {}
      : { input: jsonSchema<PlainObject>(descriptor.inputSchema as Record<string, unknown>) }),
    start(input) {
      const compositionInput = input;
      const outputs: Record<string, PlainObject> = {};
      const outputStepFactory = step({ id: outputStepId }).do((finalOutput: PlainObject) => {
        const last = runtime.stageContexts[runtime.stageContexts.length - 1];
        if (last !== undefined) {
          const status = compositionStageOutputStatus(finalOutput);
          if (status !== undefined) {
            throw stageOutputStatusFailure({
              compositionId,
              stage: last.compiled,
              status,
              output: finalOutput,
            });
          }
        }
        const mappedOutput =
          descriptor.output === undefined
            ? (cloneMappingValue(finalOutput) as PlainObject)
            : resolveMapping(
                descriptor.output,
                { input: compositionInput, steps: outputs },
                { composition: compositionId, output: true },
              );
        return done(mappedOutput);
      });

      const buildBoundaryNode = (
        index: number,
        previousOutput: PlainObject,
      ): authoring.ContinuationResult<PlainObject> => {
        const context = runtime.stageContexts[index];
        if (context === undefined) {
          return outputStepFactory(previousOutput);
        }
        const boundaryStep: authoring.FluentStepFactory<PlainObject, PlainObject> = step({
          id: context.compiled.boundaryStepId,
        }).do((boundaryInput: PlainObject) => {
          if (index > 0) {
            const previousContext = runtime.stageContexts[index - 1];
            const status = compositionStageOutputStatus(boundaryInput);
            if (status !== undefined && previousContext !== undefined) {
              throw stageOutputStatusFailure({
                compositionId,
                stage: previousContext.compiled,
                status,
                output: boundaryInput,
              });
            }
          }
          const mappedInput = mappedStageInput(
            runtime,
            index,
            compositionInput,
            outputs,
            boundaryInput,
          );
          validateStageBoundary(compositionId, context, mappedInput);
          return context.proxyWorkflow(mappedInput).post((stageOutput: PlainObject) => {
            outputs[context.step.id] = stageOutput;
            if (index + 1 < runtime.stageContexts.length) {
              return buildBoundaryNode(index + 1, stageOutput);
            }
            return outputStepFactory(stageOutput);
          });
        });
        return boundaryStep(previousOutput);
      };

      return buildBoundaryNode(0, compositionInput);
    },
  });

  runtimeByWorkflow.set(workflow, runtime);
  return { workflow, composition };
}

/**
 * Pre-run static validation for a compiled composition: validates the
 * composition input with the existing coercing CLI contract (`validation_failed`)
 * and then validates the resolved stage-1 mapped input without scalar coercion
 * (`composition_boundary_invalid`). No run directory or file is created.
 * No-op for non-composition workflows so callers can invoke it uniformly.
 */
export function validateCompositionRunInput(workflow: Workflow, input: PlainObject): void {
  const runtime = runtimeByWorkflow.get(workflow);
  if (runtime === undefined) {
    return;
  }
  const inputFailure = workflowInputFailure(workflow, input);
  if (inputFailure !== undefined) {
    throw new CliCommandError("validation_failed", inputFailure.message, {
      details: inputFailure.details,
    });
  }
  const first = runtime.stageContexts[0];
  if (first === undefined) {
    return;
  }
  const validator = workflowInputValidator(workflow);
  const normalizedInput = (
    validator === undefined ? input : coerceScalarStrings(input, validator.jsonSchema)
  ) as PlainObject;
  try {
    const mappedInput = mappedStageInput(runtime, 0, normalizedInput, {});
    validateStageBoundary(runtime.composition.compositionId, first, mappedInput);
  } catch (error) {
    if (error instanceof TrailStepFailureError) {
      throw new CliCommandError(error.failure.code, error.failure.message, {
        ...(error.failure.details === undefined ? {} : { details: error.failure.details }),
      });
    }
    throw error;
  }
}

export function savedFlowDescriptorDigest(descriptor: SavedFlowDescriptor): string {
  return sha256Hex(canonicalJson(descriptor));
}

function stageIdentityDigest(
  stepDescriptor: SavedFlowStepDescriptor,
  resolved: ResolvedCompositionStage,
): string {
  const payload = {
    id: stepDescriptor.id,
    use: stepDescriptor.use,
    ...(stepDescriptor.input === undefined ? {} : { input: stepDescriptor.input }),
    resolvedWorkflowId: resolved.id,
    ...(resolved.nestedDescriptorDigest === undefined
      ? {}
      : { nestedDescriptorDigest: resolved.nestedDescriptorDigest }),
  };
  return sha256Hex(canonicalJson(payload)).slice(0, 8);
}

function outputMappingDigest(output: SavedFlowDescriptor["output"]): string {
  const payload = output === undefined ? { output: "omitted" } : { output };
  return sha256Hex(canonicalJson(payload)).slice(0, 8);
}

function buildStageProxyWorkflow(
  proxyWorkflowId: string,
  resolved: ResolvedCompositionStage,
): ProxyWorkflow {
  const original = resolved.workflow;
  return defineWorkflow<PlainObject, PlainObject>({
    id: proxyWorkflowId,
    ...(typeof original.description === "string" && original.description.length > 0
      ? { description: original.description }
      : {}),
    ...(original.input === undefined ? {} : { input: original.input }),
    ...(original.inputShape === undefined ? {} : { inputShape: original.inputShape }),
    ...(original.output === undefined ? {} : { output: original.output }),
    ...(original.outputShape === undefined ? {} : { outputShape: original.outputShape }),
    ...(original.agents === undefined ? {} : { agents: original.agents }),
    ...(original.retry === undefined ? {} : { retry: original.retry }),
    ...(original.timeout === undefined ? {} : { timeout: original.timeout }),
    start: (input) => original.start(input),
  });
}

function mappedStageInput(
  runtime: CompositionRuntime,
  index: number,
  compositionInput: PlainObject,
  outputs: Readonly<Record<string, PlainObject>>,
  previousOutput?: PlainObject,
): PlainObject {
  const context = runtime.stageContexts[index];
  if (context === undefined) {
    return {};
  }
  let candidate: unknown;
  if (context.step.input !== undefined) {
    candidate = resolveMapping(
      context.step.input,
      { input: compositionInput, steps: outputs },
      {
        composition: runtime.composition.compositionId,
        stepId: context.step.id,
      },
    );
  } else if (index === 0) {
    candidate = cloneMappingValue(compositionInput);
  } else {
    candidate = cloneMappingValue(
      previousOutput ?? outputs[runtime.stageContexts[index - 1]?.step.id ?? ""],
    );
  }
  if (!isPlainObject(candidate)) {
    throw new TrailStepFailureError({
      code: "composition_boundary_invalid",
      message: `Composition ${runtime.composition.compositionId} stage ${context.step.id} input must be a plain object.`,
      details: {
        composition: runtime.composition.compositionId,
        stepId: context.step.id,
        ref: context.step.use,
      },
    });
  }
  return candidate;
}

function validateStageBoundary(
  compositionId: string,
  context: StageRuntimeContext,
  mappedInput: PlainObject,
): void {
  const failure = boundaryInputFailure(context.resolved.workflow, mappedInput);
  if (failure === undefined) {
    return;
  }
  const bounded = boundaryValidationDetails(compositionId, context, failure);
  throw new TrailStepFailureError({
    code: "composition_boundary_invalid",
    message: bounded.message,
    details: bounded.details,
  });
}

function boundaryValidationDetails(
  compositionId: string,
  context: StageRuntimeContext,
  failure: WorkflowInputFailure,
): { readonly message: string; readonly details: Record<string, unknown> } {
  const raw = failure.details;
  const diagnostics = boundDiagnostics(raw.diagnostics);
  const inputSchema = isPlainObject(raw.inputSchema) ? raw.inputSchema : undefined;
  const exampleInput = isPlainObject(raw.exampleInput) ? raw.exampleInput : undefined;
  const summary = diagnostics
    ?.slice(0, 3)
    .map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`)
    .join("; ");
  const message = boundText(
    `Composition ${compositionId} stage ${context.step.id} (${context.step.use}) input failed schema validation: ${summary === undefined || summary.length === 0 ? "input does not match the stage input schema" : summary}`,
    MAX_MESSAGE_SUMMARY,
  );
  return {
    message,
    details: {
      composition: compositionId,
      stepId: context.step.id,
      ref: context.step.use,
      ...(diagnostics === undefined ? {} : { diagnostics }),
      ...(inputSchema === undefined ? {} : { inputSchema }),
      ...(exampleInput === undefined ? {} : { exampleInput }),
    },
  };
}

function boundDiagnostics(
  raw: unknown,
): readonly { readonly path: string; readonly message: string }[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  return raw.slice(0, MAX_DIAGNOSTICS).map((item) => {
    const record = isPlainObject(item) ? item : {};
    const path = typeof record.path === "string" ? boundText(record.path, 120) : "/";
    const message =
      typeof record.message === "string"
        ? boundText(record.message, MAX_DIAGNOSTIC_TEXT)
        : "is invalid";
    return { path, message };
  });
}

function boundText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    const entries = keys
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
