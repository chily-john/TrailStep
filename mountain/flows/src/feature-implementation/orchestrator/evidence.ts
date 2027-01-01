import { globalState } from "@trailstep/authoring";
import {
  type AgentCellCheck,
  type AgentCellFinding,
  type AgentCellProfileId,
  isAgentCellProfileId,
  isValidAgentCellChecks,
  isValidAgentCellFindings,
} from "../../shared/agent-cell/agent-cell.js";
import { COMMAND_CHECK_LIMITS } from "../../shared/command-checks/command-checks.js";
import { isExcludedVerificationCommandKey } from "../../shared/verification-contract/verification-contract.js";

export const ORCHESTRATOR_EVIDENCE_STATE_KEY = "orchestrator.evidence";
export const ORCHESTRATOR_EVIDENCE_SCHEMA_VERSION = 1;
export const EMPTY_ORCHESTRATOR_EVIDENCE: OrchestratorEvidenceStore = {
  schemaVersion: ORCHESTRATOR_EVIDENCE_SCHEMA_VERSION,
  entries: [],
};

export const ORCHESTRATOR_GATE_REASONS = [
  "reviewer_missing",
  "reviewer_incomplete",
  "reviewer_findings_missing",
  "reviewer_blocking_findings",
  "verify_missing",
  "verify_empty_keys",
  "verify_excluded_key",
  "verify_not_passed",
  "verify_no_runner_check",
  "waiver_denied",
  "waiver_invalid",
] as const;

export type OrchestratorGateReason = (typeof ORCHESTRATOR_GATE_REASONS)[number];

export const EVIDENCE_TEXT_LIMIT = 2_000;
export const EVIDENCE_SHORT_LIMIT = 500;
export const EVIDENCE_ID_LIMIT = 200;
export interface OrchestratorEvidenceCellResult {
  readonly taskId: string;
  readonly profile: AgentCellProfileId;
  readonly branchId: string;
  readonly outcome: "completed" | "blocked" | "cancelled" | "failed";
  readonly outputStatus?: "completed" | "blocked" | "cancelled";
  readonly failureCode?: string;
  readonly findings?: readonly AgentCellFinding[];
  readonly checks?: readonly AgentCellCheck[];
  readonly changedFiles: readonly string[];
  readonly worktreePath?: string;
}
export interface OrchestratorDispatchEvidenceEntry {
  readonly kind: "dispatch_result";
  readonly actionSequence: number;
  readonly dispatchRound: number;
  readonly cells: readonly OrchestratorEvidenceCellResult[];
}
export interface OrchestratorVerifyEvidenceEntry {
  readonly kind: "verify";
  readonly actionSequence: number;
  readonly keys: readonly string[];
  readonly cwd?: string;
  readonly checks: readonly AgentCellCheck[];
  readonly allPassed: boolean;
}
export interface OrchestratorWaiverEvidenceEntry {
  readonly kind: "waiver";
  readonly actionSequence: number;
  readonly question: string;
  readonly approve: boolean;
  readonly reason: string;
}
export interface OrchestratorGateRejectionEvidenceEntry {
  readonly kind: "gate_rejection";
  readonly actionSequence: number;
  readonly reasons: readonly OrchestratorGateReason[];
  readonly lastChangeSequence: number;
  readonly summary: string;
}
export type OrchestratorEvidenceEntry =
  | OrchestratorDispatchEvidenceEntry
  | OrchestratorVerifyEvidenceEntry
  | OrchestratorWaiverEvidenceEntry
  | OrchestratorGateRejectionEvidenceEntry;
