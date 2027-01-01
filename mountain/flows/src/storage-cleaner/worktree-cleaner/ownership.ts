import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { StorageCleanerRequest, StorageCleanerRunEntry } from "@trailstep/authoring";
import { sanitizeRefSegment } from "../../shared/shared.js";

const MAX_STATE_DOC_BYTES = 1024 * 1024;
const MAX_TOTAL_STATE_READ_BYTES = 16 * 1024 * 1024;
const ORCHESTRATOR_BRANCH_PREFIX = "trailstep/orchestrator/";
const CELL_BRANCH_PREFIX = "trailstep/cell/";

export interface OwnershipRecord {
  readonly docPath: string;
  readonly durablePath?: string;
  readonly durableBranch?: string;
  readonly inputPath?: string;
  readonly inputBranch?: string;
  readonly cleanupNever: boolean;
}

export interface OwnershipIndex {
  readonly entry: StorageCleanerRunEntry;
  readonly records: readonly OwnershipRecord[];
  readonly cleanupNever: boolean;
  readonly unproven: boolean;
}

export type OwnerResolution =
  | {
      readonly kind: "owner";
      readonly index: OwnershipIndex;
    }
  | {
      readonly kind: "skip";
      readonly reason: string;
      readonly ownerRunId?: string;
    };

interface ReadBudget {
  used: number;
}

interface ReadDocumentResult {
  readonly ok: boolean;
  readonly doc?: Record<string, unknown>;
  readonly bytes?: number;
  readonly missing?: boolean;
  readonly reason?: string;
}

/**
 * Read root and branch state documents for every inventory entry through a
 * bounded, containment-checked reader. Malformed, oversized or unreadable
 * documents leave the run's ownership unproven so its candidates are skipped.
 */
export async function buildOwnershipIndex(
  request: StorageCleanerRequest,
): Promise<readonly OwnershipIndex[]> {
  const budget: ReadBudget = { used: 0 };
  const runsRoot = resolve(request.runsRoot);
  const realRunsRoot = await safeRealpath(runsRoot);
  const indexes: OwnershipIndex[] = [];
  for (const entry of request.runs.entries) {
    indexes.push(
      await readEntryOwnership(entry, {
        runsRoot,
        realRunsRoot,
        budget,
      }),
    );
  }
  return indexes;
}

async function readEntryOwnership(
  entry: StorageCleanerRunEntry,
  context: {
    readonly runsRoot: string;
    readonly realRunsRoot: string | undefined;
    readonly budget: ReadBudget;
  },
): Promise<OwnershipIndex> {
  if (entry.archived || entry.statePath === undefined) {
    return { entry, records: [], cleanupNever: false, unproven: false };
  }
  const records: OwnershipRecord[] = [];
  const rootRead = await readStateDocument(entry.statePath, context);
  if (!rootRead.ok) {
    if (rootRead.missing === true) {
      // A missing root state document is an empty root, not unproven state.
    } else {
      return { entry, records: [], cleanupNever: false, unproven: true };
    }
  } else if (rootRead.doc !== undefined) {
    records.push(recordFromDocument(rootRead.doc, entry.statePath));
  }

  const branchPaths = [...(entry.branchStatePaths ?? [])].sort((left, right) =>
    left.localeCompare(right),
  );
  for (const branchPath of branchPaths) {
    const branchRead = await readStateDocument(branchPath, context);
    if (!branchRead.ok || branchRead.doc === undefined) {
      // Branch state documents are listed by the inventory; a disappearance,
      // malformed payload or unreadable payload fails closed.
      return { entry, records: [], cleanupNever: false, unproven: true };
    }
    records.push(recordFromDocument(branchRead.doc, branchPath));
  }

  const cleanupNever = records.some((record) => record.cleanupNever);
  return { entry, records, cleanupNever, unproven: false };
}

