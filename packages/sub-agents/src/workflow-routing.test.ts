import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { type FakeOutputRouteInput, runWorkflowWithStubs, tmpProject } from "@trailstep/trailtest";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import * as subAgents from "./index.js";
import { workflows } from "./workflows.js";

/**
 * Routing is executable code, so this package-level invariant test proves the
 * declared `workflows` manifest three ways: a static step-id inventory, a
 * registration-coverage check against `package.json`, and stubbed dry runs that
 * observe the visited step ids. It is not a unit test of one module, hence the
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

function isStepCall(node: ts.CallExpression): boolean {
  return ts.isIdentifier(node.expression) && node.expression.text === "step";
}

/** The literal `id` of a `step({ id: "..." })` call, or why it is not literal. */
function stepIdOfObject(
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
  if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) {
    return { id: initializer.text };
  }
  return { reason: "step() `id` is not a string literal, so the inventory cannot read it" };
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
        const found = stepIdOfObject(config);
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

/** Every step id the manifest declares for any workflow and scenario. */
function declaredStepIds(): string[] {
  const ids = new Set<string>();
  for (const route of Object.values(workflows)) {
    for (const id of route.completed) {
      ids.add(id);
    }
    for (const id of route.question) {
      ids.add(id);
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

const completedTurn: Readonly<Record<string, FakeOutputRouteInput>> = {
  "delegate-turn": {
    output: {
      status: "completed",
      summary: "Stubbed turn completed the routed work.",
      result: "routed",
    },
  },
};

const questionTurn: Readonly<Record<string, FakeOutputRouteInput>> = {
  "delegate-turn": {
    output: {
      status: "question",
      question: "Should the route change?",
      summary: "Blocked on a decision.",
    },
  },
};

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

    const exportedByName: ReadonlyMap<string, unknown> = new Map(Object.entries(subAgents));
    for (const [workflowId, target] of Object.entries(registration)) {
      const exportName = target.slice(target.indexOf("#") + 1);
      expect(
        workflowIdOf(exportedByName.get(exportName)),
        `registration ${workflowId} -> ${target}`,
      ).toBe(workflowId);
    }
  });

  it("visits exactly the declared step ids in stubbed dry runs", async () => {
    const cwd = tmpProject("trailstep-sub-agents-routing-");

    const completed = await runWorkflowWithStubs(
      subAgents.delegate,
      { task: "Route one completed turn", mode: "general" },
      { cwd, runName: "routing-delegate-completed", stubs: completedTurn },
    );
    expect(completed.status).toBe("success");
    const completedIds = startedStepIds(completed);
    expect(completedIds).toEqual(workflows.delegate.completed);

    // A `waiting` result is the success case here: the wait step was visited.
    const question = await runWorkflowWithStubs(
      subAgents.delegate,
      { task: "Route one question turn", mode: "general" },
      { cwd, runName: "routing-delegate-question", stubs: questionTurn },
    );
    expect(question.status).toBe("waiting");
    const questionIds = startedStepIds(question);
    expect(questionIds).toEqual(workflows.delegate.question);

    const parallel = await runWorkflowWithStubs(
      subAgents.delegateParallel,
      { tasks: [{ id: "one", mode: "explore", task: "Route one parallel task" }] },
      { cwd, runName: "routing-delegate-parallel", stubs: completedTurn },
    );
    expect(parallel.status).toBe("success");
    const parallelIds = startedStepIds(parallel);
    expect(parallelIds).toEqual(workflows.delegateParallel.completed);

    expect(sorted([...completedIds, ...questionIds, ...parallelIds])).toEqual(declaredStepIds());
  });
});
