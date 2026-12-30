import { parseCommand, validateGenericCommand } from "../command-checks/command-checks.js";
import {
  type ResolvedVerificationContract,
  VERIFICATION_COMMAND_KEYS,
  VERIFICATION_COMMAND_MAX_LENGTH,
  VERIFICATION_CONTRACT_FAILURE_CODES,
  VERIFICATION_CONTRACT_PATH,
  VERIFICATION_CONTRACT_SCHEMA_VERSION,
  VERIFICATION_CONTRACT_SUPPORTED_VERSIONS,
  VERIFICATION_GUIDANCE_MAX_LENGTH,
  type VerificationCommandKey,
  type VerificationContractDocument,
  type VerificationContractFailure,
} from "./verification-contract.types.js";

const TOP_LEVEL_KEYS = new Set(["schemaVersion", "commands", "guidance"]);
const COMMAND_KEYS = new Set<string>(VERIFICATION_COMMAND_KEYS);

export type VerificationCommandCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly commandReason?: string };

export type VerificationContractDocumentValidation =
  | { readonly ok: true; readonly document: VerificationContractDocument }
  | { readonly ok: false; readonly failure: VerificationContractFailure };

export function verificationContractInvalidFailure(
  stepId: string,
  details: Readonly<Record<string, unknown>>,
  message: string,
): VerificationContractFailure {
  return {
    code: VERIFICATION_CONTRACT_FAILURE_CODES.invalid,
    message: `${message} (${VERIFICATION_CONTRACT_PATH}, step "${stepId}")`,
    details: { path: VERIFICATION_CONTRACT_PATH, stepId, ...details },
    path: VERIFICATION_CONTRACT_PATH,
    stepId,
  };
}

function unsupportedVersionFailure(
  stepId: string,
  schemaVersion: number,
): VerificationContractFailure {
  return {
    code: VERIFICATION_CONTRACT_FAILURE_CODES.unsupportedVersion,
    message: `Unsupported verification contract schemaVersion ${schemaVersion}; supported version: ${VERIFICATION_CONTRACT_SCHEMA_VERSION}.`,
    details: {
      path: VERIFICATION_CONTRACT_PATH,
      stepId,
      field: "schemaVersion",
      schemaVersion,
      supportedVersions: VERIFICATION_CONTRACT_SUPPORTED_VERSIONS,
    },
    path: VERIFICATION_CONTRACT_PATH,
    stepId,
  };
}

export function verificationContractStateMissingFailure(options: {
  readonly stepId: string;
  readonly missingKeys?: readonly string[];
}): VerificationContractFailure {
  const missing = options.missingKeys ?? [];
  const missingSuffix = missing.length > 0 ? ` Missing persisted keys: ${missing.join(", ")}.` : "";
  return {
    code: VERIFICATION_CONTRACT_FAILURE_CODES.stateMissing,
    message: `Step "${options.stepId}" requires the verification contract persisted by load-charter, but this run has none.${missingSuffix} Start a fresh run so load-charter can resolve the project verification contract.`,
    details: {
      stepId: options.stepId,
      ...(options.missingKeys === undefined ? {} : { missingKeys: options.missingKeys }),
    },
    path: VERIFICATION_CONTRACT_PATH,
    stepId: options.stepId,
  };
}

/**
 * Single command-string rule shared by contract files and synthesized
 * package.json fallback commands: trimmed non-empty, bounded, no newline, and
 * accepted by both the shared parser and generic executable policy.
 */
export function validateVerificationCommandValue(command: string): VerificationCommandCheck {
  if (command.trim().length === 0) {
    return { ok: false, reason: "empty_command" };
  }
  if (command !== command.trim()) {
    return { ok: false, reason: "untrimmed_command" };
  }
  if (command.length > VERIFICATION_COMMAND_MAX_LENGTH) {
    return { ok: false, reason: "command_too_long" };
  }
  if (/[\r\n]/u.test(command)) {
    return { ok: false, reason: "command_contains_newline" };
  }
  const parsed = parseCommand(command);
  if (parsed.ok === false) {
    return { ok: false, reason: "command_parse_failed", commandReason: parsed.reason };
  }
  const allowed = validateGenericCommand(parsed.argv);
  if (allowed.ok === false) {
    return { ok: false, reason: "command_policy_rejected", commandReason: allowed.reason };
  }
  return { ok: true };
}

