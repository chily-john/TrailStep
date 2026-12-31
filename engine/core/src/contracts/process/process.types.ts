/**
 * Process-injection contracts: interactive (human-in-the-loop) requests plus
 * the working-agent process seam and its liveness probe.
 *
 * Lives under `contracts/` so that the runtime that injects these shapes and
 * the capability that runs them can both depend on them without importing
 * each other. This module is a leaf: it declares types only and imports
 * nothing.
 */

export interface InteractiveProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly shell: false;
  readonly stdio: "inherit";
  readonly env?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

export interface InteractiveProcessResult {
  readonly exitCode: number;
}

export type InteractiveProcessRunner = (
  request: InteractiveProcessRequest,
) => InteractiveProcessResult | Promise<InteractiveProcessResult>;

/**
 * How a TrailStep-managed session's prompt reached an interactive provider
 * process: hidden in a system-prompt file, as a visible prompt file, or as
 * visible inline user input. Declared at rank 0 because the interactive
 * launcher produces it and the surfaces that record the launch consume it.
 */
export type ManagedSessionPromptInjectionMode =
  | "hidden-system-prompt-file"
  | "visible-prompt-file"
  | "visible-inline-prompt";

/**
 * Live liveness probe for one in-flight agent attempt.
 *
 * The heartbeat reads it on an interval; the spawn primitive writes to it as
 * the child starts and as output arrives. It lives at rank 0 because both the
 * run-workflow runtime and the agent capability inject/share it, and neither
 * may import the other.
 */
export interface AgentLivenessSnapshot {
  /** Wall-clock ms since the attempt began, measured from a real clock. */
  readonly elapsedMs: number;
  /** Pid of the child process, when one has been started. */
  readonly pid?: number;
  /** Total bytes of stdout+stderr observed so far. */
  readonly outputBytes: number;
  /** Wall-clock ms since the last output byte arrived, or since start when none has. */
  readonly msSinceLastOutput: number;
  /** Whether the child has been observed to exit. */
  readonly exited: boolean;
}

export interface AgentProgressTracker {
  /** Call once, immediately after `spawn()` returns a pid. Idempotent. */
  readonly markSpawned: (pid: number | undefined) => void;
  /** Call for every stdout/stderr chunk. Cheap; must not throw. */
  readonly recordOutput: (bytes: number) => void;
  /** Call when the child's `close`/`exit` fires. */
  readonly markExited: () => void;
  /** Snapshot for the heartbeat. Pure read. */
  readonly snapshot: (now?: number) => AgentLivenessSnapshot;
  /** true once `stallTimeoutMs` has elapsed with no output and no exit. */
  readonly isStalled: (stallTimeoutMs: number, now?: number) => boolean;
}

/**
 * Working-agent process contract. The run-workflow runtime defines the option
 * field and the agent capability implements the runner; both import this shape
 * downward from rank 0 instead of one importing the other.
 *
 * `progress` is optional so a runner that only needs the request's command
 * fields can still satisfy the type (the run-context runner shape does).
 */
export interface WorkingAgentProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly shell: false;
  readonly stdio: "inherit" | "pipe";
  readonly promptFile: string;
  readonly outputFile: string;
  readonly model?: string;
  readonly signal?: AbortSignal;
  /** Child environment override (already merged with the inherited values). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional live liveness probe the spawn primitive updates as the child runs. */
  readonly progress?: AgentProgressTracker;
  /**
   * Whether child stderr is mirrored to the host's stderr in addition to being
   * captured in the result. Defaults to `"mirror"` (human-facing runs).
   */
  readonly stderrMode?: "mirror" | "capture";
}

export interface WorkingAgentProcessResult {
  readonly exitCode: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

export type WorkingAgentProcessRunner = (
  request: WorkingAgentProcessRequest,
) => WorkingAgentProcessResult | Promise<WorkingAgentProcessResult>;

/** Low-level process request for a provider's stdout-capturing runner. */
export interface ProviderWorkingProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /**
   * Prompt text to write to the child's stdin and close, rather than appending
   * it to `args`. Windows' `CreateProcess` concatenates argv into a single
   * command-line string capped around 32,767 characters, so large rendered
   * prompts must use either a tiny @prompt-file argv reference or stdin.
   * A host only sets this for CLI flows that cannot use an existing prompt
   * file artifact (for example, a follow-up prompt for a malformed answer).
   */
  readonly stdin?: string;
  readonly signal?: AbortSignal;
}

export interface ProviderWorkingProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
}

/**
 * Spawns a provider's CLI, collecting stdout for envelope parsing instead of
 * inheriting it. Runners may ignore stdin or pipe it depending on whether
 * `stdin` is set. Injectable for tests.
 */
export type ProviderWorkingRunner = (
  request: ProviderWorkingProcessRequest,
) => ProviderWorkingProcessResult | Promise<ProviderWorkingProcessResult>;

/**
 * Request for one managed child command (argv array, never a shell). The
 * primitive owns process-group/timeout/abort/output caps so callers do not
 * re-implement tree termination or bounded capture.
 */
export interface ManagedCommandRequest {
  /** Executable plus arguments; `argv[0]` is the command and the rest are args. Never run through a shell. */
  readonly argv: readonly string[];
  readonly cwd: string;
  /**
   * Optional environment overlay applied over the inherited environment; an
   * `undefined` value removes the inherited variable. The public entry point
   * resolves the ambient environment, and the internal runner receives the
   * complete child environment.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Wall-clock timeout in milliseconds; non-positive disables it, omitted uses the default (30 seconds). */
  readonly timeoutMs?: number;
  /** Abort signal; aborting terminates the whole child process tree. */
  readonly signal?: AbortSignal;
  /** Maximum retained characters per captured stream (default 200,000; keeps both head and tail). */
  readonly maxBuffer?: number;
}

/** Outcome of one managed command; timeout, abort and non-zero exit all settle as a result. */
export interface ManagedCommandResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly stdout: string;
  readonly stderr: string;
  /** Interleaved stdout+stderr in arrival order, bounded like the individual streams. */
  readonly output: string;
  readonly truncated: boolean;
}

/** Current bounded capture of a live managed process. */
export interface ManagedProcessOutput {
  readonly stdout: string;
  readonly stderr: string;
  /** Interleaved stdout+stderr in arrival order, bounded like the individual streams. */
  readonly output: string;
  readonly truncated: boolean;
}

/**
 * Handle for one long-lived managed process started with `startManagedProcess`.
 * The handle owns the child's process tree: `terminate()` kills the whole group
 * and resolves only after the direct child has exited, and `waitForExit()`
 * settles with the same result shape as `runManagedCommand`.
 */
export interface ManagedProcessHandle {
  readonly pid: number | undefined;
  readonly exited: boolean;
  /** Bounded output captured so far; safe to poll while the process runs. */
  readOutput(): ManagedProcessOutput;
  /** Resolves when the direct child closes; rejects on spawn failure. */
  waitForExit(): Promise<ManagedCommandResult>;
  /** Terminates the child process tree and waits for the direct child to exit. Idempotent. */
  terminate(): Promise<void>;
}
