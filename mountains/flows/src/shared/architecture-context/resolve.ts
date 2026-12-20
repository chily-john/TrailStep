import {
  ARCHITECTURE_CONTEXT_FAILURE_CODES,
  type ArchitectureContextFailure,
  type ArchitectureFileContents,
  type ArchitectureRef,
  type ArchitectureResolution,
  type ResolvedArchitectureContext,
  type ResolvedArchitectureRef,
} from "./architecture-context.types.js";
import { architectureFilePath, charterSlug, parseArchitectureRef } from "./refs.js";

interface CharterSection {
  readonly heading: string;
  readonly slug: string;
  readonly content: string;
}

export interface ResolveArchitectureContextOptions {
  readonly refs: readonly ArchitectureRef[];
  readonly files: ArchitectureFileContents;
  /** Step whose declared refs these are. Used in failure messages only. */
  readonly stepId: string;
  /** Set only when the target project declares the TrailStep mechanical gate. */
  readonly declaresMechanicalRules?: boolean;
}

interface TitledDocument {
  readonly title?: string;
  readonly content: string;
}

const NAMED_FILE_HEADINGS = {
  "open-questions": "Open questions",
  coverage: "Coverage",
  unchecked: "Unchecked",
} as const;

/**
 * Pure resolution: everything the caller needs is in `refs` and `files`, so a
 * unit test can prove scoping without touching the filesystem.
 */
export function resolveArchitectureContext({
  refs,
  files,
  stepId,
  declaresMechanicalRules,
}: ResolveArchitectureContextOptions): ArchitectureResolution {
  const resolved: ResolvedArchitectureRef[] = [];

  for (const ref of uniqueRefs(refs)) {
    const parsed = parseArchitectureRef(ref);
    if (parsed === undefined) {
      return {
        ok: false,
        failure: refUnknownFailure(
          stepId,
          ref,
          "the ref does not match `charter#<slug>`, `decision/<id>`, `open-questions`, `coverage` or `unchecked`",
        ),
      };
    }

    const sourcePath = architectureFilePath(ref);
    const fileContent = sourcePath === undefined ? undefined : files[sourcePath];
    if (sourcePath === undefined || fileContent === undefined) {
      return {
        ok: false,
        failure: refUnknownFailure(
          stepId,
          ref,
          `the file architecture/${sourcePath ?? "<unknown>"} is missing`,
        ),
      };
    }

    if (parsed.kind === "charter") {
      const matchingSections = parseCharterSections(fileContent).filter(
        (candidate) => candidate.slug === parsed.slug,
      );
      const section = matchingSections[0];
      if (section === undefined) {
        return {
          ok: false,
          failure: refUnknownFailure(
            stepId,
            ref,
            `architecture/charter.md has no \`## \` section with slug "${parsed.slug}"`,
          ),
        };
      }
      if (matchingSections.length > 1) {
        return {
          ok: false,
          failure: refAmbiguousFailure(
            stepId,
            ref,
            matchingSections.map((candidate) => candidate.heading),
          ),
        };
      }
      resolved.push({
        ref,
        heading: section.heading,
        sourcePath,
        content: section.content,
      });
      continue;
    }

    const document = parseTitledDocument(fileContent);
    resolved.push({
      ref,
      heading:
        document.title ??
        (parsed.kind === "decision" ? parsed.id : NAMED_FILE_HEADINGS[parsed.file]),
      sourcePath,
      content: document.content,
    });
  }

  const context: ResolvedArchitectureContext =
    declaresMechanicalRules === true
      ? { refs: resolved, mechanicalRulesDeclared: true }
      : { refs: resolved };

  return { ok: true, context };
}

/** Splits a charter into its `## ` sections; `###` subsections stay inside their section. */
export function parseCharterSections(markdown: string): readonly CharterSection[] {
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  const sections: CharterSection[] = [];
  let heading: string | undefined;
  let body: string[] = [];
  let fence: { readonly marker: string; readonly length: number } | undefined;

  const flush = (): void => {
    if (heading === undefined) {
      return;
    }
    sections.push({
      heading,
      slug: charterSlug(heading),
      content: body.join("\n").trim(),
    });
    body = [];
  };

  for (const line of lines) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fenceMatch) {
      const delimiter = fenceMatch[1] ?? "";
      const trailing = fenceMatch[2] ?? "";
      if (fence === undefined) {
        fence = { marker: delimiter[0] ?? "", length: delimiter.length };
      } else if (
        delimiter[0] === fence.marker &&
        delimiter.length >= fence.length &&
        trailing.trim().length === 0
      ) {
        fence = undefined;
      }
      if (heading !== undefined) {
        body.push(line);
      }
      continue;
    }

    if (fence !== undefined) {
      if (heading !== undefined) {
        body.push(line);
      }
      continue;
    }

    const match = /^##\s+(.+?)\s*$/mu.exec(line);
    if (match?.[1] !== undefined) {
      flush();
      heading = match[1];
      continue;
    }
    if (heading !== undefined) {
      body.push(line);
    }
  }
  flush();

  return sections;
}

/** Separates a leading `# ` title from the document body it introduces. */
function parseTitledDocument(markdown: string): TitledDocument {
  const normalized = markdown.replace(/\r\n?/gu, "\n").trim();
  const firstLineEnd = normalized.indexOf("\n");
  const firstLine = firstLineEnd === -1 ? normalized : normalized.slice(0, firstLineEnd);
  const match = /^#\s+(.+?)\s*$/u.exec(firstLine);
  if (match?.[1] === undefined) {
    return { content: normalized };
  }

  return {
    title: match[1],
    content: normalized.slice(firstLine.length).replace(/^\n+/u, "").trimEnd(),
  };
}

function refUnknownFailure(
  stepId: string,
  ref: string,
  reason: string,
): ArchitectureContextFailure {
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.refUnknown,
    message: `Step "${stepId}" declares architecture ref "${ref}", but it does not resolve: ${reason}.`,
    details: { stepId, ref },
  };
}

function refAmbiguousFailure(
  stepId: string,
  ref: string,
  headings: readonly string[],
): ArchitectureContextFailure {
  const renderedHeadings = headings.map((heading) => `"${heading}"`).join(", ");
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.refAmbiguous,
    message: `Step "${stepId}" declares architecture ref "${ref}", but architecture/charter.md has ${headings.length} \`## \` sections with the same slug: ${renderedHeadings}. Rename one section so the ref names exactly one ruling.`,
    details: { stepId, ref, headings },
  };
}

function uniqueRefs(refs: readonly ArchitectureRef[]): readonly ArchitectureRef[] {
  return [...new Set(refs)];
}
