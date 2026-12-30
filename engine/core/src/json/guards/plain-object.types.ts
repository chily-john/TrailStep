/**
 * The canonical plain-object shape shared by every layer.
 *
 * This lives at rank 0 so `json` and `contracts` can both depend on it without
 * an upward edge. Import it from `json/json.js` outside the `json` family.
 */
export type PlainObject = Record<string, unknown>;
