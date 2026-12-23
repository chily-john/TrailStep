import { withTrailstepTmpDirEnv } from "../../../../../../contracts/trailstep/trailstep.js";

/** Enforces the reserved runtime tmp env after manifest env merge. */
export function resolveManifestWorkingChildEnv(
  inherited: Readonly<Record<string, string | undefined>> | undefined,
  providerEnv: Readonly<Record<string, string>> | undefined,
  tmpDir: string | undefined,
): Record<string, string> | undefined {
  if (tmpDir === undefined) {
    return providerEnv === undefined ? undefined : { ...providerEnv };
  }
  return withTrailstepTmpDirEnv(providerEnv ?? inherited, tmpDir);
}
