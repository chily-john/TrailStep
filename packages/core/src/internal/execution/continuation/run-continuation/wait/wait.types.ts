import type { PlainObject } from "../../../../../json/json.js";
import type {
  WaitArtifactPaths,
  WaitContract,
  WaitKind,
} from "../../../../run-store/artifacts/artifacts.js";

export type ResumedWaitDetails = Omit<WaitContract, "message"> & {
  readonly message: string;
  readonly artifactPaths: WaitArtifactPaths;
};

export type WaitingWait = Pick<WaitContract, "stepId" | "waitId" | "retryAfterSeconds"> & {
  readonly kind?: WaitKind;
  readonly message: string;
  readonly artifactPaths: WaitArtifactPaths;
};

export type HandleWaitResult =
  | { readonly status: "satisfied"; readonly waitId: string; readonly output: PlainObject }
  | { readonly status: "waiting"; readonly wait: WaitingWait };
