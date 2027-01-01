# @trailstep/authoring

`@trailstep/authoring` provides TypeScript helpers for writing TrailStep workflows. Most workflow authors should start here rather than using `@trailstep/core` directly.

## Install

```bash
npm install @trailstep/authoring @trailstep/core
```

Use the equivalent command for your package manager if you use `pnpm`, `yarn`, or `bun`.

## What this package is for

Use this package to author continuation workflows with:

- `defineWorkflow({ start })` as the workflow boundary.
- `step(...)` for focused units of agent or local work.
- `.prompt(...).do(...)` for agent-backed steps with structured output.
- `subPrompt(...)` for dispatching typed helper prompts from inside a running step.
- `done(...)` and `fail(...)` for terminal continuations.
- `shape(...)` or `jsonSchema(...)` for JSON-object validation.
- prompt helpers such as `promptSections`, `section`, `loadFragments`, and `promptTemplate`.

## Basic pattern

Keep workflow entrypoints small and put step logic in separate files as workflows grow.

```ts
// workflows/feature-summary.schema.ts
import { shape } from "@trailstep/authoring";

export type FeatureSummaryInput = {
  readonly request: string;
};

export type FeatureSummaryOutput = {
  readonly summary: string;
  readonly nextStep: string;
};

export const featureSummaryInput = shape<FeatureSummaryInput>({
  request: "string",
});

export const featureSummaryOutput = shape<FeatureSummaryOutput>({
  summary: "string",
  nextStep: "string",
});
```

```ts
// workflows/feature-summary.workflow.ts
import { defineWorkflow } from "@trailstep/authoring";
import {
  type FeatureSummaryInput,
  type FeatureSummaryOutput,
  featureSummaryInput,
  featureSummaryOutput,
} from "./feature-summary.schema.js";
import { summarizeRequestStep } from "./steps/summarize-request.step.js";

export const featureSummary = defineWorkflow<FeatureSummaryInput, FeatureSummaryOutput>({
  id: "feature-summary",
  description: "Summarize a feature request and suggest one next step.",
  tags: ["summary"],
  inputShape: featureSummaryInput,
  outputShape: featureSummaryOutput,
  agents: {
    summarizer: {
      size: "medium",
      thinking: "medium",
      description: "Summarizes feature requests for planning.",
    },
  },
  start(input) {
    return summarizeRequestStep(input);
  },
});
```

```ts
// workflows/steps/summarize-request.step.ts
import { done, promptSections, section, step } from "@trailstep/authoring";
import {
  type FeatureSummaryInput,
  type FeatureSummaryOutput,
  featureSummaryOutput,
} from "../feature-summary.schema.js";

function summarizeRequestPrompt({
  input,
}: {
  readonly input: FeatureSummaryInput;
}): string {
  return promptSections(
    section("Feature request", input.request),
    section(
      "Task",
      "Summarize the request in two or three sentences, then recommend exactly one next step.",
    ),
  );
}

export const summarizeRequestStep = step({ id: "summarize-request" })
  .prompt<FeatureSummaryInput, FeatureSummaryOutput>(summarizeRequestPrompt, {
    agent: "summarizer",
    output: featureSummaryOutput,
  })
  .do((output) => done(output));
```

Add optional `tags` to `defineWorkflow(...)` to improve discovery. TrailStep normalizes tags (trim, lowercase, drop empties, dedupe, stable first-seen order) through `normalizeWorkflowTags`; CLI `workflows list`/`workflows describe <ref>` and the MCP discovery tools return the normalized values, while descriptions without tags remain discoverable.

For agent workflow discovery, use the TrailStep MCP server's seven static tools (`trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`, `trst_list_runs`, `trst_watch`, `trst_answer`, `trst_resume`), the CLI `workflows list`/`workflows describe <ref>` commands, and the packaged skills.

## Prompt execution overrides

`.prompt(...)` accepts an optional `execution` block or resolver as a role-tier override for that prompt's agent dispatch. A direct `AgentExecutionConfig` applies to the step; a resolver receives the step input and returns an `AgentExecutionConfig` or `undefined` (which keeps the workflow role's execution block). The override sits at the same tier as the workflow role's `execution`, so project `settings.execution`, per-workflow `workflows.<id>.settings.execution`, and any step-level execution configuration still override it field by field (for example a project can force `mcp: false`). Invalid resolved execution config fails closed with `agent_execution_invalid` before a provider process spawns. Providers render only the hygiene dimensions their manifest declares; unsupported dimensions render nothing.

```ts
step({ id: "validate" })
  .prompt(cellTurnPrompt, {
    agent: "cellAgent",
    output: cellTurnOutputShape,
    execution: (input) => ({ mcp: input.profile === "validator" }),
  })
```

Run direct refs while developing:

```bash
trailstep ./workflows/feature-summary.workflow.ts#featureSummary --input '{"request":"Add CSV export."}'
```

