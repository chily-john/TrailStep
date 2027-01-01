# @mountain/flows

`@mountain/flows` is a public package of reusable, general-purpose TrailStep workflows. It demonstrates how TrailStep's small step model can grow into larger, long-horizon coding workflows with typed handoffs, review loops, and retryable boundaries.

## Workflows

- `agentCell`: default registered id `agent-cell`; the generic bounded-agent cell workflow. It runs one focused working-agent loop with run-local rolling memory, typed structured output, optional parent/human questions, changed-file/artifact collection, notifications, and managed-worktree cleanup. A single `agentCell` workflow covers the `general`, `explorer`, `planner`, `plan-reviewer`, `implementer`, `reviewer`, and `validator` profiles; there are no per-profile preset workflows. It is the cell primitive an orchestrator fans out with core `parallel()` and distinct explicit `branchId` invocation options.
- `projectReview`: default registered id `project-review`; one bounded, read-only project review pass for a selected family (`security`, `architecture`, `docs`, `bug-hunt`, `red-team`, `review-of-review`, or `generalization`) with a typed bounded scope input and typed bounded findings using the shared blocking/advisory finding shape. It loads optional `.mountain/` architecture and verification context without failing when they are absent or malformed, reads bounded run evidence for `review-of-review`, inspects `.mountain/flows` when present for `generalization` while reporting absence explicitly, and never edits project source, activates flows, commits, merges, or pushes.
- `retro`: default registered id `retro`; one bounded, read-only retrospective pass over recent run evidence and the project-owned `.mountain/flows` store. Its optional-only input accepts an empty object and rejects unknown fields; a deterministic prepare step reads a bounded run-evidence digest through the authoring evidence facade, renders explicit truncation and coverage markers, inspects `.mountain/flows` when present while reporting absence explicitly as "no project flow store yet", degrades optional `.mountain/` context instead of failing, and persists the digest and coverage metadata so completed-step replay never re-reads live evidence. One typed analysis pass returns bounded observations and proposals (workflow-refinement, prompt-refinement, open-issue, promotion, process-change), including `promotion` proposals for generalizable project flows. It never edits project files, activates flows, commits, merges, or pushes.
- `implementationLoop`: default registered id `implementation-loop`; a bounded editing implementation loop with no managed worktree and no auto-commit, merge, or PR. Input `{ request, context?, verificationTier?, maxFixAttempts? }` is normalized with `verificationTier` defaulting to `gate` (`focused`, `gate`, or `preflight`) and `maxFixAttempts` defaulting to `2` (integer 0-5). A deterministic prepare step resolves the single project-contracts snapshot (optional `.mountain/` architecture context, verification contract, and optional surface contract) and persists that snapshot plus readiness/blockers in `globalState` so replay never re-reads `.mountain/`. If the persisted contracts are invalid, empty, missing the requested tier command, or carry a malformed surface contract, prepare fails fast: it persists `readiness: "blocked"` with bounded blockers and routes directly to `done` blocked without calling plan, implement, or fix. The `planner` writes a concrete plan, the `reviewer` critiques it (blocking findings route back to `plan` once, then block honestly), the editing `loopImplementer` implements the approved plan, deterministic `validate` reuses the shared validation plan/execution helpers with runner-provenance checks and persists each round's result, the read-only `reviewer` inspects changed files and validation evidence with generic findings (no story rubric), and blocking validation or review failures route to bounded `fix` attempts until `maxFixAttempts` is exhausted. The deterministic `done` step returns typed `{ status, summary, findings, checks, changedFiles }` with bounded findings/checks/changedFiles, runner-provenance validation checks, and honest `blocked` status when attempts are exhausted or validation fails without a fix.
- `orchestrator`: default registered id `orchestrator`; the durable conductor. It loads the target project's accepted `.mountain/` architecture once (failing closed with `architecture_context_missing` when it is missing), then resolves one shared project-contracts snapshot (required architecture, optional verification contract, and optional surface contract) and forwards the rendered verification and surface sections to every dispatched cell, then loops over a typed conductor action: `dispatch` fans out one or more bounded `agentCell` profile tasks in parallel with explicit unique branch ids and deterministic worktree paths/branches, `ask_human` opens a durable owner wait (plain or typed owner waiver), `verify` executes 1-5 declared deterministic verification commands (excluding writing keys such as `generatedSync`) deterministically with no agent or model call and records runner-provenance checks, and `done` ends with a typed completed/blocked output. A `done` with status `completed` is structurally gated on fresh passing reviewer plus fresh passing runner verify evidence or a fresh granted typed owner waiver; a rejected done is not success and routes back to decide with durable feedback. Dispatch, verify and waiver transitions record bounded, idempotent evidence in the run-scoped `orchestrator.evidence` globalState store before routing, and the conductor prompt renders a bounded evidence summary that survives history clipping. The conductor decides intent and sequencing but never edits files or reviews code itself; every implementation, review and validation goes through cells. A finite durable action budget (`maxActions`, default 16) fails fast with `orchestrator_action_budget_exhausted`. The workflow does not auto-merge, commit or open pull requests, and it uses the same profile catalog as `agentCell`.
- `architectureCharter`: default registered id `architecture-charter`; runs a non-interactive evidence reconnaissance first, researches only blocking evidence-answerable questions in parallel, and opens the interactive product session only when human-only questions, missing product context, or an incomplete evidence ledger require it. It derives internal seams and produces a compact, evidence-linked architecture charter — purpose, patterns, and intended future expansion — through independent review and one human checkpoint. A deterministic inventory step gives brownfield runs a coverage denominator of packages, manifest groups, rules, durable artifacts and doc anchors. Agents write only run artifacts; acceptance publishes the accepted set into `.mountain/` at the target project's root and touches nothing else.
- `grillItAway`: default registered id `grill-it-away`; starts interactively by asking clarifying questions, then runs the implementation pipeline.
- `takeItAway`: default registered id `take-it-away`; starts from an already-organic conversation, ticket, or feature request, then runs the implementation pipeline.
- `validation`: default registered id `validation`; deterministic project validation with no agent or model in the loop. It resolves the verification contract (with the package.json fallback), optionally loads `.mountain/validation.json`, resolves one deterministic tier plan, runs verification commands through the shared command-checks runner and surface checks through the deterministic surface runner with runner-provenance checks, and returns a typed completed/blocked output with findings, checks, commands and artifacts. Scratch and artifacts stay under the run tmp directory and nothing writes product source.

`projectReview` ends with a typed output containing `status`, `family`, bounded `summary`, bounded `findings` (empty when none), optional `evidenceCoverage` (shared evidence-coverage metadata for `review-of-review`), optional `runIds`, and optional `projectFlowStore` (`present` or `absent` for `generalization`). `retro` ends with a typed output containing `status`, bounded `summary`, bounded `observations`, bounded `proposals`, deterministic shared `evidenceCoverage`, optional `projectFlowStore`, and optional bounded `artifacts`. `validation` ends with a typed output containing `status` (`completed` or `blocked`), `findings`, runner-provenance `checks`, `commands`, and `artifacts`. `implementationLoop` ends with the typed output `{ status, summary, findings, checks, changedFiles }` (bounded findings/checks/changedFiles; checks are runner-provenance from deterministic validation; `blocked` is reported honestly when `maxFixAttempts` is exhausted or validation cannot be fixed). `grillItAway` and `takeItAway` end with a typed output containing implementation status, feature/implementation document paths, completed story count, completed story titles, and a summary. `architectureCharter` ends with a typed acceptance output containing the accepted charter, open-questions, discovery, transcript, and decision-document paths plus its discovery/review/human-revision counters. `agentCell` ends with completed/blocked/cancelled status, summary/result text, changed files/artifacts, turn/question counts, optional worktree lifecycle details, and a terminal message readable with `trailstep output <runName> --message`. `orchestrator` ends with completed/blocked status, summary/result text, action/dispatch counts (`actionsTaken`, `dispatchRounds`, `dispatchedCells`), and a terminal message readable with `trailstep output <runName> --message`.

## Storage cleaner

The package also declares one storage-lifecycle cleaner through `trailstep.cleaners`: `@mountain/flows#worktrees`, exported as `worktreesCleaner` from the package entry and referenced by name as `@mountain/flows#worktrees` in the project's storage lifecycle configuration (`cleaners`). It is a cleaner, not a workflow: it is not listed under Workflows and has no workflow bullet.

| Manifest name | Target | Behavior |
| --- | --- | --- |
| `@mountain/flows#worktrees` | `./dist/index.js#worktreesCleaner` | Bounded, dry-run-capable cleanup of TrailStep-managed git worktrees under `.trailstep/worktrees/` and managed `trailstep/cell/` / `trailstep/orchestrator/` branches, only for eligible terminal runs with proven ownership. Dirty, unmerged, live, unknown, ambiguous, explicitly retained (`cleanup: "never"`) and user-named work is kept and reported; it never merges, lands, resets, checks out, or force-removes. |

