import { done, notify, type StepFactory, state, step } from "@trailstep/authoring";
import { agentCellExecutionForProfile, normalizeAgentCellInput } from "./profiles.js";
import { cellTurnPrompt } from "./prompts.js";
import {
  AGENT_CELL_STATE_KEYS,
  type AgentCellArtifact,
  type AgentCellCheck,
  type AgentCellFinding,
  type AgentCellInput,
  type AgentCellOutput,
  type AgentCellTurnInput,
  type AgentCellTurnOutput,
  type AgentCellWorktreeCleanupDetails,
  type AskParentInput,
  agentCellTurnOutputShape,
  MAX_AGENT_CELL_CHECKS,
  MAX_AGENT_CELL_FINDINGS,
  type NormalizedAgentCellInput,
  normalizeAgentCellChecks,
  normalizeAgentCellFindings,
  type ParentAnswerOutput,
  type PrepareCellTurnInput,
  parentAnswerShape,
  type QuestionAnswer,
} from "./schema.js";
import { cleanupManagedWorktree, createManagedWorktree, resolveCellCwd } from "./worktree.js";

const MEMORY_LIMIT = 12_000;

export function initializeCellStep(
  input: AgentCellInput,
): ReturnType<typeof initializeCellStepFactory> {
  return initializeCellStepFactory({ input });
}

const initializeCellStepFactory = step({
  id: "initialize-cell",
  title: "Initialize agent cell",
})
  .display(({ input }) => `Running agent cell: ${(input as InitializeCellInput).input.task}`)
  .do(async ({ input }: InitializeCellInput) => {
    const initialized = (await state.get<boolean>(AGENT_CELL_STATE_KEYS.initialized)) ?? false;
    if (initialized) {
      return prepareCellTurnStep({ turn: 1 });
    }

    const normalized = normalizeAgentCellInput(input);

    if (normalized.cwd !== undefined && normalized.worktree.enabled) {
      return await finalDone({
        status: "blocked",
        summary:
          "Agent cell input cannot specify both cwd and worktree.enabled. Choose an existing cwd or managed worktree creation, not both.",
        questionsAsked: 0,
        turns: 0,
      });
    }

    const managedWorktree = normalized.worktree.enabled
      ? await createManagedWorktree(normalized)
      : undefined;
    const executionCwd = managedWorktree?.path ?? resolveCellCwd(normalized.cwd);
    const normalizedInput = {
      ...normalized,
      ...(normalized.cwd !== undefined || managedWorktree !== undefined
        ? { cwd: executionCwd }
        : {}),
    };

    await state.set(AGENT_CELL_STATE_KEYS.initialized, true);
    await state.set(AGENT_CELL_STATE_KEYS.input, normalizedInput);
    await state.set(AGENT_CELL_STATE_KEYS.memory, "");
    await state.set(AGENT_CELL_STATE_KEYS.turns, 0);
    await state.set(AGENT_CELL_STATE_KEYS.questions, 0);
    await state.set(AGENT_CELL_STATE_KEYS.answers, []);
    await state.set(AGENT_CELL_STATE_KEYS.latestSummary, null);
    await state.set(AGENT_CELL_STATE_KEYS.artifacts, []);
    await state.set(AGENT_CELL_STATE_KEYS.changedFiles, []);
    await state.set(AGENT_CELL_STATE_KEYS.findings, []);
    await state.set(AGENT_CELL_STATE_KEYS.checks, []);
    await state.set(AGENT_CELL_STATE_KEYS.findingsPresent, false);
    await state.set(AGENT_CELL_STATE_KEYS.checksPresent, false);
    await state.set(AGENT_CELL_STATE_KEYS.result, null);
    await state.set(AGENT_CELL_STATE_KEYS.worktreePath, managedWorktree?.path ?? null);
    await state.set(AGENT_CELL_STATE_KEYS.worktreeBranch, managedWorktree?.branch ?? null);
    await state.set(AGENT_CELL_STATE_KEYS.worktreeCleanup, null);

    await notify.progress("Initialized agent cell memory", {
      profile: normalizedInput.profile,
      mode: normalizedInput.mode,
      maxTurns: normalizedInput.maxTurns,
      cwd: executionCwd,
      ...(managedWorktree === undefined
        ? {}
        : { worktreePath: managedWorktree.path, worktreeBranch: managedWorktree.branch }),
    });

    return prepareCellTurnStep({ turn: 1 });
  });

