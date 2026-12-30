import { Ajv, type ErrorObject } from "ajv/dist/ajv.js";

import { isPlainObject } from "../guards/guards.js";

/**
 * Neutral JSON-schema validation primitive.
 *
 * This is rank-0 infrastructure: it owns AJV compilation, validation and
 * error normalization, and knows nothing about `Schema`, `PlainObject` or
 * TrailStep failure types. Higher layers inject their own `assert` failure
 * construction so rank 0 never imports a failure contract.
 */

/** One validation problem, structurally compatible with contract diagnostics. */
export interface JsonSchemaDiagnostic {
  readonly path: string;
  readonly message: string;
}

/** Builds the error `assert` throws; injected by the owning layer. */
export type JsonSchemaAssertError = (
  message: string,
  diagnostics: readonly JsonSchemaDiagnostic[],
) => Error;

/** A compiled schema that validates plain objects and normalizes AJV errors. */
export interface CompiledJsonSchema<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly validate: (value: unknown) => value is T;
  readonly diagnostics: (value: unknown) => readonly JsonSchemaDiagnostic[];
  readonly assert: (value: unknown, label?: string) => T;
  readonly jsonSchema: Record<string, unknown>;
}

const ajv = new Ajv({ allErrors: true });

/**
 * Compiles `schema` once and returns the shared validate/diagnostics/assert
 * surface. `createAssertError` lets the caller keep its own failure type; the
 * default is a plain `Error` for callers that do not need TrailStep failures.
 */
export function compileSchema<T extends Record<string, unknown> = Record<string, unknown>>(
  schema: Record<string, unknown>,
  createAssertError: JsonSchemaAssertError = defaultAssertError,
): CompiledJsonSchema<T> {
  const validateWithAjv = ajv.compile(schema);

  const diagnostics = (value: unknown): readonly JsonSchemaDiagnostic[] => {
    if (!isPlainObject(value)) {
      return [{ path: "/", message: "must be a plain object" }];
    }

    if (validateWithAjv(value)) {
      return [];
    }

    return diagnosticsFromAjvErrors(validateWithAjv.errors);
  };

  return {
    validate(value: unknown): value is T {
      // Keep the predicate in lockstep with diagnostics/assert: AJV's own
      // `type: "object"` accepts arrays, Date and class instances, while this
      // surface's contract is plain-object JSON validation.
      return diagnostics(value).length === 0;
    },
    diagnostics,
    assert(value: unknown, label = "value"): T {
      const result = diagnostics(value);

      if (result.length > 0) {
        throw createAssertError(
          `${label} failed schema validation: ${formatDiagnostics(result)}`,
          result,
        );
      }

      return value as T;
    },
    jsonSchema: schema,
  };
}

function defaultAssertError(message: string): Error {
  return new Error(message);
}

function diagnosticsFromAjvErrors(
  errors: ErrorObject[] | null | undefined,
): readonly JsonSchemaDiagnostic[] {
  if (!errors || errors.length === 0) {
    return [{ path: "/", message: "is invalid" }];
  }

  return errors.map((error) => ({
    path: error.instancePath || "/",
    message: error.message ?? "is invalid",
  }));
}

function formatDiagnostics(diagnostics: readonly JsonSchemaDiagnostic[]): string {
  return diagnostics.map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`).join("; ");
}
