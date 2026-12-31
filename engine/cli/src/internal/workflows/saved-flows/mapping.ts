import { isPlainObject, type PlainObject, TrailStepFailureError } from "@trailstep/core";

import {
  compositionBoundaryFailureDetails,
  type SavedFlowMapping,
  savedFlowInvalidError,
} from "./saved-flow-types.js";

/**
 * Deterministic boundary-mapping grammar. No eval, JS, shell or templates:
 * every direct property value is either a `{ "$from": "<expression>" }`
 * reference or a literal deep-copied verbatim.
 */
export const SAVED_FLOW_REFERENCE_PATTERN =
  /^(?:input|steps\.[a-z0-9][a-z0-9_-]*)(?:(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[[0-9]+\]))*$/u;

const REFERENCE_OBJECT_KEY = "$from";
const MAX_DIAGNOSTIC_FIELD_TEXT = 240;

export type MappingPathSegment = string | number;

export type MappingReference =
  | { readonly kind: "input"; readonly path: readonly MappingPathSegment[] }
  | {
      readonly kind: "step";
      readonly stepId: string;
      readonly path: readonly MappingPathSegment[];
    };

export interface MappingSources {
  readonly input: PlainObject;
  readonly steps: Readonly<Record<string, PlainObject>>;
}

export interface MappingResolutionContext {
  readonly composition: string;
  readonly stepId?: string;
  readonly output?: boolean;
}

export interface MappingValidationContext {
  readonly basePath: string;
  readonly file?: string;
  readonly name?: string;
  readonly mode: "input" | "output";
  readonly stepIds: readonly string[];
  readonly stepIndex?: number;
  readonly selfStepId?: string;
}

function hasOwn(value: object, key: string): boolean {
  return Object.hasOwn(value, key);
}

function isReferenceCandidates(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && hasOwn(value, REFERENCE_OBJECT_KEY);
}

/**
 * Parses one `$from` expression. Returns undefined for any malformed
 * expression; callers turn that into a diagnostic or typed boundary error.
 */
export function parseMappingReference(expression: string): MappingReference | undefined {
  if (typeof expression !== "string" || !SAVED_FLOW_REFERENCE_PATTERN.test(expression)) {
    return undefined;
  }

  if (expression === "input") {
    return { kind: "input", path: [] };
  }
  if (expression.startsWith("input")) {
    return { kind: "input", path: parsePath(expression.slice("input".length)) };
  }
  if (expression.startsWith("steps.")) {
    const rest = expression.slice("steps.".length);
    const boundary = firstPathBoundary(rest);
    const stepId = boundary === -1 ? rest : rest.slice(0, boundary);
    const suffix = boundary === -1 ? "" : rest.slice(boundary);
    return { kind: "step", stepId, path: parsePath(suffix) };
  }
  return undefined;
}

function firstPathBoundary(value: string): number {
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "." || char === "[") {
      return index;
    }
  }
  return -1;
}

function parsePath(suffix: string): readonly MappingPathSegment[] {
  const segments: MappingPathSegment[] = [];
  let index = 0;
  while (index < suffix.length) {
    const char = suffix[index];
    if (char === ".") {
      const start = index + 1;
      let end = start;
      while (end < suffix.length && suffix[end] !== "." && suffix[end] !== "[") {
        end += 1;
      }
      segments.push(suffix.slice(start, end));
      index = end;
      continue;
    }
    if (char === "[") {
      const end = suffix.indexOf("]", index);
      if (end === -1) {
        return [];
      }
      segments.push(Number(suffix.slice(index + 1, end)));
      index = end + 1;
      continue;
    }
    return [];
  }
  return segments;
}

function mappingValuePath(basePath: string, field: string): string {
  return `${basePath}.${field}`;
}

