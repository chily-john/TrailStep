export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
  };
  readonly outputSchema?: Readonly<Record<string, unknown>>;
}

/** The exact seven static MCP tool names; no per-workflow tools, no trst_list. */
export const MCP_TOOL_NAMES = {
  listWorkflows: "trst_list_workflows",
  describeWorkflow: "trst_describe_workflow",
  runWorkflow: "trst_run_workflow",
  listRuns: "trst_list_runs",
  watch: "trst_watch",
  answer: "trst_answer",
  resume: "trst_resume",
} as const;

export const GENERIC_MCP_TOOL_NAMES: readonly string[] = [
  MCP_TOOL_NAMES.listWorkflows,
  MCP_TOOL_NAMES.describeWorkflow,
  MCP_TOOL_NAMES.runWorkflow,
  MCP_TOOL_NAMES.listRuns,
  MCP_TOOL_NAMES.watch,
  MCP_TOOL_NAMES.answer,
  MCP_TOOL_NAMES.resume,
];

const projectDirProperty = {
  type: "string",
  description:
    "Optional project directory for run resolution. Defaults to the server project directory.",
} as const;

const objectOutputSchema = (properties: Record<string, unknown>, required: readonly string[]) => ({
  type: "object",
  properties,
  required: [...required],
  additionalProperties: true,
});

