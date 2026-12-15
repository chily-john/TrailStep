/**
 * The pipeline's step-to-step I/O shapes (rank 0).
 *
 * A `<X>StepInput` is the seam between two flows, not the step's
 * implementation: the next step imports it, so keeping it beside the factory
 * made every step folder depend on its successor and turned the eight step
 * folders into a single cycle. The factories, their `<X>StepOptions` and the
 * run-state/evidence helpers stay with their owners; only the shapes a
 * neighbouring flow must construct live here.
 *
 * It also owns the serialized inventory document those inputs carry, because
 * that document is produced by one step and threaded through every later one.
 *
 * This module imports downward only: the shared schema/state/proposal modules.
 * It never imports a step folder.
 */

import type { Document } from "@trailstep/authoring";

import type { ArchitectureIdLedger } from "./proposal.js";
import type {
  ArchitectureCandidateQuestion,
  ArchitectureCharterInput,
  ArchitectureCompiledResearch,
  ArchitectureDiscoveryDecision,
  ArchitectureInferenceConfirmation,
  ArchitectureObservation,
  ArchitectureProposal,
  ArchitectureReconResult,
  ArchitectureResearchResult,
  ArchitectureReviewResult,
  ArchitectureRevisionResult,
  CoverageCell,
  DiscoveryResult,
  DraftOpenQuestion,
} from "./schemas.js";
import type { ProposalArtifacts } from "./state.js";

export interface CheckpointStepInput extends Record<string, unknown> {
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly transcript: string;
  readonly observations: readonly ArchitectureObservation[];
  readonly blockingQuestions: readonly DraftOpenQuestion[];
  readonly proposal: ArchitectureProposal;
  readonly artifacts: ProposalArtifacts;
  readonly latestReview: ArchitectureReviewResult;
  /**
   * Present when the reviewer's draft budget ran out and the workflow parked
   * the proposal at this checkpoint instead of failing the run.
   */
  readonly exhaustion?: CheckpointExhaustion;
  readonly idLedger: DraftStepInput["idLedger"];
  readonly resolvedBlockingIds: readonly string[];
  readonly nextFollowUpNumber: number;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
  readonly emptyRevisions?: number;
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  readonly recon?: ArchitectureReconResult;
  readonly reconDocument?: Document;
  readonly researchResolutions?: readonly ArchitectureResearchResult[];
  readonly compiledResearch?: ArchitectureCompiledResearch;
  readonly discoveryDecision?: ArchitectureDiscoveryDecision;
  readonly confirmedInferences?: readonly ArchitectureInferenceConfirmation[];
}

export interface CheckpointExhaustion extends Record<string, unknown> {
  readonly draftAttempt: number;
  readonly reviewCycle: number;
  readonly outstandingBlocking: number;
}

export interface DiscoveryStepInput extends Record<string, unknown> {
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly priorTranscript?: string;
  readonly priorObservations?: readonly ArchitectureObservation[];
  readonly priorOpenQuestions?: readonly DraftOpenQuestion[];
  readonly latestReview?: ArchitectureReviewResult;
  readonly blockingQuestions: readonly DraftOpenQuestion[];
  readonly followUpNumber: number;
  /**
   * Deterministic redraft context threaded through the graph. These values are
   * carried in step inputs rather than reloaded from run state so replaying a
   * completed step judges it with the same context it originally saw.
   */
  readonly nextFollowUpNumber?: number;
  readonly idLedger?: ArchitectureIdLedger;
  readonly resolvedBlockingIds?: readonly string[];
  readonly reviewCycle?: number;
  readonly previousProposal?: ArchitectureProposal;
  /**
   * Deterministic coverage denominator threaded from the inventory step. The
   * inventory is never re-read on a follow-up: the step input records exactly
   * what discovery saw, so a replayed step is judged with the same ledger.
   */
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  /** Evidence-first context threaded from reconnaissance and research. */
  readonly recon?: ArchitectureReconResult;
  readonly reconDocument?: Document;
  readonly researchResolutions?: readonly ArchitectureResearchResult[];
  readonly compiledResearch?: ArchitectureCompiledResearch;
  readonly discoveryDecision?: ArchitectureDiscoveryDecision;
  readonly confirmedInferences?: DiscoveryResult["confirmedInferences"];
}

type DraftEntryPoint = "initial" | "reviewer-revision" | "post-follow-up" | "human-revision";

interface RoutingCorrectionDetails extends Record<string, unknown> {
  readonly invalidBlockingQuestionIds: readonly string[];
  readonly unresolvedBlockingIds: readonly string[];
  readonly diagnostics: readonly string[];
  readonly invalidRevision: ArchitectureRevisionResult;
}

