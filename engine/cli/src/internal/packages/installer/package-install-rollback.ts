import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { hasErrorCode } from "../../project/config/config.js";
import { installedPackageDirectoryPath } from "./installed-package-path.js";

const INSTALL_ROOT_SNAPSHOT_FILES = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
] as const;

interface PackageInstallFileSnapshot {
  readonly path: string;
  readonly existed: boolean;
  readonly contents?: Uint8Array;
}

interface PackageInstallDirectorySnapshot {
  readonly path: string;
  readonly existed: boolean;
  readonly backupRoot?: string;
  readonly backupPath?: string;
}

export interface PackageInstallSnapshot {
  readonly installRoot: string;
  readonly packageName?: string;
  readonly files: readonly PackageInstallFileSnapshot[];
  readonly packageDirectory?: PackageInstallDirectorySnapshot;
}

interface CreatePackageInstallSnapshotOptions {
  readonly installRoot: string;
  readonly packageName?: string;
}

export async function createPackageInstallSnapshot({
  installRoot,
  packageName,
}: CreatePackageInstallSnapshotOptions): Promise<PackageInstallSnapshot> {
  const files = await Promise.all(
    INSTALL_ROOT_SNAPSHOT_FILES.map((fileName) => snapshotFile(join(installRoot, fileName))),
  );
  const packageDirectory =
    packageName === undefined
      ? undefined
      : await snapshotDirectory(installedPackageDirectoryPath(installRoot, packageName));

  return {
    installRoot,
    ...(packageName === undefined ? {} : { packageName }),
    files,
    ...(packageDirectory === undefined ? {} : { packageDirectory }),
  };
}

export function recordInstalledPackageDirectory(
  snapshot: PackageInstallSnapshot,
  packageName: string,
  options: { readonly existedBefore: boolean },
): PackageInstallSnapshot {
  return {
    ...snapshot,
    packageName,
    ...(snapshot.packageDirectory !== undefined || options.existedBefore
      ? {}
      : {
          packageDirectory: {
            path: installedPackageDirectoryPath(snapshot.installRoot, packageName),
            existed: false,
          },
        }),
  };
}

/**
 * Discards post-success temporary backups. Cleanup failures are reported as a
 * warning so a successful config write is never reported as a failed command.
 */
export async function discardPackageInstallSnapshot(
  snapshot: PackageInstallSnapshot,
  io: { writeError(line: string): void },
): Promise<void> {
  try {
    await removeDirectoryBackups(snapshot);
  } catch (error) {
    io.writeError(
      `Warning: failed to clean up temporary package install backups in ${snapshot.installRoot}: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}

export async function reportPackageInstallRollback(
  snapshot: PackageInstallSnapshot,
  packageName: string,
  scope: string,
  io: { writeError(line: string): void },
): Promise<void> {
  try {
    await rollbackPackageInstall(snapshot);
    io.writeError(`Cleanup: rolled back package install for ${packageName} in ${scope} scope.`);
  } catch (cleanupError) {
    io.writeError(
      `Cleanup failed for package ${packageName} in ${scope} scope: ${cleanupError instanceof Error ? cleanupError.message : "unknown error"}`,
    );
  }
}

async function rollbackPackageInstall(snapshot: PackageInstallSnapshot): Promise<void> {
  const failures: string[] = [];

  for (const file of snapshot.files) {
    try {
      await restoreFile(file);
    } catch (error) {
      failures.push(formatRollbackFailure(file.path, error));
    }
  }

  if (snapshot.packageDirectory !== undefined) {
    try {
      await restoreDirectory(snapshot.packageDirectory, snapshot.installRoot);
    } catch (error) {
      failures.push(formatRollbackFailure(snapshot.packageDirectory.path, error));
    }
  }

  try {
    await removeDirectoryBackups(snapshot);
  } catch (error) {
    failures.push(formatRollbackFailure("temporary rollback backup", error));
  }

  if (failures.length > 0) {
    throw new Error(`Package install rollback incomplete: ${failures.join("; ")}`);
  }
}

async function snapshotFile(path: string): Promise<PackageInstallFileSnapshot> {
  try {
    return { path, existed: true, contents: await readFile(path) };
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return { path, existed: false };
    }
    throw error;
  }
}

async function snapshotDirectory(path: string): Promise<PackageInstallDirectorySnapshot> {
  try {
    await stat(path);
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return { path, existed: false };
    }
    throw error;
  }

  const backupRoot = await mkdtemp(join(tmpdir(), "trailstep-package-rollback-"));
  const backupPath = join(backupRoot, "package");
  await cp(path, backupPath, { recursive: true, force: true });
  return { path, existed: true, backupRoot, backupPath };
}

async function restoreFile(snapshot: PackageInstallFileSnapshot): Promise<void> {
  if (!snapshot.existed) {
    await rm(snapshot.path, { force: true });
    return;
  }

  if (snapshot.contents === undefined) {
    throw new Error("snapshot contents were missing");
  }
  await mkdir(dirname(snapshot.path), { recursive: true });
  await writeFile(snapshot.path, snapshot.contents);
}

async function restoreDirectory(
  snapshot: PackageInstallDirectorySnapshot,
  installRoot: string,
): Promise<void> {
  if (!snapshot.existed) {
    await rm(snapshot.path, { recursive: true, force: true });
    await removeEmptyPackageParentDirectories(snapshot.path, installRoot);
    return;
  }

  if (snapshot.backupPath === undefined) {
    throw new Error("directory backup path was missing");
  }
  await rm(snapshot.path, { recursive: true, force: true });
  await mkdir(dirname(snapshot.path), { recursive: true });
  await cp(snapshot.backupPath, snapshot.path, { recursive: true, force: true });
}

async function removeDirectoryBackups(snapshot: PackageInstallSnapshot): Promise<void> {
  const backupRoot = snapshot.packageDirectory?.backupRoot;
  if (backupRoot !== undefined) {
    await rm(backupRoot, { recursive: true, force: true });
  }
}

async function removeEmptyPackageParentDirectories(
  packagePath: string,
  installRoot: string,
): Promise<void> {
  const nodeModulesPath = join(installRoot, "node_modules");
  let currentPath = dirname(packagePath);

  while (currentPath !== nodeModulesPath) {
    let entries: string[];
    try {
      entries = await readdir(currentPath);
    } catch (error) {
      if (hasErrorCode(error) && error.code === "ENOENT") {
        return;
      }
      throw error;
    }

    if (entries.length > 0) {
      return;
    }

    await rm(currentPath, { recursive: true, force: true });
    currentPath = dirname(currentPath);
  }
}

function formatRollbackFailure(path: string, error: unknown): string {
  return `${path}: ${error instanceof Error ? error.message : "unknown error"}`;
}
