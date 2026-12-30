// Verifies pnpm-lock.yaml importer specifiers and its `settings` block match the
// workspace manifests and the declared pnpm settings.
//
// Catches manifest/lockfile drift locally and in CI *before* `pnpm install --frozen-lockfile`
// fails with a cryptic ERR_PNPM_OUTDATED_LOCKFILE. The drift modes seen in practice:
//   - a manifest specifier changed without running `pnpm install` (lockfile stale)
//   - the lockfile regenerated on a dirty tree, so it records specifiers from uncommitted
//     package.json changes that are not part of the commit (lockfile over-recorded)
//   - a `settings` block that disagrees with the declared pnpm settings or the pnpm defaults
//     (for example autoInstallPeers true in the lockfile while config says false, or an
//     inert legacy .npmrc key that pnpm ignores)
// Fix for both: commit manifest changes first, then on a CLEAN tree run
// `pnpm install --lockfile-only` (or `pnpm install`) and commit the updated
// pnpm-lock.yaml. Never regenerate on a dirty tree: uncommitted manifest edits
// get baked into the lockfile and fail CI `pnpm install --frozen-lockfile`.
//
// Settings source of truth (pnpm 10+): `pnpm-workspace.yaml` declared settings override
// legacy `.npmrc` keys, and otherwise pnpm's defaults apply. The lockfile freezes the
// effective settings that affect resolution; we compare only settings the lockfile records
// (or that config explicitly declares) so unknown future keys are never guessed.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ArchInventoryApi } from "./arch-inventory.js";

const root = process.cwd();

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

const depGroups = ["dependencies", "devDependencies", "optionalDependencies"] as const;

type DependencyGroupName = (typeof depGroups)[number];

type Dependency = { name: string; specifier: string | null };

type DependencyGroup = Map<string, Dependency>;

type Importer = Map<string, DependencyGroup>;

type Manifest = Partial<Record<DependencyGroupName, Record<string, string>>>;

type ManifestSpecifier = { name: string; group: DependencyGroupName; specifier: string };

type LockfileSpecifier = { name: string; group: DependencyGroupName; specifier: string | null };

function isDependencyGroup(name: string): name is DependencyGroupName {
  return (depGroups as readonly string[]).includes(name);
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

type SettingValue = string | boolean | number;

const LOCKFILE_SETTING_DEFAULTS: Readonly<Record<string, SettingValue>> = {
  autoInstallPeers: true,
  excludeLinksFromLockfile: false,
};

const NPMRC_SETTING_NAMES: Readonly<Record<string, string>> = {
  "auto-install-peers": "autoInstallPeers",
  "exclude-links-from-lockfile": "excludeLinksFromLockfile",
  "inject-workspace-packages": "injectWorkspacePackages",
  "dedupe-direct-deps": "dedupeDirectDeps",
  "peers-suffix-max-length": "peersSuffixMaxLength",
};

function parseSettingValue(raw: string): SettingValue {
  const value = unquote(raw);
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  if (/^-?\d+(?:\.\d+)?$/u.test(value)) {
    return Number(value);
  }
  return value;
}

function settingKey(name: string): string {
  const mapped = NPMRC_SETTING_NAMES[name];
  if (mapped !== undefined) {
    return mapped;
  }
  return name.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());
}

function parseLockfileSettings(lockfileText: string): Map<string, SettingValue> {
  const lines = lockfileText.split(/\r?\n/u);
  const settings = new Map<string, SettingValue>();
  let inSettings = false;

  for (const line of lines) {
    if (/^settings:\s*$/u.test(line)) {
      inSettings = true;
      continue;
    }
    if (inSettings && line.length > 0 && !/^\s/u.test(line)) {
      break;
    }
    if (!inSettings) {
      continue;
    }
    const match = /^ {2}([A-Za-z0-9_-]+):\s*(.+?)\s*$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      settings.set(match[1], parseSettingValue(match[2]));
    }
  }

  return settings;
}

function tryReadText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * pnpm-workspace.yaml settings: top-level scalar keys and a nested `settings:`
 * block (both camelCase and kebab-case keys are accepted and normalized).
 */