function invalidDocumentFailure(
  stepId: string,
  details: Readonly<Record<string, unknown>>,
  summary: string,
): VerificationContractDocumentValidation {
  return {
    ok: false,
    failure: verificationContractInvalidFailure(
      stepId,
      details,
      `Invalid project verification contract: ${summary}`,
    ),
  };
}

function missingRequiredKeyFailure(
  stepId: string,
  field: string,
  key?: string,
): VerificationContractDocumentValidation {
  const guidance =
    field === "commands.generatedSync"
      ? " A project with no generated files should either omit .mountain/verification.json and rely on the package.json fallback, or declare an honest real command for generatedSync (never a fake placeholder)."
      : "";
  return invalidDocumentFailure(
    stepId,
    { field, ...(key === undefined ? {} : { key }), reason: "missing_required_key" },
    `required field "${field}" is missing.${guidance}`,
  );
}

/**
 * Validates an already-parsed JSON value against the closed schemaVersion-1
 * contract shape. Throws nothing; every invalid value returns a typed failure.
 */
export function validateVerificationContractDocument(
  value: unknown,
  stepId: string,
): VerificationContractDocumentValidation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalidDocumentFailure(
      stepId,
      { reason: "not_an_object" },
      "document is not an object.",
    );
  }

  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      return invalidDocumentFailure(
        stepId,
        { field: key, reason: "unknown_field" },
        `unknown field "${key}".`,
      );
    }
  }

  if (!Object.hasOwn(record, "schemaVersion")) {
    return missingRequiredKeyFailure(stepId, "schemaVersion");
  }
  const schemaVersion = record.schemaVersion;
  if (typeof schemaVersion !== "number" || !Number.isFinite(schemaVersion)) {
    return invalidDocumentFailure(
      stepId,
      { field: "schemaVersion", reason: "wrong_type" },
      'field "schemaVersion" must be the number 1.',
    );
  }
  if (schemaVersion !== VERIFICATION_CONTRACT_SCHEMA_VERSION) {
    return { ok: false, failure: unsupportedVersionFailure(stepId, schemaVersion) };
  }

  if (!Object.hasOwn(record, "commands")) {
    return missingRequiredKeyFailure(stepId, "commands");
  }
  const commands = record.commands;
  if (typeof commands !== "object" || commands === null || Array.isArray(commands)) {
    return invalidDocumentFailure(
      stepId,
      { field: "commands", reason: "wrong_type" },
      'field "commands" must be an object.',
    );
  }

  const commandsRecord = commands as Record<string, unknown>;
  for (const key of Object.keys(commandsRecord)) {
    if (!COMMAND_KEYS.has(key)) {
      return invalidDocumentFailure(
        stepId,
        { field: `commands.${key}`, key, reason: "unknown_field" },
        `unknown command key "commands.${key}".`,
      );
    }
  }

  const validatedCommands = {} as Record<VerificationCommandKey, string>;
  for (const key of VERIFICATION_COMMAND_KEYS) {
    const field = `commands.${key}`;
    if (!Object.hasOwn(commandsRecord, key)) {
      return missingRequiredKeyFailure(stepId, field, key);
    }
    const command = commandsRecord[key];
    if (typeof command !== "string") {
      return invalidDocumentFailure(
        stepId,
        { field, key, reason: "wrong_type" },
        `field "${field}" must be a string.`,
      );
    }
    const check = validateVerificationCommandValue(command);
    if (check.ok === false) {
      return invalidDocumentFailure(
        stepId,
        {
          field,
          key,
          reason: check.reason,
          ...(check.commandReason === undefined ? {} : { commandReason: check.commandReason }),
        },
        `field "${field}" is not an allowed verification command${check.commandReason === undefined ? "" : `: ${check.commandReason}`}.`,
      );
    }
    validatedCommands[key] = command;
  }

  let guidance: string | undefined;
  if (Object.hasOwn(record, "guidance")) {
    const rawGuidance = record.guidance;
    if (typeof rawGuidance !== "string") {
      return invalidDocumentFailure(
        stepId,
        { field: "guidance", reason: "wrong_type" },
        'field "guidance" must be a string.',
      );
    }
    if (rawGuidance.length > VERIFICATION_GUIDANCE_MAX_LENGTH) {
      return invalidDocumentFailure(
        stepId,
        { field: "guidance", reason: "guidance_too_long" },
        `field "guidance" exceeds ${VERIFICATION_GUIDANCE_MAX_LENGTH} characters.`,
      );
    }
    guidance = rawGuidance;
  }

  return {
    ok: true,
    document: {
      schemaVersion: VERIFICATION_CONTRACT_SCHEMA_VERSION,
      commands: validatedCommands,
      ...(guidance === undefined ? {} : { guidance }),
    },
  };
}

