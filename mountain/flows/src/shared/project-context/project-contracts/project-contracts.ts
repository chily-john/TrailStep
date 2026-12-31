import {
  architectureSection,
  loadArchitectureContext,
  ORCHESTRATOR_ARCHITECTURE_REFS,
} from "../../architecture-context/architecture-context.js";
import {
  loadVerificationContract,
  verificationContractSection,
} from "../../verification-contract/verification-contract.js";
import {
  loadSurfaceContract,
  surfaceContractSection,
} from "../surface-contract/surface-contract.js";
import {
  loadOptionalArchitecture,
  renderDegradedVerificationSection,
} from "./optional-architecture.js";
import {
  type OptionalContextAvailability,
  type PersistedProjectContractState,
  PROJECT_CONTEXT_LIMITS,
  type ProjectContractArchitecture,
  type ProjectContractConsumer,
  type ProjectContractRenderMode,
  type ProjectContractSnapshot,
  type ResolveProjectContractsOptions,
  type ResolveProjectContractsResult,
} from "./project-contracts.types.js";

/**
 * One snapshot resolver with one documented policy per consumer.
 *
 * | Consumer           | Architecture                         | Verification                     | Surface                         | Failure / render mode                    |
 * | ------------------ | ------------------------------------ | -------------------------------- | ------------------------------- | ---------------------------------------- |
 * | orchestrator       | required fixed refs, fails closed    | malformed fails closed           | malformed fails closed          | architecture > verification > surface; working |
 * | validation         | skipped                              | resolved and snapshotted         | resolved and snapshotted        | failures become plan blockers; working   |
 * | implementationLoop | optional published context           | resolved and snapshotted         | resolved and snapshotted        | failures become readiness blockers; working |
 * | projectReview      | optional published context           | optional, degrade with notes     | optional, degrade with notes    | never fails closed; readonly sections    |
 * | retro              | optional published context           | optional, degrade with notes     | optional, degrade with notes    | never fails closed; readonly sections    |
 *
 * `resolveProjectContracts` is the single front-door entry point. Callers
 * persist the returned state under their own run state key and on replay read
 * only that persisted state through `validatePersistedProjectContractState`;
 * replay never calls any filesystem loader.
 */
export async function resolveProjectContracts(
  options: ResolveProjectContractsOptions,
): Promise<ResolveProjectContractsResult> {
  const { consumer, projectDirectory, stepId } = options;
  const mode: ProjectContractRenderMode =
    consumer === "projectReview" || consumer === "retro" ? "readonly" : "working";

  if (consumer === "orchestrator") {
    const refs = options.architectureRefs ?? ORCHESTRATOR_ARCHITECTURE_REFS;
    const architecture = await loadArchitectureContext({ projectDirectory, stepId, refs });
    if (!architecture.ok) {
      return { ok: false, failure: architecture.failure };
    }
    const verification = await loadVerificationContract({ projectDirectory, stepId });
    if (!verification.ok) {
      return { ok: false, failure: verification.failure };
    }
    const surface = await loadSurfaceContract({ projectDirectory, stepId });
    if (!surface.ok) {
      return { ok: false, failure: surface.failure };
    }
    return {
      ok: true,
      state: buildState(
        consumer,
        {
          architecture: { mode: "required", refs: [...refs], resolution: architecture },
          verification,
          surface,
        },
        mode,
      ),
    };
  }

  const architecture: ProjectContractArchitecture =
    consumer === "validation"
      ? { mode: "skipped" }
      : { mode: "optional", context: await loadOptionalArchitecture(projectDirectory) };
  const verification = await loadVerificationContract({ projectDirectory, stepId });
  const surface = await loadSurfaceContract({ projectDirectory, stepId });
  return {
    ok: true,
    state: buildState(consumer, { architecture, verification, surface }, mode),
  };
}

