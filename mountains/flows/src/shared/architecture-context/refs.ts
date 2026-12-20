import type { ArchitectureNamedFile, ArchitectureRef } from "./architecture-context.types.js";

export type ParsedArchitectureRef =
  | { readonly kind: "charter"; readonly ref: ArchitectureRef; readonly slug: string }
  | { readonly kind: "decision"; readonly ref: ArchitectureRef; readonly id: string }
  | { readonly kind: "file"; readonly ref: ArchitectureRef; readonly file: ArchitectureNamedFile };

const CHARTER_PREFIX = "charter#";
const DECISION_PREFIX = "decision/";
const NAMED_FILES: readonly ArchitectureNamedFile[] = ["open-questions", "coverage", "unchecked"];

/**
 * `charter#<slug>` slug rule: lowercase the heading, drop punctuation (including
 * `@` and `/`), and turn spaces into `-`.
 */
export function charterSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/gu, "-");
}

/** Parses one ref against the declared grammar, or `undefined` when it is not a ref. */
export function parseArchitectureRef(ref: ArchitectureRef): ParsedArchitectureRef | undefined {
  if (ref.startsWith(CHARTER_PREFIX)) {
    const slug = ref.slice(CHARTER_PREFIX.length);
    if (slug.length === 0 || /\s/u.test(slug)) {
      return undefined;
    }
    return { kind: "charter", ref, slug };
  }

  if (ref.startsWith(DECISION_PREFIX)) {
    const id = ref.slice(DECISION_PREFIX.length);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id)) {
      return undefined;
    }
    return { kind: "decision", ref, id };
  }

  const namedFile = NAMED_FILES.find((file) => file === ref);
  return namedFile === undefined ? undefined : { kind: "file", ref, file: namedFile };
}

/** Path of the file a ref reads, relative to `<project>/architecture/`. */
export function architectureFilePath(ref: ArchitectureRef): string | undefined {
  const parsed = parseArchitectureRef(ref);
  if (parsed === undefined) {
    return undefined;
  }

  switch (parsed.kind) {
    case "charter":
      return "charter.md";
    case "decision":
      return `decisions/${parsed.id}.md`;
    case "file":
      return `${parsed.file}.md`;
  }
}