interface InitializeCellInput extends Record<string, unknown> {
  readonly input: AgentCellInput;
}

const prepareCellTurnStep: StepFactory<PrepareCellTurnInput, PrepareCellTurnInput> = step({
  id: "prepare-cell-turn",
  title: "Prepare agent-cell turn",
}).do(async (turnRequest: PrepareCellTurnInput) => {
  const input = await requiredState<NormalizedAgentCellInput>(AGENT_CELL_STATE_KEYS.input);
  const turns = (await state.get<number>(AGENT_CELL_STATE_KEYS.turns)) ?? 0;
  const questionsAsked = (await state.get<number>(AGENT_CELL_STATE_KEYS.questions)) ?? 0;

  if (turnRequest.turn > input.maxTurns) {
    await notify.warning("Agent cell exceeded maxTurns", { maxTurns: input.maxTurns, turns });
    return await finalDone({
      status: "blocked",
      summary: "Agent cell exceeded maxTurns without completing.",
      ...(await finalOptionalOutputFields()),
      questionsAsked,
      turns,
    });
  }

  const executionCwd = input.cwd ?? state.executionCwd ?? state.cwd ?? process.cwd();
  const turnInput: AgentCellTurnInput = {
    profile: input.profile,
    task: input.task,
    ...(input.context === undefined ? {} : { context: input.context }),
    ...(input.architecture === undefined ? {} : { architecture: input.architecture }),
    ...(input.verification === undefined ? {} : { verification: input.verification }),
    ...(input.validation === undefined ? {} : { validation: input.validation }),
    mode: input.mode,
    executionCwd,
    ...(input.worktree.enabled ? { worktreePath: executionCwd } : {}),
    memory: (await state.get<string>(AGENT_CELL_STATE_KEYS.memory)) ?? "",
    questionsAndAnswers: (await state.get<QuestionAnswer[]>(AGENT_CELL_STATE_KEYS.answers)) ?? [],
    latestSummary:
      (await state.get<string | null>(AGENT_CELL_STATE_KEYS.latestSummary)) ?? undefined,
    turn: turnRequest.turn,
    maxTurns: input.maxTurns,
    summarize: input.summarize,
  };

  return cellTurnStep(turnInput);
});