function parseWorkspaceSettings(text: string | undefined): Map<string, SettingValue> {
  const settings = new Map<string, SettingValue>();
  if (text === undefined) {
    return settings;
  }
  let inSettingsBlock = false;
  for (const line of text.split(/\r?\n/u)) {
    if (/^settings:\s*$/u.test(line)) {
      inSettingsBlock = true;
      continue;
    }
    if (inSettingsBlock) {
      if (/^\s+/u.test(line)) {
        const nested = /^\s+([A-Za-z0-9_-]+):\s*(.+?)\s*$/u.exec(line);
        if (nested?.[1] !== undefined && nested[2] !== undefined) {
          settings.set(settingKey(nested[1]), parseSettingValue(nested[2]));
        }
        continue;
      }
      inSettingsBlock = false;
    }
    if (!/^\s/u.test(line) && !line.trimStart().startsWith("#")) {
      const match = /^([A-Za-z0-9_-]+):\s*(.+?)\s*$/u.exec(line);
      if (match?.[1] !== undefined && match[2] !== undefined) {
        settings.set(settingKey(match[1]), parseSettingValue(match[2]));
      }
    }
  }
  return settings;
}

function parseNpmrcSettings(text: string | undefined): Map<string, SettingValue> {
  const settings = new Map<string, SettingValue>();
  if (text === undefined) {
    return settings;
  }
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }
    const separator = trimmed.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const rawKey = trimmed.slice(0, separator).trim();
    const rawValue = trimmed.slice(separator + 1).trim();
    const key = settingKey(rawKey);
    if (
      NPMRC_SETTING_NAMES[rawKey] !== undefined ||
      Object.hasOwn(LOCKFILE_SETTING_DEFAULTS, key)
    ) {
      settings.set(key, parseSettingValue(rawValue));
    }
  }
  return settings;
}

function settingsProblems(
  lockfileSettings: Map<string, SettingValue>,
  workspaceSettings: Map<string, SettingValue>,
  npmrcSettings: Map<string, SettingValue>,
): string[] {
  const problems: string[] = [];
  const keys = new Set<string>([
    ...lockfileSettings.keys(),
    ...workspaceSettings.keys(),
    ...npmrcSettings.keys(),
  ]);
  for (const key of [...keys].sort()) {
    const declaredByWorkspace = workspaceSettings.get(key);
    const declaredByNpmrc = npmrcSettings.get(key);
    const hasDeclared = declaredByWorkspace !== undefined || declaredByNpmrc !== undefined;
    const expected =
      declaredByWorkspace ?? declaredByNpmrc ?? LOCKFILE_SETTING_DEFAULTS[key] ?? undefined;
    if (expected === undefined) {
      continue;
    }
    const actual = lockfileSettings.get(key);
    if (actual === undefined) {
      // Only settings pnpm freezes in the lockfile are required when declared;
      // workspace-only settings such as minimumReleaseAge never appear there.
      if (hasDeclared && Object.hasOwn(LOCKFILE_SETTING_DEFAULTS, key)) {
        problems.push(
          `pnpm-lock.yaml settings > ${key} is declared (${String(expected)}) but missing from the lockfile`,
        );
      }
      continue;
    }
    if (actual !== expected) {
      const source =
        declaredByWorkspace !== undefined
          ? "pnpm-workspace.yaml"
          : declaredByNpmrc !== undefined
            ? ".npmrc"
            : "pnpm default";
      problems.push(
        `pnpm-lock.yaml settings > ${key} mismatch (lockfile: ${String(actual)}, expected: ${String(
          expected,
        )} from ${source})`,
      );
    }
  }
  return problems;
}

/** A YAML mapping block (overrides) as key -> raw scalar value. */
function parseMappingBlock(text: string | undefined, section: string): Map<string, string> {
  const entries = new Map<string, string>();
  if (text === undefined) {
    return entries;
  }
  const lines = text.split(/\r?\n/u);
  let inSection = false;
  for (const rawLine of lines) {
    const line = stripYamlComment(rawLine);
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    if (!inSection) {
      if (new RegExp(`^${section}:\\s*$`, "u").test(trimmed) && !/^\s/u.test(line)) {
        inSection = true;
      }
      continue;
    }
    if (!/^\s/u.test(line) || !trimmed.includes(":")) {
      inSection = false;
      continue;
    }
    const separator = trimmed.indexOf(":");
    const key = unquote(trimmed.slice(0, separator));
    const value = unquote(trimmed.slice(separator + 1));
    if (key !== "" && value !== "") {
      entries.set(key, value);
    }
  }
  return entries;
}