async function readStateDocument(
  filePath: string,
  context: {
    readonly runsRoot: string;
    readonly realRunsRoot: string | undefined;
    readonly budget: ReadBudget;
  },
): Promise<ReadDocumentResult> {
  const resolved = resolve(filePath);
  if (!isStrictDescendant(context.runsRoot, resolved)) {
    return { ok: false, reason: "state path escapes runsRoot" };
  }
  const realPath = await safeRealpath(resolved);
  if (realPath === undefined) {
    return { ok: false, missing: true, reason: "state path does not exist" };
  }
  if (context.realRunsRoot === undefined || !isStrictDescendant(context.realRunsRoot, realPath)) {
    return { ok: false, reason: "state path escapes runsRoot after realpath" };
  }

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(realPath, "r");
    const stats = await handle.stat();
    if (!stats.isFile()) {
      return { ok: false, reason: "state path is not a regular file" };
    }
    if (stats.size > MAX_STATE_DOC_BYTES) {
      return { ok: false, reason: `state document exceeds ${MAX_STATE_DOC_BYTES} bytes` };
    }
    if (context.budget.used + stats.size > MAX_TOTAL_STATE_READ_BYTES) {
      return { ok: false, reason: "total state document read budget exceeded" };
    }
    const buffer = await handle.readFile();
    if (buffer.byteLength > MAX_STATE_DOC_BYTES) {
      return { ok: false, reason: `state document exceeds ${MAX_STATE_DOC_BYTES} bytes` };
    }
    if (context.budget.used + buffer.byteLength > MAX_TOTAL_STATE_READ_BYTES) {
      return { ok: false, reason: "total state document read budget exceeded" };
    }
    context.budget.used += buffer.byteLength;
    let parsed: unknown;
    try {
      parsed = JSON.parse(buffer.toString("utf8"));
    } catch {
      return { ok: false, reason: "state document is not valid JSON" };
    }
    if (!isPlainObject(parsed)) {
      return { ok: false, reason: "state document must be a JSON object" };
    }
    return { ok: true, doc: parsed, bytes: buffer.byteLength };
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      return { ok: false, missing: true, reason: "state path does not exist" };
    }
    return { ok: false, reason: `state path could not be read: ${errorMessage(error)}` };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function recordFromDocument(doc: Record<string, unknown>, docPath: string): OwnershipRecord {
  const durablePath = nonEmptyString(doc["cell.worktreePath"]);
  const durableBranch = nonEmptyString(doc["cell.worktreeBranch"]);
  const input = isPlainObject(doc["cell.input"]) ? doc["cell.input"] : undefined;
  const worktree =
    input !== undefined && isPlainObject(input.worktree) ? input.worktree : undefined;
  const inputPath = nonEmptyString(worktree?.path);
  const inputBranch = nonEmptyString(worktree?.branch);
  const cleanupFromInput = worktree?.cleanup === "never";
  const cleanup = isPlainObject(doc["cell.worktreeCleanup"])
    ? doc["cell.worktreeCleanup"]
    : undefined;
  const cleanupFromState = cleanup?.requested === "never";
  return {
    docPath,
    ...(durablePath === undefined ? {} : { durablePath }),
    ...(durableBranch === undefined ? {} : { durableBranch }),
    ...(inputPath === undefined ? {} : { inputPath }),
    ...(inputBranch === undefined ? {} : { inputBranch }),
    cleanupNever: cleanupFromInput || cleanupFromState,
  };
}

export function resolveWorktreeOwner(
  indexes: readonly OwnershipIndex[],
  candidate: { readonly path: string; readonly branch?: string },
  projectRoot: string,
): OwnerResolution {
  const durableMatches = indexes.filter((index) =>
    index.records.some(
      (record) =>
        (record.durablePath !== undefined &&
          samePath(projectRoot, record.durablePath, candidate.path)) ||
        (candidate.branch !== undefined && record.durableBranch === candidate.branch),
    ),
  );
  if (durableMatches.length > 0) {
    return uniqueOwner(durableMatches);
  }

  const danglingExplicit = indexes.some((index) =>
    index.records.some((record) => {
      const matchesExplicit =
        (record.inputPath !== undefined &&
          samePath(projectRoot, record.inputPath, candidate.path)) ||
        (candidate.branch !== undefined && record.inputBranch === candidate.branch);
      if (!matchesExplicit) {
        return false;
      }
      const matchesDurable =
        (record.durablePath !== undefined &&
          samePath(projectRoot, record.durablePath, candidate.path)) ||
        (candidate.branch !== undefined && record.durableBranch === candidate.branch);
      return !matchesDurable;
    }),
  );
  if (danglingExplicit) {
    return { kind: "skip", reason: "unknown-owner" };
  }

  const tokens = worktreeConventionTokens(projectRoot, candidate.path, candidate.branch);
  return resolveByConvention(indexes, tokens);
}