const cellTurnStep: StepFactory<AgentCellTurnInput, AgentCellTurnOutput> = step({
  id: "cell-turn",
  title: "Agent-cell turn",
  cwd: ({ input }) => (input as AgentCellTurnInput).executionCwd,
})
  .display(({ input }) => `Running agent cell: ${(input as AgentCellTurnInput).task}`)
  .prompt<AgentCellTurnInput, AgentCellTurnOutput>(cellTurnPrompt, {
    agent: "cellAgent",
    output: agentCellTurnOutputShape,
    execution: (input) => agentCellExecutionForProfile(input.profile),
  })
  .display(({ output }) => output.summary)
  .do(async (turnOutput, input) => {
    const storedTurns = (await state.get<number>(AGENT_CELL_STATE_KEYS.turns)) ?? 0;
    const alreadyProcessed = storedTurns >= input.turn;
    const turns = alreadyProcessed ? storedTurns : storedTurns + 1;

    if (!alreadyProcessed) {
      await state.set(AGENT_CELL_STATE_KEYS.turns, turns);
      await state.set(AGENT_CELL_STATE_KEYS.latestSummary, turnOutput.summary);
      await appendMemory(turns, turnOutput);
      await mergeChangedFiles(turnOutput.changedFiles ?? []);
      await mergeArtifacts(turnOutput.artifacts ?? []);
      await mergeFindings(turnOutput.findings);
      await mergeChecks(turnOutput.checks);
      await state.set(AGENT_CELL_STATE_KEYS.result, turnOutput.result ?? null);

      await notify.progress("Updated agent-cell memory", { turn: turns });
      for (const artifact of turnOutput.artifacts ?? []) {
        await notify.artifact(artifact.name, {
          path: artifact.path,
          ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
        });
      }
    }

    if (turnOutput.status === "completed") {
      const questionsAsked = (await state.get<number>(AGENT_CELL_STATE_KEYS.questions)) ?? 0;
      return await finalDone({
        status: "completed",
        summary: turnOutput.summary,
        ...(await finalOptionalOutputFields(turnOutput)),
        questionsAsked,
        turns,
      });
    }

    if (turnOutput.status === "blocked") {
      const questionsAsked = (await state.get<number>(AGENT_CELL_STATE_KEYS.questions)) ?? 0;
      return await finalDone({
        status: "blocked",
        summary: turnOutput.summary,
        ...(await finalOptionalOutputFields(turnOutput)),
        questionsAsked,
        turns,
      });
    }

    if (turnOutput.status === "question") {
      const question = turnOutput.question?.trim();
      if (!question) {
        const questionsAsked = (await state.get<number>(AGENT_CELL_STATE_KEYS.questions)) ?? 0;
        return await finalDone({
          status: "blocked",
          summary: "Agent cell requested a parent answer but did not provide a question.",
          ...(await finalOptionalOutputFields(turnOutput)),
          questionsAsked,
          turns,
        });
      }

      const storedQuestions = (await state.get<number>(AGENT_CELL_STATE_KEYS.questions)) ?? 0;
      const questionsAsked = alreadyProcessed ? storedQuestions : storedQuestions + 1;
      if (!alreadyProcessed) {
        await state.set(AGENT_CELL_STATE_KEYS.questions, questionsAsked);
        await notify.progress("Agent cell asked parent question", {
          turn: input.turn,
          questionsAsked,
        });
      }
      return askParentStep({ question, nextTurn: input.turn + 1 });
    }

    return prepareCellTurnStep({ turn: input.turn + 1 });
  });

const askParentStep: StepFactory<AskParentInput, AskParentInput> = step({
  id: "ask-parent",
  title: "Ask parent",
})
  .display(({ input }) => (input as AskParentInput).question)
  .wait(({ input }) => ({
    id: "parent-answer",
    kind: "input",
    message: (input as AskParentInput).question,
    output: parentAnswerShape,
  }))
  .do(async (context, input: AskParentInput) => {
    const waitContext = context as unknown as AskParentInput & {
      readonly waits?: Readonly<Record<string, ParentAnswerOutput>>;
    };
    const answerOutput = waitContext.waits?.["parent-answer"];
    const answer = answerOutput?.answer ?? "";
    const answers = (await state.get<QuestionAnswer[]>(AGENT_CELL_STATE_KEYS.answers)) ?? [];
    const alreadyRecorded = answers.some(
      (item) => item.question === input.question && item.answer === answer,
    );

    if (answerOutput !== undefined && !alreadyRecorded) {
      await state.set(AGENT_CELL_STATE_KEYS.answers, [
        ...answers,
        { question: input.question, answer },
      ]);
      await appendMemoryNote(`Parent answered: ${answer}`);
      await notify.progress("Recorded parent answer", { questionsAnswered: answers.length + 1 });
    }

    return prepareCellTurnStep({ turn: input.nextTurn });
  });

