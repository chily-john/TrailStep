/**
 * The structured manifest error shape.
 *
 * Every manifest load/validation failure carries a stable kebab-case `code`,
 * the exact human-readable `message` callers already printed, and a structured
 * `details` object. The CLI renders the same fields as its `--json` error
 * envelope, so callers never have to parse prose to classify a failure.
 */

/** Structured details for a manifest failure; always an object, never undefined. */
export type ManifestErrorDetails = Readonly<Record<string, unknown>>;

/** A manifest load or validation failure with a machine-readable code and details. */
export class ManifestError extends Error {
  readonly code: string;
  readonly details: ManifestErrorDetails;

  constructor(code: string, message: string, details: ManifestErrorDetails = {}) {
    super(message);
    this.name = "ManifestError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}
