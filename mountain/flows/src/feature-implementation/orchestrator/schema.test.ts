import { describe, expect, it } from "vitest";

import { AGENT_CELL_PROFILES } from "../../shared/agent-cell/agent-cell.js";
import {
  type ResolvedVerificationContract,
  verificationContractSection,
} from "../../shared/verification-contract/verification-contract.js";
import { validateOrchestratorAction } from "./action-validation.js";
import { EMPTY_ORCHESTRATOR_EVIDENCE } from "./evidence.js";
import {
  appendOrchestratorHistory,
  buildOrchestratorDecisionInput,
  clipOrchestratorText,
  DEFAULT_ORCHESTRATOR_MAX_ACTIONS,
  MAX_ORCHESTRATOR_DISPATCH_TASKS,
  normalizeOrchestratorInput,
  ORCHESTRATOR_FAILURE_CODES,
  ORCHESTRATOR_HISTORY_LIMIT,
  ORCHESTRATOR_HISTORY_TEXT_LIMIT,
  type OrchestratorActionHistoryEntry,
  type OrchestratorGateRejectionHistoryEntry,
  type OrchestratorRunConfig,
  type OrchestratorWaiverAnswerHistoryEntry,
  orchestratorActionShape,
  orchestratorInputShape,
  orchestratorOutputShape,
  orchestratorOwnerAnswerShape,
  orchestratorWaiverAnswerShape,
} from "./schema.js";

const profileIds = Object.keys(AGENT_CELL_PROFILES);

describe("orchestrator input contract", () => {
  it("requires a request and accepts optional context and positive maxActions", () => {
    expect(orchestratorInputShape.diagnostics({ request: "Implement the feature." })).toEqual([]);
    expect(
      orchestratorInputShape.diagnostics({
        request: "Implement the feature.",
        context: "Owner prefers a small change.",
        maxActions: 4,
      }),
    ).toEqual([]);
    expect(orchestratorInputShape.diagnostics({})).not.toEqual([]);
    expect(orchestratorInputShape.diagnostics({ request: 42 })).not.toEqual([]);
    expect(orchestratorInputShape.diagnostics({ request: "Do work", maxActions: 0 })).not.toEqual(
      [],
    );
    expect(orchestratorInputShape.diagnostics({ request: "Do work", maxActions: 1.5 })).not.toEqual(
      [],
    );
  });

  it("normalizes the default budget and rejects invalid request/budget explicitly", () => {
    const schema = orchestratorInputShape.jsonSchema as {
      readonly properties?: Record<string, unknown>;
      readonly required?: readonly string[];
    };
    expect(schema.required).toEqual(["request"]);
    expect(schema.properties?.maxActions).toMatchObject({
      default: DEFAULT_ORCHESTRATOR_MAX_ACTIONS,
    });
    expect(normalizeOrchestratorInput({ request: "  Do work  " })).toEqual({
      ok: true,
      run: { request: "Do work", maxActions: DEFAULT_ORCHESTRATOR_MAX_ACTIONS },
    });
    expect(normalizeOrchestratorInput({ request: "Do work" })).toEqual({
      ok: true,
      run: { request: "Do work", maxActions: 16 },
    });
    expect(normalizeOrchestratorInput({ request: "   " })).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.invalidRequest },
    });
    expect(normalizeOrchestratorInput({ request: "Do work", maxActions: 1.5 })).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.invalidMaxActions },
    });
  });
});