export interface OrchestratorEvidenceStore {
  readonly schemaVersion: 1;
  readonly entries: readonly OrchestratorEvidenceEntry[];
}
export interface OrchestratorDoneGateVerdict {
  readonly satisfied: boolean;
  readonly basis: "reviewer_verify" | "waiver" | null;
  readonly reasons: readonly OrchestratorGateReason[];
  readonly lastChangeSequence: number;
}
export interface OrchestratorDecisionEvidenceSummary {
  readonly lastChangeSequence: number;
  readonly reviewer: {
    readonly status: "missing" | "incomplete" | "findings_missing" | "blocking_findings" | "passed";
    readonly freshCount: number;
    readonly blockingFindings: number;
    readonly advisoryFindings: number;
    readonly actionSequences: readonly number[];
  };
  readonly verify: {
    readonly status:
      | "missing"
      | "empty_keys"
      | "excluded_key"
      | "not_passed"
      | "no_runner_check"
      | "passed";
    readonly freshCount: number;
    readonly actionSequences: readonly number[];
    readonly latestAllPassed: boolean | null;
  };
  readonly waiver: {
    readonly status: "missing" | "invalid" | "denied" | "granted";
    readonly actionSequence?: number;
    readonly approve?: boolean;
    readonly reason?: string;
  };
  readonly gate: {
    readonly satisfied: boolean;
    readonly basis: "reviewer_verify" | "waiver" | null;
    readonly reasons: readonly OrchestratorGateReason[];
  };
  readonly lastGateRejection: {
    readonly actionSequence: number;
    readonly reasons: readonly OrchestratorGateReason[];
  } | null;
  readonly evidenceCount: number;
}
type ReviewerSummary = OrchestratorDecisionEvidenceSummary["reviewer"];
type VerifySummary = OrchestratorDecisionEvidenceSummary["verify"];
type WaiverSummary = OrchestratorDecisionEvidenceSummary["waiver"];
type GateSummary = OrchestratorDecisionEvidenceSummary["gate"];
export function evidenceEntryKey(entry: OrchestratorEvidenceEntry): string {
  switch (entry.kind) {
    case "dispatch_result":
      return `dispatch_result:${entry.actionSequence}:${entry.dispatchRound}`;
    case "verify":
      return `verify:${entry.actionSequence}`;
    case "waiver":
      return `waiver:${entry.actionSequence}`;
    case "gate_rejection":
      return `gate_rejection:${entry.actionSequence}`;
  }
}

/** Pure idempotent append: an existing key keeps its first entry unchanged. */
export function appendOrchestratorEvidence(
  store: OrchestratorEvidenceStore,
  entries: readonly OrchestratorEvidenceEntry[],
): OrchestratorEvidenceStore {
  const seen = new Set(store.entries.map(evidenceEntryKey));
  const added: OrchestratorEvidenceEntry[] = [];
  for (const entry of entries) {
    const key = evidenceEntryKey(entry);
    if (!seen.has(key)) {
      seen.add(key);
      added.push(entry);
    }
  }
  return added.length === 0
    ? store
    : {
        schemaVersion: ORCHESTRATOR_EVIDENCE_SCHEMA_VERSION,
        entries: [...store.entries, ...added],
      };
}

/** Absent, corrupt or unsupported persisted evidence fails closed to empty. */
export async function readOrchestratorEvidence(): Promise<OrchestratorEvidenceStore> {
  try {
    const persisted = await globalState.get<unknown>(ORCHESTRATOR_EVIDENCE_STATE_KEY);
    return isValidEvidenceStore(persisted) ? persisted : EMPTY_ORCHESTRATOR_EVIDENCE;
  } catch {
    return EMPTY_ORCHESTRATOR_EVIDENCE;
  }
}

