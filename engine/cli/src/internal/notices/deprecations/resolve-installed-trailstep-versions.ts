import { resolveInstalledPackageManifest } from "../../workflows/discovery/discovery.js";

export interface ResolveInstalledTrailStepVersionsOptions {
  readonly cwd: string;
}

export type InstalledTrailStepVersions = ReadonlyMap<
  string,
  { readonly installedVersion?: string; readonly targetVersion: string }
>;

export async function resolveInstalledTrailStepVersions({
  cwd,
}: ResolveInstalledTrailStepVersionsOptions): Promise<InstalledTrailStepVersions> {
  const versions = new Map<
    string,
    { readonly installedVersion?: string; readonly targetVersion: string }
  >();

  for (const packageName of ["@trailstep/core", "@trailstep/authoring"] as const) {
    const manifest = await resolveInstalledPackageManifest(packageName, cwd);
    const installedVersion = manifest?.packageJson.version;
    if (typeof installedVersion !== "string") {
      continue;
    }
    versions.set(packageName, { installedVersion, targetVersion: installedVersion });
  }

  return versions;
}
