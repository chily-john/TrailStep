import { readFileSync } from "node:fs";
import path from "node:path";

import { authoring as coreAuthoring } from "@trailstep/core";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import * as Authoring from "./index.js";
import {
  type AbsoluteDoneNode,
  type AbsoluteFailNode,
  absoluteDone,
  absoluteFail,
  type ContinuationArray,
  type ContinuationResult,
  type DefinedWorkflow,
  defineWorkflow,
  done,
  isAbsoluteDoneNode,
  isAbsoluteFailNode,
  isWorkflowInvocationNode,
  jsonSchema,
  type ManagedCommandRequest,
  type ManagedCommandResult,
  type ManagedProcessHandle,
  type ManagedProcessOutput,
  notify,
  type RunnableContinuationNode,
  runManagedCommand,
  startManagedProcess,
  state,
  step,
  subPrompt,
  type WorkflowInvocationNode,
  type WorkflowInvocationOptions,
  workflow,
} from "./index.js";

// The surface-lock cases parse the package entry with the TypeScript compiler;
// measured 4-7s under parallel load, so they carry an explicit slow opt-in.
const SURFACE_TYPESCRIPT_TIMEOUT_MS = 30_000;

describe("@trailstep/authoring exports", () => {
  it("exports workflow authoring primitives", () => {
    expect(defineWorkflow).toBeTypeOf("function");
    expect(step).toBeTypeOf("function");
    expect(subPrompt).toBeTypeOf("function");
    expect(done).toBeTypeOf("function");
    expect(absoluteDone).toBeTypeOf("function");
    expect(absoluteFail).toBeTypeOf("function");
    expect(isWorkflowInvocationNode).toBeTypeOf("function");
    expect(isAbsoluteDoneNode).toBeTypeOf("function");
    expect(isAbsoluteFailNode).toBeTypeOf("function");
    expect(notify.progress).toBeTypeOf("function");
    expect(workflow.input).toBeTypeOf("function");
  });

  it("exports the run evidence digest helper from the public entrypoint", () => {
    expect(Authoring.readRunEvidenceDigest).toBeTypeOf("function");
  });

  it("exposes the run tmpDir getter on the state facade", () => {
    const descriptor = Object.getOwnPropertyDescriptor(state, "tmpDir");
    expect(descriptor?.get).toBeTypeOf("function");
    const readTmpDir = (): string | undefined => state.tmpDir;
    expect(readTmpDir).toBeTypeOf("function");
  });

  it("re-exports globalState from the public authoring entrypoint", () => {
    const globalState = (
      Authoring as unknown as {
        readonly globalState?: {
          get<T>(key: string): Promise<T | undefined>;
          set(key: string, value: unknown): Promise<void>;
          update<T>(key: string, updater: (current: T | undefined) => T | Promise<T>): Promise<T>;
        };
      }
    ).globalState;

    expect(globalState?.get).toBeTypeOf("function");
    expect(globalState?.set).toBeTypeOf("function");
    expect(globalState?.update).toBeTypeOf("function");
  });

  it("aliases storage cleaner contract types from the core authoring namespace", () => {
    const mode: import("./index.js").StorageCleanerMode = "plan";
    const report: import("./index.js").StorageCleanerReport = {
      schemaVersion: 1,
      actions: [],
      skipped: [],
      failures: [],
      warnings: [],
    };
    const cleaner: import("./index.js").StorageCleaner = () => report;
    const request = {
      schemaVersion: 1,
      mode,
      projectRoot: "/repo",
      trailstepRoot: "/repo/.trailstep",
      runsRoot: "/repo/.trailstep/runs",
      now: "2026-01-01T00:00:00.000Z",
      runs: { schemaVersion: 1, complete: true, entries: [] },
      options: {},
    } satisfies import("./index.js").StorageCleanerRequest;
    expect(cleaner(request)).toBe(report);

    type RunEntry = import("./index.js").StorageCleanerRunEntry;
    const entry: RunEntry = {
      runId: "run-1",
      archived: false,
      eligibility: { eligible: true, source: "hot-run", code: "eligible", message: "ok" },
    };
    expect(entry.runId).toBe("run-1");
  });

  it("constructs and recognizes absolute terminal nodes from the entrypoint", () => {
    const doneNode = absoluteDone({ ok: true }, { message: "finished everywhere" });
    const failNode = absoluteFail(
      { code: "authoring_test_failed", message: "Failed everywhere" },
      { message: "stopped everywhere" },
    );

    expect(isAbsoluteDoneNode(doneNode)).toBe(true);
    expect(doneNode).toMatchObject({
      kind: "absoluteDone",
      output: { ok: true },
      message: "finished everywhere",
    });
    expect(isAbsoluteFailNode(failNode)).toBe(true);
    expect(failNode).toMatchObject({
      kind: "absoluteFail",
      failure: { code: "authoring_test_failed", message: "Failed everywhere" },
      message: "stopped everywhere",
    });
  });

  it("exports callable workflow and continuation public types", () => {
    const workflowDefinition = defineWorkflow<
      { readonly value: number } & Record<string, unknown>,
      { readonly value: number } & Record<string, unknown>
    >({
      id: "public-type-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return done({ value: input.value });
      },
    }) satisfies DefinedWorkflow<
      { readonly value: number } & Record<string, unknown>,
      { readonly value: number } & Record<string, unknown>
    >;

    const options = {
      branchId: "existing-plus-followup",
    } satisfies WorkflowInvocationOptions;
    const invocation = workflowDefinition({ value: 1 }, options).post((output) =>
      done({ value: Number(output.value) + 1 }),
    ) satisfies WorkflowInvocationNode<{ readonly value: number } & Record<string, unknown>>;
    const runnable = invocation satisfies RunnableContinuationNode;
    const array = [runnable] satisfies ContinuationArray;
    const continuation = invocation satisfies ContinuationResult;
    const doneNode = absoluteDone({ value: 1 }) satisfies AbsoluteDoneNode<
      {
        readonly value: number;
      } & Record<string, unknown>
    >;
    const failNode = absoluteFail({ code: "failed", message: "Failed" }) satisfies AbsoluteFailNode;

    expect(isWorkflowInvocationNode(invocation)).toBe(true);
    expect(isWorkflowInvocationNode(continuation)).toBe(true);
    expect(array).toHaveLength(1);
    expect(isAbsoluteDoneNode(doneNode)).toBe(true);
    expect(isAbsoluteFailNode(failNode)).toBe(true);
  });

  it("exports subPrompt and related public types", () => {
    expect(subPrompt).toBeTypeOf("function");

    const assertPublicSubPromptTypes = () => {
      const output = jsonSchema<{ answer: string }>({
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
      });
      const requiredInputSubPrompt = subPrompt<{ path: string }, { answer: string }>(
        ({ input }) => `Read ${input.path}`,
        { output },
      );
      requiredInputSubPrompt({ path: "story.md" });
      // @ts-expect-error required input keys must be provided.
      requiredInputSubPrompt();

      // biome-ignore lint/complexity/noBannedTypes: public subPrompt authoring supports `{}` as the no-required-input type.
      const optionalInputSubPrompt = subPrompt<{}, { answer: string }>("Answer briefly.", {
        output,
      });
      optionalInputSubPrompt();
      optionalInputSubPrompt({});

      const factory = requiredInputSubPrompt satisfies import("./index.js").SubPromptFactory<
        { path: string },
        { answer: string }
      >;
      const options = {
        output,
        agent: "researcher",
        adapter: async () => undefined,
        maxSubPrompts: 3,
      } satisfies import("./index.js").SubPromptOptions<{ answer: string }>;
      const optionsWithMode = {
        // @ts-expect-error subPrompt options intentionally do not support prompt mode selection.
        mode: "working",
      } satisfies import("./index.js").SubPromptOptions<{ answer: string }>;

      return { factory, options, optionsWithMode };
    };

    expect(assertPublicSubPromptTypes).toBeTypeOf("function");
  });
});

