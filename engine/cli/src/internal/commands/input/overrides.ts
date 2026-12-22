import { type authoring, isPlainObject, normalizeShape, type PlainObject } from "@trailstep/core";
import type { InputOverride } from "./input.types.js";
import { CliInputError } from "./load-input.js";

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

export function applyInputOverrides(
  baseInput: PlainObject,
  overrides: readonly InputOverride[] = [],
  workflow?: Workflow,
): PlainObject {
  if (overrides.length === 0) {
    return baseInput;
  }

  const input = structuredClone(baseInput) as PlainObject;
  const rootSchema = workflowInputSchema(workflow);
  for (const override of overrides) {
    setInputPath(
      input,
      override.path,
      parseInputOverrideValue(override.rawValue, {
        schema: schemaForPath(rootSchema, override.path),
        preferLooseJson: override.kind === "set",
        source: override.source,
      }),
    );
  }

  return input;
}

export function workflowInputValidator(workflow?: Workflow): authoring.Schema | undefined {
  if (!workflow) {
    return undefined;
  }

  const inputShape = workflow.inputShape;
  if (inputShape !== undefined) {
    try {
      return normalizeShape(inputShape);
    } catch (error) {
      throw invalidWorkflowInputSchemaError(workflow, "inputShape", error);
    }
  }
  if (workflow.input === undefined) {
    return undefined;
  }
  try {
    return normalizeShape(workflow.input);
  } catch (error) {
    throw invalidWorkflowInputSchemaError(workflow, "input", error);
  }
}

function invalidWorkflowInputSchemaError(
  workflow: Workflow,
  field: "input" | "inputShape",
  error: unknown,
): CliInputError {
  const reason = error instanceof Error ? error.message : String(error);
  return new CliInputError(
    `Workflow ${workflow.id} has an invalid input schema (${field}): ${reason}`,
    {
      code: "invalid_workflow_schema",
      details: { workflowId: workflow.id, field },
    },
  );
}

function workflowInputSchema(workflow?: Workflow): Record<string, unknown> | undefined {
  return workflowInputValidator(workflow)?.jsonSchema;
}

/** The example input template for a workflow's declared schema (one shared home). */
export function inputTemplateForWorkflow(workflow?: Workflow): Record<string, unknown> {
  const schema = workflowInputSchema(workflow);
  const template = templateForSchema(schema);
  return isPlainObject(template) ? template : {};
}

function templateForSchema(schema: Record<string, unknown> | undefined): unknown {
  if (!schema) {
    return {};
  }

  if ("default" in schema) {
    return structuredClone(schema.default);
  }

  const enumValues = schema.enum;
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    return structuredClone(enumValues[0]);
  }

  const type = selectSchemaType(schema);
  if (type === "object") {
    const properties = schema.properties;
    if (!isPlainObject(properties)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(properties).map(([key, propertySchema]) => [
        key,
        isPlainObject(propertySchema) ? templateForSchema(propertySchema) : null,
      ]),
    );
  }

  if (type === "array") {
    return [];
  }

  if (type === "boolean") {
    return false;
  }

  if (type === "number" || type === "integer") {
    return 0;
  }

  if (type === "string") {
    return "";
  }

  return null;
}

function setInputPath(target: PlainObject, rawPath: string, value: unknown): void {
  const segments = rawPath.split(".");
  if (segments.length === 0 || segments.some((segment) => segment.length === 0)) {
    throw new CliInputError(`Invalid input path: ${rawPath}`);
  }

  let current: Record<string, unknown> = target;
  for (const [index, segment] of segments.entries()) {
    if (index === segments.length - 1) {
      current[segment] = value;
      return;
    }

    const existing = current[segment];
    if (existing === undefined) {
      const next: Record<string, unknown> = {};
      current[segment] = next;
      current = next;
      continue;
    }

    if (!isPlainObject(existing)) {
      throw new CliInputError(
        `Unable to set ${rawPath}: ${segments.slice(0, index + 1).join(".")} is not an object.`,
      );
    }

    current = existing;
  }
}

function parseInputOverrideValue(
  rawValue: string,
  options: {
    readonly schema?: Record<string, unknown>;
    readonly preferLooseJson: boolean;
    readonly source: string;
  },
): unknown {
  const type = selectSchemaType(options.schema);
  if (type === "string") {
    return rawValue;
  }

  if (type === "boolean") {
    if (rawValue === "true") return true;
    if (rawValue === "false") return false;
    throw new CliInputError(`${options.source} expects a boolean value (true or false).`);
  }

  if (type === "number" || type === "integer") {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || (type === "integer" && !Number.isInteger(parsed))) {
      throw new CliInputError(`${options.source} expects a ${type} value.`);
    }
    return parsed;
  }

  if (type === "object" || type === "array") {
    return parseJsonValue(rawValue, `${options.source} expects JSON ${type} input.`);
  }

  if (options.preferLooseJson) {
    return parseLooseJsonValue(rawValue);
  }

  return rawValue;
}

function selectSchemaType(schema: Record<string, unknown> | undefined): string | undefined {
  const rawType = schema?.type;
  if (typeof rawType === "string") {
    return rawType;
  }
  if (Array.isArray(rawType)) {
    return rawType.find((value): value is string => typeof value === "string" && value !== "null");
  }
  return undefined;
}

function schemaForPath(
  rootSchema: Record<string, unknown> | undefined,
  rawPath: string,
): Record<string, unknown> | undefined {
  let schema = rootSchema;
  for (const segment of rawPath.split(".")) {
    if (!schema) {
      return undefined;
    }
    const properties = schema.properties;
    if (!isPlainObject(properties)) {
      return undefined;
    }
    const next = properties[segment];
    if (!isPlainObject(next)) {
      return undefined;
    }
    schema = next;
  }
  return schema;
}

function parseLooseJsonValue(rawValue: string): unknown {
  if (rawValue === "true") return true;
  if (rawValue === "false") return false;
  if (rawValue === "null") return null;
  if (rawValue.trim().startsWith("{") || rawValue.trim().startsWith("[")) {
    return parseJsonValue(rawValue, "Invalid JSON supplied to --set.");
  }
  const numeric = Number(rawValue);
  if (rawValue.trim() !== "" && Number.isFinite(numeric)) {
    return numeric;
  }
  return rawValue;
}

function parseJsonValue(rawValue: string, message: string): unknown {
  try {
    return JSON.parse(rawValue) as unknown;
  } catch (error) {
    throw new CliInputError(message, { cause: error });
  }
}
