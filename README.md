# TrailStep

**Durable, typed workflows for AI coding agents.**

TrailStep turns repeatable AI development work — clarify → plan → implement → review — into versioned TypeScript workflows that any CLI coding agent can run, resume, and hand off cleanly.

Built for long-horizon coding tasks where a single chat transcript breaks down.

> **Status:** TrailStep is early and under active iteration. Core workflows run end-to-end, but APIs, docs, and polish are still evolving — feedback and issues are welcome.

### The problem: one long chat doesn't scale

Single-session AI coding works for small edits, but fails on real features:

- **Context rot:** every stage re-reads an ever-growing transcript
- **Fragile handoffs:** plans and reviews passed as free text
- **No resume:** an interruption means starting over
- **No structure for repetition:** loops and parallel work are improvised each time

### What TrailStep does

Encode the process once as a workflow. TrailStep runs each stage as a focused agent session with only the context it needs, passing validated JSON between steps — looping over stories and fanning out parallel work when it helps:

```mermaid
flowchart TD
  A[Feature idea or existing conversation] --> B[Clarify or normalize request]
  B --> C[Write feature document]
  C --> D[Create implementation plan]
  D --> E[Review plan]
  E --> F[Implement one story]
  F --> G[Review story]
  G --> H{More stories?}
  H -->|yes| F
  H -->|no| I[Done]
```

### Why it matters