Configure it explicitly in project config, for example `"storage": { "lifecycle": { "cleaners": [{ "ref": "@mountain/flows#worktrees", "timeoutMs": 60000 }] } }`. Options are `{}` only in v1 (unknown keys fail closed); actions are `worktree-remove`, `branch-delete` and `worktree-admin-prune` with deterministic sorted targets/reports and no timestamps. Ownership comes from the owning root and branch state documents written by `agent-cell` (`cell.input`, `cell.worktreePath`, `cell.worktreeBranch`, initial `cell.worktreeCleanup: null` in `initializeCellStep`; `cell.worktreeCleanup` in `worktree.ts`) read with per-document/total byte bounds and path containment under `runsRoot`; durable records win over convention matching, duplicate run names are ambiguity-skipped on the convention path, and unproven/malformed/missing branch state fails closed. Explicit `worktree.cleanup: "never"` (input or `cell.worktreeCleanup.requested`) retains worktree and branch. Managed branches are deleted with `git branch -d` only when clean/merged, not checked out, uniquely owned and passing the explicit-input gate: a recorded explicit input branch is retained unless it exactly matches the first-party orchestrator-managed convention for the owning run. Archived entries match only by exact `runId`/legacy stem, inaccessible or pinned archives stay ineligible, and an incomplete inventory disables deletion/prune while reporting skips.

## Declared routing

`workflows` is the package's declared routing manifest: per registered workflow, the step ids a run visits in order — a flat list for a workflow with one terminal route, one route per scenario when the workflow branches. It is data, not a runner: import it to answer "is this step reachable?" without tracing `do()` bodies.

`workflow-routing.test.ts` keeps the declaration honest: every `step({ id })` string literal under `src/` must appear in the manifest and every declared id must exist in `src/`, the manifest keys must equal `package.json#trailstep.workflows`, and stubbed in-process dry runs of a greenfield `architectureCharter`, `agentCell` (completed and question scenarios), `projectReview` (`prepare-review` -> `review` -> `finalize-review`) and `retro` (`prepare-evidence` -> `analyze` -> `finalize-retro`) must visit exactly the declared ids in the declared order. `orchestrator` declares the `done`, `dispatch`, `ask-human`, `verify` and `dispatch-and-ask-human` scenarios, and a stubbed dry run of the deterministic `verify` route proves `load-charter` -> `decide` -> `verify` -> `decide` plus recorded runner evidence; its dispatched `agentCell` ids stay declared on the `agentCell` route. `validation` is one deterministic flat route (`load-project-contracts` -> `plan-validation` -> `run-validation` -> `report-validation`), proven by a temp-project dry run with no agent stub. `implementationLoop` declares its contract-blocked, completed, plan-revision, validation-fix, review-fix, plan/plan-review/implement/validation/fix blocked, validation-fix-exhausted, review-fix-exhausted and plan-revision-prefixed terminal branch scenarios, and stubbed dry runs prove the `contract-blocked` route (`prepare-loop` -> `done`), completed route, first-attempt plan-review blocked route, and validation-fix exhaustion route `prepare-loop` -> `plan` -> `plan-review` -> `implement` -> `validate` -> `fix` -> `validate` -> `done`.

## Migrating from @trailstep/sub-agents

The former `@trailstep/sub-agents` package is retired. Its delegate presets and `delegateParallel` workflow are replaced by `agentCell` profiles plus the `orchestrator` conductor:

- Old registered workflow ids (`delegate`, `delegateExplore`, `delegateSimpleExplore`, `delegateArchitectPlanner`, `delegateReview`, `delegateImplement`, `delegateQuickImplementor`, `delegateSmartImplementor`, `delegateRelentlessDebugger`, `delegateSchemaFormatter`, `delegateParallel`) are retired.
- Use `@mountain/flows#agentCell` with a `profile` (`general`, `explorer`, `planner`, `plan-reviewer`, `implementer`, `reviewer`, or `validator`) instead of a per-preset workflow.
- Use `@mountain/flows#orchestrator` to plan, dispatch parallel cells with distinct branch ids, and collect their results; direct callers can also run `agentCell` themselves.

## Recommended setup

Install the TrailStep CLI if you do not already have it, then use the interactive setup from your project root:

```bash
npm install --global @trailstep/cli
trailstep init
trailstep add @mountain/flows@latest
```

Choose **project** scope, install the TrailStep usage skill, select the workflows you want, and install the registered workflows. Supported coding agents discover and run the workflows from the agent UI through the installed skills and MCP integrations.

<details>
<summary>Scriptable setup</summary>

```bash
# Initialize config and install the packaged TrailStep usage skill.
trailstep init --scope project --install-skill

# Preview without installing or registering.
trailstep add @mountain/flows@latest --scope project --workflow "*" --dry-run

# Install/register the workflows.
trailstep add @mountain/flows@latest --scope project --workflow "*" --yes
```

</details>

Run registered workflows directly if you prefer the CLI:

```bash
trailstep project/grill-it-away
trailstep project/take-it-away --input-file feature-request.json
trailstep project/architecture-charter --input-file architecture-charter.json
trailstep project/agent-cell --input-file agent-cell-input.json
trailstep project/orchestrator --input-file orchestrator-input.json
trailstep project/validation --input-file validation-input.json
trailstep retry project/take-it-away <runName>
```

## Which workflow should I use?

### `grill-it-away`

Use this when you have an idea but not a complete feature request. The first step is interactive: the grilling agent asks questions until it can produce the normalized `take-it-away` input.

```text
rough idea --> interactive grill step --> { conversation } --> implementation pipeline
```

### `architectureCharter`

Use this to establish a first working architecture for a new or existing project without having to choose every internal seam yourself. The architect derives internal seams and ownership from product direction and, in brownfield mode, from repository evidence.

Input is a JSON object. `mode` is required: `greenfield` treats the user's product direction as the only evidence, while `brownfield` inspects the current repository read-only and grounds observations in source paths. `projectName` and `context` are optional; `context` is initial background or a product request, not pre-approved architecture.

```json
{
  "mode": "brownfield",
  "projectName": "Task Log",
  "context": "A durable task log for a small team."
}
```

A deterministic `inventory` step runs first. Greenfield runs skip its ledger. Brownfield runs read a repo-local `scripts/arch-inventory.ts` (or a cached `.mountain/arch/architecture-inventory.json`) and emit `inventory.json` plus a coverage matrix whose cells are keyed by package name, manifest group/rank, rule id, doc anchor, durable artifact and gate surface. Discovery must return a status for every source and citation for every covered cell. The inventory step fails closed with `architecture_charter_inventory_unavailable` when no inventory artifact exists or the manifest or analyzed roots cannot be read; a missing optional source inside a loaded inventory is recorded as `unchecked: source-unavailable`, never `out-of-scope`.

For a brownfield run, a non-interactive `recon` pass records evidence-linked observations, classifies each candidate question as answerable from the repository or only by the human, and records likely churn, extension points, and expansion risks. Only blocking, evidence-answerable questions are researched, one parallel branch per question. The compile step dedupes answers, flags contradictions, and returns inference-based answers to the human for confirmation instead of adopting them. The interactive discovery session is conditional: it runs only when human-only questions remain, no product context is supplied, or the evidence ledger is incomplete; otherwise the run goes straight to drafting. Greenfield runs always open the product session. The workflow then drafts and renders a structured proposal and sends it to an independent reviewer. Review findings carry `blocking` or `advisory` severity: advisory findings are shown to you but never block, while blocking findings are revised within a bounded three-draft cycle, after which the exhausted proposal still goes to the human checkpoint rather than failing the run. The reviewer records each earlier blocking finding as addressed, not-addressed, or regressed against the previous proposal instead of re-reviewing from scratch. An earlier blocking finding recorded as not-addressed or regressed must be re-raised as blocking, so a disclosed unfixed blocking finding cannot pass review; a missing entry or a false `addressed` status is not independently detected. Questions that genuinely need product input are batched into at most two interactive discovery follow-ups. One consolidated checkpoint then accepts, revises, or aborts the recommended working model.

#### Answering the architecture checkpoint

The checkpoint is a durable wait and the only approval gate. Watch the pending wait, answer it, then continue the run:

- `trst_watch` reports the pending wait and its message, including the proposal paths and the exact answer shape.
- `trst_answer` persists `{"action":"accept"|"revise"|"abort","notes":"..."}`. `revise` requires non-empty notes; they return to drafting, then a fresh independent review, then another checkpoint. `accept` records optional notes as acceptance provenance only. `abort` fails the run with `architecture_charter_aborted` and preserves the proposal.
- `trst_resume` continues the same run. Resuming at the checkpoint does not repeat completed discovery, drafting, or review work, and earlier proposal artifacts are never rewritten.

Without MCP, write the answer JSON to the pending wait's `artifactPaths.answerFile` and run `trailstep continue <runName>`.

#### Artifacts

Every attempt keeps its own durable run artifacts under `.trailstep/runs/<runName>/steps/`: the proposed charter, proposed open questions, one document per proposed decision, the discovery report with observations and evidence, the raw transcript, and the review and checkpoint evidence. Acceptance writes a separate accepted artifact set, and publishes that set into `.mountain/` at the target project's root: `README.md` (generated index and provenance), `charter.md`, `open-questions.md`, `decisions/ARCH-00N.md`, `unchecked.md` (the stated limits), `advisories.md` (the final review's advisory findings, verbatim), and `coverage.md` when the run had a coverage ledger. Those copies are byte-identical to the accepted run artifacts. The accepted output reports both the run-dir paths and the published paths under `.mountain/`, including `limits` paths for the coverage limits. Open questions in the accepted set remain unresolved unless separately answered; unchecked cells are explicitly not verified, not out of scope.

