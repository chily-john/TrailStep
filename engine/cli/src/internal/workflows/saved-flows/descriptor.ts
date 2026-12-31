import { authoring, isPlainObject } from "@trailstep/core";

import { CliCommandError } from "../../command-contract/command-contract.js";
import { validateMapping } from "./mapping.js";
import {
  SAVED_FLOW_MAX_DESCRIPTION_LENGTH,
  SAVED_FLOW_MAX_STEPS,
  SAVED_FLOW_NAME_PATTERN,
  SAVED_FLOW_STEP_ID_PATTERN,
  type SavedFlowDescriptor,
  type SavedFlowMapping,
  type SavedFlowStepDescriptor,
  savedFlowInvalidError,
} from "./saved-flow-types.js";

const TOP_LEVEL_FIELDS = new Set([
  "schemaVersion",
  "description",
  "inputSchema",
  "steps",
  "output",
]);
const STEP_FIELDS = new Set(["id", "use", "input"]);
const PIPE_REF_PREFIX = "pipe://";

export interface SavedFlowDescriptorContext {
  readonly name?: string;
  readonly filePath?: string;
}

function hasOwn(value: object, key: string): boolean {
  return Object.hasOwn(value, key);
}

/** Validates the safe saved-flow name before any filesystem access. */
export function assertSafeSavedFlowName(
  name: unknown,
  context: SavedFlowDescriptorContext = {},
): string {
  if (typeof name !== "string" || !SAVED_FLOW_NAME_PATTERN.test(name)) {
    throw savedFlowInvalidError(
      `Invalid saved flow name "${String(name)}": names must match ${SAVED_FLOW_NAME_PATTERN.source}.`,
      {
        reason: "invalid_saved_flow_name",
        ...(typeof name === "string" ? { name } : {}),
        ...(context.filePath === undefined ? {} : { file: context.filePath }),
      },
    );
  }
  return name;
}

export function parseSavedFlowDescriptor(
  text: string,
  context: SavedFlowDescriptorContext = {},
): SavedFlowDescriptor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw savedFlowInvalidError(
      `Saved flow descriptor${context.filePath === undefined ? "" : ` at ${context.filePath}`} is not valid JSON: ${message}`,
      {
        reason: "malformed_json",
        ...(context.filePath === undefined ? {} : { file: context.filePath }),
        ...(context.name === undefined ? {} : { name: context.name }),
      },
    );
  }
  return validateSavedFlowDescriptor(parsed, context);
}