- **Durable:** runs persist to `.trailstep/runs/` — inspectable, resumable, and retryable with `trailstep retry` / `trailstep continue`.
- **Typed:** TypeScript-first authoring with `defineWorkflow`, `step`, and `done`; inputs and outputs are validated at every boundary.
- **Loops, not just chains:** implement → review → next story, with plan review and story routing built in.
- **Parallel when it helps:** fan out independent explore / implement / review agent cells to isolated git worktrees through the durable `orchestrator` conductor, then continue the main flow (see [Orchestrated agent cells in one minute](#orchestrated-agent-cells-in-one-minute)).
- **Provider-agnostic:** works with Pi, Claude Code, and pluggable providers — no lock-in.
- **Agent-native:** `trailstep add` publishes workflows through the TrailStep MCP server and packaged skills so agents know when and how to run them.
- **Observable:** local run artifacts and a local dashboard ([run it yourself](engine/dashboard/README.md)) for every step, delegate, and review.

### Without TrailStep vs. with TrailStep

| Without TrailStep | With TrailStep |
| --- | --- |
| One growing transcript every stage must read | Each step runs in its own agent session with a narrow prompt and purpose |
| Free-text notes between stages | Typed, validated JSON handoffs between steps |
| Restart from scratch on failure | Failed or interrupted runs resume with `trailstep retry` / `trailstep continue` |
| Loops and parallel work improvised per chat | Loops and parallel agent cells are part of the workflow |
| Agents driven from outside the system | Registered workflows are discoverable and runnable through the MCP server's seven static tools (`trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`, `trst_list_runs`, `trst_watch`, `trst_answer`, `trst_resume`) — including `trst_list_runs`, a thin wrapper over `trailstep ps --json` — so agents know when and how to call them |

> Example in this repo: `grill-it-away` interviews you until the request is clear, then `take-it-away` plans, slices stories, implements and reviews story-by-story (in loops, with parallel agent cells where useful), and opens a PR — all resumable. See [From tiny workflows to workflow systems](#from-tiny-workflows-to-workflow-systems).

## Quick start

Prerequisite: install a CLI coding agent that TrailStep can call. TrailStep has been tested most heavily with [Pi](https://github.com/earendil-works/pi-coding-agent) and Claude Code, so they currently have the best support. More provider support will continue to improve.

Install the TrailStep CLI:

```bash
npm install --global @trailstep/cli
```

Then start the interactive terminal setup from your project root:

```bash
trailstep init
```

Choose **project** scope for team-shared config, pick the agent/provider you want TrailStep to use, and say yes when asked to install the TrailStep usage skill. You can then open that default agent as a standalone managed session:

```bash
trailstep
trailstep open
```

Add the public reusable workflow package through the same interactive TUI:

```bash
trailstep add @mountain/flows@latest
```

Choose **project** scope, select the workflows you want (or **Select all**), and install the TrailStep usage skill. After that, supported agents can discover and run the workflows through the TrailStep MCP server tools (`trst_*`) or installed skills. In agents that expose MCP tools, this lets you invoke workflows from the agent UI instead of manually typing CLI commands.

TrailStep can register workflows from:

- npm packages, such as `@mountain/flows@latest`
- GitHub package specs, such as `github:acme/trailstep-workflows`
- local workflow files or bundles, such as `./workflows/review.ts#review`

Check what was registered and start the interactive feature flow:

```bash
trailstep workflows
trailstep project/grill-it-away
```

Standalone `trailstep open [agent-or-provider]` sessions write `.trailstep/sessions/<session-id>/` artifacts and are separate from workflow runs, which write `.trailstep/runs/<runName>/`.

<details>
<summary>Need a scriptable flag-based setup?</summary>

Use this version for CI, bootstrap scripts, or terminals where prompts are unavailable (`trailstep init` requires `--yes` when prompts are unavailable):

```bash
trailstep init --scope project --install-skill --yes
trailstep add @mountain/flows@latest --scope project --workflow "*" --yes
trailstep workflows
trailstep project/grill-it-away
trailstep project/take-it-away --input-file feature-request.json
```

</details>

## Providers in one minute

TrailStep provider registration is package- or manifest-based rather than built into `@trailstep/core`.

```bash
trailstep providers add <path-or-package>
trailstep providers add @trailstep/provider-pi --scope project
trailstep providers add ./providers/my-agent.trailstep-provider.json --scope project
trailstep providers test pi --scope project
```

Package providers may include hooks that execute provider package code, so they should be trusted like installed npm dependencies. `trailstep providers test` is the safe inspection path when you want to verify provider wiring without running a full workflow.

## Scopes in one minute

TrailStep writes config at one of three scopes:

- **local**: private to this checkout/machine; good for personal overrides.
- **project**: shared project config; good for team workflow registrations and shared workflow defaults.
- **global**: user-wide config; good for personal defaults and workflows you use everywhere.

Rule of thumb: use `--scope project` when setting up a repo for a team, `--scope local` for private project choices, and `--scope global` for personal cross-project defaults.

## A tiny workflow

A TrailStep workflow is a typed function that returns a step, another step, or a final result. Each step can dispatch to an agent with `.prompt(...)`, then decide what happens next with `.do(...)`.

Create one local workflow file:

```ts
// workflows/feature-summary.workflow.ts
import { defineWorkflow, done, shape, step } from "@trailstep/authoring";

type FeatureSummaryInput = {
  readonly request: string;
};

type FeatureSummaryOutput = {
  readonly summary: string;
};

const featureSummaryOutput = shape<FeatureSummaryOutput>({
  summary: "string",
});

export const summarizeRequestStep = step({ id: "summarize-request" })
  .prompt<FeatureSummaryInput, FeatureSummaryOutput>(
    ({ input }) => `Summarize this feature request:\n\n${input.request}`,
    { output: featureSummaryOutput },
  )
  .do((output) => {
    // This is normal TypeScript. Run code, write files, call APIs,
    // inspect the repo, or transform the agent's structured output here.
    //
    // Return done(...), fail(...), or another step.
    return done({ summary: output.summary });
  });

export const featureSummary = defineWorkflow<FeatureSummaryInput, FeatureSummaryOutput>({
  id: "feature-summary",
  description: "Summarize a feature request.",
  start(input) {
    return summarizeRequestStep(input);
  },
});
```

The `output` shape tells TrailStep what JSON object the agent must return. As workflows grow, move shared shapes, prompts, and steps into separate files.

Add the file to your project workflows and run it:

```bash
trailstep add ./workflows/feature-summary.workflow.ts
trailstep feature-summary --input '{"request":"Add CSV export to reports."}'
```

The add command prompts for scope and name. If you choose project scope, `trailstep feature-summary` resolves to the project workflow registration.

<details>
<summary>Scriptable local workflow setup</summary>

```bash
trailstep add ./workflows/feature-summary.workflow.ts --scope project --yes
trailstep feature-summary --input '{"request":"Add CSV export to reports."}'
```

</details>

## How steps work

The bullets at the top are powered by one mechanism: continuations. A workflow starts with input, returns a step, receives structured output, then returns the next step or `done(...)`.

- `.prompt(...)` dispatches a focused prompt to an agent session with a declared JSON output shape.
- `.do(...)` is plain TypeScript — run code, inspect the repo, call APIs, then route to the next step, loop back, fan out delegates, or finish.
- `.display(...)` / `.wait(...)` add durable progress events and human-approval pauses where needed.

See [Authoring workflows](https://github.com/chily-john/trailstep/blob/main/engine/authoring/README.md) and [Architecture](https://github.com/chily-john/trailstep/blob/main/.mountain/README.md) for the full lifecycle.

## Orchestrated agent cells in one minute

`@mountain/flows` ships the durable conductor `orchestrator` and the generic bounded `agentCell` it fans out. The conductor loads the project's accepted `.mountain/` architecture once (failing closed when it is missing), decides the next action, and dispatches one or more profiled cells in parallel on isolated worktrees; it asks the owner through a durable wait only when a direction-changing decision is needed.

```json
{
  "request": "Add CSV export to the reporting CLI and update its tests.",
  "context": "Owner prefers a small, focused change.",
  "maxActions": 16
}
```

Save that as `orchestrator-input.json` and run it. Inside a checkout of this repository, use the workspace build of the CLI — note that `pnpm exec trailstep` resolves to the globally installed CLI, not the dev build:

```bash
node engine/cli/dist/index.js ./mountain/flows#orchestrator --input-file orchestrator-input.json
```

With `@mountain/flows` registered, the published equivalent is:

```bash
trailstep project/orchestrator --input-file orchestrator-input.json
```

- Each dispatched task runs as an `agentCell` profile (`general`, `explorer`, `planner`, `plan-reviewer`, `implementer`, `reviewer`, `validator`) with deterministic unique branch ids and worktree paths/branches.
- `agentCell` is also runnable directly with `trailstep @mountain/flows#agentCell --input-file agent-cell-input.json`; callers invoking it more than once in a run pass distinct explicit `branchId` invocation options.
- The conductor returns a typed output and terminal message; read it with `trailstep output <runName> --message`.

See [`mountain/flows/README.md`](mountain/flows/README.md) for profiles, orchestrator actions, waits, and worktree options.

## From tiny workflows to workflow systems

The same primitives power larger reusable workflow packages. `@mountain/flows` currently publishes durable, retry-aware workflows built from the same primitives: the generic bounded `agent-cell` loop, the bounded `implementationLoop` editing loop, the deterministic `validation` runner, the durable `orchestrator` conductor, the interactive `grill-it-away` clarify loop, the `take-it-away` implementation pipeline, `architectureCharter` for evidence-linked architecture charters, the read-only `projectReview` workflow for family-scoped project reviews, and the read-only `retro` workflow for bounded run-evidence retrospectives. Workflow state and sub-agent memory are recorded under `.trailstep/runs/<runName>/`, so interrupted work resumes with `trailstep retry` or `trailstep continue` instead of restarting planning; the clarify → plan → review → implement shape is the loop shown at the top of this README. See [`mountain/flows/README.md`](mountain/flows/README.md) for full behavior and usage details. These workflows are examples of what can be built on TrailStep; they are not the limit of the model.

## Documentation

- Package READMEs (`engine/*/README.md`, `mountain/*/README.md`) ship with each package and are the in-repo usage reference for that package.
- [`.mountain/README.md`](.mountain/README.md) is the generated, accepted architecture charter and decision set for this repository; it is replaced wholesale by a later accepted `architecture-charter` run.
- The canonical project documentation and design/architecture records live in the OpenViking doc store at `viking://resources/trailstep/docs/`, not in an in-repo `docs/` directory. [`OPENVIKING.md`](OPENVIKING.md) is the setup guide for that local index.
- Contributor documentation conventions are in [`CONTRIBUTING.md`](CONTRIBUTING.md#documentation).

## Contributing

This repository is a TypeScript-first pnpm monorepo and requires Node 24 or newer.

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm smoke:surface
pnpm check:public-packages
pnpm run pack:public:dry-run
node scripts/check-local-artifact-ignore.ts
```

## Command ladder

edit → package `test:fast` → `pnpm lint:changed` / `pnpm typecheck:changed` → `pnpm verify:quick` → `pnpm verify` (pre-PR) → `pnpm preflight` (integration/validator)

- `pnpm verify:quick` is the changed-scope fast gate (`lint:changed` + `arch:check --changed`) and is **not a full typecheck substitute**. It is a fixed alias that forwards no arguments, so `pnpm verify:quick -- --base <ref>` does not set the base: supply it via `TRAILSTEP_CHANGED_BASE` or `GITHUB_BASE_REF`, or run the changed lanes directly (`node scripts/changed-lane.ts lint --base <ref>`, `pnpm arch:check --changed --base <ref>`); `arch:check --changed` can also resolve a git upstream/remote default branch, and either half fails closed when no merge base resolves.
- `pnpm verify` is the pre-PR gate and runs cheap checks first, then lint, typecheck, full `arch:check --check`, dead-code gate, and fast tests.
- `pnpm smoke:surface` is self-contained: it runs `pnpm build` and then the real-surface smoke (trailtest CLI/workflow/core surface plus MCP in-memory and dashboard generated-run smoke tests), leaving no repo artifacts. Direct `node scripts/smoke-surface.ts` is post-build maintenance, requires a prior `pnpm build`, and fails loudly when built dist artifacts (including `engine/mcp/dist/index.js`) are missing.
- `pnpm preflight` is the CI-equivalent local check for integration/validator work, not every edit. It includes the lockfile/public-package/local-artifact, lint, typecheck, manifest/skill drift, build, pack dry-run, architecture (full, changed, ratchet), dead-code gate, fast-test and e2e gates. It needs a base ref (`--base <ref>`, `TRAILSTEP_CHANGED_BASE`, or `GITHUB_BASE_REF`), resolves it once to a merge base for the changed/ratchet stages, fails closed without one, and includes `pack:consumer:check` only when `TRAILSTEP_PREFLIGHT_PACK_CONSUMER=1`.
