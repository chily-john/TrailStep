import { readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { fakeOutputFileHandler, runWorkflow, tmpProject } from "@trailstep/trailtest";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { baseRevisionResult } from "../test/fixtures/architecture-charter/fixtures.js";
import * as createFlows from "./index.js";
import { type DeclaredWorkflowRouting, type WorkflowRoute, workflows } from "./workflows.js";

/**
 * Routing is executable code, so this package-level invariant test proves the
 * declared `workflows` manifest three ways: a static step-id inventory, a
 * registration-coverage check against `package.json`, and a stubbed dry run that
 * observes the visited step ids. It is not a unit test of one module, hence the
 * `public-positioning.test.ts` placement rather than a colocated `workflows.test.ts`.
 */

const TEST_SUFFIX = ".test.ts";
const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");

interface PackageRegistration {
  readonly trailstep?: { readonly workflows?: Readonly<Record<string, string>> };
}

interface StepIdSite {
  readonly id: string;
  /** Package-relative `file:line` of the `step({ id })` call. */
  readonly where: string;
}

/** A `step({ id })` call whose id the inventory cannot read statically. */
interface UnreadableStepId {
  readonly where: string;
  readonly reason: string;
}

interface StepDiscovery {
  readonly literals: readonly StepIdSite[];
  readonly unreadable: readonly UnreadableStepId[];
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

/**
 * Resolves `step({ id: STEP_ID_CONSTANT })` when the file declares that
 * `const` with a string literal. The value is statically knowable, so reading
 * it keeps the inventory sound; anything else stays unreadable and fails.
 */
function declaredConstString(sourceFile: ts.SourceFile, name: string): string | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) {
        continue;
      }
      const initializer = declaration.initializer;
      if (initializer === undefined) {
        continue;
      }
      const literal = stringLiteralValue(initializer);
      if (literal !== undefined) {
        return literal;
      }
    }
  }
  return undefined;
}

function isStepCall(node: ts.CallExpression): boolean {
  return ts.isIdentifier(node.expression) && node.expression.text === "step";
}

/** The literal `id` of a `step({ id: "..." })` call, or why it is not literal. */
function stepIdOfObject(
  sourceFile: ts.SourceFile,
  config: ts.ObjectLiteralExpression,
): { readonly id: string } | { readonly reason: string } {
  const idProperty = config.properties.find(
    (property): property is ts.PropertyAssignment =>
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "id",
  );
  if (idProperty === undefined) {
    return { reason: "step() config has no `id` property" };
  }
  const initializer = idProperty.initializer;
  const literal = stringLiteralValue(initializer);
  if (literal !== undefined) {
    return { id: literal };
  }
  if (ts.isIdentifier(initializer)) {
    const resolved = declaredConstString(sourceFile, initializer.text);
    if (resolved !== undefined) {
      return { id: resolved };
    }
    return {
      reason: `step() \`id\` references ${initializer.text}, which this file does not declare as a const string literal`,
    };
  }
  return { reason: "step() `id` is not a statically readable string" };
}

/** Reads every `step({ id: "..." })` site from one source text. */
function stepIdSites(file: string, source: string): StepDiscovery {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const literals: StepIdSite[] = [];
  const unreadable: UnreadableStepId[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isStepCall(node)) {
      const config = node.arguments[0];
      if (config === undefined || !ts.isObjectLiteralExpression(config)) {
        unreadable.push({
          where: relativeWhere(
            file,
            sourceFile.getLineAndCharacterOfPosition(node.getStart()).line,
          ),
          reason: "step() was not called with an inline object literal",
        });
      } else {
        const found = stepIdOfObject(sourceFile, config);
        const line = sourceFile.getLineAndCharacterOfPosition(config.getStart()).line;
        if ("id" in found) {
          literals.push({ id: found.id, where: relativeWhere(file, line) });
        } else {
          unreadable.push({ where: relativeWhere(file, line), reason: found.reason });
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { literals, unreadable };
}

function discoverStepIds(): StepDiscovery {
  const literals: StepIdSite[] = [];
  const unreadable: UnreadableStepId[] = [];
  for (const file of productionSources(import.meta.dirname)) {
    const discovery = stepIdSites(file, readFileSync(file, "utf8"));
    literals.push(...discovery.literals);
    unreadable.push(...discovery.unreadable);
  }
  return { literals, unreadable };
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
    const discovery = discoverStepIds();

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
      // Unlike `@trailstep/sub-agents`, the registration name is not always the
      // workflow id (`takeItAway` registers `take-it-away`). The registration
      // name is what this manifest keys on; the export it points at must be a
      // defined workflow, or the registered route would describe nothing.
      expect(workflowId, `registration ${registrationName} -> ${target}`).toBeTypeOf("string");
      registeredIds.push(workflowId ?? "");
    }
    expect(sorted(registeredIds)).toHaveLength(registeredIds.length);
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
