import type { ArchitectureRef, ResolvedArchitectureContext } from "./architecture-context.types.js";
import { architectureFilePath } from "./refs.js";

/**
 * Renders the `## Project architecture` prompt block for `refs`, each with a
 * provenance heading naming the file it came from. Returns an empty string for
 * an empty ref list so a prompt with no declared architecture needs no branch.
 */
export function architectureSection(
  refs: readonly ArchitectureRef[],
  context: ResolvedArchitectureContext,
): string {
  if (refs.length === 0) {
    return "";
  }

  const resolvedByRef = new Map(context.refs.map((entry) => [entry.ref, entry]));
  const blocks = uniqueRefs(refs).map((ref) => {
    const resolved = resolvedByRef.get(ref);
    if (resolved === undefined) {
      const sourcePath = architectureFilePath(ref);
      const source = sourcePath === undefined ? ref : `architecture/${sourcePath}`;
      throw new Error(
        `Architecture ref "${ref}" (${source}) is absent from the resolved architecture context. Resolve it with loadArchitectureContext before rendering the prompt.`,
      );
    }
    return `### ${resolved.heading} (architecture/${resolved.sourcePath})\n\n${resolved.content.trim()}`;
  });

  return `## Project architecture\n\n${blocks.join("\n\n")}`;
}

function uniqueRefs(refs: readonly ArchitectureRef[]): readonly ArchitectureRef[] {
  return [...new Set(refs)];
}
