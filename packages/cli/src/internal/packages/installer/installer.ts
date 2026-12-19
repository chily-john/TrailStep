import { spawn } from "node:child_process";
import type { Dirent } from "node:fs";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { isRecord } from "@trailstep/core";

import type {
  PackageCommandResult,
  PackageCommandRunner,
} from "../../command-contract/command-contract.js";
import { hasErrorCode, isNodeError } from "../../project/config/config.js";
import type {
  WorkflowPackageRegistryMetadata,
  WorkflowRegistryContext,
  WorkflowRegistryScope,
} from "../../workflow-vocabulary/workflow-vocabulary.js";
import { installedPackageDirectoryPath } from "./installed-package-path.js";

export { installedPackageDirectoryPath } from "./installed-package-path.js";
export type { NpmPackageMetadata } from "./npm-registry.js";
export { fetchNpmPackageMetadata, NpmRegistryError } from "./npm-registry.js";
export type { PackageInstallSnapshot } from "./package-install-rollback.js";
export {
  createPackageInstallSnapshot,
  rollbackPackageInstall,
} from "./package-install-rollback.js";
export type { PackageJsonDependencyUpdate } from "./package-json-rewrite.js";
export { preserveRangeStyle, rewritePackageJsonDependencies } from "./package-json-rewrite.js";

export type PackageManagerName = "pnpm" | "npm" | "yarn" | "bun";

export type PackageDependencySaveType = "dependencies" | "devDependencies";

export interface PackageManagerCommand {
  command: PackageManagerName;
  args: readonly string[];
}

export interface PackageManagerDetection {
  name: PackageManagerName;
  installCommand: { command: PackageManagerName; args: ["install"] };
  warnings: string[];
}

export interface PackageManagerDetectionOptions {
  cwd: string;
}

const lockfileManagers: ReadonlyArray<{ lockfile: string; name: PackageManagerName }> = [
  { lockfile: "pnpm-lock.yaml", name: "pnpm" },
  { lockfile: "package-lock.json", name: "npm" },
  { lockfile: "yarn.lock", name: "yarn" },
  { lockfile: "bun.lock", name: "bun" },
  { lockfile: "bun.lockb", name: "bun" },
];

export async function detectPackageManager({
  cwd,
}: PackageManagerDetectionOptions): Promise<PackageManagerDetection> {
  for (const candidate of lockfileManagers) {
    if (await fileExists(join(cwd, candidate.lockfile))) {
      return createDetection(candidate.name);
    }
  }

  const packageManagerName = await readPackageManagerName(cwd);
  if (packageManagerName) {
    return createDetection(packageManagerName);
  }

  return createDetection("npm", ["No lockfile or packageManager field found; defaulting to npm."]);
}

interface PackageInstallRunnerOptions {
  cwd: string;
  packageCommandRunner?: PackageCommandRunner;
}

export function createPackageAddCommand({
  packageManager,
  saveType,
  packageSpec,
  workspaceRoot = false,
}: {
  packageManager: PackageManagerName;
  saveType: PackageDependencySaveType;
  packageSpec: string;
  workspaceRoot?: boolean;
}): PackageManagerCommand {
  if (packageManager === "npm") {
    return {
      command: packageManager,
      args: ["install", saveType === "devDependencies" ? "--save-dev" : "--save", packageSpec],
    };
  }

  if (packageManager === "pnpm") {
    const workspaceRootArgs = workspaceRoot ? ["--workspace-root"] : [];
    return {
      command: packageManager,
      args:
        saveType === "devDependencies"
          ? ["add", "--save-dev", ...workspaceRootArgs, packageSpec]
          : ["add", ...workspaceRootArgs, packageSpec],
    };
  }

  return {
    command: packageManager,
    args: saveType === "devDependencies" ? ["add", "--dev", packageSpec] : ["add", packageSpec],
  };
}

export async function isPnpmWorkspaceRoot({ cwd }: { cwd: string }): Promise<boolean> {
  return fileExists(join(cwd, "pnpm-workspace.yaml"));
}

