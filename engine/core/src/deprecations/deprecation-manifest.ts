import { lte } from "semver";

import type {
  DeprecationEntry,
  DeprecationManifest,
  DeprecationStatus,
  DeprecationTargetPackage,
} from "./deprecations.types.js";

// Entries record real breaking changes to the published @trailstep/core or authoring surface.
// P1-C removed the track.json snapshot and the public names that read it.
export const deprecationManifest: DeprecationManifest = [
  {
    package: "@trailstep/core",
    symbol: "TrackSummary",
    deprecatedSince: "0.11.0",
    removedIn: "0.11.0",
    message:
      "TrackSummary was removed: track.json is no longer written or read. Use RunSummary.track, which is rebuilt from the event trail fold.",
  },
  {
    package: "@trailstep/core",
    symbol: "BranchSummary",
    deprecatedSince: "0.11.0",
    removedIn: "0.11.0",
    message:
      "BranchSummary was removed: branches/<id>.json is no longer written or read. Branch state is folded from branch.created/branch.statusChanged events.",
  },
  {
    package: "@trailstep/core",
    symbol: "TrackStateSignal",
    deprecatedSince: "0.11.0",
    removedIn: "0.11.0",
    message:
      "TrackStateSignal was removed: track.json is no longer read. Use classifyRunState, which folds the trail and run.lock.",
  },
  {
    package: "@trailstep/core",
    symbol: "readTrackStateSignal",
    deprecatedSince: "0.11.0",
    removedIn: "0.11.0",
    message:
      "readTrackStateSignal was removed: track.json is no longer read. Use classifyRunState, which folds the trail and run.lock.",
  },
];

export interface FindDeprecationsAsOfQuery {
  readonly package: DeprecationTargetPackage;
  readonly version: string;
}

/**
 * Returns every manifest entry for query.package whose deprecatedSince is at or before
 * query.version, tagged with a severity. Calling this once with version set to a target
 * version naturally captures every entry between the installed version and the target, no matter
 * how many majors are being skipped in one update.
 */
export function findDeprecationsAsOf(
  manifest: DeprecationManifest,
  query: FindDeprecationsAsOfQuery,
): readonly DeprecationStatus[] {
  return manifest
    .filter((entry) => entry.package === query.package && lte(entry.deprecatedSince, query.version))
    .map((entry) => toDeprecationStatus(entry, query.version));
}

function toDeprecationStatus(entry: DeprecationEntry, version: string): DeprecationStatus {
  const isRemoved = entry.removedIn !== undefined && lte(entry.removedIn, version);
  return { ...entry, severity: isRemoved ? "blocking" : "warning" };
}
