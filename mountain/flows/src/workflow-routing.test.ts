import { readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  discoverStepIds,
  fakeOutputFileHandler,
  runWorkflow,
  runWorkflowWithStubs,
  tmpProject,
  type UnreadableStepId,
} from "@trailstep/trailtest";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { baseRevisionResult } from "../test/fixtures/architecture-charter/fixtures.js";
import * as createFlows from "./index.js";
import { type DeclaredWorkflowRouting, type WorkflowRoute, workflows } from "./shared/shared.js";

/**
 * Routing is executable code, so this package-level invariant test proves the
 * declared `workflows` manifest three ways: a static step-id inventory, a
 * registration-coverage check against `package.json`, and a stubbed dry run that
 * observes the visited step ids. It is not a unit test of one module, hence the
 * package-level `workflow-routing.test.ts` placement rather than a colocated
 * `workflows.test.ts`; the step-id inventory itself lives in the shared
 * `@trailstep/trailtest` scanner.
 */

const TEST_SUFFIX = ".test.ts";
const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");

interface PackageRegistration {
  readonly trailstep?: { readonly workflows?: Readonly<Record<string, string>> };
}

function isTestFile(file: string): boolean {
  return file.endsWith(TEST_SUFFIX);
}

/** Every non-test `.ts` file under `root`, in a stable order. */
function productionSources(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...productionSources(full));
      continue;
    }
    if (entry.name.endsWith(".ts") && !isTestFile(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function relativeWhere(file: string, line: number): string {
  return `${path.relative(PACKAGE_ROOT, file)}:${line}`;
}

function stringLiteralValue(node: ts.Expression): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

/** Every route a declared workflow carries, flattening a flat route to one. */
function declaredRoutes(route: DeclaredWorkflowRouting): readonly WorkflowRoute[] {
  return Array.isArray(route) ? [route] : Object.values(route);
}

/** Every step id the manifest declares for any workflow and scenario. */
function declaredStepIds(): string[] {
  const ids = new Set<string>();
  for (const route of Object.values(workflows)) {
    for (const steps of declaredRoutes(route)) {
      for (const id of steps) {
        ids.add(id);
      }
    }
  }
  return [...ids].sort();
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function startedStepIds(result: {
  readonly events: readonly { readonly type: string; readonly stepId?: string }[];
}): string[] {
  const ids: string[] = [];
  for (const event of result.events) {
    if (event.type === "step.started" && event.stepId !== undefined) {
      ids.push(event.stepId);
    }
  }
  return ids;
}

/** A `defineWorkflow` value is callable and carries its identity; anything else has no id. */
function workflowIdOf(value: unknown): string | undefined {
  const isCallableOrObject =
    typeof value === "function" || (typeof value === "object" && value !== null);
  if (!isCallableOrObject || !("id" in value)) {
    return undefined;
  }
  return typeof value.id === "string" ? value.id : undefined;
}

async function readRegistration(): Promise<Readonly<Record<string, string>>> {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as PackageRegistration;
  return packageJson.trailstep?.workflows ?? {};
}

/**
 * A stub config is enough for the dry run: every agent invocation is answered
 * by the injected runners, so the provider binary never spawns.
 */
const stubTrailstepConfig = {
  version: 1,
  customProviders: {
    stub: { binary: "trailstep-stub-agent", interactiveArgs: ["{{promptFile}}"] },
  },
  agents: { default: [{ provider: "stub" }] },
} as const;

/** The greenfield product session the interactive `discover` step completes. */
const greenfieldDiscovery = {
  terminalRoute: "completed",
  transcript: [
    "[user] Keep a small team's task log durable and observable.",
    "[agent] Should a task survive a process restart?",
    "[user] Yes, durability before acknowledgement.",
  ].join("\n"),
  observations: [
    {
      claim: "The product keeps a durable task log for a small team.",
      evidence: [{ path: "README.md", note: "product statement supplied in session" }],
      consequence: "Durable writes are a product guarantee, not an implementation detail.",
    },
  ],
  openQuestions: [],
  humanTurns: 2,
} as const;

const greenfieldDraft = baseRevisionResult();

const greenfieldReview = {
  passed: true,
  summary: "Proposal is evidence-linked, single-home and ready for human acceptance.",
  requiredImprovements: [],
  verification: [],
} as const;

interface DryRunResult {
  readonly status: string;
  readonly visited: readonly string[];
  readonly projectDirectory: string;
}

/**
 * Drives the greenfield charter route end to end: the interactive session, the
 * draft and the independent review are answered in process, and the single
 * consolidated checkpoint is answered `accept` before the run continues into
 * the accepted render and publish.
 */
async function dryRunGreenfieldCharter(): Promise<DryRunResult> {
  const cwd = tmpProject("trailstep-create-flows-routing-");
  const runName = "routing-architecture-charter-greenfield";

  const processRunner = async (call: {
    readonly env?: Readonly<Record<string, string | undefined>>;
  }) => {
    const interactiveFile = call.env?.TRAILSTEP_INTERACTIVE_FILE;
    if (!interactiveFile) {
      throw new Error("Expected TRAILSTEP_INTERACTIVE_FILE to be set.");
    }
    const protocol = JSON.parse(await readFile(interactiveFile, "utf8")) as {
      readonly promptFile: string;
      readonly outputFile: string;
    };
    await writeFile(protocol.outputFile, `${JSON.stringify(greenfieldDiscovery, null, 2)}\n`, {
      encoding: "utf8",
    });
    await writeFile(
      interactiveFile,
      `${JSON.stringify({ ...protocol, status: "completed", humanTurns: 2 }, null, 2)}\n`,
      "utf8",
    );
    return { exitCode: 0 };
  };

  const workingAgentProcessRunner = fakeOutputFileHandler({
    "draft-proposal": { output: greenfieldDraft },
    "review-proposal": { output: greenfieldReview },
  });

  const common = {
    workflow: createFlows.architectureCharter,
    cwd,
    trailstepConfig: stubTrailstepConfig,
    interactiveAttached: true,
    processRunner,
    workingAgentProcessRunner,
  } as const;

  let result = await runWorkflow({
    ...common,
    input: { mode: "greenfield", projectName: "Task Log" },
    runName,
  });

  // A single checkpoint is expected; each additional wait means the route did
  // not accept the first time and the declaration would be wrong.
  const waits: string[] = [];
  while (result.status === "waiting") {
    waits.push(result.wait.waitId);
    expect(waits, "greenfield charter declares exactly one human checkpoint").toHaveLength(1);
    await writeFile(
      path.join(result.runDir, result.wait.artifactPaths.answerFile),
      `${JSON.stringify({ action: "accept" }, null, 2)}\n`,
      "utf8",
    );
    result = await runWorkflow({ ...common, continue: { runDir: result.runDir } });
  }

  if (result.status !== "success") {
    throw new Error(`dry run ended ${result.status}: ${JSON.stringify(result.failure, null, 2)}`);
  }
  return { status: result.status, visited: startedStepIds(result), projectDirectory: cwd };
}

/**
 * Drives the orchestrator's deterministic verify route: an accepted charter
 * fixture and a verification contract whose commands exit zero answer a verify
 * action, then done blocked ends the run without dispatching a cell.
 */
async function dryRunOrchestratorVerify(): Promise<{
  readonly status: string;
  readonly visited: readonly string[];
}> {
  const cwd = tmpProject("trailstep-create-flows-orchestrator-verify-");
  const acceptedMountain = path.resolve(
    import.meta.dirname,
    "../src/shared/architecture-context/fixtures/accepted/.mountain",
  );
  await cp(acceptedMountain, path.join(cwd, ".mountain"), { recursive: true });
  const command = 'node -e "process.exit(0)"';
  await writeFile(
    path.join(cwd, ".mountain", "verification.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        commands: {
          edit: command,
          focusedTests: command,
          fullGate: command,
          realSurface: command,
          generatedSync: command,
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const actions = [
    { type: "verify", keys: ["fullGate"] },
    { type: "done", status: "blocked", summary: "Verify route recorded." },
  ] as const;
  let decideCalls = 0;
  const result = await runWorkflow({
    workflow: createFlows.orchestrator,
    input: { request: "Run deterministic verification." },
    runName: "routing-orchestrator-verify",
    cwd,
    trailstepConfig: stubTrailstepConfig,
    workingAgentProcessRunner: async (request) => {
      const prompt = await readFile(request.promptFile, "utf8");
      if (!prompt.includes("You are the orchestrator conductor")) {
        throw new Error("verify route must not invoke a cell");
      }
      const action = actions[decideCalls];
      decideCalls += 1;
      if (action === undefined) {
        throw new Error(`Unexpected orchestrator decision call ${decideCalls}.`);
      }
      await writeFile(request.outputFile, JSON.stringify(action), "utf8");
      return { exitCode: 0 };
    },
  });
  if (result.status !== "success") {
    throw new Error(
      `verify dry run ended ${result.status}: ${JSON.stringify(result.failure, null, 2)}`,
    );
  }
  const globalState = JSON.parse(
    await readFile(path.join(result.runDir, "global-state.json"), "utf8"),
  ) as Record<string, unknown>;
  const evidence = globalState["orchestrator.evidence"] as {
    readonly entries: readonly { readonly kind: string; readonly actionSequence: number }[];
  };
  expect(evidence.entries).toHaveLength(1);
  expect(evidence.entries[0]).toMatchObject({ kind: "verify", actionSequence: 1 });
  return { status: result.status, visited: startedStepIds(result) };
}

/** Drives the deterministic validation route to completion in a temp project. */
async function dryRunValidation(): Promise<{
  readonly status: string;
  readonly visited: readonly string[];
}> {
  const cwd = tmpProject("trailstep-create-flows-validation-");
  const command = 'node -e "process.exit(0)"';
  await mkdir(path.join(cwd, ".mountain"), { recursive: true });
  await writeFile(
    path.join(cwd, ".mountain", "verification.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        commands: {
          edit: command,
          focusedTests: command,
          fullGate: command,
          realSurface: command,
          generatedSync: command,
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const result = await runWorkflow({
    workflow: createFlows.validation,
    input: { tier: "focused" },
    runName: "routing-validation",
    cwd,
    trailstepConfig: stubTrailstepConfig,
  });
  if (result.status !== "success") {
    throw new Error(`validation dry run ended ${result.status}: ${JSON.stringify(result.failure)}`);
  }
  expect(result.output).toMatchObject({ status: "completed" });
  return { status: result.status, visited: startedStepIds(result) };
}

type DryRunSuccessResult = Extract<
  Awaited<ReturnType<typeof runWorkflow>>,
  { readonly status: "success" }
>;

async function dryRunImplementationLoop(options: {
  readonly runName: string;
  readonly input: Parameters<typeof createFlows.implementationLoop>[0];
  readonly verificationFullGate: string;
  readonly outputs: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
}): Promise<{ readonly result: DryRunSuccessResult; readonly visited: string[] }> {
  const cwd = tmpProject(`trailstep-flows-${options.runName}-`);
  const pass = 'node -e "process.exit(0)"';
  await mkdir(path.join(cwd, ".mountain"), { recursive: true });
  await writeFile(
    path.join(cwd, ".mountain", "verification.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        commands: {
          edit: pass,
          focusedTests: pass,
          fullGate: options.verificationFullGate,
          realSurface: pass,
          generatedSync: pass,
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const counts = new Map<string, number>();
  const result = await runWorkflow({
    workflow: createFlows.implementationLoop,
    input: options.input,
    cwd,
    runName: options.runName,
    trailstepConfig: stubTrailstepConfig,
    workingAgentProcessRunner: async (request) => {
      const match = request.outputFile.match(/\/steps\/\d+-([^/]+)\//);
      const stepId = match?.[1];
      const queue = stepId === undefined ? undefined : options.outputs[stepId];
      if (stepId === undefined || queue === undefined) {
        throw new Error(`Unexpected agent request: ${request.outputFile}`);
      }
      const index = counts.get(stepId) ?? 0;
      counts.set(stepId, index + 1);
      const output = queue[Math.min(index, queue.length - 1)];
      if (output === undefined) {
        throw new Error(`No stub output for ${stepId}`);
      }
      await writeFile(request.outputFile, JSON.stringify(output), "utf8");
      return { exitCode: 0 };
    },
  });
  if (result.status !== "success") {
    throw new Error(`implementationLoop dry run ended ${result.status}: ${result.failure.message}`);
  }
  return { result, visited: startedStepIds(result) };
}

interface AgentRoleSite {
  readonly role: string;
  readonly where: string;
}

interface AgentRoleDiscovery {
  readonly literals: readonly AgentRoleSite[];
  readonly unreadable: readonly UnreadableStepId[];
}

/** Reads every `agent: "..."` prompt target from one source text. */
function agentRoleSites(file: string, source: string): AgentRoleDiscovery {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const literals: AgentRoleSite[] = [];
  const unreadable: UnreadableStepId[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "agent") {
      const value = stringLiteralValue(node.initializer);
      const where = relativeWhere(
        file,
        sourceFile.getLineAndCharacterOfPosition(node.getStart()).line,
      );
      if (value === undefined) {
        unreadable.push({ where, reason: "`agent` is not a string literal" });
      } else {
        literals.push({ role: value, where });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { literals, unreadable };
}

function discoverAgentRoles(): AgentRoleDiscovery {
  const literals: AgentRoleSite[] = [];
  const unreadable: UnreadableStepId[] = [];
  for (const file of productionSources(import.meta.dirname)) {
    const discovery = agentRoleSites(file, readFileSync(file, "utf8"));
    literals.push(...discovery.literals);
    unreadable.push(...discovery.unreadable);
  }
  return { literals, unreadable };
}

/** Every role key declared by an exported workflow's workflow-level `agents` map. */
function declaredAgentRoles(): string[] {
  const roles = new Set<string>();
  for (const value of Object.values(createFlows)) {
    if (typeof value !== "object" && typeof value !== "function") {
      continue;
    }
    const agents = (value as { readonly agents?: Readonly<Record<string, unknown>> }).agents;
    for (const role of Object.keys(agents ?? {})) {
      roles.add(role);
    }
  }
  return [...roles].sort();
}

/** The role bullets under `## Agent roles` in the package README. */
function documentedAgentRoles(readme: string): string[] {
  const lines = readme.split(/\r?\n/u);
  const start = lines.indexOf("## Agent roles");
  if (start === -1) {
    return [];
  }
  const roles: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) {
      break;
    }
    const match = /^- \*\*([^*]+)\*\*:/u.exec(line);
    if (match?.[1] !== undefined) {
      roles.push(match[1]);
    }
  }
  return [...roles].sort();
}

describe("routed agent roles", () => {
  it("matches the README role table to declared and step-routed roles", async () => {
    const discovery = discoverAgentRoles();

    // An unreadable `agent` target must fail loudly, or the inventory would
    // silently miss a role a step actually routes to.
    expect(discovery.unreadable).toEqual([]);
    expect(discovery.literals).not.toHaveLength(0);

    const routed = sorted(discovery.literals.map((site) => site.role));
    const declared = declaredAgentRoles();
    expect(routed).toEqual(declared);

    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const documented = documentedAgentRoles(readme);
    expect(documented).toEqual(routed);
    expect(documented).toContain("storyDoctor");
  });
});

describe("declared workflow routing", () => {
  it("declares every step id that src declares, and no other", () => {
    const discovery = discoverStepIds(PACKAGE_ROOT);

    // A computed or non-inline id must fail loudly: passing silently would make
    // the inventory unable to see a step that exists.
    expect(discovery.unreadable).toEqual([]);
    expect(discovery.literals).not.toHaveLength(0);

    const declared = declaredStepIds();
    for (const site of discovery.literals) {
      expect(declared, `${site.where} declares step "${site.id}" in code`).toContain(site.id);
    }
    expect(sorted(discovery.literals.map((site) => site.id))).toEqual(declared);
  });

  it("declares one route per workflow registered in package.json", async () => {
    const registration = await readRegistration();
    expect(Object.keys(workflows).sort()).toEqual(Object.keys(registration).sort());

    const exportedByName: ReadonlyMap<string, unknown> = new Map(Object.entries(createFlows));
    const registeredIds: string[] = [];
    for (const [registrationName, target] of Object.entries(registration)) {
      const exportName = target.slice(target.indexOf("#") + 1);
      const workflowId = workflowIdOf(exportedByName.get(exportName));
      // The registration name is not always the workflow id (`takeItAway`
      // registers `take-it-away`). The registration
      // name is what this manifest keys on; the export it points at must be a
      // defined workflow, or the registered route would describe nothing.
      expect(workflowId, `registration ${registrationName} -> ${target}`).toBeTypeOf("string");
      registeredIds.push(workflowId ?? "");
    }
    expect(sorted(registeredIds)).toHaveLength(registeredIds.length);
  });

  it("registers the architectureCharter manifest key resolving to the exported workflow", async () => {
    const registration = await readRegistration();
    const target = registration.architectureCharter;
    expect(
      target,
      "package.json must declare trailstep.workflows.architectureCharter",
    ).toBeDefined();
    const targetText = target ?? "";
    expect(targetText).toContain("#");
    const exportName = targetText.slice(targetText.indexOf("#") + 1);
    const exported = (createFlows as Readonly<Record<string, unknown>>)[exportName];
    expect(exported, `manifest target ${targetText} must resolve to an export`).toBeDefined();
    expect(exported).toBe(createFlows.architectureCharter);
    expect(workflowIdOf(exported)).toBe("architecture-charter");
  });

  it("visits exactly the declared agentCell step ids in stubbed dry runs", async () => {
    const cwd = tmpProject("trailstep-flows-agent-cell-routing-");

    const completed = await runWorkflowWithStubs(
      createFlows.agentCell,
      { task: "Route one completed turn", profile: "general" },
      {
        cwd,
        runName: "routing-agent-cell-completed",
        stubs: {
          "cell-turn": {
            output: {
              status: "completed",
              summary: "Stubbed cell turn completed.",
              result: "routed",
            },
          },
        },
      },
    );
    expect(completed.status).toBe("success");
    expect(startedStepIds(completed)).toEqual(workflows.agentCell.completed);

    const question = await runWorkflowWithStubs(
      createFlows.agentCell,
      { task: "Route one question turn", profile: "general" },
      {
        cwd,
        runName: "routing-agent-cell-question",
        stubs: {
          "cell-turn": {
            output: {
              status: "question",
              question: "Should the route change?",
              summary: "Blocked on a decision.",
            },
          },
        },
      },
    );
    expect(question.status).toBe("waiting");
    expect(startedStepIds(question)).toEqual(workflows.agentCell.question);
  });

  it("visits exactly the declared projectReview step ids in a stubbed dry run", async () => {
    const cwd = tmpProject("trailstep-flows-project-review-routing-");

    const result = await runWorkflowWithStubs(
      createFlows.projectReview,
      { family: "architecture", scope: "Route the project review workflow." },
      {
        cwd,
        runName: "routing-project-review-completed",
        stubs: {
          review: {
            output: {
              status: "completed",
              summary: "Stubbed project review completed.",
              findings: [],
            },
          },
        },
      },
    );
    expect(result.status).toBe("success");
    expect(startedStepIds(result)).toEqual(workflows.projectReview);
  });

  it("visits exactly the declared retro step ids in a stubbed dry run", async () => {
    const cwd = tmpProject("trailstep-flows-retro-routing-");

    const result = await runWorkflowWithStubs(
      createFlows.retro,
      {},
      {
        cwd,
        runName: "routing-retro-completed",
        stubs: {
          analyze: {
            output: {
              status: "completed",
              summary: "Stubbed retro analysis completed.",
              observations: [
                {
                  statement: "One bounded observation.",
                  category: "evidence",
                  evidenceRunIds: [],
                },
              ],
              proposals: [
                {
                  kind: "process-change",
                  summary: "Keep one bounded pass.",
                  rationale: "Bounded output is easier to review.",
                  evidenceRunIds: [],
                },
              ],
            },
          },
        },
      },
    );
    expect(result.status).toBe("success");
    expect(startedStepIds(result)).toEqual(workflows.retro);
  });

  it("visits exactly the declared implementationLoop completed step ids in a stubbed dry run", async () => {
    const cwd = tmpProject("trailstep-flows-loop-routing-");
    const pass = 'node -e "process.exit(0)"';
    await mkdir(path.join(cwd, ".mountain"), { recursive: true });
    await writeFile(
      path.join(cwd, ".mountain", "verification.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          commands: {
            edit: pass,
            focusedTests: pass,
            fullGate: pass,
            realSurface: pass,
            generatedSync: pass,
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const outputs: Record<string, Record<string, unknown>> = {
      plan: {
        status: "completed",
        summary: "Stubbed plan completed.",
        plan: "1. Change src/example.ts.",
      },
      "plan-review": {
        status: "completed",
        summary: "Stubbed plan review completed.",
        findings: [],
      },
      implement: {
        status: "completed",
        summary: "Stubbed implement completed.",
        changedFiles: ["src/example.ts"],
      },
      review: {
        status: "completed",
        summary: "Stubbed review completed.",
        findings: [],
      },
    };
    const result = await runWorkflow({
      workflow: createFlows.implementationLoop,
      input: { request: "Route the implementation loop workflow." },
      cwd,
      runName: "routing-loop-completed",
      trailstepConfig: stubTrailstepConfig,
      workingAgentProcessRunner: async (request) => {
        const match = request.outputFile.match(/\/steps\/\d+-([^/]+)\//);
        const stepId = match?.[1];
        const output = stepId === undefined ? undefined : outputs[stepId];
        if (output === undefined) {
          throw new Error(`Unexpected agent request: ${request.outputFile}`);
        }
        await writeFile(request.outputFile, JSON.stringify(output), "utf8");
        return { exitCode: 0 };
      },
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({ status: "completed", changedFiles: ["src/example.ts"] });
    expect(startedStepIds(result)).toEqual(workflows.implementationLoop.completed);
  });

  it("visits exactly the declared implementationLoop first-attempt plan-review blocked step ids", async () => {
    const { result, visited } = await dryRunImplementationLoop({
      runName: "routing-loop-plan-review-blocked-immediate",
      input: { request: "Block the plan review on the first attempt." },
      verificationFullGate: 'node -e "process.exit(0)"',
      outputs: {
        plan: [
          {
            status: "completed",
            summary: "Stubbed plan completed.",
            plan: "1. Change src/example.ts.",
          },
        ],
        "plan-review": [
          {
            status: "blocked",
            summary: "Plan review is blocked immediately.",
            findings: [],
          },
        ],
      },
    });
    expect(result.output).toMatchObject({ status: "blocked" });
    expect(visited).toEqual(workflows.implementationLoop["plan-review-blocked-immediate"]);
  });

  it("visits exactly the declared implementationLoop validation-fix exhaustion step ids", async () => {
    const { result, visited } = await dryRunImplementationLoop({
      runName: "routing-loop-validation-fix-exhausted",
      input: { request: "Exhaust the single fix attempt.", maxFixAttempts: 1 },
      verificationFullGate: 'node -e "process.exit(1)"',
      outputs: {
        plan: [
          {
            status: "completed",
            summary: "Stubbed plan completed.",
            plan: "1. Change src/example.ts.",
          },
        ],
        "plan-review": [
          {
            status: "completed",
            summary: "Stubbed plan review completed.",
            findings: [],
          },
        ],
        implement: [
          {
            status: "completed",
            summary: "Stubbed implement completed.",
            changedFiles: ["src/example.ts"],
          },
        ],
        fix: [
          {
            status: "completed",
            summary: "Stubbed fix completed.",
            changedFiles: ["src/fix.ts"],
          },
        ],
      },
    });
    expect(result.output).toMatchObject({ status: "blocked" });
    expect(visited).toEqual(workflows.implementationLoop["validation-fix-exhausted"]);
  });

  it("visits exactly the declared implementationLoop contract-blocked step ids in a dry run", async () => {
    const cwd = tmpProject("trailstep-flows-loop-contract-blocked-");
    await mkdir(path.join(cwd, ".mountain"), { recursive: true });
    await writeFile(path.join(cwd, ".mountain", "verification.json"), "{ not json", "utf8");
    const result = await runWorkflow({
      workflow: createFlows.implementationLoop,
      input: { request: "Block before planning on a malformed contract." },
      cwd,
      runName: "routing-loop-contract-blocked",
      trailstepConfig: stubTrailstepConfig,
      workingAgentProcessRunner: async (request) => {
        throw new Error(`Unexpected agent request: ${request.outputFile}`);
      },
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({ status: "blocked", checks: [], changedFiles: [] });
    expect(startedStepIds(result)).toEqual(workflows.implementationLoop["contract-blocked"]);
  });

  it("visits exactly the declared orchestrator verify step ids in a stubbed dry run", async () => {
    const result = await dryRunOrchestratorVerify();
    expect(result.status).toBe("success");
    expect(result.visited).toEqual(workflows.orchestrator.verify);
  });

  it("visits exactly the declared validation step ids in a dry run", async () => {
    const result = await dryRunValidation();
    expect(result.status).toBe("success");
    expect(result.visited).toEqual(workflows.validation);
  });

  it("visits exactly the declared greenfield step ids in a stubbed dry run", async () => {
    const result = await dryRunGreenfieldCharter();
    expect(result.status).toBe("success");

    const declared = workflows.architectureCharter.greenfield;
    expect(result.visited).toEqual(declared);

    // The publish step is the charter's only write outside the run directory;
    // visiting it is what the accepted route promises.
    expect(result.visited.at(-1)).toBe("publish-accepted-artifacts");

    // The other charter scenarios and the feature-implementation routes need a
    // brownfield inventory / real git / live validation commands, so they are
    // declared from their code paths but not re-run here. Their ids are still
    // covered by the inventory assertion above; `take-it-away.test.ts` runs the
    // feature route for behaviour.
  });
});
