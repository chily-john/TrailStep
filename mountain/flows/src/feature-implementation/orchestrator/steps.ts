import { resolve } from "node:path";
import {
  type ContinuationResult,
  done,
  fail,
  parallel,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";
import { agentCell } from "../../shared/agent-cell/agent-cell.js";
import {
  createWaiverEvidenceEntry,
  parseOwnerWaiverAnswer,
  validateOrchestratorAction,
} from "./action-validation.js";
import {
  actionBudgetExhaustedFailure,
  asRecord,
  boundActionForHistory,
  buildCellInput,
  createGateRejectionEvidenceEntry,
  describeAction,
  dispatchEvidenceEntry,
  mapCellResult,
  orchestratorTerminalMessage,
  prepareDispatchTasks,
} from "./cell-mapping.js";
import {
  evaluateOrchestratorDoneGate,
  readOrchestratorEvidence,
  recordOrchestratorEvidence,
} from "./evidence.js";
import { orchestratorDecisionPrompt } from "./prompts.js";
import {
  appendOrchestratorHistory,
  buildOrchestratorDecisionInput,
  clipOrchestratorText,
  normalizeOrchestratorInput,
  ORCHESTRATOR_FAILURE_CODES,
  ORCHESTRATOR_WAIT_ID,
  type OrchestratorAction,
  type OrchestratorActionHistoryEntry,
  type OrchestratorAskHumanStepInput,
  type OrchestratorDecisionInput,
  type OrchestratorDispatchStepInput,
  type OrchestratorGateRejectionHistoryEntry,
  type OrchestratorInput,
  type OrchestratorOutput,
  type OrchestratorOwnerAnswerHistoryEntry,
  type OrchestratorProgress,
  type OrchestratorRunConfig,
  type OrchestratorVerifyStepInput,
  type OrchestratorWaiverAnswerHistoryEntry,
  orchestratorActionShape,
  orchestratorOwnerAnswerShape,
  orchestratorWaiverAnswerShape,
} from "./schema.js";
import {
  executeOrchestratorVerification,
  readResolvedProjectContracts,
} from "./verification-step.js";

export function loadCharterStep(
  input: OrchestratorInput,
): ReturnType<typeof loadCharterStepFactory> {
  return loadCharterStepFactory(input);
}

const loadCharterStepFactory = step({
  id: "load-charter",
  title: "Load project architecture charter",
})
  .display(
    ({ input }) =>
      `Loading project architecture charter for orchestrator request: ${clipOrchestratorText(
        (input as OrchestratorInput).request ?? "",
        120,
      )}`,
  )
  .do(async (input: OrchestratorInput): Promise<ContinuationResult> => {
    const normalized = normalizeOrchestratorInput(input);
    if (!normalized.ok) {
      return fail(normalized.failure);
    }

    // The single snapshot preserves failure precedence (architecture >
    // verification > surface) and replay validates only persisted state.
    const contracts = await readResolvedProjectContracts();
    if (!contracts.ok) {
      return fail(contracts.failure);
    }
    const contractsState = contracts.state;
    const verificationSnapshot = contractsState.snapshot.verification;
    if (!verificationSnapshot.ok) {
      return fail(verificationSnapshot.failure);
    }
    const surfaceSnapshot = contractsState.snapshot.surface;
    const run: OrchestratorRunConfig = {
      request: normalized.run.request,
      ...(normalized.run.context === undefined ? {} : { context: normalized.run.context }),
      maxActions: normalized.run.maxActions,
      architecture: contractsState.sections.architecture ?? "",
      verification: contractsState.sections.verification,
      ...(surfaceSnapshot.ok && surfaceSnapshot.present
        ? { validation: contractsState.sections.surface }
        : {}),
      verificationContract: verificationSnapshot.contract,
    };
    const progress: OrchestratorProgress = {
      actionsTaken: 0,
      dispatchRounds: 0,
      dispatchedCells: 0,
      history: [],
    };
    const evidenceStore = await readOrchestratorEvidence();
    return decideStep(buildOrchestratorDecisionInput(run, progress, evidenceStore));
  });

const decideStep: StepFactory<OrchestratorDecisionInput, OrchestratorAction> = step({
  id: "decide",
  title: "Decide next orchestration action",
})
  .display(({ input }) => {
    const decisionInput = input as OrchestratorDecisionInput;
    return `Deciding orchestrator action (${decisionInput.remainingActions} of ${decisionInput.maxActions} action(s) remaining)`;
  })
  .prompt<OrchestratorDecisionInput, OrchestratorAction>(orchestratorDecisionPrompt, {
    agent: "orchestrator",
    mode: "working",
    output: orchestratorActionShape,
  })
  .display(({ output }) => describeAction(output as OrchestratorAction))
  .do(async (rawAction, input): Promise<ContinuationResult> => {
    const decisionInput = input as OrchestratorDecisionInput;
    const actionSequence = decisionInput.actionsTaken + 1;
    if (actionSequence > decisionInput.maxActions) {
      return fail(
        actionBudgetExhaustedFailure(
          decisionInput.maxActions,
          decisionInput.actionsTaken,
          (rawAction as OrchestratorAction).type,
        ),
      );
    }

    const validated = validateOrchestratorAction(rawAction as OrchestratorAction, {
      verificationContract: decisionInput.verificationContract,
    });
    if (!validated.ok) {
      return fail({
        ...validated.failure,
        details: { ...validated.failure.details, actionSequence },
      });
    }
    const action = validated.action;
    const run = runConfigFromDecision(decisionInput);
    const actionEntry: OrchestratorActionHistoryEntry = {
      kind: "action",
      actionSequence,
      action: boundActionForHistory(action),
    };
    const progress: OrchestratorProgress = {
      actionsTaken: actionSequence,
      dispatchRounds: decisionInput.dispatchRounds,
      dispatchedCells: decisionInput.dispatchedCells,
      history: appendOrchestratorHistory(decisionInput.history, actionEntry),
    };

    if (action.type === "dispatch") {
      const dispatchSequence = decisionInput.dispatchRounds + 1;
      return dispatchStep({
        run,
        progress,
        actionSequence,
        dispatchSequence,
        tasks: prepareDispatchTasks(action.tasks, dispatchSequence, state.id),
      });
    }

    if (action.type === "ask_human") {
      return askHumanStep({
        run,
        progress,
        actionSequence,
        question: action.question,
        ...(action.waiver === true ? { waiver: true } : {}),
      });
    }

    if (action.type === "verify") {
      const baseCwd = state.projectCwd ?? state.executionCwd;
      const cwd =
        action.cwd === undefined
          ? baseCwd
          : baseCwd === undefined
            ? action.cwd
            : resolve(baseCwd, action.cwd);
      if (cwd === undefined || cwd.trim().length === 0) {
        return fail({
          code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
          message:
            "orchestrator decision returned an invalid action: verify requires an available cwd (pass cwd or run in a project directory).",
          details: { reason: "verify_cwd_unavailable", actionSequence, keys: action.keys },
        });
      }
      return verifyStep({
        run,
        progress,
        actionSequence,
        keys: action.keys,
        cwd,
      });
    }

    if (action.status === "completed") {
      const store = await readOrchestratorEvidence();
      const verdict = evaluateOrchestratorDoneGate(store, actionSequence);
      if (!verdict.satisfied) {
        const { entry, summary } = createGateRejectionEvidenceEntry(actionSequence, verdict);
        const updatedStore = await recordOrchestratorEvidence(entry);
        const rejectionEntry: OrchestratorGateRejectionHistoryEntry = {
          kind: "gate_rejection",
          actionSequence: entry.actionSequence,
          reasons: entry.reasons,
          lastChangeSequence: entry.lastChangeSequence,
          summary,
        };
        const rejectedProgress: OrchestratorProgress = {
          actionsTaken: actionSequence,
          dispatchRounds: decisionInput.dispatchRounds,
          dispatchedCells: decisionInput.dispatchedCells,
          history: appendOrchestratorHistory(progress.history, rejectionEntry),
        };
        if (rejectedProgress.actionsTaken >= decisionInput.maxActions) {
          return fail(
            actionBudgetExhaustedFailure(
              decisionInput.maxActions,
              rejectedProgress.actionsTaken,
              "done",
            ),
          );
        }
        return decideStep(buildOrchestratorDecisionInput(run, rejectedProgress, updatedStore));
      }
    }

    const output: OrchestratorOutput = {
      status: action.status,
      summary: action.summary,
      ...(action.result === undefined ? {} : { result: action.result }),
      actionsTaken: actionSequence,
      dispatchRounds: decisionInput.dispatchRounds,
      dispatchedCells: decisionInput.dispatchedCells,
    };
    return done(output, { message: orchestratorTerminalMessage(output) });
  });

const dispatchStep: StepFactory<OrchestratorDispatchStepInput, OrchestratorDispatchStepInput> =
  step({
    id: "dispatch",
    title: "Dispatch agent cells",
  })
    .display(({ input }) => {
      const dispatchInput = input as OrchestratorDispatchStepInput;
      return `Dispatching ${dispatchInput.tasks.length} agent cell(s) for dispatch round ${dispatchInput.dispatchSequence}`;
    })
    .do(async (input: OrchestratorDispatchStepInput): Promise<ContinuationResult> => {
      const nodes = input.tasks.map((task) =>
        agentCell(buildCellInput(input.run, task), { branchId: task.branchId }),
      );

      const recordAndContinue = async (
        settlements: ReadonlyMap<string, unknown>,
      ): Promise<ContinuationResult> => {
        const results = input.tasks.map((task) =>
          mapCellResult(task, settlements.get(task.branchId)),
        );
        const updatedStore = await recordOrchestratorEvidence(
          dispatchEvidenceEntry(input.actionSequence, input.dispatchSequence, results),
        );
        const progress: OrchestratorProgress = {
          actionsTaken: input.progress.actionsTaken,
          dispatchRounds: input.dispatchSequence,
          dispatchedCells: input.progress.dispatchedCells + input.tasks.length,
          history: appendOrchestratorHistory(input.progress.history, {
            kind: "dispatch_result",
            actionSequence: input.actionSequence,
            dispatchSequence: input.dispatchSequence,
            results,
          }),
        };
        if (progress.actionsTaken >= input.run.maxActions) {
          return fail(
            actionBudgetExhaustedFailure(input.run.maxActions, progress.actionsTaken, "dispatch"),
          );
        }
        return decideStep(buildOrchestratorDecisionInput(input.run, progress, updatedStore));
      };

      // A single task is still one agentCell invocation; it stays inside a
      // one-branch `parallel` with `all-settled` so its explicit `branchId` gives
      // the cell an isolated branch and the join survives resume replay (a bare
      // workflow invocation node returned from a step is not reconstructable by
      // completed-history replay).
      return parallel(nodes, { failurePolicy: "all-settled" }).post(async (joined) => {
        const branches = asRecord(asRecord(joined)?.branches) ?? {};
        const settlements = new Map(
          input.tasks.map((task) => [task.branchId, branches[task.branchId]]),
        );
        return await recordAndContinue(settlements);
      });
    });

const verifyStep: StepFactory<OrchestratorVerifyStepInput, OrchestratorVerifyStepInput> = step({
  id: "verify",
  title: "Run deterministic verification",
})
  .display(
    ({ input }) =>
      `Running deterministic verification keys: ${(input as OrchestratorVerifyStepInput).keys.join(", ")}`,
  )
  .do(async (input: OrchestratorVerifyStepInput): Promise<ContinuationResult> => {
    const executed = await executeOrchestratorVerification({
      actionSequence: input.actionSequence,
      keys: input.keys,
      cwd: input.cwd,
      contract: input.run.verificationContract,
    });
    if (!executed.ok) {
      return fail(executed.failure);
    }
    const progress: OrchestratorProgress = {
      actionsTaken: input.progress.actionsTaken,
      dispatchRounds: input.progress.dispatchRounds,
      dispatchedCells: input.progress.dispatchedCells,
      history: appendOrchestratorHistory(input.progress.history, {
        kind: "verify_result",
        actionSequence: input.actionSequence,
        keys: executed.entry.keys,
        allPassed: executed.entry.allPassed,
        checks: executed.entry.checks,
      }),
    };
    if (progress.actionsTaken >= input.run.maxActions) {
      return fail(
        actionBudgetExhaustedFailure(input.run.maxActions, progress.actionsTaken, "verify"),
      );
    }
    return decideStep(buildOrchestratorDecisionInput(input.run, progress, executed.store));
  });

const askHumanStep: StepFactory<OrchestratorAskHumanStepInput, OrchestratorAskHumanStepInput> =
  step({
    id: "ask-human",
    title: "Ask the owner",
  })
    .display(
      ({ input }) => `Waiting for owner: ${(input as OrchestratorAskHumanStepInput).question}`,
    )
    .wait(({ input }) => ({
      id: ORCHESTRATOR_WAIT_ID,
      kind: "input" as const,
      message: (input as OrchestratorAskHumanStepInput).question,
      output:
        (input as OrchestratorAskHumanStepInput).waiver === true
          ? orchestratorWaiverAnswerShape
          : orchestratorOwnerAnswerShape,
    }))
    .do(async (context, input): Promise<ContinuationResult> => {
      const waitContext = context as unknown as OrchestratorAskHumanStepInput & {
        readonly waits?: Readonly<Record<string, unknown>>;
      };
      const rawAnswer = waitContext.waits?.[ORCHESTRATOR_WAIT_ID];
      if (input.waiver === true) {
        const parsed = parseOwnerWaiverAnswer(rawAnswer);
        if (!parsed.ok) {
          return fail({
            ...parsed.failure,
            details: {
              actionSequence: input.actionSequence,
              question: input.question,
              received: rawAnswer ?? null,
            },
          });
        }
        const waiverEntry = createWaiverEvidenceEntry({
          actionSequence: input.actionSequence,
          question: input.question,
          approve: parsed.approve,
          reason: parsed.reason,
        });
        const updatedStore = await recordOrchestratorEvidence(waiverEntry);
        const waiverAnswerEntry: OrchestratorWaiverAnswerHistoryEntry = {
          kind: "waiver_answer",
          actionSequence: input.actionSequence,
          question: clipOrchestratorText(input.question),
          approve: parsed.approve,
          reason: clipOrchestratorText(parsed.reason),
        };
        const progress: OrchestratorProgress = {
          actionsTaken: input.progress.actionsTaken,
          dispatchRounds: input.progress.dispatchRounds,
          dispatchedCells: input.progress.dispatchedCells,
          history: appendOrchestratorHistory(input.progress.history, waiverAnswerEntry),
        };
        if (progress.actionsTaken >= input.run.maxActions) {
          return fail(
            actionBudgetExhaustedFailure(input.run.maxActions, progress.actionsTaken, "ask_human"),
          );
        }
        return decideStep(buildOrchestratorDecisionInput(input.run, progress, updatedStore));
      }
      const answerRecord = asRecord(rawAnswer);
      const answer =
        typeof answerRecord?.answer === "string" ? answerRecord.answer.trim() : undefined;
      if (answer === undefined || answer.length === 0) {
        return fail({
          code: ORCHESTRATOR_FAILURE_CODES.ownerAnswerMissing,
          message:
            "The orchestrator owner wait resumed without a non-empty { answer: string } response.",
          details: {
            actionSequence: input.actionSequence,
            question: input.question,
            received: rawAnswer ?? null,
          },
        });
      }

      const answerEntry: OrchestratorOwnerAnswerHistoryEntry = {
        kind: "owner_answer",
        actionSequence: input.actionSequence,
        question: clipOrchestratorText(input.question),
        answer: clipOrchestratorText(answer),
      };
      const progress: OrchestratorProgress = {
        actionsTaken: input.progress.actionsTaken,
        dispatchRounds: input.progress.dispatchRounds,
        dispatchedCells: input.progress.dispatchedCells,
        history: appendOrchestratorHistory(input.progress.history, answerEntry),
      };
      if (progress.actionsTaken >= input.run.maxActions) {
        return fail(
          actionBudgetExhaustedFailure(input.run.maxActions, progress.actionsTaken, "ask_human"),
        );
      }
      const evidenceStore = await readOrchestratorEvidence();
      return decideStep(buildOrchestratorDecisionInput(input.run, progress, evidenceStore));
    });

function runConfigFromDecision(input: OrchestratorDecisionInput): OrchestratorRunConfig {
  return {
    request: input.request,
    ...(input.context === undefined ? {} : { context: input.context }),
    maxActions: input.maxActions,
    architecture: input.architecture,
    verification: input.verification,
    ...(input.validation === undefined ? {} : { validation: input.validation }),
    verificationContract: input.verificationContract,
  };
}
