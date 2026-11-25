import type { JSONSchemaType } from "ajv/dist/ajv.js";

import { TrailStepFailureError, validationFailure } from "../../../contracts/failures/failures.js";
import type { Schema, ShapeInput, ShapeObject } from "../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../json/json.js";
import { compileSchema, isPlainObject } from "../../../json/json.js";

export { isPlainObject };

export type JsonSchemaObject = JSONSchemaType<PlainObject> | Record<string, unknown>;

export function normalizeShape<T extends PlainObject>(shapeInput: ShapeInput<T>): Schema<T> {
  if (isSchema(shapeInput)) {
    return shapeInput;
  }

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

function isSchema<T extends PlainObject>(value: ShapeInput<T>): value is Schema<T> {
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
