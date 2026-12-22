import type { JSONSchemaType } from "ajv/dist/ajv.js";

import { TrailStepFailureError, validationFailure } from "../../../contracts/failures/failures.js";
import type { Schema, ShapeInput, ShapeObject } from "../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../json/json.js";
import { compileSchema, isPlainObject } from "../../../json/json.js";

export type JsonSchemaObject = JSONSchemaType<PlainObject> | Record<string, unknown>;

const SCHEMA_CONTRACT_HINT =
  "a runtime Schema must provide a plain-object jsonSchema (create one with authoring.jsonSchema() or shape())";

export function assertSchemaContract<T extends PlainObject>(
  value: unknown,
  label = "schema",
): asserts value is Schema<T> {
  if (!isSchema(value)) {
    throw new TypeError(`${label} is not a valid Schema: ${SCHEMA_CONTRACT_HINT}.`);
  }
  if (!isPlainObject(value.jsonSchema)) {
    throw new TypeError(`${label} has an invalid Schema contract: ${SCHEMA_CONTRACT_HINT}.`);
  }
}

export function assertShapeInputContract<T extends PlainObject>(
  value: unknown,
  label = "shape",
): asserts value is ShapeInput<T> {
  if (isSchema<T>(value)) {
    assertSchemaContract<T>(value, label);
    return;
  }
  if (!isPlainObject(value)) {
    throw new TypeError(`${label} is not a valid ShapeInput: expected a Schema or a shape object.`);
  }
  for (const [key, shapeType] of Object.entries(value)) {
    if (shapeType !== "string" && shapeType !== "number" && shapeType !== "boolean") {
      throw new TypeError(
        `${label} is not a valid ShapeInput: property "${key}" must be "string", "number", or "boolean".`,
      );
    }
  }
}

export function normalizeShape<T extends PlainObject>(shapeInput: ShapeInput<T>): Schema<T> {
  if (isSchema<T>(shapeInput)) {
    assertSchemaContract<T>(shapeInput, "normalizeShape input");
    return shapeInput;
  }

  assertShapeInputContract<T>(shapeInput, "normalizeShape input");
  return shape<T>(shapeInput);
}

export function shape<T extends PlainObject>(shapeObject: ShapeObject): Schema<T> {
  return jsonSchema<T>({
    type: "object",
    properties: Object.fromEntries(
      Object.entries(shapeObject).map(([key, type]) => [key, { type }]),
    ),
    required: Object.keys(shapeObject),
    additionalProperties: false,
  });
}

export function jsonSchema<T extends PlainObject>(schema: JsonSchemaObject): Schema<T> {
  return compileSchema<T>(schema as Record<string, unknown>, (message, diagnostics) => {
    return new TrailStepFailureError(validationFailure(message, { diagnostics }));
  });
}

function isSchema<T extends PlainObject = PlainObject>(value: unknown): value is Schema<T> {
  // Checked structurally rather than via `isPlainObject` so that a class
  // carrying its schema as static members (e.g. `Document`) -- a function,
  // not a plain object -- is recognized as a `Schema<T>` too.
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate.validate === "function" &&
    typeof candidate.diagnostics === "function" &&
    typeof candidate.assert === "function"
  );
}