/** Tool registry: the fixed seven MCP tools with plain JSON Schema contracts. */
export const GENERIC_MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: MCP_TOOL_NAMES.listWorkflows,
    description:
      'Discover saved TrailStep workflows (saved/registered catalog only; describe and run accept any CLI-resolvable ref). Default detail="brief" returns normal catalogs in one page with nextCursor:null; use query (case-insensitive tokens over ref/name/description/tags), tag (exact normalized), limit, cursor, and detail="full" (adds inputSchema/exampleInput for inputs so a narrow query collapses list+describe). Call-budget: a known ref with hasInputs:false runs directly (1 setup call — never require list/describe); for an unknown workflow call list(query) brief -> if hasInputs:false run directly, else describe -> run, or list(query, detail:"full") -> run. Never force list before run.',
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Case-insensitive token search over ref, name, description and tags.",
        },
        tag: { type: "string", description: "Exact normalized tag filter." },
        limit: {
          type: "integer",
          minimum: 1,
          description: "Page size; normal catalogs fit in one page by default.",
        },
        cursor: {
          type: "string",
          description: "Opaque nextCursor value from a previous trst_list_workflows result.",
        },
        detail: {
          type: "string",
          enum: ["brief", "full"],
          description:
            "brief (default) compact fields; full adds inputSchema/exampleInput for entries with hasInputs:true.",
        },
        project: projectDirProperty,
      },
    },
    outputSchema: objectOutputSchema(
      {
        workflows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              ref: { type: "string" },
              name: { type: "string" },
              description: { type: "string" },
              tags: { type: "array", items: { type: "string" } },
              hasInputs: { type: "boolean" },
              requiredInputs: { type: "array", items: { type: "string" } },
              inputSchema: { type: "object" },
              exampleInput: { type: "object" },
            },
            required: ["ref", "name", "description", "hasInputs"],
            additionalProperties: true,
          },
        },
        nextCursor: { type: ["string", "null"] },
      },
      ["workflows", "nextCursor"],
    ),
  },
  {
    name: MCP_TOOL_NAMES.describeWorkflow,
    description:
      "Describe any CLI-resolvable TrailStep workflow ref (registered, package/bundle, or direct file) with the same resolver as run: returns ref, name, description, tags?, hasInputs and, when hasInputs:true, requiredInputs, inputSchema and exampleInput. inputSchema is never null: a runtime Schema without a plain-object jsonSchema fails closed with invalid_workflow_schema. Call-budget: for a known ref with inputs call describe -> trst_run_workflow; no separate input-template call is needed. Unknown refs return a workflow_not_found error envelope.",
    inputSchema: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          description:
            "Workflow reference (registered ref, package/bundle ref, or direct file path).",
        },
        project: projectDirProperty,
      },
      required: ["ref"],
    },
    outputSchema: objectOutputSchema(
      {
        ref: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        hasInputs: { type: "boolean" },
        requiredInputs: { type: "array", items: { type: "string" } },
        inputSchema: { type: "object" },
        exampleInput: { type: "object" },
      },
      ["ref", "name", "description", "hasInputs"],
    ),
  },
  {
    name: MCP_TOOL_NAMES.runWorkflow,
    description:
      'Start a TrailStep workflow run in the background and return {runId, runDir, status:"started", workflow} once the run directory actually materialized; a run that never starts returns an isError error envelope, never a false started. Any CLI-resolvable workflow ref and input object are accepted; the input is staged to a private temp file and passed via --input-file so it never enters argv and there is no practical input-size ceiling. Call-budget: known ref with hasInputs:false -> call this directly (1 setup call, no list/describe); known ref with inputs -> trst_describe_workflow -> this; unknown workflow -> trst_list_workflows(query) brief -> run directly if hasInputs:false, else describe -> run (or list(query, detail:"full") -> run). Input validation errors return the CLI error JSON with details.diagnostics, inputSchema and exampleInput so a failed attempt needs no recovery describe. Missing CLI entry and spawn failures return stable snake_case error codes (cli_entry_not_found / spawn_failed) as isError envelopes. Follow with trst_watch.',
    inputSchema: {
      type: "object",
      properties: {
        workflow: {
          type: "string",
          description:
            "Workflow reference (registered ref, package/bundle id, or direct workflow file path).",
        },
        input: {
          type: "object",
          additionalProperties: true,
          description: "Workflow input; must be a plain JSON object when provided.",
        },
        project: projectDirProperty,
      },
      required: ["workflow"],
    },
    outputSchema: objectOutputSchema(
      {
        runId: { type: "string" },
        runDir: { type: "string" },
        status: { type: "string", const: "started" },
        workflow: { type: "string" },
      },
      ["runId", "runDir", "status", "workflow"],
    ),
  },
  {
    name: MCP_TOOL_NAMES.listRuns,
    description:
      "List all TrailStep runs visible in the project as a non-blocking fleet snapshot (thin wrapper over `trailstep ps --json`). Use this to see multiple active/long-running runs at once instead of watching one run. By default returns non-terminal runs (active, waiting, stale, unknown) sorted attention-first; pass all:true to include terminal and archived runs. Each run carries runId, runDir, workflowId, state, attention, lastTimestamp, ownerPid, branchCount, waits[] (pending waits with branchId, waitId, stepId, message, answerFile), branches[] (workflow/step state per branch/cell), and failure when present. waiting runs need their waits answered with trst_answer and resumed with trst_resume; use trst_watch for blocking observation of a specific run. Not a live stream: call again for a fresh snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        all: {
          type: "boolean",
          description:
            "Include terminal and archived runs. Default false returns active, waiting, stale, and unknown runs only.",
        },
        project: projectDirProperty,
      },
    },
    outputSchema: objectOutputSchema(
      {
        generatedAt: { type: "string" },
        counts: {
          type: "object",
          properties: {
            total: { type: "number" },
            active: { type: "number" },
            waiting: { type: "number" },
            attention: { type: "number" },
            terminal: { type: "number" },
          },
          required: ["total", "active", "waiting", "attention", "terminal"],
          additionalProperties: true,
        },
        runs: {
          type: "array",
          items: {
            type: "object",
            properties: {
              runId: { type: "string" },
              runDir: { type: "string" },
              workflowId: { type: "string" },
              state: { type: "string" },
              attention: { type: "boolean" },
              lastTimestamp: { type: "string" },
              ownerPid: { type: "number" },
              branchCount: { type: "number" },
              waits: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    branchId: { type: "string" },
                    waitId: { type: "string" },
                    stepId: { type: "string" },
                    kind: { type: "string", enum: ["input", "check"] },
                    message: { type: "string" },
                    retryAfterSeconds: { type: "number" },
                    requestFile: { type: "string" },
                    answerFile: { type: "string" },
                  },
                  required: ["branchId", "waitId"],
                  additionalProperties: true,
                },
              },
              branches: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    branchId: { type: "string" },
                    parentBranchId: { type: "string" },
                    requestedBranchId: { type: "string" },
                    workflowId: { type: "string" },
                    status: { type: "string" },
                    stepId: { type: "string" },
                    message: { type: "string" },
                    waitId: { type: "string" },
                    failure: {
                      type: "object",
                      properties: {
                        code: { type: "string" },
                        message: { type: "string" },
                        details: {},
                        retryable: { type: "boolean" },
                      },
                      required: ["code", "message"],
                      additionalProperties: true,
                    },
                  },
                  required: ["branchId"],
                  additionalProperties: true,
                },
              },
              failure: {
                type: "object",
                properties: {
                  code: { type: "string" },
                  message: { type: "string" },
                  details: {},
                  retryable: { type: "boolean" },
                  stepId: { type: "string" },
                },
                required: ["code", "message"],
                additionalProperties: true,
              },
              warnings: { type: "array", items: { type: "string" } },
            },
            required: ["runId", "runDir", "state", "attention", "branchCount", "branches", "waits"],
            additionalProperties: true,
          },
        },
      },
      ["generatedAt", "counts", "runs"],
    ),
  },
  {
    name: MCP_TOOL_NAMES.watch,
    description:
      "Blocking wait-for-attention call on a TrailStep run (thin wrapper over `trailstep watch --json`): one call returns only for waiting (attention default), terminal, crashed, timeout budget expiry, or caller abort — never merely because more events are appended. Use it after trst_run_workflow and after trst_resume. Required: runId. Optional: cursor (byte offset, overrides the persisted per-run cursor), verbosity (brief default minimal snapshot | normal bounded transition digest | full bounded raw JSONL lines; brief is normally enough, use normal/full only when diagnosing), maxWaitMs (default 14400000 = 240 minutes, honored as requested with no server-side ceiling; 0 = single-shot snapshot), waitFor (attention default | terminal ignores pending waits and blocks through waiting and newly appended events until terminal/crashed/timeout), project. Read state and act: started (a live, event-less run) — call again; in-progress — call again with the same params; waiting (the run is parked on durable waits) — answer every waits[] entry with trst_answer (branchId disambiguates parallel branches), continue with trst_resume (or pass continueAfterAnswer:true on the last answer), then call again; terminal — read output or failure and stop; crashed — stop (crash.code no-live-process for stale/ownerless runs including empty trails, or unknown-run-state for cancellation-pending/unknown state; when a readable run.lock exists the crash payload also carries ownerPid and ownerAlive, a point-in-time PID probe so PID reuse can misreport a stale owner as alive). Results carry state, runId, sinceCursor, cursor, timedOut, lastEventType, step, requestedWaitMs, effectiveWaitMs, optional truncated, and the state payload; cursor advances only through consumed/reported data and explicit cursor/sinceCursor allow replay. One call blocks for up to maxWaitMs: do not poll in a loop and do not sleep between calls. With a progress token the wrapper forwards advisory notifications/progress from the CLI progress stream; without a token it blocks for the full budget (notifications are optional and never a promise that the client request stays alive).",
    inputSchema: {
      type: "object",
      properties: {
        runId: {
          type: "string",
          description: "Run name or run id to observe.",
        },
        cursor: {
          type: "number",
          description:
            "Byte offset into events.jsonl to resume from; overrides the persisted per-run cursor under .trailstep/mcp/.cursor.",
        },
        verbosity: {
          type: "string",
          enum: ["brief", "normal", "full"],
          description:
            "Output detail: brief (default for machine output) returns the minimal actionable result with no event list/raw lines/digest details and is normally enough for the watch loop; use normal (bounded transition/message digest capped at 50 entries, repeated message text deduplicated, per-message cap 200 characters, terminal output summary not repeated in the digest) or full (bounded raw JSONL event lines capped at 200, cursor only through emitted lines) only when diagnosing.",
        },
        maxWaitMs: {
          type: "number",
          description:
            "Requested blocking budget in ms. Defaults to 14400000 (240 minutes) and is honored as requested with no hidden server-side clamp; 0 returns an immediate single-shot snapshot. When the budget expires the call returns a snapshot whose state depends on the run (for example started, in-progress, or waiting with waits[]) with timedOut:true. requestedWaitMs and effectiveWaitMs report the budget and match.",
        },
        waitFor: {
          type: "string",
          enum: ["attention", "terminal"],
          description:
            '"attention" (default) returns as soon as the run is waiting, terminal, or crashed. "terminal" ignores pending waits and keeps blocking through waiting and newly appended events until terminal, crashed, timeout, or abort; a timeout snapshot returns state waiting with waits[] and timedOut:true.',
        },
        project: projectDirProperty,
      },
      required: ["runId"],
    },
    outputSchema: objectOutputSchema(
      {
        state: {
          type: "string",
          enum: ["started", "in-progress", "waiting", "terminal", "crashed"],
        },
        runId: { type: "string" },
        sinceCursor: { type: "number" },
        cursor: { type: "number" },
        timedOut: { type: "boolean" },
        lastEventType: { type: "string" },
        step: { type: "string" },
        requestedWaitMs: { type: "number" },
        effectiveWaitMs: { type: "number" },
        truncated: { type: "boolean" },
        output: {},
        failure: { type: "object" },
        waits: { type: "array", items: { type: "object" } },
        crash: { type: "object" },
        digest: { type: "array", items: { type: "object" } },
        lines: { type: "array", items: { type: "string" } },
      },
      ["state", "runId", "sinceCursor", "cursor", "timedOut", "requestedWaitMs", "effectiveWaitMs"],
    ),
  },
  {
    name: MCP_TOOL_NAMES.answer,
    description:
      "Answer a pending TrailStep wait by persisting the answer into the run's real wait answer file through the CLI `answer` contract. Required: runId and waitId identify the pending wait; answer must be a plain JSON object persisted verbatim as the recommendation. Optional: branchId disambiguates same-id waits pending on parallel branches; continueAfterAnswer:true starts the same background continue path trst_resume uses right after persisting, avoiding a separate trst_resume call around waits. Persisted-answer failures and a continue that did not start are isError error envelopes.",
    inputSchema: {
      type: "object",
      properties: {
        runId: {
          type: "string",
          description: "Run name (under the runs root) or run directory path.",
        },
        waitId: {
          type: "string",
          description: "Id of the pending wait to answer.",
        },
        answer: {
          type: "object",
          additionalProperties: true,
          description: "Answer payload persisted verbatim into the wait answer file (JSON object).",
        },
        branchId: {
          type: "string",
          description: "Disambiguates same-id waits pending on parallel branches.",
        },
        continueAfterAnswer: {
          type: "boolean",
          description:
            "After persisting the answer, start the same background continue path trst_resume uses (shortcut that avoids a separate resume call).",
        },
        project: projectDirProperty,
      },
      required: ["runId", "waitId", "answer"],
    },
    outputSchema: objectOutputSchema(
      {
        persisted: { type: "boolean" },
        runDir: { type: "string" },
        waitId: { type: "string" },
        branchId: { type: "string" },
        answerFile: { type: "string" },
        question: { type: "string" },
        recommendation: { type: "string" },
        continued: { type: "object" },
      },
      ["persisted"],
    ),
  },
  {
    name: MCP_TOOL_NAMES.resume,
    description:
      "Start (or continue) a waiting run's continue in the background through the CLI `continue --background` contract and return as soon as it has demonstrably begun; the result reports the status derived from the run trail (completed / blocked / waiting / cancelled / failed / running / already-running), background: true while the continue is still executing, and alreadyRunning: true when a live continue already owns the run. Required: runId. Does not wait for the run to finish — follow it with trst_watch; when answering a wait, pass continueAfterAnswer:true to trst_answer to avoid a separate trst_resume call. Failures (including continue-not-started) are isError error envelopes.",
    inputSchema: {
      type: "object",
      properties: {
        runId: {
          type: "string",
          description: "Run name (under the runs root) or run directory path.",
        },
        project: projectDirProperty,
      },
      required: ["runId"],
    },
    outputSchema: objectOutputSchema(
      {
        resumed: { type: "boolean" },
        runDir: { type: "string" },
        status: {
          type: "string",
          enum: [
            "completed",
            "blocked",
            "waiting",
            "cancelled",
            "failed",
            "running",
            "unknown",
            "already-running",
          ],
        },
        background: { type: "boolean" },
        alreadyRunning: { type: "boolean" },
        error: { type: "string" },
      },
      ["resumed"],
    ),
  },
];

