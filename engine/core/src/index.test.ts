import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import type { AgentAdapter, AgentAdapterRequest } from "./contracts/agents/agents.types.js";
import * as core from "./index.js";
import {
  authoring,
  launchInteractiveAgentTarget,
  resolveCliCommandForSpawn,
  runWorkflow,
  selectLatestUnresolvedFailure,
  startAgentHeartbeat,
} from "./index.js";

// The surface-lock cases parse the core entry with the TypeScript checker;
// measured several seconds each under parallel load, so they carry an explicit slow opt-in.
const SURFACE_TYPESCRIPT_TIMEOUT_MS = 60_000;

describe("@trailstep/core public API", () => {
  it("exports TrailStep config and failure APIs", () => {
    expect(core.parseTrailStepConfig).toBeTypeOf("function");
    expect(core.TrailStepFailureError).toBeTypeOf("function");
  });

  it("keeps project-state persistence helpers and record types on the package root", () => {
    expect(core.persistWatchCursor).toBeTypeOf("function");
    expect(core.readPersistedWatchCursor).toBeTypeOf("function");
    expect(core.writeAgentSessionRecordArtifact).toBeTypeOf("function");

    type PublicWatchCursorRecord = import("./index.js").WatchCursorRecord;
    type PublicAgentSessionRecord = import("./index.js").AgentSessionRecord;
    expectTypeOnly<PublicWatchCursorRecord>();
    expectTypeOnly<PublicAgentSessionRecord>();
  });

  it("does not export built-in provider registry symbols", async () => {
    expect("providerRegistry" in core).toBe(false);

    const publicEntrypoint = await readFile(
      path.join(path.resolve(import.meta.dirname), "index.ts"),
      "utf8",
    );
    expect(publicEntrypoint).not.toContain("providerRegistry");
    expect(publicEntrypoint).not.toContain("ProviderRegistryKey");
  });

  it("exports runtime APIs and agent adapter contracts from the public entrypoint", () => {
    expect(runWorkflow).toBeTypeOf("function");
    expect(authoring.jsonSchema).toBeTypeOf("function");
    expect(authoring.notify.progress).toBeTypeOf("function");
    expect(selectLatestUnresolvedFailure).toBeTypeOf("function");
    expect(authoring.workflow.input).toBeTypeOf("function");

    type PublicLatestUnresolvedFailure = import("./index.js").LatestUnresolvedFailure;
    const retryTarget = null as unknown as PublicLatestUnresolvedFailure;
    expect(retryTarget).toBeNull();

    type PublicAdapterRequest = import("./index.js").AgentAdapterRequest;
    type PublicAgentAdapter = import("./index.js").AgentAdapter;

    const adapter = null as unknown as AgentAdapter;
    const publicAdapter = adapter satisfies PublicAgentAdapter;
    const request = null as unknown as AgentAdapterRequest;
    const publicRequest = request satisfies PublicAdapterRequest;

    expect(publicAdapter).toBe(adapter);
    expect(publicRequest).toBe(request);
  });

  it("exposes runManagedCommand and its request/result contracts on the authoring namespace", () => {
    expect(authoring.runManagedCommand).toBeTypeOf("function");
    expect("runManagedCommand" in core).toBe(false);

    type PublicManagedCommandRequest = authoring.ManagedCommandRequest;
    type PublicManagedCommandResult = authoring.ManagedCommandResult;
    expectTypeOnly<PublicManagedCommandRequest>();
    expectTypeOnly<PublicManagedCommandResult>();
  });

  it("exposes startManagedProcess and its handle contracts on the authoring namespace", () => {
    expect(authoring.startManagedProcess).toBeTypeOf("function");
    expect("startManagedProcess" in core).toBe(false);

    type PublicManagedProcessHandle = authoring.ManagedProcessHandle;
    type PublicManagedProcessOutput = authoring.ManagedProcessOutput;
    expectTypeOnly<PublicManagedProcessHandle>();
    expectTypeOnly<PublicManagedProcessOutput>();
  });

  it("exports storage cleaner parsers at the root and cleaner contract types on the authoring namespace", () => {
    expect(core.STORAGE_CLEANER_PROTOCOL_VERSION).toBe(1);
    expect(core.parseStorageCleanerRef("@mountain/flows#worktrees")).toEqual({
      ok: true,
      ref: "@mountain/flows#worktrees",
    });
    expect(core.parseStorageCleanerRef("/abs#clean").ok).toBe(false);
    expect(
      core.parseStorageCleanerReport({
        schemaVersion: 1,
        actions: [],
        skipped: [],
        failures: [],
        warnings: [],
      }).ok,
    ).toBe(true);

    type PublicCleanerConfig = import("./index.js").TrailStepStorageLifecycleCleanerConfig;
    const cleanerConfig: PublicCleanerConfig = {
      ref: "@mountain/flows#worktrees",
      timeoutMs: 1000,
    };
    expect(cleanerConfig.ref).toBe("@mountain/flows#worktrees");

    type PublicCleaner = authoring.StorageCleaner;
    type PublicRequest = authoring.StorageCleanerRequest;
    type PublicReport = authoring.StorageCleanerReport;
    type PublicRunEntry = authoring.StorageCleanerRunEntry;
    type PublicMode = authoring.StorageCleanerMode;
    expectTypeOnly<PublicCleaner>();
    expectTypeOnly<PublicRequest>();
    expectTypeOnly<PublicReport>();
    expectTypeOnly<PublicRunEntry>();
    const mode: PublicMode = "plan";
    expect(mode).toBe("plan");
  });

  it("exports named types for exported functions and referenced public contracts", () => {
    type PublicStartAgentHeartbeatOptions = import("./index.js").StartAgentHeartbeatOptions;
    type PublicAgentStepRequestConfig = import("./index.js").AgentStepRequestConfig;
    type PublicFollowUpManifest = import("./index.js").TrailStepProviderFollowUpManifest;
    type PublicPolicyTierBag = import("./index.js").PolicyTierBag<unknown>;
    type PublicStorageConfig = import("./index.js").TrailStepStorageConfig;
    type PublicValidationDiagnostic = import("./index.js").ValidationDiagnostic;

    expectTypeOnly<PublicStartAgentHeartbeatOptions>();
    expectTypeOnly<PublicAgentStepRequestConfig>();
    expectTypeOnly<PublicFollowUpManifest>();
    expectTypeOnly<PublicPolicyTierBag>();
    expectTypeOnly<PublicStorageConfig>();
    expectTypeOnly<PublicValidationDiagnostic>();
  });

  it("exports callable workflow authoring and continuation node APIs", () => {
    expect(authoring.defineWorkflow).toBeTypeOf("function");
    expect(authoring.absoluteDone).toBeTypeOf("function");
    expect(authoring.absoluteFail).toBeTypeOf("function");
    expect(authoring.isWorkflowInvocationNode).toBeTypeOf("function");
    expect(authoring.isAbsoluteDoneNode).toBeTypeOf("function");
    expect(authoring.isAbsoluteFailNode).toBeTypeOf("function");

    type PublicDefinedWorkflow = authoring.DefinedWorkflow<{ value: number }, { ok: boolean }>;
    type PublicWorkflowInvocationNode = authoring.WorkflowInvocationNode<
      { value: number },
      { ok: boolean }
    >;
    type PublicWorkflowInvocationOptions = authoring.WorkflowInvocationOptions;
    type PublicRunnableContinuationNode = authoring.RunnableContinuationNode;
    type PublicContinuationArray = authoring.ContinuationArray;
    type PublicAbsoluteDoneNode = authoring.AbsoluteDoneNode<{ ok: boolean }>;
    type PublicAbsoluteFailNode = authoring.AbsoluteFailNode;

    expectTypeOnly<PublicDefinedWorkflow>();
    expectTypeOnly<PublicWorkflowInvocationNode>();
    expectTypeOnly<PublicWorkflowInvocationOptions>();
    expectTypeOnly<PublicRunnableContinuationNode>();
    expectTypeOnly<PublicContinuationArray>();
    expectTypeOnly<PublicAbsoluteDoneNode>();
    expectTypeOnly<PublicAbsoluteFailNode>();
  });

  it("exports subPrompt and preserves the intended curried type surface", () => {
    expect(authoring.subPrompt).toBeTypeOf("function");

    const assertPublicSubPromptTypes = () => {
      const output = authoring.jsonSchema<{ answer: string }>({
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
      });
      const requiredInputSubPrompt = authoring.subPrompt<{ path: string }, { answer: string }>(
        ({ input }) => `Read ${input.path}`,
        { output },
      );
      requiredInputSubPrompt({ path: "story.md" });
      // @ts-expect-error required input keys must be provided.
      requiredInputSubPrompt();

      // biome-ignore lint/complexity/noBannedTypes: public subPrompt authoring supports `{}` as the no-required-input type.
      const optionalInputSubPrompt = authoring.subPrompt<{}, { answer: string }>(
        "Answer briefly.",
        {
          output,
        },
      );
      optionalInputSubPrompt();
      optionalInputSubPrompt({});

      const subPromptOptions = {
        output,
        agent: "researcher",
        adapter: async () => undefined,
        maxSubPrompts: 3,
      } satisfies authoring.SubPromptOptions<{ answer: string }>;
      const subPromptOptionsWithMode = {
        // @ts-expect-error subPrompt options intentionally do not support prompt mode selection.
        mode: "working",
      } satisfies authoring.SubPromptOptions<{
        answer: string;
      }>;
      const promptOptions = {
        mode: "interactive",
        maxSubPrompts: 3,
      } satisfies authoring.PromptOptions<{ answer: string }>;
      const waitOptions = {
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      } satisfies authoring.WaitDefinition<{ approved: boolean }>;
      authoring
        .step({ id: "approval" })
        .prompt<{ task: string }, { answer: string }>("Answer.", { output })
        .wait(({ output }) => ({ ...waitOptions, message: `Approve ${output.answer}?` }))
        .do(({ output, waits }, input) =>
          authoring.done({ final: `${input.task}:${output.answer}:${waits.approval?.approved}` }),
        );

      return { promptOptions, subPromptOptions, subPromptOptionsWithMode, waitOptions };
    };

    expect(assertPublicSubPromptTypes).toBeTypeOf("function");
  });

  it("keeps shared contracts out of runtime and deleted engine folders", async () => {
    const sourceRoot = path.resolve(import.meta.dirname);
    const oldSharedPath = path.join(sourceRoot, "shared");
    const oldEnginePath = path.join(sourceRoot, "engine");

    expect(existsSync(oldSharedPath)).toBe(false);
    expect(existsSync(oldEnginePath)).toBe(false);

    const files = await listSourceFiles(sourceRoot);
    const contractFiles = files.filter((file) => file.includes(`${path.sep}contracts${path.sep}`));
    expect(contractFiles.length).toBeGreaterThan(0);

    for (const file of contractFiles) {
      const contents = await readFile(file, "utf8");
      expect(contents).not.toMatch(/\.\.\/runtime\//);
      expect(contents).not.toMatch(/\.\.\/agent-execution\//);
      expect(contents).not.toMatch(/\.\.\/engine\//);
    }
  });
});

describe("@trailstep/core ambient environment boundary", () => {
  it("defaults the heartbeat env seam to the ambient environment", async () => {
    vi.useFakeTimers();
    vi.stubEnv("TRAILSTEP_AGENT_HEARTBEAT_INTERVAL_MS", "7");
    try {
      const emit = vi.fn(async () => undefined);
      const heartbeat = startAgentHeartbeat({
        emit,
        runId: "run-boundary",
        workflowId: "workflow-boundary",
        stepId: "review",
        describe: () => "Agent review",
      });

      await vi.advanceTimersByTimeAsync(7);

      expect(emit).toHaveBeenCalledTimes(1);
      heartbeat.stop();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("defaults the interactive launch env seam to the ambient environment", async () => {
    vi.stubEnv("TRAILSTEP_BOUNDARY_MARKER", "inherited");
    let receivedEnv: Readonly<Record<string, string | undefined>> | undefined;
    try {
      const result = await launchInteractiveAgentTarget({
        cwd: ".",
        prompt: "boundary prompt",
        promptFile: path.join(tmpdir(), "trailstep-boundary-prompt.md"),
        config: {
          version: 1,
          customProviders: {
            local: { binary: "local-agent", interactiveArgs: ["{{prompt}}"] },
          },
          agents: {},
        },
        target: { provider: "local" },
        runner: async (request) => {
          receivedEnv = request.env;
          return { exitCode: 0 };
        },
      });

      expect(result.exitCode).toBe(0);
      expect(receivedEnv?.TRAILSTEP_BOUNDARY_MARKER).toBe("inherited");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("defaults the spawn resolver env seam to the ambient PATH on Windows", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "trailstep-core-boundary-"));
    const binDir = path.join(projectDir, "bin");
    const entrypoint = path.join(projectDir, "node_modules/fake/dist/cli.js");
    await mkdir(binDir, { recursive: true });
    await mkdir(path.dirname(entrypoint), { recursive: true });
    await writeFile(entrypoint, "// entrypoint\n", "utf8");
    await writeFile(
      path.join(binDir, "fake.cmd"),
      '"%~dp0\\..\\node_modules\\fake\\dist\\cli.js" %*',
      "utf8",
    );
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    vi.stubEnv("PATH", binDir);
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      await expect(
        resolveCliCommandForSpawn({ command: "fake", args: ["--version"] }),
      ).resolves.toEqual({ command: process.execPath, args: [entrypoint, "--version"] });
    } finally {
      vi.unstubAllEnvs();
      if (platform !== undefined) {
        Object.defineProperty(process, "platform", platform);
      }
    }
  });
});

describe("@trailstep/core root surface exclusivity", () => {
  it(
    "exports no @trailstep/authoring surface name at the core package root",
    () => {
      const surface = readAuthoringSurface();
      const coreRootExports = exportedNamesOf(path.resolve(import.meta.dirname, "index.ts"));

      expect(surface.names.length).toBeGreaterThan(0);
      expect(coreRootExports).toContain("authoring");
      expect(coreRootSurfaceCollisions(coreRootExports, surface.names)).toEqual([]);
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it(
    "fails the intersection assertion when a root export collides with the surface list",
    () => {
      const surface = readAuthoringSurface();
      const collisionName = surface.names[0];
      if (collisionName === undefined) {
        throw new Error("authoring surface list must not be empty");
      }
      const coreRootExports = exportedNamesOf(path.resolve(import.meta.dirname, "index.ts"));

      expect(coreRootSurfaceCollisions([...coreRootExports, collisionName], surface.names)).toEqual(
        [collisionName],
      );
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it(
    "exports exactly the pinned core root authoring namespace members",
    () => {
      const surface = readAuthoringSurface();
      const entryFile = path.resolve(import.meta.dirname, "index.ts");
      const actual = namespaceMembersOf(entryFile, "authoring");

      expect(surface.coreAuthoringNamespace.length).toBeGreaterThan(0);
      expect(actual).toContain("defineWorkflow");
      expect(actual).toContain("Event");
      expect(surfaceDiff(actual, surface.coreAuthoringNamespace)).toEqual({
        added: [],
        removed: [],
      });
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it(
    "fails the namespace equality assertion on a seeded added member",
    () => {
      const surface = readAuthoringSurface();
      const actual = namespaceMembersOf(path.resolve(import.meta.dirname, "index.ts"), "authoring");

      expect(
        surfaceDiff([...actual, "seededAddedNamespaceMember"], surface.coreAuthoringNamespace),
      ).toEqual({ added: ["seededAddedNamespaceMember"], removed: [] });
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );

  it(
    "fails the namespace equality assertion on a seeded removed member",
    () => {
      const surface = readAuthoringSurface();
      const actual = namespaceMembersOf(path.resolve(import.meta.dirname, "index.ts"), "authoring");
      const removedName = surface.coreAuthoringNamespace[0];
      if (removedName === undefined) {
        throw new Error("core authoring namespace list must not be empty");
      }

      expect(
        surfaceDiff(
          actual.filter((name) => name !== removedName),
          surface.coreAuthoringNamespace,
        ),
      ).toEqual({ added: [], removed: [removedName] });
    },
    SURFACE_TYPESCRIPT_TIMEOUT_MS,
  );
});

function expectTypeOnly<T>(): void {
  expect(null as unknown as T).toBeNull();
}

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
 * Reads the package-root export set through the TypeScript checker so both
 * value exports and type-only exports are compared as one sorted name list.
 */
function exportedNamesOf(entryFile: string): string[] {
  const program = ts.createProgram([entryFile], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    types: ["node"],
    noEmit: true,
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

/**
 * Reads the value+type member set of one exported namespace on the entry file
 * through the TypeScript checker, following the export alias to the module it
 * re-exports so transitive members are included.
 */
function namespaceMembersOf(entryFile: string, exportName: string): string[] {
  const program = ts.createProgram([entryFile], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    types: ["node"],
    noEmit: true,
  });
  const sourceFile = program.getSourceFile(entryFile);
  const checker = program.getTypeChecker();
  const moduleSymbol =
    sourceFile === undefined ? undefined : checker.getSymbolAtLocation(sourceFile);
  if (sourceFile === undefined || moduleSymbol === undefined) {
    throw new Error(`unable to read export surface from ${entryFile}`);
  }

  const namespaceExport = checker
    .getExportsOfModule(moduleSymbol)
    .find((symbol) => symbol.name === exportName);
  if (namespaceExport === undefined) {
    throw new Error(`unable to find namespace export "${exportName}" in ${entryFile}`);
  }

  const target =
    (namespaceExport.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(namespaceExport)
      : namespaceExport;

  return checker
    .getExportsOfModule(target)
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

/** Names exported from both the core root and the authoring surface list. */
function coreRootSurfaceCollisions(
  coreRootExports: readonly string[],
  surfaceNames: readonly string[],
): string[] {
  const surface = new Set(surfaceNames);
  return coreRootExports.filter((name) => surface.has(name)).sort();
}

async function listSourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return listSourceFiles(entryPath);
      }
      return entry.name.endsWith(".ts") ? [entryPath] : [];
    }),
  );
  return files.flat();
}
