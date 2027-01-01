import { list, promptSections, section } from "@trailstep/authoring";
import { type AgentCellProfile, observationGuidance } from "../../shared/agent-cell/agent-cell.js";
import { surfaceContractSection } from "../../shared/project-context/project-context.js";
import type { OrchestratorDecisionEvidenceSummary } from "./evidence.js";
import {
  clipOrchestratorText,
  type OrchestratorAction,
  type OrchestratorCellResult,
  type OrchestratorDecisionInput,
  type OrchestratorDispatchHistoryEntry,
  type OrchestratorGateRejectionHistoryEntry,
  type OrchestratorHistoryEntry,
  type OrchestratorOwnerAnswerHistoryEntry,
  type OrchestratorVerifyResultHistoryEntry,
  type OrchestratorWaiverAnswerHistoryEntry,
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
    // The caller supplies the rendered `## Project surface contract` section
    // only when a surface contract is declared; otherwise render the honest
    // no-surfaces notice so the conductor sees the surface state.
    input.validation ?? surfaceContractSection(undefined),
    section("Real-surface validation", observationGuidance("validator")),
    section("Verification evidence and done gate", renderGateSection(input.evidence)),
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
        "For user-facing changes when a product surface exists (declared in the surface contract or the verification contract's real-surface command), require a validator dispatch to launch, observe, drive, and validate that surface; never accept an implementer summary or unit-test-only claim as proof. This validator/real-surface requirement is prompt guidance: the structural done gate enforces only fresh reviewer evidence plus fresh runner verify evidence (or a fresh granted typed owner waiver), not a validator dispatch or surface observation, unless an owner decision later wires them into the gate.",
        "When dispatching implementer, reviewer, or validator cells after a change, forward the worktree path or cwd, changedFiles, artifact paths, and the required commands/evidence from prior results in the task or context; a validator or reviewer must work from the delivered change and recorded evidence, not from a summary alone.",
        "A surface that could not be observed must be reported honestly as an unobserved gap, never treated as passing; surface checks must state exact repro commands, seeds/sizes, and artifact paths.",
        "Ask the owner with ask_human only for genuinely direction-changing decisions; there are no fixed approval checkpoints. Include enough context in the question for a one-shot answer. Plain ask_human opens a { answer: string } wait; add waiver: true to request a typed owner waiver whose answer must be { approve: boolean, reason: non-empty string }.",
        "Finish with done (status completed or blocked) and an honest summary once the request is satisfied or cannot proceed; include result when it helps the owner. A done completed action is structurally gated: it is accepted only with fresh passing reviewer evidence AND fresh passing runner verify evidence, or a fresh granted typed owner waiver. A rejected done is not success; it still counts as an action, records a gate_rejection entry naming the reasons, and returns to this decision with feedback.",
        'Run deterministic project verification with {"type":"verify","keys":[...],"cwd":"..."}: keys are 1 to 5 distinct deterministic command names declared in the project verification contract, run in order without an agent or model call, and recorded as runner-provenance checks. Writing keys such as generatedSync are excluded from verify and rejected as excluded_verify_keys; generatedSync remains a documented regenerate command outside verification. Empty, blank, duplicate, excluded or unknown keys, a blank cwd, or a run without a loaded deterministic contract command fail closed.',
        "The verification evidence summary above is authoritative for gate-relevant state even when the bounded history has clipped earlier entries; use it to report the actual evidence state (last change, fresh reviewer evidence, fresh runner verify evidence, waiver status and gate reasons).",
        "No unsupported actions: only dispatch (1 or more tasks, at most the bounded fan-out limit), ask_human (one question, optional waiver: true), verify, and done are valid. Do not spawn sub-orchestrators or save flows.",
        "The action budget is finite and durable. If the budget shown above is zero or the current action would leave no room to finish, return done now with the honest status instead of looping.",
      ]),
    ),
    section(
      "Output contract",
      [
        "Return exactly one structured action JSON object with `type` one of `dispatch`, `ask_human`, `verify`, or `done`:",
        list([
          '{"type":"dispatch","tasks":[{"id":"plan-1","profile":"planner","task":"...","context":"...","worktree":false,"cwd":"..."}]}',
          '{"type":"ask_human","question":"..."}',
          '{"type":"ask_human","question":"...","waiver":true}',
          '{"type":"verify","keys":["focusedTests"],"cwd":"..."}',
          '{"type":"done","status":"completed","summary":"...","result":"..."}',
        ]),
        "For dispatch, task ids must be non-empty and unique within the dispatch; profile must be one of the catalog ids; task must be non-empty; worktree and cwd are mutually exclusive.",
        'A waiver ask_human wait answer is typed: return {"approve":true|false,"reason":"non-empty reason"}; a denied waiver reason is recorded as owner guidance and does not satisfy the gate.',
      ].join("\n"),
    ),
  );
}