export function createPackageRemoveCommand({
  packageManager,
  packageName,
  workspaceRoot = false,
}: {
  packageManager: PackageManagerName;
  packageName: string;
  workspaceRoot?: boolean;
}): PackageManagerCommand {
  if (packageManager === "pnpm") {
    return {
      command: packageManager,
      args: workspaceRoot ? ["remove", "--workspace-root", packageName] : ["remove", packageName],
    };
  }

  return {
    command: packageManager,
    args: [packageManager === "npm" ? "uninstall" : "remove", packageName],
  };
}

export function createPackageInstallRunner({
  cwd,
  packageCommandRunner = defaultPackageCommandRunner,
}: PackageInstallRunnerOptions): () => Promise<PackageCommandResult> {
  return async () => {
    const detection = await detectPackageManager({ cwd });
    return packageCommandRunner({
      command: detection.installCommand.command,
      args: detection.installCommand.args,
      cwd,
    });
  };
}

export const defaultPackageCommandRunner: PackageCommandRunner = async ({ command, args, cwd }) => {
  const processCommand = packageCommandProcessForPlatform(command, args);
  const child = spawn(processCommand.command, processCommand.args, {
    cwd,
    shell: false,
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";

  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });

  const exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });

  return { exitCode, stdout, stderr };
};

function packageCommandProcessForPlatform(
  command: string,
  args: readonly string[],
): { command: string; args: readonly string[] } {
  if (process.platform === "win32" && isPackageManagerName(command)) {
    return { command: "cmd.exe", args: ["/d", "/s", "/c", command, ...args] };
  }
  return { command, args };
}

function createDetection(
  name: PackageManagerName,
  warnings: string[] = [],
): PackageManagerDetection {
  return { name, installCommand: { command: name, args: ["install"] }, warnings };
}

