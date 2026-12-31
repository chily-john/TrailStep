import {
  ARTIFACT_KINDS,
  READINESS_KINDS,
  SURFACE_CONTRACT_LIMITS,
  SURFACE_KINDS,
  type SurfaceArtifactExpectation,
  type SurfaceArtifactsSpec,
  type SurfaceDefinition,
  type SurfaceDriveExpectation,
  type SurfaceDriveScenario,
  type SurfaceLaunch,
  type SurfaceReadiness,
  type SurfaceSimulation,
} from "./surface-contract.types.js";

type UnknownRecord = Record<string, unknown>;

export const SURFACE_CONTRACT_TOP_LEVEL_KEYS = new Set(["schemaVersion", "surfaces"]);
const SURFACE_KEYS = new Set([
  "kind",
  "cwd",
  "launch",
  "readiness",
  "drive",
  "simulations",
  "artifacts",
  "timeoutMs",
]);
const LAUNCH_KEYS = new Set(["command", "env"]);
const READINESS_KEYS = new Set(["kind", "url", "pattern", "timeoutMs"]);
const DRIVE_KEYS = new Set(["id", "command", "timeoutMs", "expect"]);
const EXPECT_KEYS = new Set(["exitCode", "stdoutPattern"]);
const SIMULATION_KEYS = new Set([
  "id",
  "command",
  "sizes",
  "seedFlag",
  "seed",
  "metricsPath",
  "timeoutMs",
]);
const ARTIFACTS_KEYS = new Set(["dir", "expect"]);
const ARTIFACT_EXPECT_KEYS = new Set(["kind", "glob", "mediaType", "required"]);

export const SURFACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const MEDIA_TYPE_PATTERN = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/u;
const DRIVE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export class SurfaceFieldError extends Error {
  readonly details: Readonly<Record<string, unknown>>;
  constructor(details: Readonly<Record<string, unknown>>, message: string) {
    super(message);
    this.details = details;
  }
}

function fail(field: string, reason: string, extra: UnknownRecord = {}): never {
  throw new SurfaceFieldError({ field, reason, ...extra }, `field "${field}" ${reason}.`);
}

function expectRecord(value: unknown, field: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(field, "must_be_object", { reason: "wrong_type" });
  }
  return value as UnknownRecord;
}

function rejectUnknown(record: UnknownRecord, allowed: ReadonlySet<string>, field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      const path = field === "" ? key : `${field}.${key}`;
      throw new SurfaceFieldError(
        { field: path, key, reason: "unknown_field" },
        `unknown field "${path}".`,
      );
    }
  }
}

function expectString(value: unknown, field: string, options: { nonEmpty?: boolean } = {}): string {
  if (typeof value !== "string") {
    fail(field, "wrong_type");
  }
  const text = value;
  if (options.nonEmpty === true && text.trim().length === 0) {
    fail(field, "empty_string");
  }
  if (/[\r\n\0]/u.test(text)) {
    fail(field, "invalid_characters");
  }
  if (text.length > SURFACE_CONTRACT_LIMITS.maxArgLength) {
    fail(field, "too_long");
  }
  return text;
}

function expectPositiveInteger(value: unknown, field: string, max?: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    fail(field, "wrong_type");
  }
  if (max !== undefined && value > max) {
    fail(field, "above_limit");
  }
  return value;
}

function expectTimeout(value: unknown, field: string): number {
  return expectPositiveInteger(value, field, SURFACE_CONTRACT_LIMITS.maxTimeoutMs);
}

function expectArgv(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    fail(field, "wrong_type");
  }
  if (value.length === 0) {
    fail(field, "empty_command");
  }
  if (value.length > SURFACE_CONTRACT_LIMITS.maxArgvLength) {
    fail(field, "too_many_args");
  }
  const argv = value.map((entry, index) => {
    if (typeof entry !== "string") {
      fail(`${field}.${index}`, "wrong_type");
    }
    if (/[\0]/u.test(entry)) {
      fail(`${field}.${index}`, "invalid_characters");
    }
    if (entry.length > SURFACE_CONTRACT_LIMITS.maxArgLength) {
      fail(`${field}.${index}`, "too_long");
    }
    return entry;
  });
  if ((argv[0] ?? "").trim().length === 0) {
    fail(`${field}.0`, "empty_command");
  }
  return argv;
}

