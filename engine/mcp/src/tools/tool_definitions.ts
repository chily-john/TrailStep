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

/** The exact six static MCP tool names; no per-workflow tools, no trst_list. */
export const MCP_TOOL_NAMES = {
  listWorkflows: "trst_list_workflows",
  describeWorkflow: "trst_describe_workflow",
  runWorkflow: "trst_run_workflow",
  watch: "trst_watch",
  answer: "trst_answer",
  resume: "trst_resume",
} as const;

export const GENERIC_MCP_TOOL_NAMES: readonly string[] = [
  MCP_TOOL_NAMES.listWorkflows,
  MCP_TOOL_NAMES.describeWorkflow,
  MCP_TOOL_NAMES.runWorkflow,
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

/** Tool registry: the fixed six MCP tools with plain JSON Schema contracts. */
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
              inputSchema: { type: ["object", "null"] },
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
      "Describe any CLI-resolvable TrailStep workflow ref (registered, package/bundle, or direct file) with the same resolver as run: returns ref, name, description, tags?, hasInputs and, when hasInputs:true, requiredInputs, inputSchema and exampleInput. Custom runtime schemas may report inputSchema:null. Call-budget: for a known ref with inputs call describe -> trst_run_workflow; no separate input-template call is needed. Unknown refs return a workflow_not_found error envelope.",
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
        inputSchema: { type: ["object", "null"] },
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
    name: MCP_TOOL_NAMES.watch,
    description:
      "Blocking wait-for-attention call on a TrailStep run: instead of tailing events, one call blocks until the run settles (terminal or crashed), it needs an answer (waiting), new events arrive, or the budget expires. Use it after trst_run_workflow and after trst_resume. Required: runId. Optional: cursor (byte offset, overrides the persisted per-run cursor), maxWaitMs (default 300000 = 5 min, 0 = single-shot), waitFor (attention default | terminal), verbosity (brief / normal default / full raw-event escape hatch). Read state and act: started (a live, event-less run) — call again; in-progress — call again with the same params; waiting (the run is parked on durable waits) — answer every waits[] entry with trst_answer (branchId disambiguates parallel branches), continue with trst_resume (or pass continueAfterAnswer:true on the last answer), then call again; terminal — read output or failure and stop; crashed — stop. State comes from the shared core classifier; crash.code is no-live-process for a stale run or unknown-run-state when state could not be established. One call blocks for at most maxWaitMs: do not poll in a loop and do not sleep between calls. Capability degradation: with a progress token the call may use the full budget and the client may treat progress notifications as a keep-alive; without a token it caps at 25 s and returns a snapshot to call again — effectiveWaitMs reports which budget was used.",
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
            "Byte offset into events.jsonl to resume from; overrides the persisted cursor.",
        },
        verbosity: {
          type: "string",
          enum: ["brief", "normal", "full"],
          description:
            "Output detail: brief 50 / normal 100 / full 200 line cap. Raw lines are only populated for full (the raw-event escape hatch); brief and normal return the compact result.",
        },
        maxWaitMs: {
          type: "number",
          description:
            "Requested blocking budget in ms. Defaults to 300000 (5 minutes; the ceiling). 0 returns an immediate single-shot snapshot. Without a client progress token the effective budget is capped at 25 s; when the budget expires the call returns a snapshot whose state depends on the run (for example started, in-progress, or waiting with waits[]) to call again. effectiveWaitMs reports the budget actually used.",
        },
        waitFor: {
          type: "string",
          enum: ["attention", "terminal"],
          description:
            '"attention" (default) returns as soon as the run is waiting, terminal or crashed. "terminal" only controls whether a pending wait returns immediately at call start: it polls through a wait that is already pending, but a subsequent new event or the deadline can still return a waiting snapshot carrying waits[]. Use it only when you care about finishing, not about answering.',
        },
        project: projectDirProperty,
      },
      required: ["runId"],
    },
    outputSchema: objectOutputSchema(
      {
        header: { type: "string" },
        runId: { type: "string" },
        state: {
          type: "string",
          enum: ["started", "in-progress", "waiting", "terminal", "crashed"],
        },
        cursor: { type: "number" },
        requestedWaitMs: { type: "number" },
        effectiveWaitMs: { type: "number" },
        truncated: { type: "boolean" },
        lines: { type: "array", items: { type: "string" } },
        output: {},
        failure: { type: "object" },
        waits: { type: "array", items: { type: "object" } },
        crash: { type: "object" },
        progress: { type: "object" },
      },
      ["runId", "state", "cursor", "requestedWaitMs", "effectiveWaitMs", "truncated", "lines"],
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
      "Start (or continue) a waiting run's continue in the background through the CLI `continue --background` contract and return as soon as it has demonstrably begun; the result reports the status derived from the run trail (completed / waiting / cancelled / failed / running / already-running), background: true while the continue is still executing, and alreadyRunning: true when a live continue already owns the run. Required: runId. Does not wait for the run to finish — follow it with trst_watch; when answering a wait, pass continueAfterAnswer:true to trst_answer to avoid a separate trst_resume call. Failures (including continue-not-started) are isError error envelopes.",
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
 * Server instructions sent on initialize: the six-tool call-budget shortcuts
 * and the list -> describe -> run -> watch -> answer/resume loop.
 */
export const SERVER_INSTRUCTIONS =
  'TrailStep exposes exactly six tools: trst_list_workflows, trst_describe_workflow, trst_run_workflow, trst_watch, trst_answer, trst_resume. The CLI owns the contract; these tools spawn it and forward machine JSON results. Call-budget shortcuts: a known workflow ref with hasInputs:false -> trst_run_workflow directly (1 setup call; never require list/describe); a known ref with inputs -> trst_describe_workflow -> trst_run_workflow (describe returns inputSchema and exampleInput; no separate input-template call); an unknown workflow -> trst_list_workflows(query) brief -> run directly if hasInputs:false, else describe -> run, or list(query, detail:"full") -> run to collapse calls for a narrow query. Never force list before run. trst_list_workflows default returns normal catalogs in one page with nextCursor:null; paginate only when needed. A run validation error returns diagnostics, inputSchema and exampleInput so the failed attempt needs no recovery describe. After a run, trst_watch is the blocking wait-for-attention call (required runId; do not poll in a loop or sleep between calls): it returns started/in-progress, waiting (answer every waits[] entry with trst_answer, branchId disambiguates parallel branches), terminal (read output or failure and stop), or crashed (stop). trst_answer(..., continueAfterAnswer:true) persists the answer and starts the same background continue as trst_resume in one call, avoiding a separate resume around waits; otherwise call trst_resume after answering and then trst_watch again. The trailstep://instructions resource describes this loop in detail.';

export const PROJECT_RESOURCE_URI = "trailstep://project";
export const INSTRUCTIONS_RESOURCE_URI = "trailstep://instructions";
export const MCP_SERVER_DESCRIPTION =
  "TrailStep workflow runtime: six static tools to discover, describe, run, watch, answer and resume workflows. The trailstep://instructions resource describes the discovery -> run -> watch -> answer/resume loop and call-budget shortcuts.";

/** Fallback instructions content: generic usage guidance plus the static snippet. */
export const INSTRUCTIONS_FALLBACK = `# TrailStep MCP Instructions

## Embedded generic snippet

Actionable guidance for the six static TrailStep MCP tools (\`trst_list_workflows\`, \`trst_describe_workflow\`, \`trst_run_workflow\`, \`trst_watch\`, \`trst_answer\`, \`trst_resume\`):

- Discovery is progressive and call-budget aware. A known ref with \`hasInputs:false\` runs directly with \`trst_run_workflow\` (1 setup call; never require list/describe). A known ref with inputs uses \`trst_describe_workflow\` -> \`trst_run_workflow\` (no separate input-template call). An unknown workflow uses \`trst_list_workflows(query)\` (brief) -> run directly if \`hasInputs:false\`, else describe -> run; \`trst_list_workflows(query, detail:"full")\` -> run collapses a narrow query. \`trst_list_workflows\` defaults to brief detail and returns normal catalogs in one page with \`nextCursor:null\`; never force list before run.
- \`trst_run_workflow\` stages its input with \`--input-file\` (no argv size ceiling) and returns \`{runId, runDir, status:"started", workflow}\` only once the run actually materialized. A validation error returns the CLI error JSON with \`details.diagnostics\`, \`details.inputSchema\` and \`details.exampleInput\`, so no recovery describe is needed.
- Follow a run with \`trst_watch\`, a blocking wait-for-attention call rather than a poll loop. Required \`runId\`; optional \`cursor\`, \`maxWaitMs\` (default 300000 = 5 min; 0 = single-shot), \`waitFor\` (\`attention\` default | \`terminal\`), and \`verbosity\` (\`brief\` / \`normal\` default / \`full\` raw-event escape hatch). One call blocks until the run settles, needs an answer, new events arrive, or the budget expires: call it again only after it returns, never in a loop or with a sleep.
  - \`waiting\`: answer every \`waits[]\` entry with \`trst_answer\` (\`branchId\` disambiguates parallel branches); pass \`continueAfterAnswer:true\` to persist and start the continue in one call, or call \`trst_resume\` after answering, then \`trst_watch\` again.
  - \`terminal\`: read \`output\`, or \`failure\`, and stop.
  - \`crashed\`: stop; \`crash.code\` is \`no-live-process\` for a stale run or \`unknown-run-state\` when state could not be established.
- \`trst_answer\` requires \`runId\`, \`waitId\`, and a plain JSON object \`answer\`; optional \`branchId\` and \`continueAfterAnswer\`. Persisted-answer failures and continue-not-started are \`isError\` error envelopes.
- \`trst_resume\` starts the continue in the background and returns the status derived from the run trail; follow it with \`trst_watch\`.

## Embedded static snippet

\`\`\`json
{
  "list": "trst_list_workflows",
  "describe": "trst_describe_workflow",
  "run": "trst_run_workflow",
  "watch": "trst_watch",
  "answer": "trst_answer",
  "resume": "trst_resume"
}
\`\`\`
`;
