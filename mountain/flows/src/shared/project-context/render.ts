/** One bounded published architecture document included in the optional context section. */
export interface OptionalArchitectureDocument {
  readonly relativePath: string;
  readonly content: string;
}

/**
 * Renders the bounded `## Project architecture context` section from the
 * published `.mountain/` document set. Provenance headings name each file.
 */
export function renderOptionalArchitectureSection(
  documents: readonly OptionalArchitectureDocument[],
  notes: readonly string[],
): string {
  const parts: string[] = [];
  for (const document of documents) {
    parts.push(`### .mountain/${document.relativePath}\n\n${document.content.trim()}`);
  }
  if (notes.length > 0) {
    parts.push(`Notes:\n${notes.map((note) => `- ${note}`).join("\n")}`);
  }
  return `## Project architecture context\n\n${parts.join("\n\n")}`;
}

/**
 * Explicit degraded verification section used when `.mountain/verification.json`
 * is malformed, unsupported or unreadable. The optional loader never throws,
 * so review/retro can continue and report the gap instead of failing the run.
 */
export function renderDegradedVerificationSection(options: {
  readonly code: string;
  readonly message: string;
}): string {
  return [
    "## Project verification contract",
    "",
    "Source: degraded (project verification contract unavailable)",
    `${options.code}: ${options.message}`,
    "This project's verification commands are unavailable for this run. Report the degraded verification data instead of inventing commands.",
  ].join("\n");
}
