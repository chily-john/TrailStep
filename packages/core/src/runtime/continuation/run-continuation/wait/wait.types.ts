import type { PlainObject } from "../../../../json/json.js";
import type { WaitArtifactPaths } from "../../../../internal/run-store/artifacts/artifacts.js";

type WaitKind = "input" | "check";

export interface ResumedWaitDetails {
  readonly waitId: string;
  readonly kind: WaitKind;
  readonly message: string;
  readonly artifactPaths: WaitArtifactPaths;
  readonly outputSchema: Record<string, unknown>;
}

export interface WaitingWait {
  readonly stepId: string;
  readonly waitId: string;
  readonly kind?: WaitKind;
  readonly message: string;
  readonly retryAfterSeconds?: number;
  readonly artifactPaths: WaitArtifactPaths;
}

export type HandleWaitResult =
  | { readonly status: "satisfied"; readonly waitId: string; readonly output: PlainObject }
  | { readonly status: "waiting"; readonly wait: WaitingWait };
