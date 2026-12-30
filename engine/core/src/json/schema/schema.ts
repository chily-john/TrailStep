import { isPlainObject, type PlainObject } from "../guards/guards.js";
import { compileSchema } from "./ajv-schema.js";
import { sampleForPattern } from "./schema-example-pattern.js";
import {
  cloneValue,
  combineCandidateSets,
  dedupe,
  MAX_CANDIDATES,
  stableKey,
} from "./schema-example-values.js";

export type { CompiledJsonSchema, JsonSchemaDiagnostic } from "./ajv-schema.js";
export { compileSchema } from "./ajv-schema.js";

/**
 * Rank-0 schema example generation.
 *
 * Produces the minimal plain-object value that satisfies a JSON schema:
 * required object properties are included recursively, optional properties are
 * omitted at every level (including schema-defaulted optional properties), and
 * primitive/array values honor const, enum, bounds and simple constraints. The
 * candidate is validated through the shared `compileSchema` validator; when no
 * valid plain-object candidate can be produced the helper returns `undefined`
 * so callers fail closed instead of emitting an invalid example.
 */

const MAX_DEPTH = 12;

/** Returns a schema-valid minimal plain-object example, or undefined. */
export function schemaExampleForSchema(schema?: Record<string, unknown>): PlainObject | undefined {
  if (schema === undefined || !isPlainObject(schema)) {
    return undefined;
  }

  let compiled: ReturnType<typeof compileSchema>;
  try {
    compiled = compileSchema(schema);
  } catch {
    return undefined;
  }

  for (const candidate of candidatesFor(schema, 0)) {
    if (isPlainObject(candidate) && compiled.diagnostics(candidate).length === 0) {
      return candidate;
    }
  }

  return undefined;
}

function candidatesFor(schema: unknown, depth: number): unknown[] {
  if (schema === false) {
    return [];
  }
  if (schema === true) {
    return [{}];
  }
  if (!isPlainObject(schema) || depth > MAX_DEPTH) {
    return [];
  }

  const baseSchema: PlainObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key !== "allOf" && key !== "oneOf" && key !== "anyOf") {
      baseSchema[key] = value;
    }
  }

  const baseCandidates = hasBaseContent(baseSchema)
    ? buildBaseCandidates(baseSchema, depth)
    : undefined;
  const allOf = Array.isArray(schema.allOf) ? schema.allOf : undefined;
  const alternatives = [
    ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
    ...(Array.isArray(schema.anyOf) ? schema.anyOf : []),
  ];

  if (baseCandidates === undefined && !allOf && alternatives.length === 0) {
    return [{}, null, false, 0, ""];
  }

  let results: unknown[] | undefined = baseCandidates;

  if (allOf) {
    for (const subSchema of allOf) {
      const branchCandidates = candidatesFor(subSchema, depth + 1);
      results =
        results === undefined ? branchCandidates : combineCandidateSets(results, branchCandidates);
      if (results.length === 0) {
        return [];
      }
    }
  }

  if (alternatives.length > 0) {
    const branchCandidates = alternatives.map((branch) => candidatesFor(branch, depth + 1));
    if (results === undefined) {
      results = dedupe(branchCandidates.flat());
    } else {
      const base = results;
      results = dedupe(branchCandidates.flatMap((branch) => combineCandidateSets(base, branch)));
    }
  }

  if (results === undefined) {
    return [];
  }

  return dedupe(results).slice(0, MAX_CANDIDATES);
}

function hasBaseContent(schema: PlainObject): boolean {
  const keys = [
    "const",
    "enum",
    "default",
    "type",
    "properties",
    "required",
    "additionalProperties",
    "patternProperties",
    "minProperties",
    "maxProperties",
    "items",
    "prefixItems",
    "additionalItems",
    "minItems",
    "maxItems",
    "uniqueItems",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "pattern",
    "minItems",
  ];
  return keys.some((key) => Object.hasOwn(schema, key));
}

function buildBaseCandidates(schema: PlainObject, depth: number): unknown[] {
  if (Object.hasOwn(schema, "const")) {
    return [cloneValue(schema.const)];
  }

  if (Array.isArray(schema.enum)) {
    return dedupe(schema.enum.map(cloneValue)).slice(0, MAX_CANDIDATES);
  }

  const types = schemaTypes(schema);
  const candidates: unknown[] = [];

  if (schema.default !== undefined && shouldUseDefault(schema, types)) {
    candidates.push(cloneValue(schema.default));
  }

  if (types.length === 0) {
    candidates.push({}, null, false, 0, "");
    return dedupe(candidates);
  }

  for (const type of types) {
    switch (type) {
      case "object":
        candidates.push(...objectCandidates(schema, depth));
        break;
      case "array":
        candidates.push(...arrayCandidates(schema, depth));
        break;
      case "string":
        candidates.push(...stringCandidates(schema));
        break;
      case "integer":
        candidates.push(...numberCandidates(schema, true));
        break;
      case "number":
        candidates.push(...numberCandidates(schema, false));
        break;
      case "boolean":
        candidates.push(false, true);
        break;
      case "null":
        candidates.push(null);
        break;
      default:
        break;
    }
  }

  return dedupe(candidates).slice(0, MAX_CANDIDATES);
}