function renderGateSection(evidence: OrchestratorDecisionEvidenceSummary): string {
  return [
    renderEvidenceSummary(evidence),
    "Gate rules: `done` with status completed is allowed only when the durable evidence proves fresh passing reviewer AND fresh passing runner verify evidence, or a fresh granted typed owner waiver. `done` with status blocked is always allowed without evidence.",
    "Freshness rule: lastChangeSequence is the latest action containing an implementer-profile result (any outcome) or any cell result with non-empty changedFiles; only evidence at an action sequence greater than lastChangeSequence is fresh, and earlier reviewer/verify/waiver evidence becomes stale after a later change.",
    "Reviewer proof: every fresh reviewer-profile result must have outcome completed, output status completed, an explicit findings array (missing findings fails), and zero blocking findings; advisory findings are allowed.",
    "Verify proof: every fresh verify entry must have non-empty valid keys containing no excluded writing key (generatedSync), allPassed true, and at least one passing runner-provenance check. Failed, timed-out, vacuous or skipped commands, empty or invalid keys, excluded writing keys (verify_excluded_key, even when allPassed is true, including legacy persisted entries), and cell-provenance checks never satisfy the gate; use the verify action to produce deterministic runner evidence.",
    "Structural gate boundary: the done gate enforces fresh reviewer evidence and fresh runner verify evidence only (or a fresh granted typed owner waiver). Validator dispatch and real-surface observation remain prompt guidance, not a structural gate basis, unless an owner decision later wires them in.",
    'Typed owner waiver: ask_human with {"type":"ask_human","question":"...","waiver":true} opens the owner-answer wait with typed shape {"approve":boolean,"reason":"non-empty string"}. A fresh grant (approve true with non-empty reason) satisfies the gate; a denial is recorded as owner guidance and returns to decide without waiving; blank/whitespace or wrong-shape answers fail closed with orchestrator_owner_waiver_answer_invalid (wrong wait answer shape is rejected earlier by wait schema validation).',
    "A rejected done completed is not success: it records a durable gate_rejection entry and history feedback naming the reasons, keeps the action counted, and returns to this decision. Continue with a reviewer dispatch, verify action, waiver ask_human, or finish done blocked.",
    "The evidence summary above is time-scoped strictly before this action sequence and remains authoritative for reporting actual evidence state after the bounded history clips earlier entries.",
  ].join("\n");
}