export function validateSavedFlowDescriptor(
  raw: unknown,
  context: SavedFlowDescriptorContext = {},
): SavedFlowDescriptor {
  const base = {
    ...(context.filePath === undefined ? {} : { file: context.filePath }),
    ...(context.name === undefined ? {} : { name: context.name }),
  };
  const invalid = (
    reason: string,
    path: string,
    message: string,
    extra: Record<string, unknown> = {},
  ) =>
    savedFlowInvalidError(`Invalid saved flow descriptor at ${path}: ${message}`, {
      reason,
      path,
      ...base,
      ...extra,
    });

  if (!isPlainObject(raw)) {
    throw invalid("non_object_root", "$", "descriptor must be a JSON object.");
  }

  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.has(key)) {
      throw invalid("unknown_field", key, `unknown field "${key}".`);
    }
  }

  if (!hasOwn(raw, "schemaVersion")) {
    throw invalid("missing_schema_version", "schemaVersion", "schemaVersion is required.");
  }
  if (raw.schemaVersion !== 1) {
    throw invalid(
      "unsupported_schema_version",
      "schemaVersion",
      "schemaVersion must be the number 1.",
    );
  }

  let description = "";
  if (hasOwn(raw, "description")) {
    const value = raw.description;
    if (
      typeof value !== "string" ||
      value.trim().length === 0 ||
      value.trim().length > SAVED_FLOW_MAX_DESCRIPTION_LENGTH
    ) {
      throw invalid(
        "invalid_description",
        "description",
        `description must be a non-empty string up to ${SAVED_FLOW_MAX_DESCRIPTION_LENGTH} characters.`,
      );
    }
    description = value.trim();
  }

  let inputSchema: SavedFlowMapping | undefined;
  if (hasOwn(raw, "inputSchema")) {
    if (!isPlainObject(raw.inputSchema)) {
      throw invalid(
        "invalid_input_schema",
        "inputSchema",
        "inputSchema must be a plain JSON object.",
      );
    }
    try {
      authoring.jsonSchema<Record<string, unknown>>(raw.inputSchema);
    } catch (error) {
      throw invalid(
        "invalid_input_schema",
        "inputSchema",
        `inputSchema does not compile: ${error instanceof Error ? error.message : String(error)}`,
        {
          diagnostics: [
            {
              path: "inputSchema",
              message: error instanceof Error ? error.message : String(error),
            },
          ],
        },
      );
    }
    inputSchema = cloneJsonObject(raw.inputSchema);
  }

  if (!hasOwn(raw, "steps") || !Array.isArray(raw.steps)) {
    throw invalid("invalid_steps", "steps", "steps must be an array.");
  }
  if (raw.steps.length === 0) {
    throw invalid("empty_steps", "steps", "steps must contain at least one step.");
  }
  if (raw.steps.length > SAVED_FLOW_MAX_STEPS) {
    throw invalid(
      "too_many_steps",
      "steps",
      `steps must contain at most ${SAVED_FLOW_MAX_STEPS} steps.`,
    );
  }

  const stepIds: string[] = [];
  const rawSteps = raw.steps;
  for (let index = 0; index < rawSteps.length; index += 1) {
    const stepPath = `steps[${index}]`;
    const value = rawSteps[index];
    if (!isPlainObject(value)) {
      throw invalid("invalid_step", stepPath, "step must be a plain JSON object.");
    }
    for (const key of Object.keys(value)) {
      if (!STEP_FIELDS.has(key)) {
        throw invalid("unknown_field", `${stepPath}.${key}`, `unknown step field "${key}".`);
      }
    }
    if (
      !hasOwn(value, "id") ||
      typeof value.id !== "string" ||
      !SAVED_FLOW_STEP_ID_PATTERN.test(value.id)
    ) {
      throw invalid(
        "invalid_step_id",
        `${stepPath}.id`,
        `step id must match ${SAVED_FLOW_STEP_ID_PATTERN.source}.`,
      );
    }
    if (stepIds.includes(value.id)) {
      throw invalid("duplicate_step_id", `${stepPath}.id`, `duplicate step id "${value.id}".`);
    }
    stepIds.push(value.id);

    if (!hasOwn(value, "use") || typeof value.use !== "string" || value.use.trim().length === 0) {
      throw invalid("invalid_step_use", `${stepPath}.use`, "use must be a non-empty workflow ref.");
    }
    const use = value.use.trim();
    if (use.startsWith(PIPE_REF_PREFIX)) {
      throw invalid(
        "pipe_ref_in_use",
        `${stepPath}.use`,
        "pipe:// refs are not allowed inside a saved flow descriptor.",
      );
    }
  }

  const steps: SavedFlowStepDescriptor[] = [];
  for (let index = 0; index < rawSteps.length; index += 1) {
    const value = rawSteps[index] as Record<string, unknown>;
    const id = value.id as string;
    const use = (value.use as string).trim();
    let input: SavedFlowMapping | undefined;
    if (hasOwn(value, "input")) {
      input = validateMapping(value.input, {
        basePath: `steps[${index}].input`,
        ...base,
        mode: "input",
        stepIds,
        stepIndex: index,
        selfStepId: id,
      });
    }
    steps.push({
      id,
      use,
      ...(input === undefined ? {} : { input }),
    });
  }

  let output: SavedFlowMapping | undefined;
  if (hasOwn(raw, "output")) {
    output = validateMapping(raw.output, {
      basePath: "output",
      ...base,
      mode: "output",
      stepIds,
    });
  }

  return {
    schemaVersion: 1,
    description,
    ...(inputSchema === undefined ? {} : { inputSchema }),
    steps,
    ...(output === undefined ? {} : { output }),
  };
}

/**
 * Static cycle detection over saved-flow descriptors: a saved flow whose steps
 * reference `flow://<name>` edges must not form a self or multi-node cycle.
 * Only descriptor files are consulted (never package/direct workflow refs), so
 * catalog listing remains cheap and deterministic. Missing targets are not
 * cycles; resolution reports them when the flow is actually resolved.
 */
export function assertNoSavedFlowCycles(
  descriptors: ReadonlyMap<string, SavedFlowDescriptor>,
): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (name: string): void => {
    if (visited.has(name)) {
      return;
    }
    if (visiting.has(name)) {
      const start = stack.indexOf(name);
      const cycle = [...stack.slice(start), name];
      throw new CliCommandError(
        "saved_flow_cycle",
        `Saved flow cycle detected: ${cycle.join(" -> ")}.`,
        { details: { cycle } },
      );
    }
    visiting.add(name);
    stack.push(name);
    const descriptor = descriptors.get(name);
    if (descriptor !== undefined) {
      for (const step of descriptor.steps) {
        if (!step.use.startsWith("flow://")) {
          continue;
        }
        const child = step.use.slice("flow://".length);
        if (!SAVED_FLOW_NAME_PATTERN.test(child) || !descriptors.has(child)) {
          continue;
        }
        visit(child);
      }
    }
    stack.pop();
    visiting.delete(name);
    visited.add(name);
  };

  for (const name of [...descriptors.keys()].sort()) {
    visit(name);
  }
}

function cloneJsonObject(value: Record<string, unknown>): Record<string, unknown> {
  return cloneJsonValue(value) as Record<string, unknown>;
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue);
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = cloneJsonValue(entry);
    }
    return copy;
  }
  return value;
}