function schemaTypes(schema: PlainObject): string[] {
  const rawType = schema.type;
  const known = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

  if (typeof rawType === "string") {
    return known.has(rawType) ? [rawType] : [];
  }

  if (Array.isArray(rawType)) {
    return rawType.filter(
      (value): value is string => typeof value === "string" && known.has(value),
    );
  }

  if (
    [
      "properties",
      "required",
      "additionalProperties",
      "patternProperties",
      "minProperties",
      "maxProperties",
    ].some((key) => Object.hasOwn(schema, key))
  ) {
    return ["object"];
  }

  if (
    ["items", "prefixItems", "additionalItems", "minItems", "maxItems", "uniqueItems"].some((key) =>
      Object.hasOwn(schema, key),
    )
  ) {
    return ["array"];
  }

  if (["minLength", "maxLength", "pattern"].some((key) => Object.hasOwn(schema, key))) {
    return ["string"];
  }

  if (
    ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"].some((key) =>
      Object.hasOwn(schema, key),
    )
  ) {
    return ["number"];
  }

  return [];
}

function shouldUseDefault(schema: PlainObject, types: readonly string[]): boolean {
  const structuralObject =
    types.includes("object") ||
    Object.hasOwn(schema, "properties") ||
    Object.hasOwn(schema, "required");
  if (
    structuralObject &&
    ["properties", "required", "additionalProperties", "patternProperties"].some((key) =>
      Object.hasOwn(schema, key),
    )
  ) {
    return false;
  }

  const structuralArray =
    types.includes("array") ||
    Object.hasOwn(schema, "items") ||
    Object.hasOwn(schema, "prefixItems");
  if (
    structuralArray &&
    ["items", "prefixItems", "additionalItems", "minItems", "maxItems", "uniqueItems"].some((key) =>
      Object.hasOwn(schema, key),
    )
  ) {
    return false;
  }

  return true;
}

function objectCandidates(schema: PlainObject, depth: number): PlainObject[] {
  const required = Array.isArray(schema.required)
    ? schema.required.filter((value): value is string => typeof value === "string")
    : [];
  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  const additional = schema.additionalProperties;

  let partials: PlainObject[] = [{}];
  for (const key of [...new Set(required)]) {
    let propertySchema: unknown;
    if (Object.hasOwn(properties, key)) {
      propertySchema = properties[key];
    } else if (additional === false) {
      return [];
    } else if (isPlainObject(additional) || typeof additional === "boolean") {
      propertySchema = additional;
    } else {
      propertySchema = {};
    }

    const values = candidatesFor(propertySchema, depth + 1);
    if (values.length === 0) {
      return [];
    }

    const next: PlainObject[] = [];
    for (const partial of partials) {
      for (const value of values) {
        next.push({ ...partial, [key]: value });
        if (next.length >= MAX_CANDIDATES) {
          break;
        }
      }
      if (next.length >= MAX_CANDIDATES) {
        break;
      }
    }
    partials = next;
  }

  return partials;
}

function arrayCandidates(schema: PlainObject, depth: number): unknown[] {
  const minItems = numericNonNegativeInteger(schema.minItems) ?? 0;
  const maxItems = numericNonNegativeInteger(schema.maxItems);
  if (maxItems !== undefined && minItems > maxItems) {
    return [];
  }

  const tuple = Array.isArray(schema.prefixItems)
    ? schema.prefixItems
    : Array.isArray(schema.items)
      ? schema.items
      : [];
  const restSchema = Array.isArray(schema.items) ? schema.additionalItems : schema.items;
  const unique = schema.uniqueItems === true;

  if (minItems === 0) {
    return [[]];
  }

  const perIndex: unknown[][] = [];
  for (let index = 0; index < minItems; index += 1) {
    const itemSchema = index < tuple.length ? tuple[index] : (restSchema ?? true);
    const values = candidatesFor(itemSchema, depth + 1);
    if (values.length === 0) {
      return [];
    }
    perIndex.push(values);
  }

  let arrays: unknown[][] = [[]];
  for (const values of perIndex) {
    const next: unknown[][] = [];
    for (const partial of arrays) {
      for (const value of values) {
        if (unique && partial.some((existing) => stableKey(existing) === stableKey(value))) {
          continue;
        }
        next.push([...partial, value]);
        if (next.length >= MAX_CANDIDATES) {
          break;
        }
      }
      if (next.length >= MAX_CANDIDATES) {
        break;
      }
    }
    arrays = next;
    if (arrays.length === 0) {
      return [];
    }
  }

  return arrays;
}

function numericNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.ceil(value)
    : undefined;
}