export function resolveBranchOwner(
  indexes: readonly OwnershipIndex[],
  branch: string,
): OwnerResolution {
  const durableMatches = indexes.filter((index) =>
    index.records.some((record) => record.durableBranch === branch),
  );
  if (durableMatches.length > 0) {
    return uniqueOwner(durableMatches);
  }

  const danglingExplicit = indexes.some((index) =>
    index.records.some(
      (record) => record.inputBranch === branch && record.durableBranch !== branch,
    ),
  );
  if (danglingExplicit) {
    return { kind: "skip", reason: "unknown-owner" };
  }

  return resolveByConvention(indexes, branchConventionTokens(branch));
}

function resolveByConvention(
  indexes: readonly OwnershipIndex[],
  tokens: readonly string[],
): OwnerResolution {
  if (tokens.length === 0) {
    return { kind: "skip", reason: "unknown-owner" };
  }
  const tokenSet = new Set(tokens);
  const matches = indexes.filter((index) => {
    const entryTokens = tokensForEntry(index.entry);
    return [...tokenSet].some((token) => entryTokens.has(token));
  });
  if (matches.length === 0) {
    return { kind: "skip", reason: "unknown-owner" };
  }
  if (matches.length > 1) {
    return { kind: "skip", reason: "ambiguous-owner" };
  }
  const match = matches[0];
  if (match === undefined) {
    return { kind: "skip", reason: "unknown-owner" };
  }
  if (match.unproven) {
    return { kind: "skip", reason: "unproven-ownership", ownerRunId: match.entry.runId };
  }
  return { kind: "owner", index: match };
}

function uniqueOwner(matches: readonly OwnershipIndex[]): OwnerResolution {
  if (matches.length !== 1) {
    return { kind: "skip", reason: "ambiguous-owner" };
  }
  const match = matches[0];
  if (match === undefined) {
    return { kind: "skip", reason: "unknown-owner" };
  }
  return { kind: "owner", index: match };
}

/**
 * Whether a managed branch passes the explicit-input gate: a recorded explicit
 * input branch is reclaimable only when it matches the first-party
 * orchestrator-managed convention for the owning run; any other explicit branch
 * is retained. Branches with no recorded explicit input branch pass.
 */
export function explicitBranchGate(
  index: OwnershipIndex,
  branch: string,
  projectRoot: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const matching = index.records.filter((record) => record.durableBranch === branch);
  if (matching.length === 0) {
    return { ok: true };
  }
  const explicit = matching.filter((record) => record.inputBranch !== undefined);
  if (explicit.length === 0) {
    return { ok: true };
  }
  const allowed = explicit.every(
    (record) =>
      record.inputBranch === branch &&
      isFirstPartyOrchestratorRecord(record, index.entry, branch, projectRoot),
  );
  return allowed ? { ok: true } : { ok: false, reason: "explicit-branch-retained" };
}

function isFirstPartyOrchestratorRecord(
  record: OwnershipRecord,
  entry: StorageCleanerRunEntry,
  branch: string,
  projectRoot: string,
): boolean {
  if (record.inputBranch !== branch || record.inputPath === undefined) {
    return false;
  }
  if (record.durableBranch !== branch || record.durablePath === undefined) {
    return false;
  }
  if (!branch.startsWith(ORCHESTRATOR_BRANCH_PREFIX)) {
    return false;
  }
  const rest = branch.slice(ORCHESTRATOR_BRANCH_PREFIX.length);
  const match = /^([^/]+)\/dispatch-([1-9][0-9]*)\/([1-9][0-9]*-[A-Za-z0-9._-]+)$/u.exec(rest);
  if (match === null) {
    return false;
  }
  const segment = match[1] ?? "";
  const dispatchSequence = match[2] ?? "";
  const slug = match[3] ?? "";
  const safeRunId = sanitizeRefSegment(entry.runId, "run");
  if (segment !== safeRunId) {
    return false;
  }
  const slugSeparator = slug.indexOf("-");
  const taskToken = slug.slice(slugSeparator + 1);
  if (taskToken.length === 0 || sanitizeRefSegment(taskToken, "task") !== taskToken) {
    return false;
  }
  const expectedRelative = `.trailstep/worktrees/${segment}/dispatch-${dispatchSequence}/${slug}`;
  if (record.inputPath.replaceAll("\\", "/") !== expectedRelative) {
    return false;
  }
  return resolve(projectRoot, expectedRelative) === resolve(record.durablePath);
}