const RESOLVED_SOURCES = new Set(["file", "package_json_fallback", "none"]);
const RESOLVED_CONTRACT_KEYS = new Set(["schemaVersion", "source", "commands", "guidance"]);

function persistedContractStateInvalidFailure(
  stepId: string,
  reason: string,
  field?: string,
): VerificationContractFailure {
  return {
    code: VERIFICATION_CONTRACT_FAILURE_CODES.stateInvalid,
    message: `Step "${stepId}" has a corrupt persisted verification contract (${reason}${field === undefined ? "" : ` at ${field}`}). Start a fresh run so load-charter can resolve the project verification contract.`,
    details: { stepId, reason, ...(field === undefined ? {} : { field }) },
    path: VERIFICATION_CONTRACT_PATH,
    stepId,
  };
}

/**
 * Validates the persisted `ResolvedVerificationContract` shape read on replay,
 * symmetric with the file contract's closed schema. A corrupt persisted value
 * fails closed with `verification_contract_state_invalid` instead of flowing
 * into run config and prompts.
 */
export function validatePersistedVerificationContract(
  value: unknown,
  stepId: string,
):
  | { readonly ok: true; readonly contract: ResolvedVerificationContract }
  | { readonly ok: false; readonly failure: VerificationContractFailure } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "not_an_object"),
    };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!RESOLVED_CONTRACT_KEYS.has(key)) {
      return {
        ok: false,
        failure: persistedContractStateInvalidFailure(stepId, "unknown_field", key),
      };
    }
  }
  if (record.schemaVersion !== VERIFICATION_CONTRACT_SCHEMA_VERSION) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "unsupported_version", "schemaVersion"),
    };
  }
  const source = record.source;
  if (typeof source !== "string" || !RESOLVED_SOURCES.has(source)) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "wrong_type", "source"),
    };
  }
  if (
    typeof record.commands !== "object" ||
    record.commands === null ||
    Array.isArray(record.commands)
  ) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "wrong_type", "commands"),
    };
  }
  const commandsRecord = record.commands as Record<string, unknown>;
  for (const key of Object.keys(commandsRecord)) {
    if (!COMMAND_KEYS.has(key)) {
      return {
        ok: false,
        failure: persistedContractStateInvalidFailure(stepId, "unknown_field", `commands.${key}`),
      };
    }
  }
  const commands = {} as Partial<Record<VerificationCommandKey, string>>;
  for (const key of VERIFICATION_COMMAND_KEYS) {
    if (!Object.hasOwn(commandsRecord, key)) {
      continue;
    }
    const command = commandsRecord[key];
    if (typeof command !== "string") {
      return {
        ok: false,
        failure: persistedContractStateInvalidFailure(stepId, "wrong_type", `commands.${key}`),
      };
    }
    const check = validateVerificationCommandValue(command);
    if (check.ok === false) {
      return {
        ok: false,
        failure: persistedContractStateInvalidFailure(stepId, check.reason, `commands.${key}`),
      };
    }
    commands[key] = command;
  }
  const commandKeys = Object.keys(commands);
  if (source === "file" && commandKeys.length !== VERIFICATION_COMMAND_KEYS.length) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "missing_required_key", "commands"),
    };
  }
  if (source === "none" && commandKeys.length > 0) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "unexpected_commands", "commands"),
    };
  }
  if (source === "package_json_fallback" && commandKeys.length === 0) {
    return {
      ok: false,
      failure: persistedContractStateInvalidFailure(stepId, "missing_commands", "commands"),
    };
  }
  let guidance: string | undefined;
  if (Object.hasOwn(record, "guidance")) {
    const rawGuidance = record.guidance;
    if (typeof rawGuidance !== "string") {
      return {
        ok: false,
        failure: persistedContractStateInvalidFailure(stepId, "wrong_type", "guidance"),
      };
    }
    if (rawGuidance.length > VERIFICATION_GUIDANCE_MAX_LENGTH) {
      return {
        ok: false,
        failure: persistedContractStateInvalidFailure(stepId, "guidance_too_long", "guidance"),
      };
    }
    guidance = rawGuidance;
  }
  return {
    ok: true,
    contract: {
      schemaVersion: VERIFICATION_CONTRACT_SCHEMA_VERSION,
      source: source as ResolvedVerificationContract["source"],
      commands,
      ...(guidance === undefined ? {} : { guidance }),
    },
  };
}