function validatePattern(value: unknown, field: string): string {
  const pattern = expectString(value, field, { nonEmpty: true });
  if (pattern.length > SURFACE_CONTRACT_LIMITS.maxPatternLength) {
    fail(field, "too_long");
  }
  const probe = pattern.replaceAll("{{port}}", "1").replaceAll("{{artifacts}}", "artifacts");
  try {
    new RegExp(probe, "u");
  } catch {
    fail(field, "invalid_pattern");
  }
  return pattern;
}

function validateRelativePath(value: unknown, field: string): string {
  const text = expectString(value, field, { nonEmpty: true });
  if (text.includes("\0")) {
    fail(field, "invalid_characters");
  }
  if (text.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(text) || text.startsWith("\\\\")) {
    fail(field, "absolute_path");
  }
  const segments = text.split(/[\\/]/u);
  if (segments.includes("..")) {
    fail(field, "path_traversal");
  }
  return text;
}

function validateLaunch(value: unknown, field: string): SurfaceLaunch {
  const record = expectRecord(value, field);
  rejectUnknown(record, LAUNCH_KEYS, field);
  if (!Object.hasOwn(record, "command")) {
    fail(`${field}.command`, "missing_required_key");
  }
  const command = expectArgv(record.command, `${field}.command`);
  let env: Record<string, string> | undefined;
  if (Object.hasOwn(record, "env")) {
    const envRecord = expectRecord(record.env, `${field}.env`);
    const entries = Object.entries(envRecord);
    if (entries.length > SURFACE_CONTRACT_LIMITS.maxEnvEntries) {
      fail(`${field}.env`, "above_limit");
    }
    env = {};
    for (const [key, raw] of entries) {
      if (key.trim().length === 0) {
        fail(`${field}.env.${key}`, "empty_string");
      }
      if (/[\r\n\0=]/u.test(key)) {
        fail(`${field}.env.${key}`, "invalid_key");
      }
      if (typeof raw !== "string") {
        fail(`${field}.env.${key}`, "wrong_type");
      }
      if (raw.length > SURFACE_CONTRACT_LIMITS.maxArgLength) {
        fail(`${field}.env.${key}`, "too_long");
      }
      env[key] = raw;
    }
  }
  return { command, ...(env === undefined ? {} : { env }) };
}

