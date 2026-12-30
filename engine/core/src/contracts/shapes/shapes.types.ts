import type { CompiledJsonSchema, PlainObject } from "../../json/json.js";

export interface ValidationDiagnostic {
  readonly path: string;
  readonly message: string;
}

/**
 * The contract view of a compiled schema: the neutral validation surface owned
 * by `json/schema/ajv-schema.ts` plus the capture mode authoring asks for.
 *
 * Declared as an extension rather than a restatement so the four validation
 * members keep one home (N-3): the JSON-schema compiler stays ignorant of
 * contracts, and this file adds only the one field that is contract policy.
 */
export interface Schema<T extends PlainObject = PlainObject> extends CompiledJsonSchema<T> {
  readonly captureMode?: "json" | "raw-text";
}

export type ShapePrimitive = "string" | "number" | "boolean";
export type ShapeObject = Readonly<Record<string, ShapePrimitive>>;
export type ShapeInput<T extends PlainObject = PlainObject> = Schema<T> | ShapeObject;