export async function recordOrchestratorEvidence(
  entries: OrchestratorEvidenceEntry | readonly OrchestratorEvidenceEntry[],
): Promise<OrchestratorEvidenceStore> {
  const incoming = Array.isArray(entries) ? entries : [entries];
  const current = await readOrchestratorEvidence();
  const updated = appendOrchestratorEvidence(current, incoming);
  if (updated !== current) {
    await globalState.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, updated);
  }
  return updated;
}
/** Gate verdict over evidence strictly before the attempted done action. */
export function evaluateOrchestratorDoneGate(
  store: OrchestratorEvidenceStore,
  doneActionSequence: number,
): OrchestratorDoneGateVerdict {
  const summary = evaluateProjectedEvidence(
    store.entries.filter((entry) => entry.actionSequence < doneActionSequence),
  );
  return {
    satisfied: summary.gate.satisfied,
    basis: summary.gate.basis,
    reasons: summary.gate.reasons,
    lastChangeSequence: summary.lastChangeSequence,
  };
}
export function buildOrchestratorEvidenceSummary(
  store: OrchestratorEvidenceStore,
  options: { readonly beforeActionSequence?: number } = {},
): OrchestratorDecisionEvidenceSummary {
  const cutoff = options.beforeActionSequence ?? Number.POSITIVE_INFINITY;
  return evaluateProjectedEvidence(store.entries.filter((entry) => entry.actionSequence < cutoff));
}
function evaluateProjectedEvidence(
  entries: readonly OrchestratorEvidenceEntry[],
): OrchestratorDecisionEvidenceSummary {
  const lastChangeSequence = computeLastChangeSequence(entries);
  const fresh = entries.filter((entry) => entry.actionSequence > lastChangeSequence);
  const reviewer = evaluateReviewer(fresh);
  const verify = evaluateVerify(fresh);
  const waiver = evaluateWaiver(fresh);
  return {
    lastChangeSequence,
    reviewer: reviewer.summary,
    verify: verify.summary,
    waiver: waiver.summary,
    gate: evaluateGate(reviewer, verify, waiver),
    lastGateRejection: latestGateRejection(entries),
    evidenceCount: entries.length,
  };
}
function computeLastChangeSequence(entries: readonly OrchestratorEvidenceEntry[]): number {
  let last = 0;
  for (const entry of entries) {
    if (entry.kind !== "dispatch_result") {
      continue;
    }
    const changed = entry.cells.some(
      (result) => result.profile === "implementer" || result.changedFiles.length > 0,
    );
    if (changed && entry.actionSequence > last) {
      last = entry.actionSequence;
    }
  }
  return last;
}
function evaluateReviewer(fresh: readonly OrchestratorEvidenceEntry[]): {
  readonly summary: ReviewerSummary;
  readonly reasons: readonly OrchestratorGateReason[];
} {
  const items: { readonly sequence: number; readonly result: OrchestratorEvidenceCellResult }[] =
    [];
  for (const entry of fresh) {
    if (entry.kind !== "dispatch_result") {
      continue;
    }
    for (const result of entry.cells) {
      if (result.profile === "reviewer") {
        items.push({ sequence: entry.actionSequence, result });
      }
    }
  }
  let blockingFindings = 0;
  let advisoryFindings = 0;
  let incomplete = false;
  let findingsMissing = false;
  for (const { result } of items) {
    if (result.outcome !== "completed" || result.outputStatus !== "completed") {
      incomplete = true;
    }
    if (!isValidAgentCellFindings(result.findings)) {
      findingsMissing = true;
      continue;
    }
    for (const finding of result.findings) {
      if (finding.severity === "blocking") {
        blockingFindings += 1;
      } else if (finding.severity === "advisory") {
        advisoryFindings += 1;
      }
    }
  }
  const status: ReviewerSummary["status"] =
    items.length === 0
      ? "missing"
      : incomplete
        ? "incomplete"
        : findingsMissing
          ? "findings_missing"
          : blockingFindings > 0
            ? "blocking_findings"
            : "passed";
  const reasons: OrchestratorGateReason[] = [];
  if (items.length === 0) {
    reasons.push("reviewer_missing");
  } else {
    if (incomplete) {
      reasons.push("reviewer_incomplete");
    }
    if (findingsMissing) {
      reasons.push("reviewer_findings_missing");
    }
    if (blockingFindings > 0) {
      reasons.push("reviewer_blocking_findings");
    }
  }
  return {
    summary: {
      status,
      freshCount: items.length,
      blockingFindings,
      advisoryFindings,
      actionSequences: uniqueNumbers(items.map((item) => item.sequence)),
    },
    reasons,
  };
}
function evaluateVerify(fresh: readonly OrchestratorEvidenceEntry[]): {
  readonly summary: VerifySummary;
  readonly reasons: readonly OrchestratorGateReason[];
} {
  const entries = fresh.filter(
    (entry): entry is OrchestratorVerifyEvidenceEntry => entry.kind === "verify",
  );
  if (entries.length === 0) {
    return {
      summary: { status: "missing", freshCount: 0, actionSequences: [], latestAllPassed: null },
      reasons: ["verify_missing"],
    };
  }
  let emptyKeys = false;
  let excludedKey = false;
  let notPassed = false;
  let noRunnerCheck = false;
  for (const entry of entries) {
    const keys = Array.isArray(entry.keys) ? entry.keys : [];
    if (
      !Array.isArray(entry.keys) ||
      keys.length === 0 ||
      !keys.every((key) => typeof key === "string" && key.trim().length > 0)
    ) {
      emptyKeys = true;
    }
    if (keys.some((key) => typeof key === "string" && isExcludedVerificationCommandKey(key))) {
      excludedKey = true;
    }
    const checksValid = isValidAgentCellChecks(entry.checks);
    if (
      entry.allPassed !== true ||
      !checksValid ||
      entry.checks.some((check) => check.passed !== true)
    ) {
      notPassed = true;
    }
    if (
      !checksValid ||
      entry.checks.length === 0 ||
      !entry.checks.some((check) => check.passed === true && check.provenance === "runner")
    ) {
      noRunnerCheck = true;
    }
  }
  const status: VerifySummary["status"] = emptyKeys
    ? "empty_keys"
    : excludedKey
      ? "excluded_key"
      : notPassed
        ? "not_passed"
        : noRunnerCheck
          ? "no_runner_check"
          : "passed";
  const latest = entries.reduce((current, entry) =>
    entry.actionSequence > current.actionSequence ? entry : current,
  );
  const reasons: OrchestratorGateReason[] = [];
  if (emptyKeys) {
    reasons.push("verify_empty_keys");
  }
  if (excludedKey) {
    reasons.push("verify_excluded_key");
  }
  if (notPassed) {
    reasons.push("verify_not_passed");
  }
  if (noRunnerCheck) {
    reasons.push("verify_no_runner_check");
  }
  return {
    summary: {
      status,
      freshCount: entries.length,
      actionSequences: uniqueNumbers(entries.map((entry) => entry.actionSequence)),
      latestAllPassed: typeof latest.allPassed === "boolean" ? latest.allPassed : null,
    },
    reasons,
  };
}
function evaluateWaiver(fresh: readonly OrchestratorEvidenceEntry[]): {
  readonly summary: WaiverSummary;
  readonly reasons: readonly OrchestratorGateReason[];
} {
  const entries = fresh.filter(
    (entry): entry is OrchestratorWaiverEvidenceEntry => entry.kind === "waiver",
  );
  if (entries.length === 0) {
    return { summary: { status: "missing" }, reasons: [] };
  }
  const latest = entries.reduce((current, entry) =>
    entry.actionSequence > current.actionSequence ? entry : current,
  );
  const malformed =
    typeof latest.approve !== "boolean" ||
    typeof latest.reason !== "string" ||
    latest.reason.trim().length === 0;
  const status: WaiverSummary["status"] = malformed
    ? "invalid"
    : latest.approve
      ? "granted"
      : "denied";
  return {
    summary: {
      status,
      actionSequence: latest.actionSequence,
      ...(typeof latest.approve === "boolean" ? { approve: latest.approve } : {}),
      ...(typeof latest.reason === "string"
        ? { reason: clipEvidenceText(latest.reason, EVIDENCE_TEXT_LIMIT) }
        : {}),
    },
    reasons:
      status === "invalid" ? ["waiver_invalid"] : status === "denied" ? ["waiver_denied"] : [],
  };
}
function evaluateGate(
  reviewer: {
    readonly summary: ReviewerSummary;
    readonly reasons: readonly OrchestratorGateReason[];
  },
  verify: { readonly summary: VerifySummary; readonly reasons: readonly OrchestratorGateReason[] },
  waiver: { readonly summary: WaiverSummary; readonly reasons: readonly OrchestratorGateReason[] },
): GateSummary {
  const reviewerOk = reviewer.summary.status === "passed";
  const verifyOk = verify.summary.status === "passed";
  const waiverOk = waiver.summary.status === "granted";
  if ((reviewerOk && verifyOk) || waiverOk) {
    return {
      satisfied: true,
      basis: reviewerOk && verifyOk ? "reviewer_verify" : "waiver",
      reasons: [],
    };
  }
  return {
    satisfied: false,
    basis: null,
    reasons: orderUniqueGateReasons([...reviewer.reasons, ...verify.reasons, ...waiver.reasons]),
  };
}
function latestGateRejection(
  entries: readonly OrchestratorEvidenceEntry[],
): OrchestratorDecisionEvidenceSummary["lastGateRejection"] {
  let latest: OrchestratorGateRejectionEvidenceEntry | undefined;
  for (const entry of entries) {
    if (
      entry.kind === "gate_rejection" &&
      (latest === undefined || entry.actionSequence > latest.actionSequence)
    ) {
      latest = entry;
    }
  }
  return latest === undefined
    ? null
    : { actionSequence: latest.actionSequence, reasons: latest.reasons };
}
export function orderUniqueGateReasons(
  reasons: readonly OrchestratorGateReason[],
): readonly OrchestratorGateReason[] {
  const present = new Set(reasons);
  return ORCHESTRATOR_GATE_REASONS.filter((reason) => present.has(reason));
}
function uniqueNumbers(values: readonly number[]): readonly number[] {
  return [...new Set(values)];
}
export function clipEvidenceText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}
const EVIDENCE_OUTCOMES = ["completed", "blocked", "cancelled", "failed"] as const;
const EVIDENCE_OUTPUT_STATUSES = ["completed", "blocked", "cancelled"] as const;