function stripYamlComment(line: string): string {
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
    } else if (character === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

function overridesProblems(
  lockfileText: string,
  workspaceText: string | undefined,
  rootManifestText: string | undefined,
): string[] {
  const lockOverrides = parseMappingBlock(lockfileText, "overrides");
  const workspaceOverrides = parseMappingBlock(workspaceText, "overrides");
  const manifestOverrides = new Map<string, string>();
  if (rootManifestText !== undefined) {
    try {
      const manifest = JSON.parse(rootManifestText) as { pnpm?: { overrides?: unknown } };
      const declared = manifest.pnpm?.overrides;
      if (declared !== null && typeof declared === "object" && !Array.isArray(declared)) {
        for (const [key, value] of Object.entries(declared)) {
          if (typeof value === "string") {
            manifestOverrides.set(key, value);
          }
        }
      }
    } catch {
      // A malformed root manifest is reported through the lockfile-sync gate
      // elsewhere; overrides comparison simply falls back to the workspace.
    }
  }
  const expectedOverrides = new Map<string, string>([
    ...manifestOverrides.entries(),
    ...workspaceOverrides.entries(),
  ]);
  const problems: string[] = [];
  const keys = new Set<string>([...lockOverrides.keys(), ...expectedOverrides.keys()]);
  for (const key of [...keys].sort()) {
    const expected = expectedOverrides.get(key);
    const actual = lockOverrides.get(key);
    if (expected === undefined) {
      problems.push(
        `pnpm-lock.yaml overrides > ${key} is recorded (${String(actual)}) but not declared in pnpm-workspace.yaml or package.json pnpm.overrides (stale lockfile override; run pnpm install on a clean tree)`,
      );
    } else if (actual === undefined) {
      problems.push(
        `pnpm-lock.yaml overrides > ${key} is declared (${expected}) but missing from the lockfile`,
      );
    } else if (actual !== expected) {
      const source = workspaceOverrides.has(key)
        ? "pnpm-workspace.yaml"
        : "package.json pnpm.overrides";
      problems.push(
        `pnpm-lock.yaml overrides > ${key} mismatch (lockfile: ${actual}, expected: ${expected} from ${source})`,
      );
    }
  }
  return problems;
}

function parseLockfileImporters(lockfileText: string): Map<string, Importer> {
  const lines = lockfileText.split(/\r?\n/u);
  const importers = new Map<string, Importer>();
  let inImporters = false;
  let currentImporter: Importer | null = null;
  let currentGroup: DependencyGroup | null = null;
  let currentDep: Dependency | null = null;

  for (const line of lines) {
    if (/^importers:\s*$/u.test(line)) {
      inImporters = true;
      continue;
    }
    if (inImporters && line.length > 0 && !/^\s/u.test(line)) {
      break; // next top-level section (packages:, snapshots:, ...)
    }
    if (!inImporters) {
      continue;
    }

    const importerMatch = /^ {2}(.+):\s*$/u.exec(line);
    const groupMatch = /^ {4}(\S+):\s*$/u.exec(line);
    const depMatch = /^ {6}(.+):\s*$/u.exec(line);
    const specifierMatch = /^ {8}specifier:\s*(.+?)\s*$/u.exec(line);

    const importerName = importerMatch?.[1];
    const groupName = groupMatch?.[1];
    const dependencyName = depMatch?.[1];
    const specifierValue = specifierMatch?.[1];

    if (specifierMatch && currentDep && specifierValue !== undefined) {
      currentDep.specifier = unquote(specifierValue);
      currentDep = null;
    } else if (depMatch && currentGroup && dependencyName !== undefined) {
      currentDep = { name: unquote(dependencyName), specifier: null };
      currentGroup.set(currentDep.name, currentDep);
    } else if (
      groupMatch &&
      currentImporter &&
      groupName !== undefined &&
      isDependencyGroup(groupName)
    ) {
      currentGroup = new Map();
      currentImporter.set(groupName, currentGroup);
    } else if (importerMatch && importerName !== undefined) {
      currentImporter = new Map();
      currentGroup = null;
      importers.set(unquote(importerName), currentImporter);
    } else if (/^ {2}\S/u.test(line) || /^ {4}\S/u.test(line)) {
      currentGroup = null; // an unrelated key inside an importer
    }
  }

  return importers;
}

function workspacePackageDirectories(): string[] {
  const discovered = inventoryModule.discoverProjectRoots(root);
  if (discovered.unavailableRoots.length > 0) {
    throw new Error(
      `workspace roots must be enumerable: ${JSON.stringify(discovered.unavailableRoots)}`,
    );
  }
  const directories = new Set([".", ...discovered.packages.map((pkg) => pkg.path)]);
  return [...directories].sort();
}

function manifestSpecifiers(manifest: Manifest): Map<string, ManifestSpecifier> {
  const specifiers = new Map<string, ManifestSpecifier>();
  for (const group of depGroups) {
    for (const [name, range] of Object.entries(manifest[group] ?? {})) {
      specifiers.set(`${group} > ${name}`, { name, group, specifier: String(range) });
    }
  }
  return specifiers;
}

function lockfileSpecifiers(importer: Importer | undefined): Map<string, LockfileSpecifier> {
  const specifiers = new Map<string, LockfileSpecifier>();
  for (const group of depGroups) {
    for (const dep of importer?.get(group)?.values() ?? []) {
      specifiers.set(`${group} > ${dep.name}`, { name: dep.name, group, specifier: dep.specifier });
    }
  }
  return specifiers;
}

const lockfileText = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
const importers = parseLockfileImporters(lockfileText);
const problems: string[] = [
  ...settingsProblems(
    parseLockfileSettings(lockfileText),
    parseWorkspaceSettings(tryReadText(join(root, "pnpm-workspace.yaml"))),
    parseNpmrcSettings(tryReadText(join(root, ".npmrc"))),
  ),
  ...overridesProblems(
    lockfileText,
    tryReadText(join(root, "pnpm-workspace.yaml")),
    tryReadText(join(root, "package.json")),
  ),
];

for (const directory of workspacePackageDirectories()) {
  const manifest = JSON.parse(
    readFileSync(join(root, directory, "package.json"), "utf8"),
  ) as Manifest;
  const importerKey = directory === "." ? "." : directory.replaceAll("\\", "/");
  const manifestDeps = manifestSpecifiers(manifest);
  const lockfileDeps = lockfileSpecifiers(importers.get(importerKey));

  if (manifestDeps.size > 0 && !importers.has(importerKey)) {
    problems.push(`${importerKey}: missing from pnpm-lock.yaml importers entirely`);
    continue;
  }

  for (const [key, manifestDep] of manifestDeps) {
    const lockfileDep = lockfileDeps.get(key);
    if (!lockfileDep) {
      problems.push(
        `${importerKey}: ${manifestDep.group} > ${manifestDep.name} is in package.json (${manifestDep.specifier}) but missing from pnpm-lock.yaml`,
      );
    } else if (lockfileDep.specifier !== manifestDep.specifier) {
      problems.push(
        `${importerKey}: ${manifestDep.group} > ${manifestDep.name} specifier mismatch (lockfile: ${lockfileDep.specifier}, manifest: ${manifestDep.specifier})`,
      );
    }
  }
  for (const [key, lockfileDep] of lockfileDeps) {
    if (!manifestDeps.has(key)) {
      problems.push(
        `${importerKey}: ${lockfileDep.group} > ${lockfileDep.name} is in pnpm-lock.yaml (${lockfileDep.specifier}) but missing from package.json (lockfile regenerated from uncommitted manifest changes?)`,
      );
    }
  }
}

if (problems.length > 0) {
  console.error("pnpm-lock.yaml is out of sync with workspace manifests:");
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  console.error("");
  console.error(
    "Fix: commit manifest changes first, then on a CLEAN tree run `pnpm install --lockfile-only` (or `pnpm install`) and commit pnpm-lock.yaml.",
  );
  console.error(
    "Never regenerate the lockfile on a dirty tree: uncommitted manifest edits get baked in and fail CI `pnpm install --frozen-lockfile`.",
  );
  process.exit(1);
}

console.log("pnpm-lock.yaml is in sync with all workspace manifests and settings.");