`architectureCharter` never writes project source, project configuration or Git state, and it does not commit, push, or open pull requests. Its only write outside the run directory is the accepted set under `.mountain/`, written only after human acceptance. Publishing replaces files a previous accepted run generated (the README's generated-file marker is the ownership signal) and refuses with `architecture_charter_publish_conflict`, before writing anything, when `.mountain/` holds content this workflow did not create. Read-only agent behavior is enforced by agent instructions and workflow design, not by an operating-system sandbox: it is a tested workflow guarantee, not hard filesystem isolation.

#### Failure codes and known limitations

Explicit failure codes include `architecture_charter_checkpoint_answer_invalid` (an object-shaped answer with an unknown action, unknown fields, or non-string notes, or no checkpoint answer found in replayed wait state), `architecture_charter_revision_notes_required` (a third empty `revise` at the same checkpoint), `architecture_charter_aborted` and `architecture_charter_discovery_aborted` (user aborts), `architecture_charter_discovery_followups_exhausted`, `architecture_charter_revision_routing_invalid` (deterministic budgets or routing invariants), `architecture_charter_inventory_unavailable` (the brownfield manifest/analyzed roots could not be read; the run fails closed instead of degrading to no coverage), `architecture_charter_coverage_invalid` (a revision still names an unresolved `ruleRefs` or `manifestGroups` after one bounded correction), and `architecture_charter_ids_unstable` (an additional contract-violation code: a revision reused a decision or open-question id retired by an earlier revision).

Known core-layer limitation: `@trailstep/core` rejects a checkpoint answer whose JSON is not an object before the workflow's permissive wait schema runs (`engine/core/src/internal/execution/continuation/run-continuation/wait/phase.ts`). A non-object answer therefore fails with the runtime's generic `answer must be a plain object` error instead of `architecture_charter_checkpoint_answer_invalid`. Object-shaped invalid answers do reach the workflow and produce the contract code.

### `projectReview`

Use this for one bounded, read-only review pass over the project for a named family. The workflow never edits project source, activates flows, commits, merges, or pushes; findings are typed advisory output for a caller to act on.

Input is a JSON object; `family` and `scope` (non-empty) are required and unknown properties are rejected. Optional bounded fields are `paths` (at most 50 paths, 500 characters each), `context` (up to 4000 characters), `runIds` (at most 20 ids, 200 characters each), and `maxFindings` (integer 1 through 20, default 20).

```json
{
  "family": "architecture",
  "scope": "Review dependency direction, ownership and cohesion across project packages."
}
```

| Family | Focus |
| --- | --- |
| `security` | Reachable trust-boundary, input, secret, filesystem/shell/network and configuration risks with a concrete path and consequence. |
| `architecture` | Ownership, dependency direction, cohesion, boundary leaks, duplicated rules and misplaced or dead modules against optional charter/rules context. |
| `docs` | Documentation cleanliness and drift: claims contradicting behavior, stale paths or commands, missing usage/limits and broken examples. |
| `bug-hunt` | Concrete reproducible behavior defects with trigger, expected vs observed behavior and evidence. |
| `red-team` | Adversarial use-and-break paths: misuse, bypass, spoofing, fail-open defaults, resource exhaustion and broken trust assumptions. |
| `review-of-review` | Quality of recent project-review and retro runs from a bounded evidence digest: false positives/negatives, coverage gaps and weak checks. |
| `generalization` | Inspection of project-owned `.mountain/flows` when present (explicit absence otherwise) and promotion candidates with evidence and suggested target/home. |

Optional project context degrades gracefully through the shared project-contracts snapshot resolver. When `.mountain/README.md` is present, `prepare-review` reads a bounded fixed published set (`README.md`, `charter.md`, `open-questions.md`, and sorted `decisions/*.md` capped by count and total characters) and renders a `## Project architecture context` section. When `.mountain/verification.json` is present, the shared verification-contract reader renders the `## Project verification contract` section; when `.mountain/validation.json` is present, the shared surface-contract renderer adds the `## Project surface contract` section. Sections are rendered read-only, omit implementer/validator imperative role guidance, and state that review/retro does not run or gate on the listed commands. A missing `.mountain/` is recorded as absent and the review continues; malformed, unsupported or unreadable verification data yields a bounded `degraded` note and an explicit degraded verification section instead of failing the run, and a malformed surface contract degrades with a bounded note in the same way. The orchestrator's fail-closed architecture, verification, and surface resolution behavior is unchanged (it now uses the same shared project-contracts snapshot).

The `review-of-review` family reads a bounded run-evidence digest for recent `project-review` and `retro` runs (or explicit `runIds`) through the authoring evidence facade and renders it into the prompt; coverage and run ids come from production, not the model. The digest carries run metadata and coverage, and the reviewer prompt directs the agent to inspect the listed runs' persisted output and artifact files read-only, bounded to those run ids and the findings/checks needed, before judging prior reviews. The `generalization` family lists `.mountain/flows` when that directory exists and otherwise prompts with an explicit "no project flow store yet" statement, which is not a failure.

The route is `prepare-review` -> `review` -> `finalize-review`. The deterministic prepare step persists the project-contracts snapshot (including read-only architecture, verification and surface sections), digest and coverage metadata in `globalState`; completed-step replay reads only that persisted value and never re-reads disk or evidence, and missing or corrupt persisted state fails with a typed error. Final output fields:

| Field | Shape and bounds |
| --- | --- |
| `status` | `completed` or `blocked`. |
| `family` | One of the seven review families. |
| `summary` | Bounded final summary up to 2000 characters. |
| `findings` | At most 20 items (also capped by `maxFindings`), using the shared finding shape: required `severity` (`blocking` or `advisory`) and `summary` (500 characters), optional `file` (500 characters) and `requiredFix` (1000 characters). |
| `evidenceCoverage` | Optional shared evidence-coverage metadata (`entries`, `truncated`, `coverage: complete|partial|unknown`, bounded optional `diagnostics`) populated for `review-of-review`. |
| `runIds` | Optional bounded run ids (at most 20, 200 characters each) from the `review-of-review` evidence digest. |
| `projectFlowStore` | Optional `present` or `absent` for `generalization`. |

### `retro`

Use this for one bounded, read-only retrospective pass over recent run evidence and the project-owned `.mountain/flows` store. The workflow never edits project files, auto-activates flows, commits, merges, or pushes; observations and proposals are typed advisory output for a caller to act on.

Input is a JSON object and all fields are optional, so an empty object is valid; unknown properties are rejected. Optional bounded fields are `since` (ISO 8601 timestamp lower bound for the evidence query), `limit` (integer 1 through 50, default 20), `workflowId` (non-empty bounded workflow filter), `focus` (up to 2000 characters), and `scope` (up to 4000 characters).

```json
{}
```

The route is `prepare-evidence` -> `analyze` -> `finalize-retro`. The deterministic prepare step reads recent run evidence through the authoring read-only `readRunEvidenceDigest` facade (bounded query limits, no raw hot run-file reads, no unbounded scans), renders a bounded digest with explicit truncation and coverage markers, and persists the digest, query bounds and shared evidence-coverage metadata in `globalState`. Completed-step replay reads only that persisted value, never re-reads live evidence, and fails with a typed error when the persisted state is missing or corrupt. Missing or empty runs roots degrade to an empty digest with explicit coverage markers instead of failing; malformed `.mountain/verification.json` yields a bounded `degraded` note and an explicit degraded verification section while the run continues. The prepare step persists the shared read-only project-contracts snapshot (optional `.mountain/` architecture context, verification contract, and surface contract rendered without implementer/validator imperatives) alongside the digest so replay never re-reads `.mountain/`; a malformed surface contract degrades with a bounded note instead of failing. Optional `.mountain/` architecture context is rendered when `.mountain/README.md` is present and is recorded as absent otherwise; the orchestrator's fail-closed resolution behavior is unchanged.

The prepare step also inspects `.mountain/flows` when present through the shared reviews-band bounded loader and renders a bounded file listing. When the store is absent, the prompt and digest say explicitly that there is no project flow store yet, which is not a failure; the analysis is directed to emit `promotion` proposals with a suggested target/home under `trailleap` or `mountain` for generalizable flows or points. The analysis never writes `.mountain/flows` or any project files.

Final output fields:

| Field | Shape and bounds |
| --- | --- |
| `status` | `completed` or `blocked`. |
| `summary` | Bounded final summary up to 2000 characters. |
| `observations` | At most 20 items: required `statement` (500 characters), optional `category` (`workflow`, `prompt`, `process`, `evidence`, or `generalization`), and required `evidenceRunIds` (at most 10 ids, 200 characters each). |
| `proposals` | At most 20 items: required `kind` (`workflow-refinement`, `prompt-refinement`, `open-issue`, `promotion`, or `process-change`), `summary` (500 characters), `rationale` (1000 characters), and `evidenceRunIds` (at most 10 ids, 200 characters each), plus optional `target` (500 characters). |
| `evidenceCoverage` | Deterministic shared evidence-coverage metadata: `entries`, `truncated`, `coverage` (`complete`, `partial`, or `unknown`), and bounded optional `diagnostics`. |
| `projectFlowStore` | `present` or `absent`, recorded deterministically from the bounded store probe. |
| `artifacts` | Optional bounded array (at most 10) of `{ name, path, mediaType? }` references. |

The observations and proposals arrays are normalized deterministically and capped at 20 items each; proposal `kind` values cover `workflow-refinement`, `prompt-refinement`, `open-issue`, `promotion`, and `process-change`, and every evidence run id must cite the bounded digest instead of invented runs. Because replay never re-reads live evidence, a retried run keeps the digest and coverage captured by the completed prepare step. For scheduled review and retro loops, see the CLI `trailstep schedule` commands in `@trailstep/cli`.

### `implementationLoop`

Use this for a bounded, single-loop implementation task where TrailStep should plan, implement, validate deterministically, review, and run a bounded fix loop without creating a managed worktree or committing, merging, or opening a pull request. Input is a JSON object: `request` is required and non-empty; optional fields are `context` (bounded supporting context), `verificationTier` (`focused`, `gate`, or `preflight`; default `gate`), and `maxFixAttempts` (integer 0 through 5; default 2). Unknown properties are rejected, and a required-only `{ "request": "..." }` input is valid.

```json
{
  "request": "Add CSV export to the reporting CLI and update its focused tests.",
  "context": "Keep the change small and preserve existing output formats.",
  "verificationTier": "gate",
  "maxFixAttempts": 2
}
```

The route is `prepare-loop` -> `plan` -> `plan-review` -> `implement` -> `validate` -> `review` -> `done`, with bounded revisits, plus a fail-fast `prepare-loop` -> `done` blocked branch when the persisted project contracts are unusable (invalid or empty verification contract, missing tier command, or malformed surface contract). That blocked branch never calls plan, implement, or fix, and replay of a blocked prepare follows the blocked route directly without re-reading disk. A blocking plan review routes back to `plan` once; if blocking findings remain, the loop finishes `blocked` honestly. Deterministic `validate` runs the tier through the shared validation plan/execute helpers (including `.mountain/verification.json` with the package.json fallback and the optional `.mountain/validation.json` surface contract), records runner-provenance checks, and persists the resolved contracts snapshot and each round's result in `globalState`/step state so completed-step replay never re-reads `.mountain/`. Failed validation or blocking review findings route to `fix` (`loopImplementer`) and then re-validate/re-review; once `maxFixAttempts` is exhausted the loop finishes `blocked` without a fix, and `maxFixAttempts: 0` blocks after the first failed validation or blocking review with no fix attempt.

The workflow includes request, context, approved plan, optional `.mountain/` charter/verification/surface sections, and the shared observation/use-and-break guidance in implementation prompts; review prompts carry changed files, validation checks/findings and generic blocking/advisory findings (no story-specific rubric). The deterministic `done` step returns bounded `{ status, summary, findings, checks, changedFiles }`, with runner-provenance checks from deterministic validation and aggregated blocking/advisory findings (blocking findings resolved by a passing later round do not fail a completed result).

`implementationLoop` may edit project files in the configured working directory and has no managed worktree creation in v1. It never auto-commits, merges, pushes, or opens pull requests. Its edit boundary is enforced by workflow design and prompt, not by an operating-system sandbox.

### `take-it-away`

Use this when you already have enough context in a conversation, ticket, issue, or feature request. It skips the interactive grill step and starts the implementation pipeline directly.

Input is a JSON object. `autoCommit` and `pullRequest.enabled` both default to `true`; disable them only when you want to manage commits or PR creation yourself. `planningCheckpoint.enabled` defaults to `false`; enable it to pause for human approval after plan/story slicing and before story execution.

```json
{
  "conversation": "We need a workflow that exports widget reports...",
  "autoCommit": true,
  "pullRequest": {
    "enabled": true,
    "base": "main",
    "remote": "origin",
    "draft": false
  },
  "planningCheckpoint": {
    "enabled": false
  }
}
```

### `agentCell`

Use this when an orchestrator or caller needs one bounded agent cell rather than a full feature pipeline. The cell keeps continuity only inside one TrailStep branch with a rolling run-local memory summary, and it returns the structured output contract described under `## Workflows`.

Input is a JSON object. `task` is required. Optional fields are `profile`, `context`, `architecture`, `verification`, `validation`, `mode`, `cwd`, `maxTurns`, `summarize`, and `worktree`. Explicit `mode`, `maxTurns`, and `summarize` values override profile defaults. `architecture`, `verification`, and `validation` are caller-supplied pre-rendered markdown sections; each must include its own heading, is rendered verbatim on every turn (`architecture` before `## Architecture discipline`, `verification` and then `validation` after it), and the cell never reads `.mountain/` itself. Omit any of them when there is nothing to carry; an absent `validation` renders no surface section and is omitted from normalized input.

Profiles are a single catalog inside the cell module; no per-profile preset workflows ship and no agent presets ship with the package. `general` is the default fallback.

| Profile | Default mode | Default maxTurns | Default summarize | Focus |
| --- | --- | --- | --- | --- |
| `general` | `general` | 10 | `true` | Balanced fallback with focused, bounded work. |
| `explorer` | `explore` | 6 | `true` | Read-only map of files, behavior, and constraints; no edits. |
| `planner` | `explore` | 8 | `true` | Read-only concrete plan with ownership, steps, risks, and tests. |
| `plan-reviewer` | `review` | 6 | `false` | Independent read-only plan review with blocking/advisory findings. |
| `implementer` | `implement` | 12 | `false` | Bounded implementation in `cwd`/worktree, focused verification, changed files and exact evidence. |
| `reviewer` | `review` | 6 | `false` | Independent edit-avoidant review of implementation/diff against task, charter, and tests. |
| `validator` | `implement` | 12 | `false` | Use-and-break validation through the real declared surface with launch/observe/drive/simulate/reproduce, reproducible findings/artifacts, honest reporting when a surface could not be observed, and no unrelated product edits. |

Read-only profiles (`explorer`, `planner`, `plan-reviewer`, `reviewer`) default to no managed worktree. The cell uses one declared workflow role, `cellAgent`.

Per-profile capabilities are declared on the profile catalog (`capabilities?: Partial<AgentExecutionConfig>`) and merged over the lean agent-cell execution block at the cell-turn prompt's role tier. Only `validator` adds one (`{ mcp: true }`); the other profiles stay lean (`mcp: false`, no skills, no extensions). Project/workflow execution config still wins field by field, so `settings.execution.mcp: false` forces MCP off even for a validator. Capability rendering is provider-dependent hygiene: a provider manifest that does not declare an `mcp` (or other) hygiene dimension renders nothing for it, and providers that default to allowing MCP need no extra flag. MCP itself is a project dependency/setup, not a `@mountain/flows` dependency; the workflow ships no MCP server provisioning. A project whose surface needs a browser, display, vision tooling, or other capability must supply its own project scripts and/or a browser MCP server; `@mountain/flows` does not install or provision browser, display, vision, or MCP capabilities (the deferred project-profile `requires` field belongs to the project-profile contract).

```json
{
  "task": "Map the parser failure area",
  "profile": "explorer",
  "context": "Parser fixtures fail only on Windows paths.",
  "architecture": "## Project architecture\n\n..."
}
```

Terminal turn outputs may include bounded `findings` and `checks` arrays. Both fields are optional in the JSON schema for backward compatibility with stored and older outputs, and the cell prompt requires both arrays on terminal turns (empty arrays when there are none). The cell aggregates supplied arrays across turns, deterministically dedupes by item identity, and tail-bounds each aggregate to 20 newest items; a field supplied as an explicit array (even empty) is present on final output, while an output that never supplied it omits the key:

| Field | Shape and bounds |
| --- | --- |
| `findings` | at most 20 items; required `severity` enum `blocking` or `advisory`; required `summary` up to 500 chars; optional `file` up to 500; optional `requiredFix` up to 1000 |
| `checks` | at most 20 items; required `command` up to 500; required `passed` boolean; required `provenance` enum `cell` or `runner`; optional `outputExcerpt` up to 1000 |

A cell reports `provenance: "cell"` for checks it ran itself; `provenance: "runner"` is reserved for the deterministic verification runner. Role guidance in the prompt tells implementers to run the edit loop and focused checks for changed files rather than the full gate by default, reviewers to verify recorded evidence, and validators to run the declared full-gate and real-surface checks as verification; `generatedSync` is regenerate-only, is excluded from deterministic verify, and is not validator verification. Validator and real-surface observation remain prompt guidance: the structural done gate enforces only fresh reviewer evidence plus fresh runner verify evidence (or a fresh granted typed owner waiver), not a validator dispatch or surface observation, unless an owner decision later wires them into the gate.

The shared observation and use-validation guidance (`shared/agent-cell/observation-guidance.ts`, exported from the agent-cell front door and used by agent-cell, orchestrator, project-review, retro, and implementation-loop prompts) is rendered profile-aware into `general`, `implementer`, `reviewer`, and `validator` prompts as `## Real-surface validation`. It requires using the real product surface when one is declared: launch and see it (screenshots, DOM, logs, artifacts), drive it like a user, run declared bot/simulation/fuzz batches at declared sizes and seeds (stopping at the smallest failing size/seed, reporting metrics, top sampled failures, and exact repro commands), inspect outputs, reproduce bugs, report findings/checks/artifacts, and state honestly when a surface could not be observed. Unit tests alone never prove a user-facing surface works; implementers cannot claim done from unit tests alone, and reviewers reject unit-test-only or implementer-summary-only claims for user-facing changes.

#### Invocation isolation and branch contract

State keys are branch-local. Invoke `agentCell` more than once in one run only as distinct branches with explicit unique `branchId` invocation options, for example sibling entries in core `parallel()` or a continuation array: `agentCell(input, { branchId: "cell-map-parser" })`. Two invocations with distinct branch ids keep separate `cell.*` state and memory; reusing a branch id or invoking sequentially on the same branch shares branch-local state and is not supported.

#### Managed worktrees

`cwd` and `worktree.enabled` are mutually exclusive. When a managed worktree is enabled, the caller may supply explicit `worktree.path` and `worktree.branch` per dispatch; without them the cell derives a unique per-invocation identity from the run name plus a short invocation token, defaulting to `.trailstep/worktrees/<runName>-<token>` and branch `trailstep/cell/<runName>-<token>`. Cleanup keeps the existing delegate semantics: `auto` removes only clean completed worktrees and keeps dirty/blocked/unsafe ones with a reported reason, `never` keeps, and `always` removes clean worktrees (dirty requires `forceCleanup: true`). Run-created branches with unmerged commits are retained and reported instead of failing cleanup; caller-supplied branches are retained.

### `orchestrator`

Use this when the owner asks for a feature or change in a Mountain project and wants it implemented, reviewed and validated through bounded delegated cells. The workflow requires the target project's accepted architecture: it resolves `.mountain/` once at run start and fails closed with `architecture_context_missing` when `.mountain/README.md` is absent (run `architecture-charter` first). The resolved charter is rendered into the conductor prompt, passed verbatim as `architecture` to every dispatched cell, and persisted so resume/replay never re-reads `.mountain/`. After the architecture resolves, `load-charter` also resolves the project verification contract described below.

Input is a JSON object. `request` is required and must be the owner's full request or conversation (not a summary); `context` is optional supporting context; `maxActions` is an optional positive integer (default `16`) bounding durable conductor actions. `message`/`result` text is readable with `trailstep output <runName> --message`.

```json
{
  "request": "Add CSV export to the reporting CLI and update its tests.",
  "context": "Owner prefers a small, focused change.",
  "maxActions": 16
}
```

#### Project verification contract

`load-charter` resolves the verification contract after the architecture, so an architecture failure always wins when both are missing or invalid. A missing `.mountain/verification.json` is not an error: the resolver falls back to generic root `package.json` script names (`verify:quick`/`lint`/`typecheck` for edit, `test:fast`/`test` for focused tests, `verify`/`test` for the full gate, `smoke`/`test:e2e` for the real surface, and `generated:check` for generated-file sync) and records `source: "package_json_fallback"`; the real-surface fallback never synthesizes `build`, so a build-only package has no `realSurface` fallback. When no matching scripts exist it records `source: "none"` with a no-commands notice. Generic flows never hard-code TrailStep commands.

The declared contract file uses `schemaVersion: 1` with a closed shape (`additionalProperties: false` at both the top level and under `commands`):

| Field | Required | Bounds and meaning |
| --- | --- | --- |
| `schemaVersion` | yes | must be `1`; any other numeric version fails with `verification_contract_unsupported_version` |
| `commands.edit` | yes | fast edit-loop command (lint/type/check) |
| `commands.focusedTests` | yes | focused test command |
| `commands.fullGate` | yes | full project gate command |
| `commands.realSurface` | yes | real-surface/smoke command; an explicit declaration may be a self-contained build or a smoke command with a documented build prerequisite, while the `package.json` fallback only synthesizes `smoke`/`test:e2e` and never `build`, so run any additional surface checks the project guidance names |
| `commands.generatedSync` | yes | generated-file sync command; this is a regenerate command that writes tracked generated files, not a read-only drift check, and it is excluded from deterministic `verify` and gate evidence |
| `guidance` | no | optional free-text guidance up to 4000 characters |

Every command is a non-empty trimmed string of at most 1000 characters with no newline, parseable by the shared command parser and accepted by the generic executable policy (`pnpm`, `npm`, `node`, `git` limited to `status`/`diff`/`rev-parse`, and `./trailstep-dev.sh`; no shell metacharacters, backticks, or command substitution). All five `commands` keys are required by design because the file is an explicit closed project declaration: a project with no generated files should either omit `.mountain/verification.json` and rely on the partial `package.json` fallback (distinguishable by `source: "package_json_fallback"`), or declare an honest real command for `generatedSync` rather than a fake placeholder. Malformed JSON, an unknown or missing field, or a bad command fails closed with `verification_contract_invalid`; an unsupported `schemaVersion` fails with `verification_contract_unsupported_version`.

The resolver persists one project-contracts snapshot under `orchestrator.projectContracts` in run-scoped `globalState`: required architecture resolution, verification contract resolution, optional surface resolution, and their rendered working sections. The verification section is injected verbatim into the conductor decision prompt after Architecture discipline and forwarded as the `verification` input to every dispatched `agentCell`. Completed-step replay validates only that persisted snapshot and never re-reads `.mountain/`; a run missing the persisted key fails closed with `project_contracts_state_missing` and `missingKeys` details, and a corrupt persisted snapshot fails closed with `project_contracts_state_invalid`.

On TrailStep itself, `.mountain/verification.json` declares `edit: pnpm lint`, `focusedTests: pnpm --filter @mountain/flows test:fast`, `fullGate: pnpm verify`, `realSurface: pnpm smoke:surface`, and `generatedSync: pnpm arch:sync`. Its guidance notes that `generatedSync` regenerates the tracked architecture skill/prompt and CLI command blocks (do not run it during routine verification or drift checks; use `pnpm arch:check --check` or `--changed` for read-only drift), that `realSurface: pnpm smoke:surface` is self-contained (it runs `pnpm build` then the real-surface smoke suite; direct `node scripts/smoke-surface.ts` requires a prior `pnpm build` and fails loudly when dist artifacts are missing), and that `pnpm run pack:consumer:check` is the packed-consumer surface check requiring a prior build and must be run explicitly in the final gate set and live validation after `pnpm build`. Its validation guidance distinguishes the tiers: `surface` uses `.mountain/validation.json` when present and otherwise `realSurface`, while `preflight` always runs `fullGate` plus the surface contract when present and otherwise `fullGate` plus `realSurface`; malformed, empty, or unavailable contracts fail closed as blocked.

#### Project surface contract

`load-charter` also resolves the optional `.mountain/validation.json` surface contract through the shared surface-contract loader after the architecture and verification contract resolve (so an architecture failure wins, then a verification-contract failure, then a malformed surface contract). A missing file or missing `.mountain/` resolves as absent without error; present-but-malformed content fails closed with the loader's typed `surface_contract_invalid` / `surface_contract_unsupported_version` failure. The rendered `## Project surface contract` section is injected into the conductor prompt (when absent, an honest no-surfaces notice is rendered), forwarded to every dispatched `agentCell` as the additive optional `validation` input only when a contract is present, and persisted as part of the same `orchestrator.projectContracts` snapshot (sections and resolution together). Completed-step replay reads only that persisted snapshot and never re-reads `.mountain/`; missing persisted state fails with `project_contracts_state_missing`, and corrupt persisted state fails with `project_contracts_state_invalid`.

#### Deterministic `verify` action and durable evidence

`verify` runs `{ "type": "verify", "keys": string[], "cwd"?: string }` with no agent or model call. `keys` must contain 1 to 5 distinct non-blank deterministic command names from the loaded contract; `cwd` follows dispatch `cwd` rules (non-blank when supplied; otherwise the project cwd), and an unavailable cwd fails closed. Key shape is validated first (empty, blank, duplicate, or over-bound keys are rejected). A run with no loaded deterministic contract command then fails first with `orchestrator_verification_contract_unavailable`. Next, requesting a declared excluded writing key such as `generatedSync` fails closed with `orchestrator_action_invalid` details `{ reason: "excluded_verify_keys", keys, excludedKeys, availableKeys }`; `availableKeys` excludes writing keys, and excluded keys are never spawned. Unknown keys are rejected with `missingKeys`/`availableKeys` details. Selected commands execute deterministically in order in the target cwd through the shared deterministic command execution helper and managed command runner (`timeoutMs` uses the verify bound); failed, timed-out, vacuous and skipped commands are not passed. Uniform checks carry `provenance: "runner"`, `allPassed` is true only when there is at least one check and every check passed, and a bounded `verify_result` history entry is appended for conductor visibility. `generatedSync` remains usable as the documented regenerate command (`pnpm arch:sync` in this repository) outside verify.

Dispatch results, verify results, owner waivers and gate rejections are written to the run-scoped `orchestrator.evidence` globalState store before routing to the next step. Entries are bounded at write time (bounded findings/checks, at most 50 changed files, capped strings, keys and cwd) and idempotent by action/dispatch identity (`dispatch_result:S:round`, `verify:S`, `waiver:S`, `gate_rejection:S`), so a replayed completed step or resumed run records nothing twice and keeps the first entry unchanged. A completed verify step replays from persisted verify evidence without re-running commands or re-reading `.mountain/`; missing persisted evidence fails closed with `orchestrator_verify_replay_missing`. Corrupt or unsupported persisted evidence fails closed to an empty store so malformed evidence can never satisfy the gate. The single gate evaluator computes `lastChangeSequence`, fresh reviewer and fresh runner verify status from evidence strictly after that sequence, latest fresh waiver status, and ordered gate reasons; `evaluateOrchestratorDoneGate(store, doneActionSequence)` and the decision evidence summary apply the same strict `< actionSequence` cutoff.

Each conductor decision input carries a bounded `evidence` summary—last change sequence, fresh reviewer status/counts, fresh runner verify status/counts, waiver status, gate satisfied/basis/reasons, last gate rejection and evidence count—computed strictly before the next action sequence and rendered into the conductor prompt. This summary is authoritative for gate-relevant state after the bounded 12-entry history clips earlier actions; the history limits themselves are unchanged, and the conductor can report the actual evidence state from it.

#### Done gate and typed owner waiver

`done` with status `completed` is enforced structurally in the `decide` step, not only in the prompt. It is allowed only when the durable evidence store proves either fresh passing reviewer AND fresh passing runner verify evidence, or a fresh granted typed owner waiver:

- `lastChangeSequence` is the latest action containing an implementer-profile result (regardless of outcome) or any cell result with non-empty `changedFiles` (`0` when none). Evidence is fresh only when its action sequence is strictly greater than `lastChangeSequence`; a later implementer dispatch or any cell reporting changed files makes earlier reviewer, verify and waiver evidence stale until it is produced again.
- Fresh reviewer proof requires every fresh reviewer-profile result (across all fresh dispatch entries and tasks) to have `outcome: "completed"`, `output.status: "completed"`, an explicit `findings` array (missing explicit findings fails as `reviewer_findings_missing`), and zero `severity: "blocking"` findings; advisory findings are allowed. Reason precedence is `reviewer_missing` > `reviewer_incomplete` > `reviewer_findings_missing` > `reviewer_blocking_findings` > passed.
- Fresh verify proof requires every fresh `verify` entry to have non-empty valid `keys` containing no excluded writing key, `allPassed: true`, and at least one passing `provenance: "runner"` check. Failed, timed-out, vacuous and skipped commands never pass; empty or invalid keys are rejected as `verify_empty_keys`; any fresh entry whose keys include an excluded writing key (for example `generatedSync`) is rejected as `verify_excluded_key` even when `allPassed: true`, including legacy persisted entries that remain in the store (they are reported, not dropped); cell-provenance checks do not satisfy the gate. Reason precedence is `verify_missing` > `verify_empty_keys` > `verify_excluded_key` > `verify_not_passed` > `verify_no_runner_check` > passed.
- A fresh typed owner waiver is granted when `approve: true` and `reason` is non-empty after trimming; `approve: false` is denied, and a malformed fresh waiver is `waiver_invalid`. The latest fresh waiver by action sequence governs.

The gate is satisfied with `basis: "reviewer_verify"` when reviewer and verify both pass (even if a waiver also exists), or `basis: "waiver"` when only a fresh granted waiver passes; otherwise all applicable reasons are reported once in the fixed order `reviewer_missing`, `reviewer_incomplete`, `reviewer_findings_missing`, `reviewer_blocking_findings`, `verify_missing`, `verify_empty_keys`, `verify_excluded_key`, `verify_not_passed`, `verify_no_runner_check`, `waiver_denied`, `waiver_invalid`. The structural done gate enforces fresh reviewer evidence plus fresh runner verify evidence only (or a fresh granted typed owner waiver); validator dispatch and real-surface observation are prompt guidance unless an owner decision later wires them into the gate.

A rejected `done completed` is not success: it does not emit done, records a durable `gate_rejection` entry (idempotent key `gate_rejection:S`) with a deterministic summary `Rejected done completed: <reasons>; last change sequence <n>.`, appends the same text as a bounded `gate_rejection` history entry, keeps the action counted in `actionsTaken`, checks the budget (`actionsTaken >= maxActions` fails with `orchestrator_action_budget_exhausted` and `attemptedAction: "done"`), and otherwise routes back to `decide` with the rejection feedback and updated evidence store. Replay recomputes the same verdict from the same `< S` projection, so earlier rejections replay as rejections with byte-identical text and no duplicate entries. `done` with status `blocked` is always allowed without any gate.

Typed owner waivers use `ask_human` with the additive optional `waiver: true` flag: `{"type":"ask_human","question":"...","waiver":true}`. It opens the same `owner-answer` wait id but with the typed answer shape `{"approve": boolean, "reason": string}` (both required, `additionalProperties: false`); plain `ask_human` keeps `{"type":"ask_human","question":"..."}` and the `{"answer":"..."}` wait shape unchanged. On resume, a granted or denied waiver records a durable `waiver` entry with its action sequence (idempotent key `waiver:S`, replay no-op), appends a bounded `waiver_answer` history entry, checks the budget, and routes to `decide` with the updated store. A denied waiver's reason is recorded as owner guidance and returns to `decide` without waiving. A blank/whitespace or non-string reason reaching the step, or a wrong/missing field shape reaching the step, fails closed with `orchestrator_owner_waiver_answer_invalid` details `{ actionSequence, question, received }`; wrong-shape or missing-field answers are rejected earlier by core wait answer schema validation before the step runs.

The conductor prompt injects the verification contract verbatim after Architecture discipline and the surface contract after it, plus the shared observation/use-validation guidance (whose working role guidance states the structural done-gate boundary and that `generatedSync` is regenerate-only, never validator verification). It documents the gate, freshness rule, required reviewer and runner evidence, the `verify` action, empty/invalid/excluded key rejection, the waived-done `ask_human { waiver: true }` shape and `{ approve, reason }` answer, that a rejected done is not success, and that the evidence summary remains authoritative for reporting evidence state after history clipping. For user-facing changes when a surface exists, the conductor is prompted to dispatch a `validator` to launch, observe, drive, and validate that surface, forwarding the worktree path or cwd, changedFiles, artifact paths, and required commands/evidence from prior results; it must never accept an implementer summary or unit-test-only claim alone, and an unobserved surface is reported honestly rather than treated as passing. This validator/real-surface requirement is prompt guidance, not a structural gate basis.

The durable conductor loop is a graph, not a fixed pipeline:

```text
load-charter -> decide -> dispatch (1+ agentCell tasks, parallel join) -> decide
                       -> ask-human (durable wait) -> decide
                       -> verify (deterministic contract commands) -> decide
                       -> done
```

At each `decide`, the conductor sees the request, context, rendered charter, the rendered verification contract, the bounded evidence summary, a bounded history of prior actions/results/owner answers/waivers/rejections, the remaining budget and the agent-cell profile catalog. It returns one typed action: `dispatch` with 1+ tasks `{ id, profile, task, context?, worktree?, cwd? }` (unique ids, bounded fan-out, profiles validated against the catalog), `ask_human` with `{ question, waiver? }` (a plain owner question or a typed waiver request), `verify` with `{ keys, cwd? }`, or `done` with `{ status: "completed" | "blocked", summary, result? }` (the completed status is gated as described above). The conductor never edits files or reviews code itself; it delegates every implementation, review and validation to cells (for example planning -> plan-reviewer -> implementer -> reviewer -> validator) and applies the charter as normative. It uses the same profile catalog as `agentCell` — `general`, `explorer`, `planner`, `plan-reviewer`, `implementer`, `reviewer`, and `validator` (see the table under [`agentCell`](#agentcell)); read-only profiles default to no managed worktree.

Each dispatch invokes `agentCell` with deterministic unique `branchId`s and, when `worktree` is requested, deterministic unique `worktree.path` and `worktree.branch` per dispatch and task. Multiple tasks fan out with core `parallel([...], { failurePolicy: "all-settled" })` (single-task dispatch still runs one isolated invocation), so one blocked, cancelled or failed cell does not kill the round; every result/failure is fed back to the conductor as bounded history. Blocked/cancelled/failed cell statuses are information for the conductor, never silent success. Worktree paths/branches and cleanup results are reported in that history and in cell output.

#### Answering orchestrator and cell waits

`ask_human` creates a durable wait with wait id `owner-answer` and answer shape `{"answer":"..."}`; a waiver `ask_human` (`waiver: true`) uses the same wait id with typed answer shape `{"approve":true|false,"reason":"..."}` (both required, no additional properties). Cell questions use the cell's own `parent-answer` wait id (and each cell runs on its own branch), so wait ids plus branch ids disambiguate pending waits within a run. The conductor's owner wait and a cell's parent question are both answerable the same way:

- Watch the run with `trst_watch` (or `trailstep watch <runName>`); each pending wait reports its step, wait id, branch when applicable, message and `artifactPaths`.
- Answer the wait with `trst_answer` (pass `branchId` when the wait is on a parallel/task branch; `continueAfterAnswer: true` resumes in one call) or with `trailstep answer <runName> <waitId> --json '{"answer":"..."}' [--branch <branchId>] --continue`.
- Without MCP, write the answer JSON to the wait's `artifactPaths.answerFile` and run `trailstep continue <runName>`. `trst_resume` is the MCP equivalent of a background continue.

Owner answers, waiver answers, gate rejections, dispatch results and verify results are appended to the bounded conductor history (last 12 entries, long text clipped), and the loop returns to `decide`. The resolved charter, verification contract, durable evidence store and action budget survive resume; completed cells and verify steps are replayed from persisted output/evidence, not re-run, and persisted evidence is never re-read from `.mountain/`. Exhausting `maxActions` fails fast with `orchestrator_action_budget_exhausted` instead of looping and still leaves evidence recorded before the budget failure.

### `validation`

Use this for deterministic project verification with no agent or model in the loop.

Input is a JSON object. `tier` is required (`focused`, `gate`, `surface`, or `preflight`); optional `targetCwd` defaults to the project cwd and then the execution cwd (a relative path resolves against that base), `artifactsDir` overrides the artifact destination and must resolve inside the run tmp directory (symlink escapes included), and `timeoutMs` is an optional integer bound from 1 to 600000 milliseconds.

| Tier | Deterministic plan |
| --- | --- |
| `focused` | verification command `focusedTests` |
| `gate` | verification command `fullGate` |
| `surface` | the `.mountain/validation.json` surface contract when present; otherwise the verification command `realSurface` |
| `preflight` | verification command `fullGate` plus the surface contract when present; otherwise `fullGate` plus `realSurface` |

`load-project-contracts` resolves the single validation project-contracts snapshot (skipped architecture, verification resolution, optional surface resolution) and persists it under `validation.contracts`. Verification resolution reads `.mountain/verification.json` through the shared verification-contract loader, so a missing file falls back to root `package.json` script names and malformed JSON or an invalid document is captured in the snapshot and rendered as a blocking finding. With no `.mountain/verification.json` and no usable root `package.json` scripts the resolved contract is empty; tier resolution treats that as `validation_contract_empty` (blocked), never as a vacuous pass, and a tier whose command key is absent is blocked with `validation_command_unavailable`. The optional `.mountain/validation.json` surface contract is captured in the same snapshot: a missing file is not an error (the `surface` and `preflight` tiers then use the `realSurface` verification command), while malformed content is captured as `surface_contract_invalid` and blocked by the plan.

The `.mountain/validation.json` contract is closed `schemaVersion: 1` with one or more named surfaces under `surfaces`; each surface declares `kind` (`web`, `cli`, `desktop`, `service`, or `simulation`), `cwd`, optional `launch` (`command` argv plus optional `env`), optional `readiness` (`http`, `tcp`, `stdout`, `file`, or `exit`), `drive` scenarios (id, command argv, timeout, optional `expect.exitCode`/`stdoutPattern`), `simulations` (id, command argv, `sizes`, optional paired `seedFlag`+`seed`, optional `metricsPath`, timeout), `artifacts` (`dir` and expectations with kind `screenshot`/`recording`/`dom`/`log`/`metrics`/`report`, glob, mediaType, required), and an optional surface `timeoutMs`. Fixed limits are not configurable from the file: at most 5 surfaces, 10 drive scenarios, 5 simulations, 3 simulation sizes, 10 artifact expectations, 64 argv entries, 4096 characters per arg, 32 launch env entries, 1000-character patterns, default 120s and max 600s timeouts, and 20 returned checks and findings. Launch env values are never rendered into prompts; only sorted env key names render.

Every check reuses the shared agent-cell check shape with `provenance: "runner"`, and findings reuse the shared blocking/advisory shape. Verification commands run through the shared command-checks runner; failed, vacuous (for example `No test files found` or skipped tests), skipped, and timed-out commands produce blocking findings and a `blocked` status. Surface tiers run the shared deterministic surface runner: allocate an isolated loopback port and scratch/artifact directories under the run tmp directory, launch, wait for readiness, run drive scenarios, run simulations over sizes in ascending order (stopping at the first failing size and reporting seed, size, and repro argv), scan artifacts, notify them through `notify.artifact`, and always terminate the process tree and remove owned temp dirs with bounded cleanup. A run with zero checks is blocked with `validation_no_checks`; `status` is `completed` only when there is at least one check, every check passed, and no blocking finding exists.

The workflow output is `{ status: "completed" | "blocked", findings, checks, commands, artifacts }`, where `checks` are runner-provenance checks, `commands` records each verification or surface command with its tier-relevant metadata, and `artifacts` lists notified artifact names, paths, and media types. The single contracts snapshot, normalized input, tier plan, and execution result are persisted in durable state under `validation.contracts` / `validation.input` / `validation.plan` / `validation.result`: resume/replay reads only those persisted values and never re-reads `.mountain/` or `package.json`. Persisted input, plan, contracts snapshot, and execution result are validated closed on replay (missing persisted input/plan/result fails with `validation_replay_state_missing`; missing `validation.contracts` fails with `project_contracts_state_missing` naming `validation.contracts`; corrupt contracts, malformed findings/checks, or non-runner check provenance fail with `project_contracts_state_invalid` / `validation_replay_state_invalid`), and a plan that requires surface execution but has no resolved surface contract is blocked with `validation_surface_contract_missing` instead of silently skipping surfaces. Artifact persistence and `notify.artifact` calls are bounded by the shared cleanup timeout and emit diagnostics as blocking findings when they fail or time out.

`validation` is read-only with respect to product source: it writes scratch directories and kept artifacts only under the run tmp directory (`state.tmpDir`), or under a contained `artifactsDir` override inside that tmp directory, and cleans up owned temp dirs. That is a tested workflow guarantee, not operating-system isolation: no filesystem, network, container, or cgroup isolation is provided, and a contract command can write elsewhere if its own command does so; launch commands run with the caller's OS permissions. A project may declare a container command inside a surface's `launch.command` when it wants that boundary. The real-surface/bot-simulation philosophy is to exercise the delivered surface the way a user does — launch, wait for readiness, drive, then bounded ascending simulation sizes — while keeping checks deterministic and reproducible through seeds and sizes instead of free-form model exploration. `src/validation/markdown.d.ts` is the package-wide ambient declaration for `*.md?raw` and stays under `validation/` to respect the G5 folder-width gate.

## Planting and updating project flows

The package separates generic reusable workflows from TrailStep-specific adapters. Generic workflows (`implementationLoop`, `validation`, `projectReview`, `retro`, `agentCell`, `orchestrator`, the review/retro families) use project-owned contracts loaded only through the shared loaders (optional where they degrade or fall back, strict where they must fail closed) and generic role guidance; TrailStep-specific workflows and adapters (`architectureCharter`, `takeItAway`, `grillItAway`, and the repository policy/architecture-command wiring) encode this repository's own conventions and must not be copied into unrelated projects as generic defaults. A project adopts the generic workflows directly from `@mountain/flows` and adds optional project-owned contracts only when it wants them:

- charter/architecture context under `.mountain/` (`README.md`, `charter.md`, `open-questions.md`, `decisions/`) is optional and degrades to an explicit absence note in review, retro and implementationLoop prompts; `architectureCharter` produces and publishes the accepted context rather than consuming an existing one, and the `orchestrator` is the strict consumer (failing closed when it is missing).
- `.mountain/verification.json` declares the project's verification commands (`edit`, `focusedTests`, `fullGate`, `realSurface`, `generatedSync`, optional `guidance`); when absent, deterministic validation resolution falls back to matching root `package.json` scripts (the fallback `realSurface` only matches `smoke`/`test:e2e` and never `build`), `validation` and `implementationLoop` fail closed as blocked when the resolved contract has no usable commands, and `orchestrator` records `source: "none"` and rejects `verify`, while review/retro-style context loaders treat the contract as optional and degrade explicitly. In this repository `.mountain/verification.json` is the declared TrailStep contract.
- `.mountain/validation.json` optionally declares real-surface contracts (surfaces, launch/readiness, drive scenarios, bounded simulations and artifact expectations) consumed by the `validation` workflow (`surface`/`preflight` tiers) and by `implementationLoop`'s `preflight` tier; the orchestrator resolves, persists, renders, and forwards it to cells, and `projectReview`/`retro` render it as read-only optional context.
- `.mountain/schedules.json` schedules project-owned runs with `trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>']`, `trailstep schedule list`, `trailstep schedule remove <id>`, and `trailstep schedule due`; an external cron/CI invokes `trailstep schedule due` (there is no daemon). The repository's own `.mountain/schedules.json` schedules `projectReview` (generalization, architecture) and `retro` with bounded inputs. Any resolvable workflow can be scheduled, including `implementationLoop` with a bounded input.
- **Standalone invocation contract for `validation` and `implementationLoop`:** both are standalone/manual or explicitly scheduled workflows. The orchestrator does not auto-invoke them, this contract adds no orchestrator validation action or gate basis, no `.mountain/schedules.json` entries are added automatically, and no `.mountain/validation.json` is required (the `surface`/`preflight` validation tiers still fall back to the `realSurface` verification command when it is absent). Invoke them directly, for example `trailstep @mountain/flows#validation --input '{"tier":"focused"}'` or `trailstep @mountain/flows#implementationLoop --input '{"request":"..."}'`, or schedule them explicitly in the project's own `.mountain/schedules.json`. `implementationLoop` fails fast to typed `done blocked` on unusable contracts before plan/implement/fix.
- Project-owned flows live under `.mountain/flows` and are inspected by `projectReview`'s `generalization` family and by `retro`; absence is reported as "no project flow store yet", never as a failure.

Planting and updating path: (1) add/clone a workflow under `.mountain/flows` or compose the public workflow from the package; (2) declare any optional `.mountain/` contracts the project actually has; (3) run it directly or register/install it with `trailstep add`/the CLI; (4) schedule recurring review/retro loops through `.mountain/schedules.json` instead of emulating a scheduler inside a workflow; (5) update the saved flow in place (the saved copy is project-owned; package updates do not rewrite `.mountain/flows`) and keep the generic/specific split explicit. When a project-owned flow or practice is proven reusable across projects, promote it out of `.mountain/flows` into `trailleap` for composable process blocks or `mountain` for opinionated factory workflows, recording the promotion proposal and evidence in `retro`; keep project-specific policy and commands in the project or policy pack instead of promoting them. These boundaries are capability/prompt-level guarantees plus path containment checks — the package provides no operating-system sandbox (filesystem, network, container, or cgroup isolation) and does not provision extra capabilities/MCP servers; declared commands and editing agents run with the caller's OS permissions.

## Step architecture

`grill-it-away` and `take-it-away` share the same implementation pipeline after initial intake:

```mermaid
flowchart TD
  A[grill-it-away interactive intake] --> B1[initialize-take-it-away]
  B[take-it-away conversation input] --> B1
  B1 --> C[create-feature-doc]
  C --> D[create-or-improve-implementation-strategy]
  D --> E[review-implementation-strategy]
  E -->|needs work| D
  E -->|passes| F[slice-implementation-stories]
  F --> F2[split-implementation-stories]
  F2 --> P{planning checkpoint enabled?}
  P -->|yes| Q[planning-checkpoint]
  Q -->|approve| R0[story-router]
  Q -->|revise| D
  P -->|no| R0
  R0 --> G[story-isolation-preflight]
  G --> G2[deterministic-context-preflight]
  G2 --> R[write-red-tests]
  R --> S[implement-green]
  S --> T[validate-story deterministic code step]
  T -->|failed validation| R0
  T -->|passes| H[review-story-implementation]
  H -->|failed review| R0
  H -->|passes| I[commit-reviewed-story / mark complete]
  I --> J{more stories?}
  J -->|yes| R0
  J -->|no| K[open-pull-request]
  K --> L[done]
  R0 -->|validation retry escalation| SD[story-doctor]
  SD --> T
```

After `slice-implementation-stories`, `split-implementation-stories` turns the reviewed strategy into queued stories plus optional per-story context blocks. From there the `story-router` owns active-story routing: it starts each story, sends failed reviews and validations back through retry routes (escalating to `story-doctor` past the threshold), and either hands the next queued story back to `story-isolation-preflight` or ends the run at `open-pull-request`.

Stories run strictly one at a time. Full parallelization of create-flows (running multiple stories concurrently) is roadmap and is not yet implemented.

The important TrailStep pattern is not the specific feature methodology; it is the architecture:

- each stage is a focused step with its own prompt and agent role
- each step passes structured output to the next step
- planning and implementation have review loops
- stories are split so implementation work happens one story at a time (sequential today; parallel story execution is roadmap, not yet implemented)
- failed runs can be retried through TrailStep instead of restarting the entire conversation

### Reliability and recovery

After `slice-implementation-stories`, the story router owns active-story routing. It records the active story, route, retry counts, retry limit, and latest concise review or validation evidence so retryable story work can resume from `.trailstep/runs/<runName>/` artifacts.

The review retry cap is 3 failed reviews. Failed reviews route back through `implement-green` until that finite cap is reached; exhausted review routes fail explicitly and leave router state available for inspection.

The validation retry cap is 3 failed validations. Validation failures first route back through `implement-green`; the story-doctor threshold is 2 validation failures, so repeated failures escalate to `story-doctor` before the finite cap is exhausted. Exhausted validation routes fail explicitly and preserve their router state.

Blocked story phases fail explicitly without guessing a next step. Resolve the underlying blocked condition, then recover the failed run with `trailstep retry <workflow-ref> <runName> --failed`: retry re-enters the blocked phase as a fresh step instead of replaying the terminal blocked failure. `trailstep continue` resumes a waiting or cancelled run, not a failed one. Do not manually edit `.trailstep/runs` state files.

Starting a new story resets per-story clean state and retry budgets, including phase attempts and latest phase summaries, while preserving completed-story progress and the remaining story queue.

Reviewer prompt hygiene keeps reviews bounded: reviewer prompts include the active story, concise phase summaries, file lists, git status, the story baseline, and committed/uncommitted diffstat, without full diff bodies or hunks.

Mechanical architecture-rule guidance is injected into the planner, reviewer and implementer prompts only when the target project's own architecture or manifest declares the gate (for example an `arch:check` script or a gate section in `.mountain/README.md`); projects that declare none receive none of TrailStep's rule vocabulary.

The `autoCommit` input option controls automatic story commits and defaults to `true`. `commit-reviewed-story` creates one commit per passing story; when `autoCommit` is `false`, TrailStep requires a clean story boundary before prompting the next story.

The `pullRequest` input option controls the final code-only PR step and defaults to enabled. At the end of a successful run, TrailStep uses the existing feature doc, implementation strategy, completed-story list, and reviewed commits to push the current branch and run `gh pr create`. If the working tree is dirty or PR creation is unsafe, the workflow still completes and returns a warning with suggested `git`/`gh` commands to run after review.

## Agent roles

The workflows declare role defaults so TrailStep can target different kinds of agent work:

- **cellAgent**: runs one bounded agent-cell profile turn loop with run-local memory, typed output, questions, and worktree lifecycle.
- **orchestrator**: decides the next orchestration action from the owner request, charter, bounded history and remaining budget without editing or reviewing code itself.
- **architect**: interactively discovers product direction and drafts the structured architecture charter proposal.
- **architectureReviewer**: independently reviews the charter proposal without editing it or approving product tradeoffs.
- **grillingAgent**: clarifies vague requests interactively.
- **featureWriter**: turns the request/conversation into a standalone feature document.
- **planner**: creates or improves an architecture-aware implementation strategy and plans bounded implementationLoop requests without editing project files.
- **reviewer**: reviews implementation strategies before story slicing, reviews implementationLoop plans and changes against recorded validation evidence, and runs read-only project review families and bounded retrospective analysis of run-evidence digests and project-owned flows to propose typed observations and refinements without editing project files.
- **slicer**: turns the reviewed strategy into implementation-ready stories.
- **testWriter**: writes red tests for the active story.
- **storyImplementer**: implements one story at a time until validation passes.
- **loopImplementer**: implements approved `implementationLoop` plans and focused fix attempts in the configured project cwd with no managed worktree, commit, merge, or pull request.
- **storyDoctor**: diagnoses and repairs repeated active-story validation failures before the workflow exhausts retries.
- **storyReviewer**: reviews the isolated active-story changes before commit.

`@mountain/flows` installs workflows only. It ships no agent presets and does not add agents or workflow role mappings to your TrailStep config. Roles resolve from the configuration you provide: workflow role mappings and top-level role/size entries are combined in precedence order, with `agents.default` as the final fallback. To give `architect` or `architectureReviewer` dedicated models, map those roles in your own config; `trailstep agents explain <namespace>/architecture-charter` shows the merged routing.

## Safety notes

`grillItAway` and `takeItAway` are intended to change the current project when they reach implementation steps. Review your working tree before and after runs. `architectureCharter` agents write only run artifacts, and acceptance adds one directory: the accepted architecture under `.mountain/` at the project root. It never changes project source, configuration or Git state.

`projectReview` and `retro` are read-only workflows: they never edit project source, activate flows, commit, merge, or push; their typed findings, observations and proposals are advisory output only.

`orchestrator` is a decision-only conductor, but it dispatches editing `agentCell` cells (for example `implementer` and `validator`) and therefore can change the current project. Decision-only behavior is enforced by workflow design and prompt, not by an operating-system, filesystem, network, container, or cgroup sandbox. The conductor itself never edits files or reviews code; every implementation, review and validation goes through cells. S0 does not auto-merge, commit or open pull requests; managed worktree paths/branches, cleanup outcomes and cell results are reported back to the conductor and in the run artifacts.

`validation` writes only run-local scratch/artifacts under the run tmp directory (or a contained override) and never writes product source itself. Like the other read-only guarantees this is enforced by workflow design and path containment checks, not an OS sandbox; declared contract commands execute with the caller's permissions.

`implementationLoop` is an editing workflow: its `loopImplementer` steps may change project files in the configured working directory, and its deterministic validation step runs the project's declared verification commands with the caller's permissions. It does not create a managed worktree in v1 and never auto-commits, merges, pushes, or opens pull requests; edit boundaries are enforced by workflow design and prompt, not by an operating-system sandbox.

By default, `commit-reviewed-story` creates reviewed story commits and the final `open-pull-request` step opens a PR with the GitHub CLI. Set `autoCommit` or `pullRequest.enabled` to `false` in workflow input when you want to manage those actions manually.

Generated run artifacts live under `.trailstep/runs` by default. Inspect them when needed, but do not edit them to recover workflow state; use `trailstep continue` for waiting or cancelled runs and `trailstep retry <workflow-ref> <runName> --failed` for failed runs.

## Direct package install

If you want to import the workflows from TypeScript or run bundle refs directly after installing them yourself, install the package and its peer dependency:

```bash
npm install @mountain/flows @trailstep/authoring
```

Then direct bundle refs use manifest names:

```bash
trailstep @mountain/flows#takeItAway --input-file feature-request.json
trailstep @mountain/flows#grillItAway
trailstep @mountain/flows#agentCell --input-file agent-cell-input.json
trailstep @mountain/flows#orchestrator --input-file orchestrator-input.json
trailstep @mountain/flows#architectureCharter --input-file architecture-charter.json
trailstep @mountain/flows#projectReview --input-file project-review-input.json
trailstep @mountain/flows#retro --input-file retro-input.json
trailstep @mountain/flows#validation --input-file validation-input.json
trailstep @mountain/flows#implementationLoop --input-file implementation-loop-input.json
```

Use the equivalent install command for your package manager if you use `pnpm`, `yarn`, or `bun`.
