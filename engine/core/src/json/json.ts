/**
 * Front door for the rank-0 `json` family.
 *
 * Every module outside this folder imports JSON primitives from here; siblings
 * inside `json/` may import each other directly. Tool-artifact policy (the MCP
 * key order and structural validator) lives with its owner in `mcp/`, not here.
 */

export { extractJsonObject } from "./extract-json-object.js";
export type { PlainObject } from "./guards/guards.js";
export { errorMessage, isNodeError, isPlainObject, isRecord } from "./guards/guards.js";
export {
  type CompiledJsonSchema,
  compileSchema,
  type JsonSchemaDiagnostic,
  schemaExampleForSchema,
} from "./schema/schema.js";