function isValidEvidenceStore(value: unknown): value is OrchestratorEvidenceStore {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.schemaVersion === ORCHESTRATOR_EVIDENCE_SCHEMA_VERSION &&
    Array.isArray(value.entries) &&
    value.entries.every(isValidEvidenceEntry)
  );
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isIntegerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum;
}
function isBoundedString(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit;
}
function isOptionalBoundedString(value: unknown, limit: number): boolean {
  return value === undefined || isBoundedString(value, limit);
}
function isBoundedStringArray(value: unknown, maxItems: number, limit: number): boolean {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((item) => isBoundedString(item, limit))
  );
}
function isClosedEnum(value: unknown, allowed: readonly string[]): boolean {
  return typeof value === "string" && allowed.includes(value);
}
function isValidVerificationKeys(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= COMMAND_CHECK_LIMITS.maxCommands &&
    value.every((key) => isBoundedString(key, EVIDENCE_ID_LIMIT) && key.trim().length > 0)
  );
}
function isValidEvidenceEntry(value: unknown): value is OrchestratorEvidenceEntry {
  if (!isRecord(value) || !isIntegerAtLeast(value.actionSequence, 1)) {
    return false;
  }
  switch (value.kind) {
    case "dispatch_result":
      return (
        isIntegerAtLeast(value.dispatchRound, 1) &&
        Array.isArray(value.cells) &&
        value.cells.every(isValidEvidenceCellResult)
      );
    case "verify":
      return (
        isValidVerificationKeys(value.keys) &&
        isValidAgentCellChecks(value.checks) &&
        typeof value.allPassed === "boolean" &&
        isOptionalBoundedString(value.cwd, EVIDENCE_SHORT_LIMIT)
      );
    case "waiver":
      return (
        isBoundedString(value.question, EVIDENCE_TEXT_LIMIT) &&
        typeof value.approve === "boolean" &&
        isBoundedString(value.reason, EVIDENCE_TEXT_LIMIT)
      );
    case "gate_rejection":
      return (
        Array.isArray(value.reasons) &&
        value.reasons.length <= ORCHESTRATOR_GATE_REASONS.length &&
        value.reasons.every((reason) => isClosedEnum(reason, ORCHESTRATOR_GATE_REASONS)) &&
        isIntegerAtLeast(value.lastChangeSequence, 0) &&
        isBoundedString(value.summary, EVIDENCE_TEXT_LIMIT)
      );
    default:
      return false;
  }
}
function isValidEvidenceCellResult(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isBoundedString(value.taskId, EVIDENCE_ID_LIMIT) &&
    isAgentCellProfileId(value.profile) &&
    isBoundedString(value.branchId, EVIDENCE_SHORT_LIMIT) &&
    isClosedEnum(value.outcome, EVIDENCE_OUTCOMES) &&
    isBoundedStringArray(value.changedFiles, 50, EVIDENCE_SHORT_LIMIT) &&
    (value.outputStatus === undefined ||
      isClosedEnum(value.outputStatus, EVIDENCE_OUTPUT_STATUSES)) &&
    isOptionalBoundedString(value.failureCode, EVIDENCE_ID_LIMIT) &&
    isOptionalBoundedString(value.worktreePath, EVIDENCE_SHORT_LIMIT) &&
    (value.findings === undefined || isValidAgentCellFindings(value.findings)) &&
    (value.checks === undefined || isValidAgentCellChecks(value.checks))
  );
}
