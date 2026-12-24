import type { PackageJsonDependencyUpdate } from "../../../../packages/installer/installer.js";
import { preserveRangeStyle } from "../../../../packages/installer/installer.js";

export interface DependencyUpdateGroup {
  readonly installRoot: string;
  readonly updates: readonly PackageJsonDependencyUpdate[];
}

export interface RootedPackageJsonDependencyUpdate extends PackageJsonDependencyUpdate {
  readonly installRoot: string;
}

/**
 * Groups the planned dependency updates by the directory whose `package.json`
 * is rewritten. Each planned update carries its own install root, so self,
 * global provider and workflow package updates land in the manifest they were
 * planned from.
 */
export function createDependencyUpdateGroups({
  selfUpdates,
  workflowUpdates,
}: {
  readonly selfUpdates: readonly RootedPackageJsonDependencyUpdate[];
  readonly workflowUpdates: readonly RootedPackageJsonDependencyUpdate[];
}): readonly DependencyUpdateGroup[] {
  const groups = new Map<string, PackageJsonDependencyUpdate[]>();
  for (const update of [...selfUpdates, ...workflowUpdates]) {
    addDependencyUpdates(groups, update.installRoot, [update]);
  }
  return [...groups.entries()].map(([installRoot, updates]) => ({ installRoot, updates }));
}

function addDependencyUpdates(
  groups: Map<string, PackageJsonDependencyUpdate[]>,
  installRoot: string,
  updates: readonly PackageJsonDependencyUpdate[],
): void {
  if (updates.length === 0) {
    return;
  }

  let group = groups.get(installRoot);
  if (!group) {
    group = [];
    groups.set(installRoot, group);
  }

  for (const update of updates) {
    group.push({
      packageName: update.packageName,
      targetVersion: update.targetVersion,
      dependencySection: update.dependencySection,
    });
  }
}

/** True when the target version differs from the currently declared range. */
export function isChangedDependencyUpdate(update: {
  readonly currentRange: string;
  readonly targetVersion: string;
}): boolean {
  return preserveRangeStyle(update.currentRange, update.targetVersion) !== update.currentRange;
}
