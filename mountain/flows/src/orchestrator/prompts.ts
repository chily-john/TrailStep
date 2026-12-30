import { list, promptSections, section } from "@trailstep/authoring";
import type { AgentCellProfile } from "../shared/agent-cell/agent-cell.js";
import type {
  OrchestratorAction,
  OrchestratorCellResult,
  OrchestratorDecisionInput,
  OrchestratorDispatchHistoryEntry,
  OrchestratorHistoryEntry,
  OrchestratorOwnerAnswerHistoryEntry,
} from "./schema.js";

export function orchestratorDecisionPrompt({
  input,
}: {
  readonly input: OrchestratorDecisionInput;
}): string {
  return promptSections(
    section(
      "Role",
      "You are the orchestrator conductor working inside one TrailStep run. You own intent, sequencing and review outcomes. You never edit files and never review code yourself: every implementation, review and validation is delegated to bounded agent cells by dispatching them. Apply the project architecture charter as normative.",
    ),
    section("Owner request", input.request),
    section("Owner context", input.context),
    // The caller supplies the complete rendered markdown section (starting with
    // `## Project architecture`), so inject it verbatim rather than wrapping it
    // in a second heading.
    input.architecture,
    section(
      "Architecture discipline",
      [
        "The architecture section above is normative for this run; do not plan or dispatch work that contradicts its non-goals, guarantees or named boundaries.",
        "If the request appears to conflict with a charter ruling, either choose work that respects the ruling or ask the owner one direction-changing question; never silently ignore the charter.",
      ].join("\n"),
    ),
    // The caller supplies the complete rendered markdown section (starting with
    // `## Project verification contract`), so inject it verbatim after
    // Architecture discipline rather than wrapping it in a second heading.
    input.verification,
    section("Budget", renderBudget(input)),
    section("Profile catalog", renderProfiles(input.profiles)),
    section("Bounded history", renderHistory(input.history)),
    section(
      "Conductor rules",
      list([
        "Own intent, sequencing and outcomes; do not implement, edit files, review code or validate changes yourself. Every implementation, review and validation goes through dispatched agent cells.",
        "Choose profiles deliberately: exploration -> explorer; planning -> planner then plan-reviewer; implementation -> implementer; review -> reviewer; validation -> validator; general fallback only when no specific profile fits.",
        "Fan out independent tasks together in one dispatch so they run in parallel; keep each task bounded, concrete and independently verifiable.",
        "Blocked, cancelled and failed cell results are information for you, not silent success. Inspect every result and decide honestly what to do next.",
        "Apply the architecture charter as normative when choosing tasks and evaluating whether the work is finished.",
        "Ask the owner with ask_human only for genuinely direction-changing decisions; there are no fixed approval checkpoints. Include enough context in the question for a one-shot answer.",
        "Finish with done (status completed or blocked) and an honest summary once the request is satisfied or cannot proceed; include result when it helps the owner.",
        "No unsupported actions: only dispatch (1 or more tasks, at most the bounded fan-out limit), ask_human (one question) and done are valid. Do not spawn sub-orchestrators or save flows.",
        "The action budget is finite and durable. If the budget shown above is zero or the current action would leave no room to finish, return done now with the honest status instead of looping.",
      ]),
    ),
    section(
      "Output contract",
      [
        "Return exactly one structured action JSON object with `type` one of `dispatch`, `ask_human`, or `done`:",
        list([
          '{"type":"dispatch","tasks":[{"id":"plan-1","profile":"planner","task":"...","context":"...","worktree":false,"cwd":"..."}]}',
          '{"type":"ask_human","question":"..."}',
          '{"type":"done","status":"completed","summary":"...","result":"..."}',
        ]),
        "For dispatch, task ids must be non-empty and unique within the dispatch; profile must be one of the catalog ids; task must be non-empty; worktree and cwd are mutually exclusive.",
      ].join("\n"),
    ),
  );
}

function renderBudget(input: OrchestratorDecisionInput): string {
  const remaining = input.remainingActions;
  const lines = [
    `Actions taken: ${input.actionsTaken} of maxActions ${input.maxActions}. Remaining actions (including this decision): ${remaining}.`,
    `Dispatch rounds so far: ${input.dispatchRounds}; cells dispatched so far: ${input.dispatchedCells}.`,
  ];
  if (remaining <= 1) {
    lines.push(
      "Only the current action remains in the budget: finish with done now unless you are certain no further action is needed.",
    );
  } else {
    lines.push(
      "Each decision consumes one action; dispatch and owner answers return to this decision step if budget remains. Exceeding the budget fails the run with orchestrator_action_budget_exhausted.",
    );
  }
  return lines.join("\n");
}

