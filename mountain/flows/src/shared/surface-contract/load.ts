import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { validateSurfaceContractDocument } from "./schema.js";
import {
  SURFACE_CONTRACT_FAILURE_CODES,
  SURFACE_CONTRACT_PATH,
  SURFACE_CONTRACT_SCHEMA_VERSION,
  type SurfaceContractFailure,
  type SurfaceContractResolution,
} from "./surface-contract.types.js";

export interface LoadSurfaceContractOptions {
  /** `state.projectCwd`, falling back to `state.executionCwd`; passed in, never read ambiently. */
  readonly projectDirectory: string | undefined;
  readonly stepId: string;
}

function readFailure(stepId: string, errorCode: string | undefined): SurfaceContractFailure {
  return {
    code: SURFACE_CONTRACT_FAILURE_CODES.invalid,
    message: `Unable to read the project surface contract (${SURFACE_CONTRACT_PATH}, step "${stepId}").`,
    details: {
      path: SURFACE_CONTRACT_PATH,
      stepId,
      reason: "contract_unreadable",
      ...(errorCode === undefined ? {} : { errorCode }),
    },
    path: SURFACE_CONTRACT_PATH,
    stepId,
  };
}

function malformedJsonFailure(stepId: string): SurfaceContractFailure {
  return {
    code: SURFACE_CONTRACT_FAILURE_CODES.invalid,
    message: `Project surface contract is not valid JSON (${SURFACE_CONTRACT_PATH}, step "${stepId}").`,
    details: { path: SURFACE_CONTRACT_PATH, stepId, reason: "malformed_json" },
    path: SURFACE_CONTRACT_PATH,
    stepId,
  };
}

/**
 * Loads `.mountain/validation.json` optionally. A missing file or missing
 * `.mountain/` directory resolves `{ ok: true, present: false }` without
 * throwing; present-but-malformed content fails closed with a typed failure.
 */
export async function loadSurfaceContract({
  projectDirectory,
  stepId,
}: LoadSurfaceContractOptions): Promise<SurfaceContractResolution> {
  if (projectDirectory === undefined) {
    return { ok: true, present: false };
  }
  const contractPath = join(projectDirectory, SURFACE_CONTRACT_PATH);
  let raw: string;
  try {
    raw = await readFile(contractPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: true, present: false };
    }
    return { ok: false, failure: readFailure(stepId, code) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, failure: malformedJsonFailure(stepId) };
  }
  const validation = validateSurfaceContractDocument(parsed, stepId);
  if (!validation.ok) {
    return validation;
  }
  return {
    ok: true,
    present: true,
    contract: {
      schemaVersion: SURFACE_CONTRACT_SCHEMA_VERSION,
      surfaces: validation.document.surfaces,
    },
  };
}
