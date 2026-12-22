// Front door for the shape family: the schema/shape builders and the
// schema-driven scalar coercion used at workflow-input validation.
export { coerceScalarStrings } from "./coerce-scalars.js";
export type { JsonSchemaObject } from "./json-schema.js";
export {
  assertSchemaContract,
  assertShapeInputContract,
  jsonSchema,
  normalizeShape,
  shape,
} from "./json-schema.js";