function renderProfiles(profiles: readonly AgentCellProfile[]): string {
  if (profiles.length === 0) {
    return "No profiles are available.";
  }
  return profiles
    .map((profile) =>
      [
        `- ${profile.id} (${profile.readOnly ? "read-only" : "may edit"}; default mode ${profile.defaultMode}; maxTurns ${profile.defaultMaxTurns}; summarize ${String(profile.defaultSummarize)}): ${profile.description}`,
        `  Focus: ${profile.focus}`,
      ].join("\n"),
    )
    .join("\n");
}

function renderHistory(history: readonly OrchestratorHistoryEntry[]): string {
  if (history.length === 0) {
    return "No prior actions, dispatch results or owner answers.";
  }
  return history.map(renderHistoryEntry).join("\n\n");
}

function renderHistoryEntry(entry: OrchestratorHistoryEntry): string {
  switch (entry.kind) {
    case "action":
      return `Action ${entry.actionSequence}: ${renderAction(entry.action)}`;
    case "dispatch_result":
      return renderDispatchResult(entry);
    case "owner_answer":
      return renderOwnerAnswer(entry);
  }
}

function renderAction(action: OrchestratorAction): string {
  switch (action.type) {
    case "dispatch":
      return [
        "dispatch",
        ...action.tasks.map(
          (task) =>
            `  - task ${task.id} [profile ${task.profile}${task.worktree ? ", worktree" : ""}${task.cwd ? `, cwd ${task.cwd}` : ""}]: ${task.task}${task.context ? ` (context: ${task.context})` : ""}`,
        ),
      ].join("\n");
    case "ask_human":
      return `ask_human: ${action.question}`;
    case "done":
      return `done (${action.status}): ${action.summary}${action.result ? ` — result: ${action.result}` : ""}`;
  }
}

function renderDispatchResult(entry: OrchestratorDispatchHistoryEntry): string {
  if (entry.results.length === 0) {
    return `Dispatch ${entry.dispatchSequence} returned no cell results.`;
  }
  const lines = [`Dispatch ${entry.dispatchSequence} results (${entry.results.length} cell(s)):`];
  for (const result of entry.results) {
    lines.push(renderCellResult(result));
  }
  return lines.join("\n");
}

function renderCellResult(result: OrchestratorCellResult): string {
  const output = result.output;
  const summary = output?.summary ?? result.failure?.message ?? "";
  const parts = [
    `- task ${result.taskId} [profile ${result.profile}, branch ${result.branchId}] status ${result.outcome}: ${summary}`,
  ];
  if (output?.result) {
    parts.push(`  Result: ${output.result}`);
  }
  if (result.failure) {
    parts.push(
      `  Failure: ${result.failure.code ? `${result.failure.code}: ` : ""}${result.failure.message}`,
    );
  }
  if (output?.changedFiles && output.changedFiles.length > 0) {
    parts.push(`  Changed files: ${output.changedFiles.join(", ")}`);
  }
  if (output?.artifacts && output.artifacts.length > 0) {
    parts.push(
      `  Artifacts: ${output.artifacts
        .map((artifact) => `${artifact.name} (${artifact.path})`)
        .join(", ")}`,
    );
  }
  if (output?.worktreePath) {
    const cleanup = formatCleanup(output.worktreeCleanup);
    parts.push(
      `  Worktree: ${output.worktreePath}${output.worktreeBranch ? ` (branch ${output.worktreeBranch})` : ""}${cleanup ? `; cleanup ${cleanup}` : ""}`,
    );
  }
  if (output !== undefined) {
    parts.push(`  Turns: ${output.turns}; questions asked: ${output.questionsAsked}`);
  }
  return parts.join("\n");
}

function formatCleanup(
  cleanup:
    | NonNullable<NonNullable<OrchestratorCellResult["output"]>["worktreeCleanup"]>
    | undefined,
): string | undefined {
  if (cleanup === undefined) {
    return undefined;
  }
  const reason = cleanup.reason ? `: ${cleanup.reason}` : "";
  return `${cleanup.status} (${cleanup.requested})${reason}`;
}

function renderOwnerAnswer(entry: OrchestratorOwnerAnswerHistoryEntry): string {
  return `Owner answer after action ${entry.actionSequence}: question "${entry.question}" -> answer "${entry.answer}"`;
}