interface CoverageCorrectionDetails extends Record<string, unknown> {
  readonly invalidRuleRefs: readonly string[];
  readonly invalidManifestGroups: readonly string[];
  readonly diagnostics: readonly string[];
  readonly invalidRevision: ArchitectureRevisionResult;
}

interface PriorReview extends Record<string, unknown> {
  readonly draftAttempt: number;
  readonly review: ArchitectureReviewResult;
}

export interface DraftStepInput extends Record<string, unknown> {
  readonly entryPoint: DraftEntryPoint;
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly transcript: string;
  readonly observations: readonly ArchitectureObservation[];
  readonly blockingQuestions: readonly DraftOpenQuestion[];
  readonly latestReview?: ArchitectureReviewResult;
  readonly humanFeedback?: string;
  readonly previousProposal?: ArchitectureProposal;
  /**
   * Reviews already returned in the current review cycle, oldest first. A
   * reviewer-revision draft passes them through unchanged so the next review
   * can verify earlier findings instead of re-reviewing from scratch.
   */
  readonly priorReviews?: readonly PriorReview[];
  readonly idLedger: ArchitectureIdLedger;
  readonly resolvedBlockingIds: readonly string[];
  readonly nextFollowUpNumber: number;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
  /**
   * Present only on the single bounded correction re-prompt after a
   * schema-valid revision result violated the routing invariants. A correction
   * re-prompt keeps the same draft attempt and never launches a follow-up.
   */
  readonly routingCorrection?: RoutingCorrectionDetails;
  /**
   * Present only on the single bounded correction re-prompt after a revision
   * named a rule id or manifest group the inventory does not contain. It does
   * not consume a draft attempt and never launches a discovery follow-up.
   */
  readonly coverageCorrection?: CoverageCorrectionDetails;
  /** Deterministic coverage denominator threaded from discovery. */
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  /** Evidence-first discovery context; absent on greenfield and replayed runs. */
  readonly recon?: ArchitectureReconResult;
  readonly reconDocument?: Document;
  readonly researchResolutions?: readonly ArchitectureResearchResult[];
  readonly compiledResearch?: ArchitectureCompiledResearch;
  readonly discoveryDecision?: ArchitectureDiscoveryDecision;
  readonly confirmedInferences?: readonly ArchitectureInferenceConfirmation[];
}

/**
 * The inventory step consumes the workflow's own input unchanged, so it names
 * that contract instead of restating its three fields (N-3).
 */
export type InventoryStepInput = ArchitectureCharterInput;

export interface ReconStepInput extends Record<string, unknown> {
  readonly mode: "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly inventory: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage: readonly CoverageCell[];
  readonly coverageDocument?: Document;
}

export interface RenderProposalInput extends DraftStepInput {
  readonly revision: ArchitectureRevisionResult;
}

export interface ResearchBranchInput extends Record<string, unknown> {
  readonly question: ArchitectureCandidateQuestion;
  readonly mode: "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly recon: ArchitectureReconResult;
}

/**
 * The failure branch of the research fan-out.
 *
 * It is here, beside `CompileResearchInput`, because that input records the
 * failed branches: leaving it in `research/` would have forced this rank-0
 * module to import upward from a step folder. `research/compile.ts` now imports
 * it from here, so the shape has exactly one home.
 */
export interface ArchitectureResearchFailure extends Record<string, unknown> {
  readonly questionId: string;
  readonly code?: string;
  readonly message: string;
}

export interface CompileResearchInput extends Record<string, unknown> {
  readonly mode: "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly inventory: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  readonly recon: ArchitectureReconResult;
  readonly reconDocument: Document;
  readonly research: readonly ArchitectureResearchResult[];
  /** Branches that failed; each names the blocking question it owed an answer. */
  readonly researchFailures?: readonly ArchitectureResearchFailure[];
}

export interface ReviewStepInput extends DraftStepInput {
  readonly proposal: ArchitectureProposal;
  readonly artifacts: ProposalArtifacts;
  /** The exact proposal the previous review saw; present after the first attempt. */
  readonly previousProposal?: ArchitectureProposal;
  /** Earlier reviews in this cycle, oldest first; present after the first attempt. */
  readonly priorReviews?: readonly {
    readonly draftAttempt: number;
    readonly review: ArchitectureReviewResult;
  }[];
  /** True only for the single consistency re-prompt after an empty rejection. */
  readonly consistencyRetried?: boolean;
  readonly previousEmptyReview?: ArchitectureReviewResult;
}

/* ------------------------------------------------------------------------- *
 * The inventory document a step input carries
 *
 * `ArchitectureInventory` is the serialized `scripts/arch-inventory.ts`
 * output. Its shape belongs to this rank-0 module for the same reason the step
 * inputs do: the inventory step produces it and every later input carries it,
 * so it is a pipeline payload. Defining it under `inventory/` closed a
 * two-folder cycle — `shared/coverage.ts` and the step inputs above need the
 * shape, while `inventory/step.ts` needs the coverage model and the renderers —
 * and `shared/` has no room for a third standalone module in this slice.
 * The questions asked of the document (validation, rule ids, manifest groups)
 * stay with the inventory owner in `inventory/inventory.ts`.
 * ------------------------------------------------------------------------- */

