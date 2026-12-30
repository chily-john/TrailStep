/**
 * Public surface for the json owner.
 *
 * Re-exports only: the json public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */
export type { PlainObject } from "../json/json.js";
export {
  errorMessage,
  extractJsonObject,
  isNodeError,
  isPlainObject,
  isRecord,
  schemaExampleForSchema,
} from "../json/json.js";
