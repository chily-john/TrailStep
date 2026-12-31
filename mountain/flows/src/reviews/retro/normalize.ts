import type { AgentCellArtifact } from "../../shared/agent-cell/agent-cell.js";
import {
  type NormalizedRetroInput,
  RETRO_LIMITS,
  RETRO_OBSERVATION_CATEGORIES,
  RETRO_PROPOSAL_KINDS,
  type RetroInput,
  type RetroObservation,
  type RetroObservationCategory,
  type RetroProposal,
  type RetroProposalKind,
} from "./schema.js";

export function normalizeRetroInput(input: RetroInput): NormalizedRetroInput {
  const since = boundedOptionalText(input.since, RETRO_LIMITS.maxSinceLength);
  const workflowId = boundedOptionalText(input.workflowId, RETRO_LIMITS.maxWorkflowIdLength);
  const focus = boundedOptionalText(input.focus, RETRO_LIMITS.maxFocusLength);
  const scope = boundedOptionalText(input.scope, RETRO_LIMITS.maxScopeLength);
  const rawLimit = input.limit ?? RETRO_LIMITS.defaultLimit;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(RETRO_LIMITS.maxLimit, Math.max(RETRO_LIMITS.minLimit, Math.floor(rawLimit)))
    : RETRO_LIMITS.defaultLimit;
  return {
    ...(since === undefined ? {} : { since }),
    limit,
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(focus === undefined ? {} : { focus }),
    ...(scope === undefined ? {} : { scope }),
  };
}

export function normalizeRetroObservations(value: unknown): readonly RetroObservation[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const observations: RetroObservation[] = [];
  for (const item of value) {
    if (observations.length >= RETRO_LIMITS.maxObservations) {
      break;
    }
    if (!isPlainRecord(item) || !hasOnlyKeys(item, OBSERVATION_KEYS)) {
      continue;
    }
    const statement = boundedOptionalText(item.statement, RETRO_LIMITS.maxStatementLength);
    if (statement === undefined) {
      continue;
    }
    let category: RetroObservationCategory | undefined;
    if (item.category !== undefined) {
      if (
        typeof item.category !== "string" ||
        !(RETRO_OBSERVATION_CATEGORIES as readonly string[]).includes(item.category)
      ) {
        continue;
      }
      category = item.category as RetroObservationCategory;
    }
    const evidenceRunIds = normalizeEvidenceRunIds(item.evidenceRunIds);
    if (evidenceRunIds === undefined) {
      continue;
    }
    observations.push({
      statement,
      ...(category === undefined ? {} : { category }),
      evidenceRunIds,
    });
  }
  return observations;
}

export function normalizeRetroProposals(value: unknown): readonly RetroProposal[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const proposals: RetroProposal[] = [];
  for (const item of value) {
    if (proposals.length >= RETRO_LIMITS.maxProposals) {
      break;
    }
    if (!isPlainRecord(item) || !hasOnlyKeys(item, PROPOSAL_KEYS)) {
      continue;
    }
    if (
      typeof item.kind !== "string" ||
      !(RETRO_PROPOSAL_KINDS as readonly string[]).includes(item.kind)
    ) {
      continue;
    }
    const summary = boundedOptionalText(item.summary, RETRO_LIMITS.maxStatementLength);
    const rationale = boundedOptionalText(item.rationale, RETRO_LIMITS.maxRationaleLength);
    if (summary === undefined || rationale === undefined) {
      continue;
    }
    let target: string | undefined;
    if (item.target !== undefined) {
      target = boundedOptionalText(item.target, RETRO_LIMITS.maxTargetLength);
      if (target === undefined) {
        continue;
      }
    }
    const evidenceRunIds = normalizeEvidenceRunIds(item.evidenceRunIds);
    if (evidenceRunIds === undefined) {
      continue;
    }
    proposals.push({
      kind: item.kind as RetroProposalKind,
      summary,
      rationale,
      ...(target === undefined ? {} : { target }),
      evidenceRunIds,
    });
  }
  return proposals;
}

export function normalizeRetroArtifacts(value: unknown): readonly AgentCellArtifact[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const artifacts: AgentCellArtifact[] = [];
  for (const item of value) {
    if (artifacts.length >= RETRO_LIMITS.maxArtifacts) {
      break;
    }
    if (!isPlainRecord(item) || !hasOnlyKeys(item, ARTIFACT_KEYS)) {
      continue;
    }
    const name = boundedOptionalText(item.name, RETRO_LIMITS.maxArtifactNameLength);
    const path = boundedOptionalText(item.path, RETRO_LIMITS.maxArtifactPathLength);
    if (name === undefined || path === undefined) {
      continue;
    }
    let mediaType: string | undefined;
    if (item.mediaType !== undefined) {
      mediaType = boundedOptionalText(item.mediaType, RETRO_LIMITS.maxArtifactMediaTypeLength);
      if (mediaType === undefined) {
        continue;
      }
    }
    artifacts.push({
      name,
      path,
      ...(mediaType === undefined ? {} : { mediaType }),
    });
  }
  return artifacts;
}

const OBSERVATION_KEYS: ReadonlySet<string> = new Set(["statement", "category", "evidenceRunIds"]);
const PROPOSAL_KEYS: ReadonlySet<string> = new Set([
  "kind",
  "summary",
  "rationale",
  "target",
  "evidenceRunIds",
]);
const ARTIFACT_KEYS: ReadonlySet<string> = new Set(["name", "path", "mediaType"]);
function normalizeEvidenceRunIds(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const ids: string[] = [];
  for (const item of value) {
    if (ids.length >= RETRO_LIMITS.maxEvidenceRunIds) {
      break;
    }
    const id = boundedOptionalText(item, RETRO_LIMITS.maxEvidenceRunIdLength);
    if (id !== undefined) {
      ids.push(id);
    }
  }
  return ids;
}

function boundedOptionalText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}