function buildState(
  consumer: ProjectContractConsumer,
  parts: Pick<ProjectContractSnapshot, "architecture" | "verification" | "surface">,
  mode: ProjectContractRenderMode,
): PersistedProjectContractState {
  const snapshot: ProjectContractSnapshot = {
    schemaVersion: 1,
    consumer,
    architecture: parts.architecture,
    verification: parts.verification,
    surface: parts.surface,
  };
  return {
    schemaVersion: 1,
    consumer,
    snapshot,
    sections: renderProjectContractSections(snapshot, mode),
  };
}

function renderDegradedSurfaceSection(options: {
  readonly code: string;
  readonly message: string;
  readonly mode: ProjectContractRenderMode;
}): string {
  const tail =
    options.mode === "readonly"
      ? "Read-only context: this review/retro does not run or gate on declared surfaces. Report the degraded surface contract honestly instead of inventing surfaces."
      : "Report the degraded surface contract instead of inventing surfaces.";
  return [
    "## Project surface contract",
    "",
    "Source: degraded (project surface contract unavailable)",
    `${options.code}: ${options.message}`,
    tail,
  ].join("\n");
}

/**
 * Renders the persisted snapshot's prompt sections in working or read-only
 * mode. Working mode keeps implementer/validator guidance; read-only mode
 * omits imperative role guidance and states review/retro does not run or gate
 * on the listed commands.
 */
function renderProjectContractSections(
  snapshot: ProjectContractSnapshot,
  mode: ProjectContractRenderMode,
): PersistedProjectContractState["sections"] {
  let architecture: string | undefined;
  if (snapshot.architecture.mode === "required") {
    architecture = snapshot.architecture.resolution.ok
      ? architectureSection(snapshot.architecture.refs, snapshot.architecture.resolution.context)
      : [
          "## Project architecture context",
          "",
          "Source: degraded (project architecture context unavailable)",
          `${snapshot.architecture.resolution.failure.code}: ${snapshot.architecture.resolution.failure.message}`,
        ].join("\n");
  } else if (snapshot.architecture.mode === "optional") {
    architecture = snapshot.architecture.context.section;
  }
  const boundedArchitecture =
    architecture === undefined
      ? undefined
      : boundSection(architecture, PROJECT_CONTEXT_LIMITS.maxArchitectureSectionLength);

  const verification = snapshot.verification.ok
    ? verificationContractSection(snapshot.verification.contract, mode)
    : renderDegradedVerificationSection({
        code: snapshot.verification.failure.code,
        message: snapshot.verification.failure.message,
        mode,
      });

  const surface = snapshot.surface.ok
    ? surfaceContractSection(snapshot.surface.present ? snapshot.surface.contract : undefined, mode)
    : renderDegradedSurfaceSection({
        code: snapshot.surface.failure.code,
        message: snapshot.surface.failure.message,
        mode,
      });

  return {
    ...(boundedArchitecture === undefined ? {} : { architecture: boundedArchitecture }),
    verification: boundSection(verification, PROJECT_CONTEXT_LIMITS.maxVerificationSectionLength),
    surface: boundSection(surface, PROJECT_CONTEXT_LIMITS.maxSurfaceSectionLength),
  };
}

function boundSection(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

/** Architecture availability derived from a persisted contracts state. */
export function projectContractArchitectureAvailability(
  state: PersistedProjectContractState,
): OptionalContextAvailability {
  const architecture = state.snapshot.architecture;
  if (architecture.mode === "optional") {
    return architecture.context.availability;
  }
  if (architecture.mode === "required") {
    return architecture.resolution.ok ? "present" : "degraded";
  }
  return "absent";
}

export {
  projectContractStateMissingFailure,
  validatePersistedProjectContractState,
} from "./persisted-state.js";
export type {
  PersistedProjectContractState,
  ProjectContractFailure,
} from "./project-contracts.types.js";
export {
  PROJECT_CONTEXT_LIMITS,
  PROJECT_CONTRACT_FAILURE_CODES,
} from "./project-contracts.types.js";