/**
 * Server instructions sent on initialize: the seven-tool call-budget shortcuts
 * and the list -> describe -> run -> list-runs/watch -> answer/resume loop.
 */
export const SERVER_INSTRUCTIONS =
  'TrailStep exposes exactly seven tools: trst_list_workflows, trst_describe_workflow, trst_run_workflow, trst_list_runs, trst_watch, trst_answer, trst_resume. Use trst_list_runs for a non-blocking fleet snapshot of all active/waiting/stale/unknown runs; pass all:true to include terminal history. The CLI owns the contract; every tool spawns it and forwards machine JSON results. Call-budget shortcuts: a known workflow ref with hasInputs:false -> trst_run_workflow directly (1 setup call; never require list/describe); a known ref with inputs -> trst_describe_workflow -> trst_run_workflow (describe returns inputSchema and exampleInput; no separate input-template call); an unknown workflow -> trst_list_workflows(query) brief -> run directly if hasInputs:false, else describe -> run, or list(query, detail:"full") -> run to collapse calls for a narrow query. Never force list before run. trst_list_workflows default returns normal catalogs in one page with nextCursor:null; paginate only when needed. A run validation error returns diagnostics, inputSchema and exampleInput so the failed attempt needs no recovery describe. After a run, trst_watch is the blocking wait-for-attention call (required runId; do not poll in a loop or sleep between calls): it returns only for waiting (attention default), terminal, crashed, timeout budget expiry, or abort — never merely because more events are appended. Defaults: verbosity brief (normally enough; normal adds a bounded digest, full adds bounded raw JSONL lines), maxWaitMs 240 minutes (0 = single-shot; no server-side cap), waitFor attention default or terminal to block through pending waits and newly appended events; timeout snapshots report timedOut:true; cursor/sinceCursor continue from the persisted per-run cursor. Returns started/in-progress, waiting (answer every waits[] entry with trst_answer, branchId disambiguates parallel branches), terminal (read output or failure and stop), or crashed (stop; crash.code no-live-process or unknown-run-state, plus ownerPid/ownerAlive when a readable run.lock exists — ownerAlive is a point-in-time PID probe, so PID reuse can misreport a stale owner as alive). Crashed/unknown are normal structured watch results. trst_answer(..., continueAfterAnswer:true) persists the answer and starts the same background continue as trst_resume in one call, avoiding a separate resume around waits; otherwise call trst_resume after answering and then trst_watch again. Progress notifications are optional when a progress token is supplied; they do not keep the client request alive. The trailstep://instructions resource describes this loop in detail.';

