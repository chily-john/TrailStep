import type { Event } from "../../../contracts/events/events.types.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import type {
  InteractiveProcessRunner,
  ProviderWorkingRunner,
  WorkingAgentProcessRunner,
} from "../../../contracts/process/process.types.js";
import type { PlainObject } from "../../../json/json.js";
import type { Workflow } from "../../authoring/workflow/workflow.js";
import type { CancellationMarker } from "../cancellation/cancellation.js";
import type { WaitingWait } from "../continuation/run-continuation/wait/wait.js";
import type { TrailStepConfigInput } from "./initialization/initialization.js";
import type { RunWorkflowTrackRetryOptions } from "./scheduler/scheduler.js";

export type { RunWorkflowTrackRetryOptions } from "./scheduler/scheduler.js";

/**
 * The durable wait record a `waiting` result carries, under its published name.
 * The wait protocol declares the one record (`WaitingWait`); this alias keeps
 * the public name and its structural shape without a second declaration, so a
 * field added to a wait can no longer be present in one shape and missing in
 * the other.
 */
export type WaitResultDetails = WaitingWait;

export type Result<TOutput extends PlainObject = PlainObject> =
  | {
      readonly status: "success";
      readonly runId: string;
      readonly runDir: string;
      readonly output: TOutput;
      readonly events: readonly Event[];
    }
  | {
      readonly status: "failure";
      readonly runId: string;
      readonly runDir: string;
      readonly failure: Failure;
      readonly events: readonly Event[];
    }
  | ({
      readonly status: "waiting";
      readonly runId: string;
      readonly runDir: string;
      readonly wait: WaitResultDetails;
      readonly events: readonly Event[];
    } & {
      /** Type-only compatibility for existing non-success branches; waiting results do not carry a runtime failure. */
      readonly failure: never;
    })
  | ({
      readonly status: "cancelled";
      readonly runId: string;
      readonly runDir: string;
      readonly cancellation: CancellationMarker;
      readonly events: readonly Event[];
    } & {
      /** Type-only compatibility for existing non-success branches; cancelled results do not carry a runtime failure. */
      readonly failure: never;
    });

interface RunWorkflowBaseOptions<TInput extends PlainObject, TOutput extends PlainObject> {
  readonly workflow: Workflow<TInput, TOutput>;
  /** Root used for workflow/config-relative resolution and default artifact storage. Defaults to `cwd` for backward compatibility, then `process.cwd()`. */
  readonly projectCwd?: string;
  /** Default execution cwd for steps and agent processes. Defaults to `projectCwd`. */
  readonly cwd?: string;
  readonly runsRoot?: string;
  readonly eventSink?: (event: Event) => void | Promise<void>;
  /**
   * Environment used for agent spawn command resolution and interactive spawn
   * inheritance. Defaults to the ambient environment at the package boundary.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly processRunner?: InteractiveProcessRunner;
  /**
   * Explicit/test seam for whether interactive steps run with a TTY attached
   * to a human. Defaults to `Boolean(process.stdin.isTTY)` inside the
   * interactive runner; injecting it lets tests exercise attended and
   * unattended sessions without touching `process.stdin`.
   */
  readonly interactiveAttached?: boolean;
  readonly trailstepConfig?: TrailStepConfigInput;
  readonly workingAgentProcessRunner?: WorkingAgentProcessRunner;
  /** Injectable stdout-capturing runner for built-in registry provider adapters (e.g. Claude). Test-only seam. */
  readonly providerWorkingRunner?: ProviderWorkingRunner;
  /** Whether working-agent child stderr mirrors to host stderr or is capture-only. Defaults to `"mirror"`. */
  readonly providerStderrMode?: "mirror" | "capture";
  readonly maxSteps?: number;
  readonly scheduler?: {
    readonly workers?: number;
  };
}

export type RunWorkflowRetryOptions = {
  readonly runDir: string;
  readonly kind: "manual" | "automatic";
  readonly track?: RunWorkflowTrackRetryOptions;
};

export type RunWorkflowOptions<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = RunWorkflowBaseOptions<TInput, TOutput> &
  (
    | {
        readonly input: TInput;
        readonly runName: string;
        readonly resume?: undefined;
        readonly retry?: undefined;
        readonly continue?: undefined;
      }
    | {
        readonly resume: { readonly runDir: string };
        readonly input?: undefined;
        readonly runName?: undefined;
        readonly retry?: undefined;
        readonly continue?: undefined;
      }
    | {
        readonly retry: RunWorkflowRetryOptions;
        readonly input?: undefined;
        readonly runName?: undefined;
        readonly resume?: undefined;
        readonly continue?: undefined;
      }
    | {
        readonly continue: { readonly runDir: string };
        readonly input?: undefined;
        readonly runName?: undefined;
        readonly resume?: undefined;
        readonly retry?: undefined;
      }
  );
