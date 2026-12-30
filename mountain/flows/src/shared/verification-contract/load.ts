import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  validateVerificationCommandValue,
  validateVerificationContractDocument,
  verificationContractInvalidFailure,
} from "./schema.js";
import {
  type ResolvedVerificationContract,
  VERIFICATION_COMMAND_KEYS,
  VERIFICATION_CONTRACT_PATH,
  VERIFICATION_CONTRACT_SCHEMA_VERSION,
  type VerificationCommandKey,
  type VerificationContractResolution,
} from "./verification-contract.types.js";

export interface LoadVerificationContractOptions {
  /** `state.projectCwd`, falling back to `state.executionCwd`; passed in, never read ambiently. */
  readonly projectDirectory: string | undefined;
  readonly stepId: string;
}

const FALLBACK_SCRIPT_CANDIDATES: Readonly<Record<VerificationCommandKey, readonly string[]>> = {
  edit: ["verify:quick", "lint", "typecheck"],
  focusedTests: ["test:fast", "test"],
  fullGate: ["verify", "test"],
  realSurface: ["smoke", "test:e2e", "build"],
  generatedSync: ["generated:check"],
};

const FALLBACK_SCRIPT_NAME_PATTERN = /^[A-Za-z0-9_.:@-]+$/u;

const NONE_GUIDANCE =
  "No .mountain/verification.json was found and no usable root package.json scripts matched the generic verification categories. Verification commands are unspecified; declare .mountain/verification.json with real project commands.";

/**
 * Validates one synthesized fallback command with the same bounds, parser and
 * generic policy as a declared contract command. A script name outside the
 * plain-token grammar (shell metacharacters, whitespace or newline) is dropped.
 */
export function synthesizeFallbackCommand(scriptName: string): string | undefined {
  if (!FALLBACK_SCRIPT_NAME_PATTERN.test(scriptName)) {
    return undefined;
  }
  const command = `pnpm run ${scriptName}`;
  return validateVerificationCommandValue(command).ok ? command : undefined;
}

function noneContract(): ResolvedVerificationContract {
  return {
    schemaVersion: VERIFICATION_CONTRACT_SCHEMA_VERSION,
    source: "none",
    commands: {},
    guidance: NONE_GUIDANCE,
  };
}

async function readRootPackageJsonScripts(
  projectDirectory: string,
): Promise<Record<string, unknown> | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(projectDirectory, "package.json"), "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const scripts = (parsed as Record<string, unknown>).scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) {
    return undefined;
  }
  return scripts as Record<string, unknown>;
}

function fallbackCommandsFromScripts(
  scripts: Readonly<Record<string, unknown>>,
): Partial<Record<VerificationCommandKey, string>> {
  const commands: Partial<Record<VerificationCommandKey, string>> = {};
  for (const key of VERIFICATION_COMMAND_KEYS) {
    for (const candidate of FALLBACK_SCRIPT_CANDIDATES[key]) {
      if (!Object.hasOwn(scripts, candidate)) {
        continue;
      }
      const scriptValue = scripts[candidate];
      if (typeof scriptValue !== "string" || scriptValue.trim().length === 0) {
        continue;
      }
      const command = synthesizeFallbackCommand(candidate);
      if (command === undefined) {
        continue;
      }
      commands[key] = command;
      break;
    }
  }
  return commands;
}

/**
 * Resolves `.mountain/verification.json` or the generic root `package.json`
 * script fallback. A missing file is never an error; malformed declarations
 * fail closed with a typed failure.
 */
export async function loadVerificationContract({
  projectDirectory,
  stepId,
}: LoadVerificationContractOptions): Promise<VerificationContractResolution> {
  if (projectDirectory === undefined) {
    return { ok: true, contract: noneContract() };
  }

  const contractPath = join(projectDirectory, VERIFICATION_CONTRACT_PATH);
  let raw: string | undefined;
  try {
    raw = await readFile(contractPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return {
        ok: false,
        failure: verificationContractInvalidFailure(
          stepId,
          { reason: "contract_unreadable", ...(code === undefined ? {} : { errorCode: code }) },
          "Unable to read the project verification contract",
        ),
      };
    }
  }

  if (raw !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        ok: false,
        failure: verificationContractInvalidFailure(
          stepId,
          { reason: "malformed_json" },
          "Project verification contract is not valid JSON",
        ),
      };
    }
    const validation = validateVerificationContractDocument(parsed, stepId);
    if (!validation.ok) {
      return validation;
    }
    const document = validation.document;
    return {
      ok: true,
      contract: {
        schemaVersion: VERIFICATION_CONTRACT_SCHEMA_VERSION,
        source: "file",
        commands: document.commands,
        ...(document.guidance === undefined ? {} : { guidance: document.guidance }),
      },
    };
  }

  const scripts = await readRootPackageJsonScripts(projectDirectory);
  if (scripts === undefined) {
    return { ok: true, contract: noneContract() };
  }
  const commands = fallbackCommandsFromScripts(scripts);
  if (Object.keys(commands).length === 0) {
    return { ok: true, contract: noneContract() };
  }
  return {
    ok: true,
    contract: {
      schemaVersion: VERIFICATION_CONTRACT_SCHEMA_VERSION,
      source: "package_json_fallback",
      commands,
    },
  };
}