export const PROJECT_RESOURCE_URI = "trailstep://project";
export const INSTRUCTIONS_RESOURCE_URI = "trailstep://instructions";
export const MCP_SERVER_DESCRIPTION =
  "TrailStep workflow runtime: seven static tools to discover, describe, run, list the run fleet, watch, answer and resume workflows. The trailstep://instructions resource describes the discovery -> run -> watch -> answer/resume loop and call-budget shortcuts.";

/** Fallback instructions content: generic usage guidance plus the static snippet. */
export const INSTRUCTIONS_FALLBACK = `# TrailStep MCP Instructions

## Embedded generic snippet

Actionable guidance for the seven static TrailStep MCP tools (\`trst_list_workflows\`, \`trst_describe_workflow\`, \`trst_run_workflow\`, \`trst_list_runs\`, \`trst_watch\`, \`trst_answer\`, \`trst_resume\`):

- Discovery is progressive and call-budget aware. A known ref with \`hasInputs:false\` runs directly with \`trst_run_workflow\` (1 setup call; never require list/describe). A known ref with inputs uses \`trst_describe_workflow\` -> \`trst_run_workflow\` (no separate input-template call). An unknown workflow uses \`trst_list_workflows(query)\` (brief) -> run directly if \`hasInputs:false\`, else describe -> run; \`trst_list_workflows(query, detail:"full")\` -> run collapses a narrow query. \`trst_list_workflows\` defaults to brief detail and returns normal catalogs in one page with \`nextCursor:null\`; never force list before run.
- \`trst_run_workflow\` stages its input with \`--input-file\` (no argv size ceiling) and returns \`{runId, runDir, status:"started", workflow}\` only once the run actually materialized. A validation error returns the CLI error JSON with \`details.diagnostics\`, \`details.inputSchema\` and \`details.exampleInput\`, so no recovery describe is needed.
- Use \`trst_list_runs\` for a non-blocking fleet snapshot of all active, waiting, stale, and unknown runs (pass \`all:true\` to include terminal/archived runs); it reports each run's state, attention flag, branches/cells, pending waits, and failure. Use it to see multiple long-running runs at once, then \`trst_watch\` a specific run for blocking observation.
- Follow a run with \`trst_watch\`, a blocking wait-for-attention call rather than a poll loop. Required \`runId\`; optional \`cursor\` (byte offset overriding the persisted \`.trailstep/mcp/.cursor\` cursor), \`verbosity\` (\`brief\` default and normally enough | \`normal\` bounded digest | \`full\` bounded raw JSONL lines), \`maxWaitMs\` (default 14400000 = 240 minutes; 0 = single-shot; honored as requested with no hidden server-side cap), and \`waitFor\` (\`attention\` default | \`terminal\` blocks through waiting and newly appended events until terminal/crashed/timeout/abort). One call returns only for waiting (attention), terminal, crashed, timeout budget expiry (\`timedOut:true\`), or abort — never merely because more events are appended: call it again only after it returns, never in a loop or with a sleep. Results report \`state\`, \`runId\`, \`sinceCursor\`, \`cursor\`, \`timedOut\`, \`lastEventType\`, \`step\`, \`requestedWaitMs\`, \`effectiveWaitMs\`, and the state payload (\`output\`/\`failure\`/\`waits[]\`/\`crash\`).
  - \`waiting\`: answer every \`waits[]\` entry with \`trst_answer\` (\`branchId\` disambiguates parallel branches); pass \`continueAfterAnswer:true\` to persist and start the continue in one call, or call \`trst_resume\` after answering, then \`trst_watch\` again.
  - \`terminal\`: read \`output\`, or \`failure\`, and stop.
  - \`crashed\`: stop; \`crash.code\` is \`no-live-process\` for a stale/ownerless run (including an empty trail with no live lock) or \`unknown-run-state\` when state could not be established (for example a cancellation request with no live owner). When a readable \`run.lock\` exists, \`crash\` also reports \`ownerPid\` and \`ownerAlive\` (\`ownerAlive\` is a point-in-time PID probe, so PID reuse can misreport a stale owner as alive). Crashed/unknown watch states are normal structured watch results (not protocol failures).
  - Progress notifications are forwarded from the CLI progress stream only when the client supplies a progress token; they are advisory and do not keep the client request alive. Without a token the call simply blocks for the full budget.
- \`trst_answer\` requires \`runId\`, \`waitId\`, and a plain JSON object \`answer\`; optional \`branchId\` and \`continueAfterAnswer\`. Persisted-answer failures and continue-not-started are \`isError\` error envelopes.
- \`trst_resume\` starts the continue in the background and returns the status derived from the run trail; follow it with \`trst_watch\`.

## Embedded static snippet

\`\`\`json
{
  "list": "trst_list_workflows",
  "describe": "trst_describe_workflow",
  "run": "trst_run_workflow",
  "list_runs": "trst_list_runs",
  "watch": "trst_watch",
  "answer": "trst_answer",
  "resume": "trst_resume"
}
\`\`\`
`;