function stringCandidates(schema: PlainObject): string[] {
  const minLength = numericNonNegativeInteger(schema.minLength) ?? 0;
  const maxLength = numericNonNegativeInteger(schema.maxLength);
  if (maxLength !== undefined && maxLength < minLength) {
    return [];
  }

  const pattern = typeof schema.pattern === "string" ? schema.pattern : undefined;
  let regex: RegExp | undefined;
  if (pattern !== undefined) {
    try {
      regex = new RegExp(pattern);
    } catch {
      return [];
    }
  }

  const candidates: string[] = [];
  const add = (value: string): void => {
    if (value.length < minLength || (maxLength !== undefined && value.length > maxLength)) {
      return;
    }
    if (regex && !regex.test(value)) {
      return;
    }
    if (!candidates.includes(value)) {
      candidates.push(value);
    }
  };

  if (typeof schema.default === "string") {
    add(schema.default);
  }

  if (pattern !== undefined) {
    const sample = sampleForPattern(pattern);
    if (sample !== undefined) {
      add(sample);
      if (sample.length < minLength) {
        add(sample + "a".repeat(minLength - sample.length));
      }
    }
  }

  const seeds = [
    "",
    "a",
    "b",
    "A",
    "0",
    "x",
    "test",
    "value",
    "example",
    "abc",
    "ABC",
    "abc123",
    "user@example.com",
    "https://example.com",
  ];

  if (pattern === undefined) {
    add("a".repeat(minLength));
  }

  for (const seed of seeds) {
    add(seed);
    if (seed.length < minLength) {
      add(seed + "a".repeat(minLength - seed.length));
    }
  }

  const upper = Math.min(maxLength ?? minLength + 8, 128);
  for (let length = minLength; length <= upper; length += 1) {
    add("a".repeat(length));
    add("b".repeat(length));
    add("0".repeat(length));
    add("A".repeat(length));
    if (candidates.length >= 16 && pattern === undefined) {
      break;
    }
  }

  return candidates.slice(0, MAX_CANDIDATES);
}

function numberCandidates(schema: PlainObject, integer: boolean): number[] {
  const anchors: number[] = [0, 1, -1, 2, -2, 10, -10];
  if (typeof schema.default === "number") {
    anchors.push(schema.default);
  }
  if (typeof schema.minimum === "number") {
    anchors.push(schema.minimum, schema.minimum + 1, schema.minimum - 1);
  }
  if (typeof schema.maximum === "number") {
    anchors.push(schema.maximum, schema.maximum - 1, schema.maximum + 1);
  }
  if (typeof schema.exclusiveMinimum === "number") {
    anchors.push(
      schema.exclusiveMinimum,
      schema.exclusiveMinimum + 0.1,
      schema.exclusiveMinimum + 0.5,
      schema.exclusiveMinimum + 1,
    );
  }
  if (typeof schema.exclusiveMaximum === "number") {
    anchors.push(
      schema.exclusiveMaximum,
      schema.exclusiveMaximum - 0.1,
      schema.exclusiveMaximum - 0.5,
      schema.exclusiveMaximum - 1,
    );
  }

  const multipleOf =
    typeof schema.multipleOf === "number" &&
    Number.isFinite(schema.multipleOf) &&
    schema.multipleOf > 0
      ? schema.multipleOf
      : undefined;

  if (multipleOf !== undefined) {
    for (const anchor of [...anchors]) {
      const quotient = anchor / multipleOf;
      for (const step of [Math.floor(quotient), Math.ceil(quotient), Math.round(quotient)]) {
        const value = step * multipleOf;
        anchors.push(value, value + multipleOf, value - multipleOf);
      }
    }
  }

  const rounded = integer ? anchors.map((value) => Math.round(value)) : anchors;
  const candidates = dedupe([...anchors, ...rounded]).filter(
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value) && numberMatches(value, schema, integer),
  );

  return candidates
    .sort((left, right) => Math.abs(left) - Math.abs(right) || left - right)
    .slice(0, MAX_CANDIDATES);
}

function numberMatches(value: number, schema: PlainObject, integer: boolean): boolean {
  if (!Number.isFinite(value)) {
    return false;
  }
  if (integer && !Number.isInteger(value)) {
    return false;
  }

  const multipleOf =
    typeof schema.multipleOf === "number" &&
    Number.isFinite(schema.multipleOf) &&
    schema.multipleOf > 0
      ? schema.multipleOf
      : undefined;
  if (multipleOf !== undefined) {
    const quotient = value / multipleOf;
    if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
      return false;
    }
  }

  if (typeof schema.minimum === "number") {
    if (schema.exclusiveMinimum === true ? value <= schema.minimum : value < schema.minimum) {
      return false;
    }
  }
  if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
    return false;
  }
  if (typeof schema.maximum === "number") {
    if (schema.exclusiveMaximum === true ? value >= schema.maximum : value > schema.maximum) {
      return false;
    }
  }
  if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
    return false;
  }

  return true;
}