Register stable refs when the workflow should be shared:

```bash
trailstep add ./workflows/feature-summary.workflow.ts#featureSummary --scope project --name feature-summary
trailstep project/feature-summary --input '{"request":"Add CSV export."}'
```

## Reading run evidence from workflow packages

Workflow packages that author against `@trailstep/authoring` only can read a bounded summary of local run evidence with `readRunEvidenceDigest`. It wraps the core run-evidence read lane so flow callers do not import `@trailstep/core` directly. The helper is read-only: it never writes run artifacts or project files and exposes no mutation seam.

Inputs are explicit: there are no ambient environment or working-directory reads. `projectDirectory` is required and is resolved into an explicit local project identity; `runsRoot` is optional and defaults to `<projectDirectory>/.trailstep/runs`. Optional filters are `since`, `until`, `workflowId`, `state`, `limit` (clamped to 1..50, default 20), `runIds` (bounded to 20 explicit ids), `now` (a deterministic observation clock), and `limits` (a bounded subset of the core query budgets, clamped under conservative caps such as `maxRuns <= 50` and `deadlineMs <= 2000`).

`readRunEvidenceDigest` returns JSON-serializable `RunEvidenceDigestResult` values: `entries`, `coverage` (`complete`, `partial`, or `unknown`), `truncated`, `scannedRuns`, `archivedRuns`, `bytesRead`, and bounded `diagnostics`. Each `RunEvidenceDigestEntry` carries `runId`, optional `workflowId`, execution `state`, storage location, coverage, `observedAt`, optional `lastTimestamp`, optional `usage`, `pendingWaitCount`, and an optional bounded `failure` summary. Raw event trails and transcripts are never returned. A blank `projectDirectory` throws a programmer error; a missing runs root returns an empty result with core coverage and diagnostics instead of failing.

```ts
import { readRunEvidenceDigest } from "@trailstep/authoring";

const digest = await readRunEvidenceDigest({
  projectDirectory: "/path/to/project",
  workflowId: "my-workflow",
  limit: 20,
});
```

## Storage cleaner contract types

Workflow packages can declare storage-lifecycle cleaners without depending on `@trailstep/core`: `@trailstep/authoring` re-exports the cleaner contract types as a type-only facade (`StorageCleaner`, `StorageCleanerMode`, `StorageCleanerEligibilityCode`, `StorageCleanerRunEligibility`, `StorageCleanerRunEntry`, `StorageCleanerRunInventory`, `StorageCleanerBaseRequest`, `StorageCleanerRequest`, `StorageCleanerAction`, `StorageCleanerSkip`, `StorageCleanerFailure`, and `StorageCleanerReport`). Runtime parsing (`parseStorageCleanerRef`, `parseStorageCleanerReport`, `STORAGE_CLEANER_PROTOCOL_VERSION`) stays in `@trailstep/core` and is not part of the authoring facade.

A cleaner package declares its named targets in `package.json` under `trailstep.cleaners` using the same `<name>: "./relative#export"` grammar as `trailstep.workflows` (for example `"worktrees": "./dist/index.js#worktreesCleaner"`), and project configuration references `@scope/package#worktrees`. Cleaner exports receive one `StorageCleanerRequest` (`schemaVersion`, `mode: "plan" | "apply"`, `projectRoot`, `trailstepRoot`, `runsRoot`, `now`, the shared run inventory and `options`) and return one `StorageCleanerReport` bounded by the shared caps (500 actions/skips, 100 failures/warnings, 1000-character text fields). `plan` mode must not mutate project or run state; that is a contract obligation on the cleaner (there is no OS sandbox around the child process). `eligible` in the inventory is the sole authority and is true only when core proved eligibility; a cleaner must never infer eligibility from a run summary status.

## Packaging prompt fragments

If a published workflow imports markdown prompt fragments, prefer bundling them into the workflow entrypoint so the installed package has no runtime file-path assumptions. With `tsup`, use raw imports plus the text loader:

```ts
import methodology from "./methodology.md?raw";

const promptFragment = methodology.trimEnd();
```

```json
{
  "scripts": {
    "build": "tsup src/index.ts --format esm --dts --sourcemap --clean --loader .md=text"
  }
}
```

Add a declaration for TypeScript:

```ts
declare module "*.md?raw" {
  const content: string;
  export default content;
}
```

`loadFragments(import.meta.dirname, ...)` is useful for local source workflows or packages that deliberately ship copied asset files, but publishable bundled workflow packages must either inline those fragments or include copied assets in `files` at the exact runtime paths used by the built bundle.

## More docs

- [Authoring workflows](https://github.com/chily-john/trailstep/blob/main/engine/authoring/README.md)
- [Workflow skills](https://github.com/chily-john/trailstep/blob/main/engine/cli/trailstep-authoring-skill/SKILL.md)
- [CLI reference](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md)