async function appendMemory(turn: number, output: AgentCellTurnOutput): Promise<void> {
  const lines = [`Turn ${turn}: ${output.summary}`];
  if (output.memoryPatch?.trim()) {
    lines.push(`Memory patch: ${output.memoryPatch.trim()}`);
  }
  await appendMemoryNote(lines.join("\n"));
}

async function appendMemoryNote(note: string): Promise<void> {
  const existing = (await state.get<string>(AGENT_CELL_STATE_KEYS.memory)) ?? "";
  const updated = [existing.trim(), note.trim()].filter(Boolean).join("\n\n");
  await state.set(AGENT_CELL_STATE_KEYS.memory, trimRollingMemory(updated));
}

function trimRollingMemory(memory: string): string {
  if (memory.length <= MEMORY_LIMIT) {
    return memory;
  }

  return `[older agent cell memory trimmed]\n${memory.slice(-MEMORY_LIMIT)}`;
}

async function mergeChangedFiles(changedFiles: readonly string[]): Promise<void> {
  if (changedFiles.length === 0) {
    return;
  }

  const existing = (await state.get<string[]>(AGENT_CELL_STATE_KEYS.changedFiles)) ?? [];
  await state.set(
    AGENT_CELL_STATE_KEYS.changedFiles,
    uniqueStrings([...existing, ...changedFiles]),
  );
}

async function mergeArtifacts(artifacts: readonly AgentCellArtifact[]): Promise<void> {
  if (artifacts.length === 0) {
    return;
  }

  const existing = (await state.get<AgentCellArtifact[]>(AGENT_CELL_STATE_KEYS.artifacts)) ?? [];
  const byPath = new Map(existing.map((artifact) => [artifact.path, artifact]));
  for (const artifact of artifacts) {
    byPath.set(artifact.path, artifact);
  }
  await state.set(AGENT_CELL_STATE_KEYS.artifacts, [...byPath.values()]);
}

/**
 * Presence is tracked separately from the array: a turn that supplies an
 * explicit (even empty) array marks the field present, while an older or
 * fixture output that omits it leaves both the aggregate and presence alone.
 */
async function mergeFindings(value: readonly AgentCellFinding[] | undefined): Promise<void> {
  if (value === undefined) {
    return;
  }
  await state.set(AGENT_CELL_STATE_KEYS.findingsPresent, true);
  const incoming = normalizeAgentCellFindings(value);
  const existing = (await state.get<AgentCellFinding[]>(AGENT_CELL_STATE_KEYS.findings)) ?? [];
  await state.set(
    AGENT_CELL_STATE_KEYS.findings,
    mergeBoundedByKey(existing, incoming, findingDedupeKey, MAX_AGENT_CELL_FINDINGS),
  );
}

async function mergeChecks(value: readonly AgentCellCheck[] | undefined): Promise<void> {
  if (value === undefined) {
    return;
  }
  await state.set(AGENT_CELL_STATE_KEYS.checksPresent, true);
  const incoming = normalizeAgentCellChecks(value);
  const existing = (await state.get<AgentCellCheck[]>(AGENT_CELL_STATE_KEYS.checks)) ?? [];
  await state.set(
    AGENT_CELL_STATE_KEYS.checks,
    mergeBoundedByKey(existing, incoming, checkDedupeKey, MAX_AGENT_CELL_CHECKS),
  );
}

/** Deterministic append/dedupe keeping the newest occurrence and tail bound. */
function mergeBoundedByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  keyOf: (item: T) => string,
  limit: number,
): T[] {
  const combined = [...existing, ...incoming];
  const lastIndex = new Map<string, number>();
  combined.forEach((item, index) => {
    lastIndex.set(keyOf(item), index);
  });
  const unique = combined.filter((item, index) => lastIndex.get(keyOf(item)) === index);
  return unique.slice(-limit);
}

function findingDedupeKey(finding: AgentCellFinding): string {
  return JSON.stringify([
    finding.severity,
    finding.summary,
    finding.file ?? null,
    finding.requiredFix ?? null,
  ]);
}