function renderEvidenceSummary(evidence: OrchestratorDecisionEvidenceSummary): string {
  const lines = [
    `Evidence entries recorded for this decision: ${evidence.evidenceCount}.`,
    `Last change action sequence: ${evidence.lastChangeSequence}.`,
    `Reviewer evidence: ${evidence.reviewer.status} (fresh reviewer results: ${evidence.reviewer.freshCount}, blocking findings: ${evidence.reviewer.blockingFindings}, advisory findings: ${evidence.reviewer.advisoryFindings}${evidence.reviewer.actionSequences.length > 0 ? `, actions: ${evidence.reviewer.actionSequences.join(", ")}` : ""}).`,
    `Runner verify evidence: ${evidence.verify.status} (fresh verify actions: ${evidence.verify.freshCount}, latest allPassed: ${evidence.verify.latestAllPassed === null ? "none" : String(evidence.verify.latestAllPassed)}${evidence.verify.actionSequences.length > 0 ? `, actions: ${evidence.verify.actionSequences.join(", ")}` : ""}).`,
    `Owner waiver: ${evidence.waiver.status}${evidence.waiver.actionSequence === undefined ? "" : ` at action ${evidence.waiver.actionSequence}`}${evidence.waiver.reason === undefined ? "" : ` (${clipOrchestratorText(evidence.waiver.reason, 300)})`}.`,
    `Done gate: ${evidence.gate.satisfied ? "satisfied" : "not satisfied"}${evidence.gate.basis === null ? "" : ` (basis: ${evidence.gate.basis})`}${evidence.gate.reasons.length > 0 ? `; reasons: ${evidence.gate.reasons.join(", ")}` : ""}.`,
  ];
  if (evidence.lastGateRejection !== null) {
    lines.push(
      `Last rejected done: action ${evidence.lastGateRejection.actionSequence} (${evidence.lastGateRejection.reasons.join(", ")}).`,
    );
  }
  return lines.join("\n");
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
    case "verify_result":
      return renderVerifyResult(entry);
    case "owner_answer":
      return renderOwnerAnswer(entry);
    case "waiver_answer":
      return renderWaiverAnswer(entry);
    case "gate_rejection":
      return renderGateRejection(entry);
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
      return `${action.waiver === true ? "ask_human (waiver)" : "ask_human"}: ${action.question}`;
    case "verify":
      return `verify keys [${action.keys.join(", ")}]${action.cwd ? ` in ${action.cwd}` : ""}`;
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
  if (output?.findings !== undefined) {
    const blocking = output.findings.filter((finding) => finding.severity === "blocking").length;
    const advisory = output.findings.filter((finding) => finding.severity === "advisory").length;
    parts.push(
      `  Findings: ${output.findings.length} (blocking: ${blocking}, advisory: ${advisory})`,
    );
  }
  if (output?.checks !== undefined) {
    const passed = output.checks.filter((check) => check.passed).length;
    const runner = output.checks.filter((check) => check.provenance === "runner").length;
    parts.push(
      `  Checks: ${output.checks.length} (${passed} passed; ${runner} runner, ${output.checks.length - runner} cell)`,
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

function renderVerifyResult(entry: OrchestratorVerifyResultHistoryEntry): string {
  const passed = entry.checks.filter((check) => check.passed).length;
  const lines = [
    `Verify action ${entry.actionSequence} keys [${entry.keys.join(", ")}]: allPassed=${String(entry.allPassed)}; ${passed}/${entry.checks.length} check(s) passed.`,
  ];
  for (const check of entry.checks) {
    const excerpt = check.outputExcerpt
      ? ` — ${clipOrchestratorText(check.outputExcerpt, 300)}`
      : "";
    lines.push(
      `  - ${check.command} [${check.provenance}]: ${check.passed ? "passed" : "failed"}${excerpt}`,
    );
  }
  return lines.join("\n");
}

function renderOwnerAnswer(entry: OrchestratorOwnerAnswerHistoryEntry): string {
  return `Owner answer after action ${entry.actionSequence}: question "${entry.question}" -> answer "${entry.answer}"`;
}

function renderWaiverAnswer(entry: OrchestratorWaiverAnswerHistoryEntry): string {
  return `Owner waiver answer after action ${entry.actionSequence}: question "${entry.question}" -> approve=${String(entry.approve)}; reason "${entry.reason}"`;
}

function renderGateRejection(entry: OrchestratorGateRejectionHistoryEntry): string {
  return `Done rejected after action ${entry.actionSequence}: ${entry.summary}`;
}