describe("orchestrator action contract", () => {
  it("accepts dispatch, ask_human and done with every catalog profile", () => {
    for (const profile of profileIds) {
      expect(
        orchestratorActionShape.diagnostics({
          type: "dispatch",
          tasks: [{ id: "task-1", profile, task: `Run ${profile}` }],
        }),
        `profile ${profile}`,
      ).toEqual([]);
    }
    expect(
      orchestratorActionShape.diagnostics({ type: "ask_human", question: "Which API shape?" }),
    ).toEqual([]);
    expect(
      orchestratorActionShape.diagnostics({
        type: "ask_human",
        question: "Ship without verification?",
        waiver: true,
      }),
    ).toEqual([]);
    expect(
      orchestratorActionShape.diagnostics({
        type: "done",
        status: "completed",
        summary: "Finished.",
        result: "Evidence.",
      }),
    ).toEqual([]);
  });

  it("rejects unsupported actions and unknown profiles", () => {
    expect(
      orchestratorActionShape.diagnostics({ type: "spawn_sub_orchestrator" }).length,
    ).toBeGreaterThan(0);
    expect(
      orchestratorActionShape.diagnostics({
        type: "dispatch",
        tasks: [{ id: "task-1", profile: "not-a-profile", task: "Do work" }],
      }).length,
    ).toBeGreaterThan(0);
  });

  it("validates dispatch uniqueness, fan-out bound, profile catalog and cwd/worktree exclusion", () => {
    expect(
      validateOrchestratorAction({
        type: "dispatch",
        tasks: [
          { id: "duplicate", profile: "implementer", task: "One" },
          { id: "duplicate", profile: "reviewer", task: "Two" },
        ],
      }),
    ).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });

    const tooMany = Array.from({ length: MAX_ORCHESTRATOR_DISPATCH_TASKS + 1 }, (_, index) => ({
      id: `task-${index + 1}`,
      profile: "explorer" as const,
      task: "Map files",
    }));
    expect(validateOrchestratorAction({ type: "dispatch", tasks: tooMany })).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });

    expect(
      validateOrchestratorAction({
        type: "dispatch",
        tasks: [
          {
            id: "task-1",
            profile: "implementer",
            task: "Change files",
            worktree: true,
            cwd: ".trailstep/worktrees/oops",
          },
        ],
      }),
    ).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });

    expect(
      validateOrchestratorAction({
        type: "dispatch",
        tasks: [{ id: "task-1", profile: "not-a-profile" as never, task: "Do work" }],
      }),
    ).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });

    expect(validateOrchestratorAction({ type: "ask_human", question: "  " })).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });
    expect(
      validateOrchestratorAction({ type: "done", status: "completed", summary: "  " }),
    ).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });
  });

  it("normalizes a valid dispatch action while preserving task identity", () => {
    const result = validateOrchestratorAction({
      type: "dispatch",
      tasks: [
        {
          id: " task-a ",
          profile: "planner",
          task: " Draft the plan ",
          context: " Scope ",
        },
      ],
    });
    expect(result).toEqual({
      ok: true,
      action: {
        type: "dispatch",
        tasks: [
          {
            id: "task-a",
            profile: "planner",
            task: "Draft the plan",
            context: "Scope",
          },
        ],
      },
    });
  });
});

describe("orchestrator verification fields and required-only input template", () => {
  it("keeps required at [request], adds no input verification override or default, and validates the required-only template", () => {
    const schema = orchestratorInputShape.jsonSchema as {
      readonly properties?: Record<string, unknown>;
      readonly required?: readonly string[];
    };
    expect(schema.required).toEqual(["request"]);
    expect(schema.properties?.verification).toBeUndefined();
    expect(orchestratorInputShape.diagnostics({ request: "" })).toEqual([]);
    const template = { request: "" };
    expect(Object.hasOwn(template, "verification")).toBe(false);
    expect(orchestratorInputShape.diagnostics(template)).toEqual([]);
  });

  it("builds a decision input preserving verification and the resolved contract", () => {
    const verificationContract: ResolvedVerificationContract = {
      schemaVersion: 1,
      source: "file",
      commands: {
        edit: "pnpm lint",
        focusedTests: "pnpm test",
        fullGate: "pnpm verify",
        realSurface: "pnpm build",
        generatedSync: "pnpm arch:check --check",
      },
    };
    const verification = verificationContractSection(verificationContract);
    const run: OrchestratorRunConfig = {
      request: "Do the work.",
      maxActions: 3,
      architecture: "## Project architecture",
      verification,
      verificationContract,
    };
    const input = buildOrchestratorDecisionInput(
      run,
      {
        actionsTaken: 0,
        dispatchRounds: 0,
        dispatchedCells: 0,
        history: [],
      },
      EMPTY_ORCHESTRATOR_EVIDENCE,
    );

    expect(input.verification).toBe(verification);
    expect(input.verificationContract).toEqual(verificationContract);
    expect(input.architecture).toBe(run.architecture);
  });
});

