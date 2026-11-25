/**
 * Front door for the rank-0 `json` family.
 *
 * Every module outside this folder imports JSON primitives from here; siblings
 * inside `json/` may import each other directly. Tool-artifact policy (the MCP
 * key order and structural validator) lives with its owner in `mcp/`, not here.
 */

export {
  type CompiledJsonSchema,
  compileSchema,
  type JsonSchemaAssertError,
  type JsonSchemaDiagnostic,
} from "./ajv-schema.js";
export { extractJsonObject } from "./extract-json-object.js";
export { errorMessage, isNodeError, isPlainObject, isRecord } from "./guards.js";
export type { PlainObject } from "./plain-object.types.js";
