import type {
  AgentCellArtifact,
  AgentCellCheck,
  AgentCellFinding,
} from "../../shared/agent-cell/agent-cell.js";
import type { SurfaceContractDocument } from "../../shared/project-context/surface-contract/surface-contract.js";
import type { SurfaceValidationLimits } from "./limits.js";

export type SurfacePhase = "launch" | "readiness" | "drive" | "simulation";

/** Shared agent-cell check contract; surface runner provenance is always "runner". */
export type SurfaceCheck = AgentCellCheck;
/** Shared agent-cell finding contract. */
export type SurfaceFinding = AgentCellFinding;
/** Shared agent-cell artifact contract. */
export type SurfaceArtifact = AgentCellArtifact;

export interface SurfaceCommandRecord {
  readonly surfaceId: string;
  readonly phase: SurfacePhase;
  readonly id?: string;
  readonly argv: readonly string[];
  /** Exact repro command line built from argv (includes seed/size for simulations). */
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly passed: boolean;
  readonly reason?: string;
  readonly outputExcerpt?: string;
  readonly seed?: number;
  readonly size?: number;
  readonly metricsPath?: string;
}

export interface SurfaceArtifactNotification {
  readonly path: string;
  readonly mediaType?: string;
}

export type SurfaceArtifactNotifier = (
  name: string,
  artifact: SurfaceArtifactNotification,
) => Promise<void> | void;

export interface RunSurfacePlanOptions {
  /** Target project root (or worktree path); surfaces run in `projectRoot/cwd`. */
  readonly projectRoot: string;
  /** Run-local scratch dir; artifacts and per-surface temp live under it. */
  readonly scratchDir: string;
  readonly contract: SurfaceContractDocument;
  readonly limits?: SurfaceValidationLimits;
  /** Optional sink matching `notify.artifact(name, { path, mediaType })` for the validation workflow. */
  readonly notifyArtifact?: SurfaceArtifactNotifier;
}

export interface SurfacePlanResult {
  readonly checks: readonly SurfaceCheck[];
  readonly findings: readonly SurfaceFinding[];
  readonly commands: readonly SurfaceCommandRecord[];
  readonly artifacts: readonly SurfaceArtifact[];
}