const DEFERRED_FACADE_EXPORTS = [
  "isStepNode",
  "isDoneNode",
  "isFailNode",
  "resolveRetryPolicy",
  "resolveTimeoutPolicy",
  "validateRetryPolicy",
  "validateTimeoutPolicy",
] as const;

describe("@trailstep/authoring surface lock", () => {
  it("aliases defineWorkflow directly to the core authoring owner", () => {
    expect(defineWorkflow).toBe(coreAuthoring.defineWorkflow);
  });

  it("re-exports runManagedCommand and its contracts from the core authoring namespace", () => {
    expect(runManagedCommand).toBe(coreAuthoring.runManagedCommand);
    const request = null as unknown as ManagedCommandRequest;
    const result = null as unknown as ManagedCommandResult;
    expect(request).toBeNull();
    expect(result).toBeNull();
  });

  it("re-exports startManagedProcess and its handle contracts from the core authoring namespace", () => {
    expect(startManagedProcess).toBe(coreAuthoring.startManagedProcess);
    const handle = null as unknown as ManagedProcessHandle;
    const output = null as unknown as ManagedProcessOutput;
    expect(handle).toBeNull();
    expect(output).toBeNull();
  });

  it(
    "keeps the owner-deferred authoring namespace helpers out of the facade",
    () => {
      const surface = readAuthoringSurface();
      const actual = exportedNamesOf(path.resolve(import.meta.dirname, "index.ts"));
      const exported = new Set(actual);

      expect(
        DEFERRED_FACADE_EXPORTS.filter(
          (name) => surface.names.includes(name) || exported.has(name),
        ),
      ).toEqual([]);
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it("has a deterministic sorted surface file", () => {
    const surface = readAuthoringSurface();

    expect(surface.schemaVersion).toBe(1);
    expect(surface.names.length).toBeGreaterThan(0);
    expect(new Set(surface.names).size).toBe(surface.names.length);
    expect(surface.names).toEqual([...surface.names].sort());
    expect(surface.coreAuthoringNamespace.length).toBeGreaterThan(0);
    expect(new Set(surface.coreAuthoringNamespace).size).toBe(
      surface.coreAuthoringNamespace.length,
    );
    expect(surface.coreAuthoringNamespace).toEqual([...surface.coreAuthoringNamespace].sort());
  });

  it(
    "exports exactly the authoritative authoring surface names",
    () => {
      const surface = readAuthoringSurface();
      const actual = exportedNamesOf(path.resolve(import.meta.dirname, "index.ts"));

      expect(surfaceDiff(actual, surface.names)).toEqual({ added: [], removed: [] });
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it(
    "fails the equality assertion on a seeded added export",
    () => {
      const surface = readAuthoringSurface();
      const actual = exportedNamesOf(path.resolve(import.meta.dirname, "index.ts"));

      expect(surfaceDiff([...actual, "seededAddedExport"], surface.names)).toEqual({
        added: ["seededAddedExport"],
        removed: [],
      });
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it(
    "fails the equality assertion on a seeded removed export",
    () => {
      const surface = readAuthoringSurface();
      const actual = exportedNamesOf(path.resolve(import.meta.dirname, "index.ts"));
      const removedName = surface.names[0];
      if (removedName === undefined) {
        throw new Error("authoring surface list must not be empty");
      }

      expect(
        surfaceDiff(
          actual.filter((name) => name !== removedName),
          surface.names,
        ),
      ).toEqual({ added: [], removed: [removedName] });
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );
});

interface AuthoringSurface {
  readonly schemaVersion: number;
  readonly names: readonly string[];
  readonly coreAuthoringNamespace: readonly string[];
}

function readAuthoringSurface(): AuthoringSurface {
  const surfacePath = path.resolve(
    import.meta.dirname,
    "../../../.mountain/authoring.surface.json",
  );
  return JSON.parse(readFileSync(surfacePath, "utf8")) as AuthoringSurface;
}

/**
 * Reads the package-root export set through the TypeScript checker so values
 * and types are compared as one sorted name list.
 */
function exportedNamesOf(entryFile: string): string[] {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const program = ts.createProgram([entryFile], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    types: ["node"],
    noEmit: true,
    baseUrl: repoRoot,
    paths: {
      "@trailstep/core": [path.join(repoRoot, "engine/core/src/index.ts")],
    },
  });
  const sourceFile = program.getSourceFile(entryFile);
  const checker = program.getTypeChecker();
  const moduleSymbol =
    sourceFile === undefined ? undefined : checker.getSymbolAtLocation(sourceFile);
  if (sourceFile === undefined || moduleSymbol === undefined) {
    throw new Error(`unable to read export surface from ${entryFile}`);
  }

  return checker
    .getExportsOfModule(moduleSymbol)
    .map((symbol) => symbol.name)
    .sort();
}

/** Names present on one side only; both lists must describe the same set. */
function surfaceDiff(
  actual: readonly string[],
  expectedNames: readonly string[],
): { readonly added: readonly string[]; readonly removed: readonly string[] } {
  const expected = new Set(expectedNames);
  const actualNames = new Set(actual);
  return {
    added: actual.filter((name) => !expected.has(name)).sort(),
    removed: expectedNames.filter((name) => !actualNames.has(name)).sort(),
  };
}