function checkDedupeKey(check: AgentCellCheck): string {
  return JSON.stringify([
    check.command,
    check.passed,
    check.provenance,
    check.outputExcerpt ?? null,
  ]);
}

async function finalOptionalOutputFields(
  latest?: AgentCellTurnOutput,
): Promise<Partial<AgentCellOutput>> {
  const result = latest?.result ?? (await state.get<string | null>(AGENT_CELL_STATE_KEYS.result));
  const changedFiles = (await state.get<string[]>(AGENT_CELL_STATE_KEYS.changedFiles)) ?? [];
  const artifacts = (await state.get<AgentCellArtifact[]>(AGENT_CELL_STATE_KEYS.artifacts)) ?? [];
  const findings = (await state.get<AgentCellFinding[]>(AGENT_CELL_STATE_KEYS.findings)) ?? [];
  const checks = (await state.get<AgentCellCheck[]>(AGENT_CELL_STATE_KEYS.checks)) ?? [];
  const findingsPresent =
    (await state.get<boolean>(AGENT_CELL_STATE_KEYS.findingsPresent)) ?? false;
  const checksPresent = (await state.get<boolean>(AGENT_CELL_STATE_KEYS.checksPresent)) ?? false;
  const worktreePath = await state.get<string | null>(AGENT_CELL_STATE_KEYS.worktreePath);
  const worktreeBranch = await state.get<string | null>(AGENT_CELL_STATE_KEYS.worktreeBranch);
  const worktreeCleanup = await state.get<AgentCellWorktreeCleanupDetails | null>(
    AGENT_CELL_STATE_KEYS.worktreeCleanup,
  );

  return {
    ...(result === undefined || result === null ? {} : { result }),
    ...(changedFiles.length === 0 ? {} : { changedFiles }),
    ...(artifacts.length === 0 ? {} : { artifacts }),
    ...(findingsPresent ? { findings } : {}),
    ...(checksPresent ? { checks } : {}),
    ...(worktreePath === undefined || worktreePath === null ? {} : { worktreePath }),
    ...(worktreeBranch === undefined || worktreeBranch === null ? {} : { worktreeBranch }),
    ...(worktreeCleanup === undefined || worktreeCleanup === null ? {} : { worktreeCleanup }),
  };
}

async function finalDone(output: AgentCellOutput) {
  const cleanup = await cleanupManagedWorktree(output.status);
  const finalOutput = cleanup === undefined ? output : { ...output, worktreeCleanup: cleanup };
  return done(finalOutput, { message: cellTerminalMessage(finalOutput) });
}

function cellTerminalMessage(output: AgentCellOutput): string {
  const lines = [
    `Agent cell ${output.status}: ${output.summary}`,
    `Turns: ${output.turns}; questions asked: ${output.questionsAsked}`,
  ];
  if (output.changedFiles && output.changedFiles.length > 0) {
    lines.push(`Changed files: ${output.changedFiles.join(", ")}`);
  }
  if (output.worktreePath) {
    lines.push(`Worktree: ${output.worktreePath}`);
  }
  if (output.worktreeBranch) {
    lines.push(`Worktree branch: ${output.worktreeBranch}`);
  }
  if (output.worktreeCleanup) {
    lines.push(
      `Worktree cleanup: ${output.worktreeCleanup.status} (${output.worktreeCleanup.requested})${
        output.worktreeCleanup.reason ? ` - ${output.worktreeCleanup.reason}` : ""
      }`,
    );
  }
  if (output.result?.trim()) {
    lines.push(output.result.trim());
  }
  return lines.join("\n");
}

async function requiredState<T>(key: string): Promise<T> {
  const value = await state.get<T>(key);
  if (value === undefined || value === null) {
    throw new Error(`Agent cell state is missing required key: ${key}`);
  }
  return value;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}