export function worktreeConventionTokens(
  projectRoot: string,
  worktreePath: string,
  branch: string | undefined,
): readonly string[] {
  const tokens = new Set<string>();
  const rest = managedWorktreeRelative(projectRoot, worktreePath);
  if (rest !== undefined) {
    const orchestrator = /^([^/]+)\/dispatch-([1-9][0-9]*)\/([1-9][0-9]*-[A-Za-z0-9._-]+)$/u.exec(
      rest,
    );
    if (orchestrator !== null) {
      tokens.add(orchestrator[1] ?? "");
    } else if (!rest.includes("/")) {
      const cell = /^(.+)-([0-9a-f]{8})$/u.exec(rest);
      if (cell !== null) {
        tokens.add(cell[1] ?? "");
      }
    }
  }
  if (branch !== undefined) {
    for (const token of branchConventionTokens(branch)) {
      tokens.add(token);
    }
  }
  tokens.delete("");
  return [...tokens].sort((left, right) => left.localeCompare(right));
}

export function branchConventionTokens(branch: string): readonly string[] {
  if (branch.startsWith(ORCHESTRATOR_BRANCH_PREFIX)) {
    const rest = branch.slice(ORCHESTRATOR_BRANCH_PREFIX.length);
    const orchestrator = /^([^/]+)\/dispatch-([1-9][0-9]*)\/([1-9][0-9]*-[A-Za-z0-9._-]+)$/u.exec(
      rest,
    );
    if (orchestrator !== null) {
      return [orchestrator[1] ?? ""];
    }
    return [];
  }
  if (branch.startsWith(CELL_BRANCH_PREFIX)) {
    const rest = branch.slice(CELL_BRANCH_PREFIX.length);
    if (!rest.includes("/")) {
      const cell = /^(.+)-([0-9a-f]{8})$/u.exec(rest);
      if (cell !== null) {
        return [cell[1] ?? ""];
      }
    }
  }
  return [];
}

function managedWorktreeRelative(projectRoot: string, worktreePath: string): string | undefined {
  const root = resolve(projectRoot);
  const candidate = resolve(worktreePath);
  const rel = relative(root, candidate);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
    return undefined;
  }
  const posix = rel.split(sep).join("/");
  const prefix = ".trailstep/worktrees/";
  if (!posix.startsWith(prefix)) {
    return undefined;
  }
  return posix.slice(prefix.length);
}

function tokensForEntry(entry: StorageCleanerRunEntry): ReadonlySet<string> {
  const tokens = new Set<string>();
  const add = (value: string | undefined): void => {
    if (value === undefined || value.length === 0) {
      return;
    }
    tokens.add(value);
    tokens.add(sanitizeRefSegment(value, "run"));
  };
  add(entry.runId);
  if (!entry.archived && entry.runName !== undefined) {
    add(entry.runName);
  } else {
    add(legacyStem(entry.runId));
  }
  return tokens;
}

function legacyStem(runId: string): string {
  const match = /^(.*)-\d+$/u.exec(runId);
  return match?.[1] !== undefined && match[1].length > 0 ? match[1] : runId;
}

function samePath(projectRoot: string, expected: string, candidate: string): boolean {
  return resolve(projectRoot, expected) === resolve(candidate);
}

function isStrictDescendant(root: string, candidate: string): boolean {
  return candidate.startsWith(`${root}${sep}`);
}

async function safeRealpath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