describe("orchestrator history bounds", () => {
  it("keeps only the most recent bounded history entries and clips long text", () => {
    let history: readonly OrchestratorActionHistoryEntry[] = [];
    for (let index = 1; index <= ORCHESTRATOR_HISTORY_LIMIT + 4; index += 1) {
      history = appendOrchestratorHistory(history, {
        kind: "action",
        actionSequence: index,
        action: { type: "done", status: "completed", summary: `Summary ${index}` },
      }) as readonly OrchestratorActionHistoryEntry[];
    }

    expect(history).toHaveLength(ORCHESTRATOR_HISTORY_LIMIT);
    expect(history[0]?.actionSequence).toBe(5);
    expect(history.at(-1)?.actionSequence).toBe(ORCHESTRATOR_HISTORY_LIMIT + 4);

    const clipped = clipOrchestratorText("x".repeat(ORCHESTRATOR_HISTORY_TEXT_LIMIT + 10));
    expect(clipped.length).toBeLessThan(ORCHESTRATOR_HISTORY_TEXT_LIMIT + 20);
    expect(clipped).toContain("truncated");
    expect(clipOrchestratorText("short")).toBe("short");
  });
});

describe("orchestrator output and owner answer shapes", () => {
  it("requires typed done output and the owner answer object", () => {
    expect(
      orchestratorOutputShape.diagnostics({
        status: "completed",
        summary: "Done.",
        actionsTaken: 3,
        dispatchRounds: 1,
        dispatchedCells: 2,
      }),
    ).toEqual([]);
    expect(orchestratorOutputShape.diagnostics({ status: "completed" })).not.toEqual([]);
    expect(orchestratorOwnerAnswerShape.diagnostics({ answer: "Use CSV." })).toEqual([]);
    expect(orchestratorOwnerAnswerShape.diagnostics({})).not.toEqual([]);
    expect(orchestratorOwnerAnswerShape.diagnostics({ answer: 42 })).not.toEqual([]);
    expect(
      orchestratorWaiverAnswerShape.diagnostics({ approve: true, reason: "Ship it." }),
    ).toEqual([]);
    expect(orchestratorWaiverAnswerShape.diagnostics({ approve: true })).not.toEqual([]);
    expect(
      orchestratorWaiverAnswerShape.diagnostics({ approve: true, reason: "x", extra: 1 }),
    ).not.toEqual([]);
  });

  it("appends waiver_answer and gate_rejection history entries within the same bounded history", () => {
    const waiver: OrchestratorWaiverAnswerHistoryEntry = {
      kind: "waiver_answer",
      actionSequence: 2,
      question: "Ship?",
      approve: true,
      reason: "Owner accepts the risk.",
    };
    const rejection: OrchestratorGateRejectionHistoryEntry = {
      kind: "gate_rejection",
      actionSequence: 3,
      reasons: ["reviewer_missing", "verify_missing"],
      lastChangeSequence: 1,
      summary: "Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    };
    const history = appendOrchestratorHistory(appendOrchestratorHistory([], waiver), rejection);
    expect(history).toEqual([waiver, rejection]);

    const excludedRejection: OrchestratorGateRejectionHistoryEntry = {
      kind: "gate_rejection",
      actionSequence: 4,
      reasons: ["verify_excluded_key"],
      lastChangeSequence: 1,
      summary: "Rejected done completed: verify_excluded_key; last change sequence 1.",
    };
    expect(appendOrchestratorHistory(history, excludedRejection)).toEqual([
      waiver,
      rejection,
      excludedRejection,
    ]);
  });
});