export interface InventoryPackage {
  readonly name: string;
  readonly path: string;
  readonly private: boolean;
  readonly exports: readonly string[];
  readonly workspaceDependencies: readonly string[];
}

interface InventoryManifestGroup {
  readonly name: string;
  readonly root: string;
  readonly targetGroup: string;
}

interface InventoryForbiddenPeer {
  readonly from: string;
  readonly to: string;
}

interface InventoryManifestRank {
  readonly rank: number;
  readonly docGroups: readonly string[];
  readonly forbiddenPeers: readonly InventoryForbiddenPeer[];
  readonly groups: readonly InventoryManifestGroup[];
}

interface InventoryRule {
  readonly id: string;
  readonly severity: "strict" | "report" | "review" | "doc";
  readonly owner: string;
  readonly implemented: boolean;
  readonly source: "manifest" | "delegated" | "doc";
  readonly anchor?: string;
}

interface InventoryDurableArtifact {
  readonly name: string;
  readonly source: string;
}

/** One durable fact declared by the target manifest (charter P3-D). */
export interface InventoryFact {
  readonly name: string;
  readonly artifact: string;
  readonly writers: readonly string[];
  readonly readers: readonly string[];
  readonly note?: string;
}

/** The closed cross-cutting-rule vocabulary a rule home may name. */
export type InventoryRuleHomeKind =
  | "path-resolution"
  | "config-write"
  | "terminal-state"
  | "attempt-accounting"
  | "schema-version"
  | "run-identity";

/** One declared single home for a cross-cutting rule (charter P3-D). */
export interface InventoryRuleHome {
  readonly rule: InventoryRuleHomeKind;
  readonly home: string;
  readonly note?: string;
}

/**
 * A root that was declared or matched but could not be enumerated or read.
 * The coverage matrix must show it as unchecked, never omit it.
 */
export interface InventoryUnavailableRoot {
  readonly path: string;
  readonly reason: string;
}

/** Where the inventory came from. A fallback has no TrailStep manifest. */
export type InventorySource = "script" | "cache" | "fallback";

export interface ArchitectureInventory {
  readonly schemaVersion: 1;
  readonly packages: readonly InventoryPackage[];
  /**
   * Top-level source roots in a project that is not package-shaped. Older
   * inventories omit the field; a missing list means no such roots, not an
   * unavailable source.
   */
  readonly sourceRoots?: readonly string[];
  /**
   * Declared or matched roots the inventory could not enumerate: an
   * unsupported deep glob, a workspace member without a package manifest, or
   * a member whose manifest cannot be parsed. They are coverage cells, never
   * silent omissions.
   */
  readonly unavailableRoots?: readonly InventoryUnavailableRoot[];
  readonly manifest: {
    readonly docUri: string;
    /**
     * False when the workflow's generic fallback could not read a TrailStep
     * manifest. Older inventories omit the field and are treated as available.
     */
    readonly available?: boolean;
    readonly ranks: readonly InventoryManifestRank[];
    readonly unrankedGroups: readonly InventoryManifestGroup[];
    readonly typeOnlyFamilies: readonly string[];
  };
  readonly rules: readonly InventoryRule[];
  readonly docRules: readonly string[];
  readonly scorecard: {
    readonly present: boolean;
    readonly path: string;
    readonly schemaVersion?: number;
    readonly files?: Readonly<Record<string, number>>;
    readonly edges?: Readonly<Record<string, unknown>>;
    readonly resolutionErrors?: number;
    readonly rules?: Readonly<Record<string, unknown>>;
    readonly metrics?: Readonly<Record<string, unknown>>;
  };
  readonly analyzedRoots: readonly string[];
  readonly analyzedPackages: readonly string[];
  /** Charter P3-D: declared durable facts; older inventories omit the axis. */
  readonly facts?: readonly InventoryFact[];
  /** Charter P3-D: declared cross-cutting rule homes; older inventories omit the axis. */
  readonly ruleHomes?: readonly InventoryRuleHome[];
  readonly durableArtifacts: readonly InventoryDurableArtifact[];
  readonly docAnchors: readonly string[];
  readonly wiring: {
    readonly ci: { readonly present: boolean; readonly path: string; readonly archCheck: boolean };
    readonly knip: {
      readonly present: boolean;
      readonly path: string;
      readonly wired: boolean;
      /** DevDependency availability; telemetry, not an execution signal. */
      readonly installed?: boolean;
    };
    readonly eventsContract: { readonly present: boolean; readonly path: string };
  };
}
