import type { authoring, PlainObject } from "@trailstep/core";

import {
  type CliCommand,
  type CliCommandContext,
  CliCommandError,
} from "../../../command-contract/command-contract.js";
import {
  encodePipeReference,
  SAVED_FLOW_REF_PREFIX,
} from "../../../workflows/reference/reference.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import {
  assertSafeSavedFlowName,
  assertSavedFlowSaveCycleFree,
  loadSavedFlow,
  SAVED_FLOW_MAX_DESCRIPTION_LENGTH,
  savedFlowExistsError,
  saveSavedFlow,
  validateCompositionRunInput,
  validateSavedFlowDescriptor,
} from "../../../workflows/saved-flows/saved-flows.js";
import { applyInputOverrides, loadJsonInput, workflowInputFailure } from "../../input/input.js";
import { executeWorkflowRun, prepareRunEnvironment, type RunEnvironment } from "../run/run.js";
import { type PipeCommandArgs, parsePipeInvocation } from "./parse-pipe-args.js";

type Workflow = authoring.Workflow<PlainObject, PlainObject>;

const PIPE_DESCRIPTION_LIMIT = SAVED_FLOW_MAX_DESCRIPTION_LENGTH;

export const pipeCommand: CliCommand<PipeCommandArgs> = {
  name: "pipe",
  parseArgs(argv: readonly string[]): PipeCommandArgs {
    return parsePipeInvocation(argv);
  },
  async run(args: PipeCommandArgs, context: CliCommandContext): Promise<number> {
    const machine = args.json === true;
    const environment = await prepareRunEnvironment(context, { machine });
    const saveName = args.save === undefined ? undefined : assertSafeSavedFlowName(args.save);

    const descriptor =
      saveName === undefined
        ? undefined
        : validateSavedFlowDescriptor(pipeDescriptor(args.refs), { name: saveName });
    if (saveName !== undefined && descriptor !== undefined) {
      await assertSavedFlowSaveCycleFree(environment.projectRoot, saveName, descriptor);
      if (args.force !== true) {
        const existing = await loadSavedFlow(environment.projectRoot, saveName);
        if (existing !== undefined) {
          throw savedFlowExistsError(saveName, existing.path);
        }
      }
    }

    const canonicalPipeRef = encodePipeReference(args.refs);
    const resolvedPipe = await resolvePipeWorkflow(canonicalPipeRef, environment);
    const input = await loadAndValidatePipeInput(args, context, resolvedPipe.workflow as Workflow);

    if (saveName !== undefined && descriptor !== undefined) {
      const saved = await saveSavedFlow(
        environment.projectRoot,
        saveName,
        descriptor,
        args.force === true ? { force: true } : {},
      );
      const savedRef = `${SAVED_FLOW_REF_PREFIX}${saveName}`;
      const resolvedSaved = await resolveWorkflowReference(savedRef, environment.resolveOptions);
      if (resolvedSaved === undefined) {
        throw new CliCommandError(
          "saved_flow_invalid",
          `Saved flow ${savedRef} could not be resolved after saving.`,
          { details: { reason: "saved_flow_unresolvable", name: saveName, path: saved.path } },
        );
      }
      return executeWorkflowRun({
        context,
        machine,
        environment,
        workflowRef: savedRef,
        resolvedWorkflow: resolvedSaved,
        resolvedInput: input,
        machineExtras: { savedFlow: { name: saved.name, path: saved.path } },
      });
    }

    return executeWorkflowRun({
      context,
      machine,
      environment,
      workflowRef: canonicalPipeRef,
      resolvedWorkflow: resolvedPipe,
      resolvedInput: input,
    });
  },
};

function pipeDescriptor(refs: readonly string[]): Record<string, unknown> {
  const rawDescription = `Composition of ${refs.length} stages: ${refs.join(" | ")}`;
  const description =
    rawDescription.length <= PIPE_DESCRIPTION_LIMIT
      ? rawDescription
      : `Composition of ${refs.length} stages`;
  return {
    schemaVersion: 1,
    description,
    steps: refs.map((use, index) => ({ id: `step-${index + 1}`, use })),
  };
}

async function resolvePipeWorkflow(canonicalPipeRef: string, environment: RunEnvironment) {
  const resolved = await resolveWorkflowReference(canonicalPipeRef, environment.resolveOptions);
  if (resolved === undefined) {
    throw new CliCommandError(
      "composition_ref_unresolved",
      `Pipe composition ${canonicalPipeRef} could not be resolved.`,
      { details: { ref: canonicalPipeRef } },
    );
  }
  return resolved;
}

async function loadAndValidatePipeInput(
  args: PipeCommandArgs,
  context: CliCommandContext,
  workflow: Workflow,
): Promise<PlainObject> {
  const baseInput = await loadJsonInput(args.input, context.cwd);
  const input = applyInputOverrides(baseInput, args.inputOverrides, workflow);
  const inputFailure = workflowInputFailure(workflow, input);
  if (inputFailure !== undefined) {
    throw new CliCommandError("validation_failed", inputFailure.message, {
      details: inputFailure.details,
    });
  }
  validateCompositionRunInput(workflow, input);
  return input;
}
