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

const ARCHITECTURE_DIRECTORY = ".mountain";
const README_PATH = "README.md";

export interface LoadArchitectureContextOptions {
  /** `state.projectCwd`, falling back to `state.executionCwd`; passed in, never read ambiently. */
  readonly projectDirectory: string | undefined;
  readonly stepId: string;
  readonly refs: readonly ArchitectureRef[];
}

function architectureContextMissingFailure(
  stepId: string,
  projectDirectory?: string,
): ArchitectureContextFailure {
  const location = projectDirectory === undefined ? "" : ` under ${projectDirectory}`;
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.missing,
    message: `Step "${stepId}" requires the project architecture, but .mountain/README.md is missing${location}. Run the architecture-charter (init) workflow first to create .mountain/README.md, then continue this run.`,
    details: {
      stepId,
      ...(projectDirectory === undefined ? {} : { projectDirectory }),
    },
  };
}

/**
 * A later step found no persisted context at all. This is a different operator
 * problem from a missing `.mountain/` tree: init may already have run, so the
 * message asks for a fresh run instead of sending the operator back to init.
 */
export function architectureContextStateMissingFailure(
  stepId: string,
  persistedBy = "load-architecture-context",
): ArchitectureContextFailure {
  return {
    code: ARCHITECTURE_CONTEXT_FAILURE_CODES.missingState,
    message: `Step "${stepId}" requires the architecture context persisted by ${persistedBy}, but this run has none. Start a fresh run so ${persistedBy} can resolve the project architecture.`,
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
  readonly refMapName?: string;
}): ArchitectureContextFailure {
  const renderedRefs = options.refs.map((ref) => `"${ref}"`).join(", ");
  const persistedBy =
    options.refMapName === undefined ? "load-architecture-context" : "load-charter";
  const refMapName = options.refMapName ?? "FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP";
  const remedy =
    options.missingFromLoad.length > 0
      ? `This run was created before the ref existed; start a fresh run so ${persistedBy} resolves it.`
      : `${persistedBy} recorded the ref but the persisted context does not contain its ruling; add the ref to ${refMapName} so it resolves before this step runs.`;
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
  const architectureReadme = await readOptionalText(join(architectureRoot, README_PATH));
  if (architectureReadme === undefined) {
    return { ok: false, failure: architectureContextMissingFailure(stepId, projectDirectory) };
  }
  const declaresMechanicalRules = await projectDeclaresMechanicalRules(
    projectDirectory,
    architectureReadme,
  );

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

  return resolveArchitectureContext({ refs, files, stepId, declaresMechanicalRules });
}

/**
 * The target project declares TrailStep's mechanical gate only when its own
 * architecture or manifest/config positively says so: an `arch:check` script
 * in its root package manifest, the repo-local inventory script, or an
 * architecture README that documents the gate command. Arbitrary target
 * projects declare none and receive no TrailStep rule vocabulary: negated or
 * unrelated mentions of "mechanical rules" or an "Architecture gate" heading
 * do not count.
 */
async function projectDeclaresMechanicalRules(
  projectDirectory: string,
  architectureReadme: string,
): Promise<boolean> {
  if (readmeDeclaresTrailStepGate(architectureReadme)) {
    return true;
  }
  if (
    (await readOptionalText(join(projectDirectory, "scripts", "arch-inventory.ts"))) !== undefined
  ) {
    return true;
  }
  const packageJson = await readOptionalText(join(projectDirectory, "package.json"));
  if (packageJson === undefined) {
    return false;
  }
  try {
    const parsed = JSON.parse(packageJson) as { readonly scripts?: Record<string, unknown> };
    return typeof parsed.scripts?.["arch:check"] === "string";
  } catch {
    return false;
  }
}

const TRAILSTEP_GATE_COMMAND =
  /\b(?:pnpm|npm\s+run|yarn|npx)\s+arch:check\b|\bnode\s+scripts\/arch-inventory(?:\.ts)?\b/iu;
const NEGATED_GATE_MENTION =
  /\b(?:do not|does not|did not|don't|doesn't|never|not|no|without|avoid|won't|isn't|aren't)\b/iu;

function readmeDeclaresTrailStepGate(architectureReadme: string): boolean {
  for (const line of architectureReadme.split(/\r?\n/u)) {
    const match = TRAILSTEP_GATE_COMMAND.exec(line);
    if (match === null) {
      continue;
    }
    const prefix = line.slice(0, match.index);
    if (!NEGATED_GATE_MENTION.test(prefix)) {
      return true;
    }
  }
  return false;
}

async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}