function validateReadiness(value: unknown, field: string): SurfaceReadiness {
  const record = expectRecord(value, field);
  rejectUnknown(record, READINESS_KEYS, field);
  if (!Object.hasOwn(record, "kind")) {
    fail(`${field}.kind`, "missing_required_key");
  }
  const kind = record.kind;
  if (typeof kind !== "string" || !(READINESS_KINDS as readonly string[]).includes(kind)) {
    fail(`${field}.kind`, "invalid_enum");
  }
  const readinessKind = kind as SurfaceReadiness["kind"];
  let url: string | undefined;
  let pattern: string | undefined;
  if (readinessKind === "http" || readinessKind === "tcp" || readinessKind === "file") {
    if (!Object.hasOwn(record, "url")) {
      fail(`${field}.url`, "missing_required_key");
    }
    url =
      readinessKind === "file"
        ? validateRelativePath(record.url, `${field}.url`)
        : expectString(record.url, `${field}.url`, { nonEmpty: true });
    if (Object.hasOwn(record, "pattern")) {
      fail(`${field}.pattern`, "not_allowed_for_kind");
    }
    if (readinessKind === "http") {
      const probe = url.replaceAll("{{port}}", "1").replaceAll("{{artifacts}}", "artifacts");
      let parsed: URL;
      try {
        parsed = new URL(probe);
      } catch {
        fail(`${field}.url`, "invalid_url");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        fail(`${field}.url`, "invalid_url");
      }
    }
    if (readinessKind === "tcp") {
      const probe = url.replaceAll("{{port}}", "1").replaceAll("{{artifacts}}", "artifacts");
      let portPart: string;
      try {
        portPart = probe.includes("://")
          ? new URL(probe).port
          : probe.slice(probe.lastIndexOf(":") + 1);
      } catch {
        fail(`${field}.url`, "invalid_url");
      }
      if (!/^\d+$/u.test(portPart) || Number(portPart) <= 0) {
        fail(`${field}.url`, "invalid_url");
      }
    }
  } else if (readinessKind === "stdout") {
    if (!Object.hasOwn(record, "pattern")) {
      fail(`${field}.pattern`, "missing_required_key");
    }
    pattern = validatePattern(record.pattern, `${field}.pattern`);
    if (Object.hasOwn(record, "url")) {
      fail(`${field}.url`, "not_allowed_for_kind");
    }
  } else {
    if (Object.hasOwn(record, "url")) {
      fail(`${field}.url`, "not_allowed_for_kind");
    }
    if (Object.hasOwn(record, "pattern")) {
      fail(`${field}.pattern`, "not_allowed_for_kind");
    }
  }
  let timeoutMs: number | undefined;
  if (Object.hasOwn(record, "timeoutMs")) {
    timeoutMs = expectTimeout(record.timeoutMs, `${field}.timeoutMs`);
  }
  return {
    kind: readinessKind,
    ...(url === undefined ? {} : { url }),
    ...(pattern === undefined ? {} : { pattern }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

function validateDriveExpectation(value: unknown, field: string): SurfaceDriveExpectation {
  const record = expectRecord(value, field);
  rejectUnknown(record, EXPECT_KEYS, field);
  let exitCode: number | undefined;
  let stdoutPattern: string | undefined;
  if (Object.hasOwn(record, "exitCode")) {
    if (
      typeof record.exitCode !== "number" ||
      !Number.isInteger(record.exitCode) ||
      record.exitCode < 0 ||
      record.exitCode > 255
    ) {
      fail(`${field}.exitCode`, "wrong_type");
    }
    exitCode = record.exitCode;
  }
  if (Object.hasOwn(record, "stdoutPattern")) {
    stdoutPattern = validatePattern(record.stdoutPattern, `${field}.stdoutPattern`);
  }
  return {
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(stdoutPattern === undefined ? {} : { stdoutPattern }),
  };
}

function validateDrive(value: unknown, field: string): readonly SurfaceDriveScenario[] {
  if (!Array.isArray(value)) {
    fail(field, "wrong_type");
  }
  if (value.length > SURFACE_CONTRACT_LIMITS.maxDriveScenarios) {
    fail(field, "above_limit");
  }
  const ids = new Set<string>();
  return value.map((entry, index) => {
    const path = `${field}.${index}`;
    const record = expectRecord(entry, path);
    rejectUnknown(record, DRIVE_KEYS, path);
    if (!Object.hasOwn(record, "id")) {
      fail(`${path}.id`, "missing_required_key");
    }
    const id = expectString(record.id, `${path}.id`, { nonEmpty: true });
    if (!DRIVE_ID_PATTERN.test(id)) {
      fail(`${path}.id`, "invalid_id");
    }
    if (ids.has(id)) {
      fail(`${path}.id`, "duplicate_id");
    }
    ids.add(id);
    if (!Object.hasOwn(record, "command")) {
      fail(`${path}.command`, "missing_required_key");
    }
    const command = expectArgv(record.command, `${path}.command`);
    let timeoutMs: number | undefined;
    if (Object.hasOwn(record, "timeoutMs")) {
      timeoutMs = expectTimeout(record.timeoutMs, `${path}.timeoutMs`);
    }
    let expect: SurfaceDriveExpectation | undefined;
    if (Object.hasOwn(record, "expect")) {
      expect = validateDriveExpectation(record.expect, `${path}.expect`);
    }
    return {
      id,
      command,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(expect === undefined ? {} : { expect }),
    };
  });
}

function validateSimulations(value: unknown, field: string): readonly SurfaceSimulation[] {
  if (!Array.isArray(value)) {
    fail(field, "wrong_type");
  }
  if (value.length > SURFACE_CONTRACT_LIMITS.maxSimulations) {
    fail(field, "above_limit");
  }
  const ids = new Set<string>();
  return value.map((entry, index) => {
    const path = `${field}.${index}`;
    const record = expectRecord(entry, path);
    rejectUnknown(record, SIMULATION_KEYS, path);
    if (!Object.hasOwn(record, "id")) {
      fail(`${path}.id`, "missing_required_key");
    }
    const id = expectString(record.id, `${path}.id`, { nonEmpty: true });
    if (!DRIVE_ID_PATTERN.test(id)) {
      fail(`${path}.id`, "invalid_id");
    }
    if (ids.has(id)) {
      fail(`${path}.id`, "duplicate_id");
    }
    ids.add(id);
    if (!Object.hasOwn(record, "command")) {
      fail(`${path}.command`, "missing_required_key");
    }
    const command = expectArgv(record.command, `${path}.command`);
    if (!Object.hasOwn(record, "sizes")) {
      fail(`${path}.sizes`, "missing_required_key");
    }
    if (!Array.isArray(record.sizes)) {
      fail(`${path}.sizes`, "wrong_type");
    }
    if (record.sizes.length === 0) {
      fail(`${path}.sizes`, "empty_list");
    }
    if (record.sizes.length > SURFACE_CONTRACT_LIMITS.maxSimulationSizes) {
      fail(`${path}.sizes`, "above_limit");
    }
    const sizes = record.sizes.map((size, sizeIndex) =>
      expectPositiveInteger(size, `${path}.sizes.${sizeIndex}`),
    );
    let seedFlag: string | undefined;
    let seed: number | undefined;
    if (Object.hasOwn(record, "seedFlag")) {
      seedFlag = expectString(record.seedFlag, `${path}.seedFlag`, { nonEmpty: true });
      if (/\s/u.test(seedFlag)) {
        fail(`${path}.seedFlag`, "invalid_flag");
      }
    }
    if (Object.hasOwn(record, "seed")) {
      if (typeof record.seed !== "number" || !Number.isInteger(record.seed)) {
        fail(`${path}.seed`, "wrong_type");
      }
      seed = record.seed;
    }
    if ((seedFlag === undefined) !== (seed === undefined)) {
      fail(path, "seed_flag_and_seed_must_pair");
    }
    let metricsPath: string | undefined;
    if (Object.hasOwn(record, "metricsPath")) {
      metricsPath = validateRelativePath(record.metricsPath, `${path}.metricsPath`);
    }
    let timeoutMs: number | undefined;
    if (Object.hasOwn(record, "timeoutMs")) {
      timeoutMs = expectTimeout(record.timeoutMs, `${path}.timeoutMs`);
    }
    return {
      id,
      command,
      sizes,
      ...(seedFlag === undefined ? {} : { seedFlag }),
      ...(seed === undefined ? {} : { seed }),
      ...(metricsPath === undefined ? {} : { metricsPath }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    };
  });
}

function validateArtifacts(value: unknown, field: string): SurfaceArtifactsSpec {
  const record = expectRecord(value, field);
  rejectUnknown(record, ARTIFACTS_KEYS, field);
  let dir: string | undefined;
  if (Object.hasOwn(record, "dir")) {
    dir = validateRelativePath(record.dir, `${field}.dir`);
  }
  if (!Object.hasOwn(record, "expect")) {
    fail(`${field}.expect`, "missing_required_key");
  }
  if (!Array.isArray(record.expect)) {
    fail(`${field}.expect`, "wrong_type");
  }
  if (record.expect.length > SURFACE_CONTRACT_LIMITS.maxArtifactExpectations) {
    fail(`${field}.expect`, "above_limit");
  }
  const expect = record.expect.map((entry, index): SurfaceArtifactExpectation => {
    const path = `${field}.expect.${index}`;
    const item = expectRecord(entry, path);
    rejectUnknown(item, ARTIFACT_EXPECT_KEYS, path);
    if (!Object.hasOwn(item, "kind")) {
      fail(`${path}.kind`, "missing_required_key");
    }
    if (
      typeof item.kind !== "string" ||
      !(ARTIFACT_KINDS as readonly string[]).includes(item.kind)
    ) {
      fail(`${path}.kind`, "invalid_enum");
    }
    if (!Object.hasOwn(item, "glob")) {
      fail(`${path}.glob`, "missing_required_key");
    }
    const glob = validateRelativePath(item.glob, `${path}.glob`);
    let mediaType: string | undefined;
    if (Object.hasOwn(item, "mediaType")) {
      mediaType = expectString(item.mediaType, `${path}.mediaType`, { nonEmpty: true });
      if (!MEDIA_TYPE_PATTERN.test(mediaType)) {
        fail(`${path}.mediaType`, "invalid_media_type");
      }
    }
    let required = true;
    if (Object.hasOwn(item, "required")) {
      if (typeof item.required !== "boolean") {
        fail(`${path}.required`, "wrong_type");
      }
      required = item.required;
    }
    return {
      kind: item.kind as SurfaceArtifactExpectation["kind"],
      glob,
      ...(mediaType === undefined ? {} : { mediaType }),
      required,
    };
  });
  return { ...(dir === undefined ? {} : { dir }), expect };
}

export function validateSurfaceDefinition(value: unknown, field: string): SurfaceDefinition {
  const record = expectRecord(value, field);
  rejectUnknown(record, SURFACE_KEYS, field);
  if (!Object.hasOwn(record, "kind")) {
    fail(`${field}.kind`, "missing_required_key");
  }
  if (
    typeof record.kind !== "string" ||
    !(SURFACE_KINDS as readonly string[]).includes(record.kind)
  ) {
    fail(`${field}.kind`, "invalid_enum");
  }
  const kind = record.kind as SurfaceDefinition["kind"];
  let cwd = ".";
  if (Object.hasOwn(record, "cwd")) {
    cwd = validateRelativePath(record.cwd, `${field}.cwd`);
  }
  let launch: SurfaceLaunch | undefined;
  if (Object.hasOwn(record, "launch")) {
    launch = validateLaunch(record.launch, `${field}.launch`);
  }
  if (launch === undefined && (kind === "web" || kind === "desktop" || kind === "service")) {
    fail(`${field}.launch`, "missing_required_key");
  }
  let readiness: SurfaceReadiness | undefined;
  if (Object.hasOwn(record, "readiness")) {
    readiness = validateReadiness(record.readiness, `${field}.readiness`);
    if (launch === undefined) {
      fail(`${field}.readiness`, "requires_launch");
    }
  }
  let drive: readonly SurfaceDriveScenario[] | undefined;
  if (Object.hasOwn(record, "drive")) {
    drive = validateDrive(record.drive, `${field}.drive`);
  }
  let simulations: readonly SurfaceSimulation[] | undefined;
  if (Object.hasOwn(record, "simulations")) {
    simulations = validateSimulations(record.simulations, `${field}.simulations`);
  }
  let artifacts: SurfaceArtifactsSpec | undefined;
  if (Object.hasOwn(record, "artifacts")) {
    artifacts = validateArtifacts(record.artifacts, `${field}.artifacts`);
  }
  let timeoutMs: number | undefined;
  if (Object.hasOwn(record, "timeoutMs")) {
    timeoutMs = expectTimeout(record.timeoutMs, `${field}.timeoutMs`);
  }
  return {
    kind,
    cwd,
    ...(launch === undefined ? {} : { launch }),
    ...(readiness === undefined ? {} : { readiness }),
    ...(drive === undefined ? {} : { drive }),
    ...(simulations === undefined ? {} : { simulations }),
    ...(artifacts === undefined ? {} : { artifacts }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}