async function readPackageManagerName(cwd: string): Promise<PackageManagerName | undefined> {
  try {
    const packageJson = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as {
      packageManager?: unknown;
    };
    if (typeof packageJson.packageManager !== "string") {
      return undefined;
    }
    const name = packageJson.packageManager.split("@")[0] ?? "";
    if (isPackageManagerName(name)) {
      return name;
    }
    return undefined;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function isPackageManagerName(value: string): value is PackageManagerName {
  return value === "pnpm" || value === "npm" || value === "yarn" || value === "bun";
}
export interface InstalledPackageManifestCandidate {
  readonly packageName: string;
  readonly manifest: Record<string, unknown>;
}

export interface PackageInstallOptions extends WorkflowRegistryContext {
  readonly scope: WorkflowRegistryScope;
  readonly packageSpec: string;
  readonly saveType: PackageDependencySaveType;
  readonly packageCommandRunner?: PackageCommandRunner;
}

export interface InstalledPackageResult {
  readonly installScope: WorkflowRegistryScope;
  readonly installRoot: string;
}

export class PackageInstallError extends Error {
  readonly installScope: WorkflowRegistryScope;
  readonly installRoot: string;
  readonly packageSpec: string;
  readonly command: PackageManagerCommand;
  readonly exitCode: number;
  readonly stderr?: string;

  constructor(options: {
    readonly installScope: WorkflowRegistryScope;
    readonly installRoot: string;
    readonly packageSpec: string;
    readonly command: PackageManagerCommand;
    readonly exitCode: number;
    readonly stderr?: string;
  }) {
    super(formatPackageInstallFailureMessage(options));
    this.name = "PackageInstallError";
    this.installScope = options.installScope;
    this.installRoot = options.installRoot;
    this.packageSpec = options.packageSpec;
    this.command = options.command;
    this.exitCode = options.exitCode;
    if (options.stderr !== undefined) {
      this.stderr = options.stderr;
    }
  }
}

export function packageInstallRootForScope(
  scope: WorkflowRegistryScope,
  context: WorkflowRegistryContext,
): string {
  if (scope === "global") {
    return join(context.homeDir ?? homedir(), ".trailstep", "packages");
  }
  return context.projectRoot;
}

export function packageInstallRootForMetadata(
  metadata: Pick<WorkflowPackageRegistryMetadata, "installScope">,
  context: WorkflowRegistryContext,
): string {
  return packageInstallRootForScope(metadata.installScope, context);
}

export async function installPackage({
  scope,
  projectRoot,
  homeDir,
  packageSpec,
  saveType,
  packageCommandRunner = defaultPackageCommandRunner,
}: PackageInstallOptions): Promise<InstalledPackageResult> {
  const installRoot = packageInstallRootForScope(scope, {
    projectRoot,
    ...optionalHomeDir(homeDir),
  });
  await ensurePackageJsonExists(installRoot);
  const packageManager = await detectPackageManager({ cwd: installRoot });
  const command = createPackageAddCommand({
    packageManager: packageManager.name,
    saveType,
    packageSpec,
    workspaceRoot:
      packageManager.name === "pnpm" ? await isPnpmWorkspaceRoot({ cwd: installRoot }) : false,
  });
  const result = await packageCommandRunner({
    command: command.command,
    args: command.args,
    cwd: installRoot,
  });
  if (result.exitCode !== 0) {
    throw new PackageInstallError({
      installScope: scope,
      installRoot,
      packageSpec,
      command,
      exitCode: result.exitCode,
      ...(result.stderr === undefined ? {} : { stderr: result.stderr }),
    });
  }
  return { installScope: scope, installRoot };
}

export async function listInstalledPackageManifests(
  installRoot: string,
): Promise<readonly InstalledPackageManifestCandidate[]> {
  const nodeModulesDir = join(installRoot, "node_modules");
  let entries: Dirent<string>[];
  try {
    entries = await readdir(nodeModulesDir, { withFileTypes: true, encoding: "utf8" });
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const candidates: InstalledPackageManifestCandidate[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }

    if (entry.name.startsWith("@")) {
      candidates.push(...(await readScopedPackageManifestCandidates(nodeModulesDir, entry.name)));
      continue;
    }

    const candidate = await readPackageManifestCandidate(
      join(nodeModulesDir, entry.name, "package.json"),
      entry.name,
    );
    if (candidate !== undefined) {
      candidates.push(candidate);
    }
  }

  return candidates;
}

export async function readInstalledPackageManifest(
  installRoot: string,
  packageName: string,
): Promise<Record<string, unknown> | undefined> {
  const packageJsonPath = join(
    installedPackageDirectoryPath(installRoot, packageName),
    "package.json",
  );
  try {
    return await readJsonObject(packageJsonPath);
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function ensurePackageJsonExists(installRoot: string): Promise<void> {
  const packageJsonPath = join(installRoot, "package.json");
  try {
    await readFile(packageJsonPath, "utf8");
  } catch (error) {
    if (!hasErrorCode(error) || error.code !== "ENOENT") {
      throw error;
    }
    await mkdir(installRoot, { recursive: true });
    await writeFile(packageJsonPath, "{}\n", "utf8");
  }
}

async function readScopedPackageManifestCandidates(
  nodeModulesDir: string,
  scopeName: string,
): Promise<readonly InstalledPackageManifestCandidate[]> {
  const scopeDir = join(nodeModulesDir, scopeName);
  let entries: Dirent<string>[];
  try {
    entries = await readdir(scopeDir, { withFileTypes: true, encoding: "utf8" });
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const candidates: InstalledPackageManifestCandidate[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    const packageName = `${scopeName}/${entry.name}`;
    const candidate = await readPackageManifestCandidate(
      join(scopeDir, entry.name, "package.json"),
      packageName,
    );
    if (candidate !== undefined) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

async function readPackageManifestCandidate(
  packageJsonPath: string,
  packageName: string,
): Promise<InstalledPackageManifestCandidate | undefined> {
  try {
    const manifest = await readJsonObject(packageJsonPath);
    return { packageName, manifest };
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
  return isRecord(parsed) ? parsed : {};
}

function formatPackageInstallFailureMessage(options: {
  readonly packageSpec: string;
  readonly command: PackageManagerCommand;
  readonly exitCode: number;
  readonly stderr?: string;
}): string {
  return [
    `${[options.command.command, ...options.command.args].join(" ")} failed for ${options.packageSpec} with exit code ${options.exitCode}.`,
    options.stderr,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("\n");
}

function optionalHomeDir(homeDir: string | undefined): { readonly homeDir?: string } {
  return homeDir === undefined ? {} : { homeDir };
}