function validateJsonLiteral(
  value: unknown,
  path: string,
  context: MappingValidationContext,
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => validateJsonLiteral(item, `${path}[${index}]`, context));
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = validateJsonLiteral(entry, `${path}.${key}`, context);
    }
    return copy;
  }
  throw savedFlowInvalidError(`Invalid saved flow descriptor at ${path}: expected a JSON value.`, {
    reason: "invalid_mapping_literal",
    path,
    ...(context.file === undefined ? {} : { file: context.file }),
  });
}

/**
 * Validates the boundary mapping's top-level object, reference syntax and
 * allowed step ordering for the step being validated. Returns a deep copy
 * with direct references kept as canonical `{ "$from": expression }` objects
 * and all literals copied verbatim (including nested literal `$from` keys).
 */
export function validateMapping(raw: unknown, context: MappingValidationContext): SavedFlowMapping {
  if (!isPlainObject(raw)) {
    throw savedFlowInvalidError(
      `Invalid saved flow descriptor at ${context.basePath}: mapping must be a JSON object.`,
      {
        reason: "invalid_mapping",
        path: context.basePath,
        ...(context.file === undefined ? {} : { file: context.file }),
      },
    );
  }

  const allowedEarlier = new Set(
    context.stepIndex === undefined ? context.stepIds : context.stepIds.slice(0, context.stepIndex),
  );
  const allStepIds = new Set(context.stepIds);
  const normalized: Record<string, unknown> = {};

  for (const [field, value] of Object.entries(raw)) {
    const valuePath = mappingValuePath(context.basePath, field);
    if (isReferenceCandidates(value)) {
      const keys = Object.keys(value);
      if (keys.length !== 1) {
        throw savedFlowInvalidError(
          `Invalid saved flow descriptor at ${valuePath}: a reference object may only contain "$from".`,
          {
            reason: "invalid_reference_object",
            path: valuePath,
            ...(context.file === undefined ? {} : { file: context.file }),
          },
        );
      }
      const expression = value[REFERENCE_OBJECT_KEY];
      if (typeof expression !== "string" || expression.length === 0) {
        throw savedFlowInvalidError(
          `Invalid saved flow descriptor at ${valuePath}: "$from" must be a non-empty string.`,
          {
            reason: "invalid_reference_expression",
            path: `${valuePath}.${REFERENCE_OBJECT_KEY}`,
            ...(context.file === undefined ? {} : { file: context.file }),
          },
        );
      }
      const reference = parseMappingReference(expression);
      if (reference === undefined) {
        throw savedFlowInvalidError(
          `Invalid saved flow descriptor at ${valuePath}: malformed "$from" expression "${expression}".`,
          {
            reason: "invalid_reference_expression",
            path: `${valuePath}.${REFERENCE_OBJECT_KEY}`,
            ...(context.file === undefined ? {} : { file: context.file }),
          },
        );
      }
      if (reference.kind === "step") {
        if (context.mode === "input" && reference.stepId === context.selfStepId) {
          throw savedFlowInvalidError(
            `Invalid saved flow descriptor at ${valuePath}: step "${context.selfStepId}" cannot reference itself.`,
            {
              reason: "self_reference",
              path: `${valuePath}.${REFERENCE_OBJECT_KEY}`,
              ...(context.file === undefined ? {} : { file: context.file }),
            },
          );
        }
        if (!allowedEarlier.has(reference.stepId)) {
          const reason =
            context.mode === "input" && allStepIds.has(reference.stepId)
              ? "forward_reference"
              : "unknown_step_reference";
          throw savedFlowInvalidError(
            `Invalid saved flow descriptor at ${valuePath}: ${context.mode === "input" && reason === "forward_reference" ? "forward reference" : "unknown step reference"} "${expression}".`,
            {
              reason,
              path: `${valuePath}.${REFERENCE_OBJECT_KEY}`,
              ...(context.file === undefined ? {} : { file: context.file }),
            },
          );
        }
      }
      normalized[field] = { [REFERENCE_OBJECT_KEY]: expression };
      continue;
    }
    normalized[field] = validateJsonLiteral(value, valuePath, context);
  }

  return normalized;
}

export function cloneMappingValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneMappingValue(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = cloneMappingValue(entry);
    }
    return copy as T;
  }
  return value;
}

