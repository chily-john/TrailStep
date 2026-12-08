import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  ARCHITECTURE_CONTEXT_FAILURE_CODES,
  type ArchitectureContextFailure,
  type ArchitectureRef,
  type ArchitectureResolution,
} from "./architecture-context.types.js";
import { architectureFilePath } from "./refs.js";
import { resolveArchitectureContext } from "./resolve.js";

const ARCHITECTURE_DIRECTORY = "architecture";
const README_PATH = "README.md";

export interface LoadArchitectureContextOptions {
  /** `state.projectCwd`, falling back to `state.executionCwd`; passed in, never read ambiently. */
  readonly projectDirectory: string | undefined;
  readonly stepId: string;
  readonly refs: readonly ArchitectureRef[];
}

export function architectureContextMissingFailure(
  stepId: string,
  projectDirectory?: string,
): ArchitectureContextFailure {
  const location = projectDirectory === undefined ? "" : ` under ${projectDirectory}`;
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.missing,
    message: `Step "${stepId}" requires the project architecture, but architecture/README.md is missing${location}. Run the architecture-charter (init) workflow first to create architecture/README.md, then continue this run.`,
    details: {
      stepId,
      ...(projectDirectory === undefined ? {} : { projectDirectory }),
    },
  };
}

/**
 * A later step found no persisted context at all. This is a different operator
 * problem from a missing `architecture/` tree: init may already have run, so the
 * message asks for a fresh run instead of sending the operator back to init.
 */
export function architectureContextStateMissingFailure(stepId: string): ArchitectureContextFailure {
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.missingState,
    message: `Step "${stepId}" requires the architecture context persisted by load-architecture-context, but this run has none. Start a fresh run so load-architecture-context can resolve the project architecture.`,
    details: { stepId },
  };
}

/**
 * The persisted context does not cover the refs a step is about to render. The
 * step raises this in its do phase, before the prompt is built, so a ref that
 * was never loaded fails as a typed run failure instead of a render-time throw.
 */
export function architectureContextIncompleteFailure(options: {
  readonly stepId: string;
  readonly refs: readonly ArchitectureRef[];
  readonly missingFromLoad: readonly ArchitectureRef[];
  readonly missingFromContext: readonly ArchitectureRef[];
}): ArchitectureContextFailure {
  const renderedRefs = options.refs.map((ref) => `"${ref}"`).join(", ");
  const remedy =
    options.missingFromLoad.length > 0
      ? "This run was created before the ref existed; start a fresh run so load-architecture-context resolves it."
      : "load-architecture-context recorded the ref but the persisted context does not contain its ruling; add the ref to FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP so it resolves before this step runs.";
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.incomplete,
    message: `Step "${options.stepId}" forwards architecture refs the persisted context does not cover: ${renderedRefs}. ${remedy}`,
    details: {
      stepId: options.stepId,
      refs: options.refs,
      missingFromLoad: options.missingFromLoad,
      missingFromContext: options.missingFromContext,
    },
  };
}

/**
 * Reads only the files the declared refs need. The caller owns the run context:
 * the project directory arrives as a parameter, so this stays testable and free
 * of ambient cwd reads.
 */
export async function loadArchitectureContext({
  projectDirectory,
  stepId,
  refs,
}: LoadArchitectureContextOptions): Promise<ArchitectureResolution> {
  if (projectDirectory === undefined || projectDirectory.length === 0) {
    return { ok: false, failure: architectureContextMissingFailure(stepId) };
  }

  const architectureRoot = join(projectDirectory, ARCHITECTURE_DIRECTORY);
  if ((await readOptionalText(join(architectureRoot, README_PATH))) === undefined) {
    return { ok: false, failure: architectureContextMissingFailure(stepId, projectDirectory) };
  }

  const files: Record<string, string> = {};
  const attempted = new Set<string>();
  for (const ref of refs) {
    const relativePath = architectureFilePath(ref);
    if (relativePath === undefined || attempted.has(relativePath)) {
      continue;
    }
    attempted.add(relativePath);
    const content = await readOptionalText(join(architectureRoot, relativePath));
    if (content !== undefined) {
      files[relativePath] = content;
    }
  }

  return resolveArchitectureContext({ refs, files, stepId });
}

async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}