/**
 * Resolves a validated mapping from composition input + prior stage outputs.
 * Whole values and literals are deep-copied; missing paths or wrong container
 * shapes throw a typed `composition_boundary_invalid` failure.
 */
export function resolveMapping(
  mapping: SavedFlowMapping,
  sources: MappingSources,
  context: MappingResolutionContext,
): PlainObject {
  const resolved: Record<string, unknown> = {};

  for (const [field, rawValue] of Object.entries(mapping)) {
    if (isReferenceCandidates(rawValue)) {
      const expression = rawValue[REFERENCE_OBJECT_KEY];
      if (typeof expression !== "string") {
        throw boundaryInvalidError(
          context,
          field,
          String(expression),
          `reference expression is not a string`,
        );
      }
      const reference = parseMappingReference(expression);
      if (reference === undefined) {
        throw boundaryInvalidError(context, field, expression, "malformed reference expression");
      }
      resolved[field] = resolveReference(reference, expression, sources, context, field);
      continue;
    }
    resolved[field] = cloneMappingValue(rawValue);
  }

  return resolved;
}

function resolveReference(
  reference: MappingReference,
  expression: string,
  sources: MappingSources,
  context: MappingResolutionContext,
  field: string,
): unknown {
  if (reference.kind === "input") {
    return resolvePath(
      sources.input,
      reference.path,
      expression,
      context,
      field,
      "composition input",
    );
  }
  if (!hasOwn(sources.steps, reference.stepId)) {
    throw boundaryInvalidError(
      context,
      field,
      expression,
      `step "${reference.stepId}" has no recorded output`,
    );
  }
  const output = sources.steps[reference.stepId];
  return resolvePath(
    output,
    reference.path,
    expression,
    context,
    field,
    `step "${reference.stepId}" output`,
  );
}

function resolvePath(
  root: unknown,
  path: readonly MappingPathSegment[],
  expression: string,
  context: MappingResolutionContext,
  field: string,
  rootLabel: string,
): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (typeof segment === "number") {
      if (!Array.isArray(current)) {
        throw boundaryInvalidError(
          context,
          field,
          expression,
          `${rootLabel} is not an array at index [${segment}]`,
        );
      }
      if (segment < 0 || segment >= current.length || !(segment in current)) {
        throw boundaryInvalidError(
          context,
          field,
          expression,
          `${rootLabel} has no index [${segment}]`,
        );
      }
      current = current[segment];
      continue;
    }
    if (!isPlainObject(current)) {
      throw boundaryInvalidError(
        context,
        field,
        expression,
        `${rootLabel} is not an object at "${segment}"`,
      );
    }
    if (!hasOwn(current, segment) || current[segment] === undefined) {
      throw boundaryInvalidError(
        context,
        field,
        expression,
        `${rootLabel} has no field "${segment}"`,
      );
    }
    current = current[segment];
  }
  return cloneMappingValue(current);
}

function boundaryInvalidError(
  context: MappingResolutionContext,
  field: string,
  expression: string,
  reason: string,
): TrailStepFailureError {
  const boundedField = boundText(field, MAX_DIAGNOSTIC_FIELD_TEXT);
  const boundedExpression = boundText(expression, MAX_DIAGNOSTIC_FIELD_TEXT);
  const stage = context.stepId === undefined ? "" : ` stage ${context.stepId}`;
  const kind = context.output === true ? "output" : "input";
  return new TrailStepFailureError({
    code: "composition_boundary_invalid",
    message: boundText(
      `Composition ${context.composition}${stage} ${kind} boundary mapping failed at field "${boundedField}" ($from ${boundedExpression}): ${reason}.`,
      600,
    ),
    details: compositionBoundaryFailureDetails({
      composition: context.composition,
      ...(context.stepId === undefined ? {} : { stepId: context.stepId }),
      field: boundedField,
      from: boundedExpression,
      ...(context.output === true ? { output: true } : {}),
    }),
  });
}

function boundText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}
