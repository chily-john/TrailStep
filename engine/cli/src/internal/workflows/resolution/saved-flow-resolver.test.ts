import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../command-contract/command-contract.js";
import { encodePipeReference, parsePipeReference } from "../reference/reference.js";
import { type ResolveWorkflowReferenceOptions, resolveWorkflowReference } from "./resolution.js";
import { WorkflowResolutionError } from "./resolution-error.js";

async function makeProject(): Promise<string> {
  return mkdtemp(join(tmpdir(), "trailstep-saved-flow-resolver-"));
}

async function writeStageWorkflow(projectRoot: string, name: string): Promise<void> {
  await mkdir(join(projectRoot, "workflows"), { recursive: true });
  await writeFile(
    join(projectRoot, "workflows", `${name}.mjs`),
    `const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export const ${name} = {
      id: '${name}',
      input: schema,
      output: schema,
      start: (input) => ({ kind: 'done', output: input }),
    };`,
    "utf8",
  );
}

async function writeSavedFlow(
  projectRoot: string,
  name: string,
  descriptor: unknown,
): Promise<void> {
  const dir = join(projectRoot, ".mountain", "flows");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${name}.json`),
    typeof descriptor === "string" ? descriptor : `${JSON.stringify(descriptor, null, 2)}\n`,
    "utf8",
  );
}

async function writeProjectReviewPackage(projectRoot: string): Promise<void> {
  const packageDir = join(projectRoot, "node_modules", "@mountain", "flows");
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    join(projectRoot, "package.json"),
    `${JSON.stringify({ name: "saved-flow-fixture-project", private: true, dependencies: { "@mountain/flows": "1.0.0" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: "@mountain/flows",
        version: "1.0.0",
        type: "module",
        trailstep: { workflows: { projectReview: "./index.mjs#projectReview" } },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    join(packageDir, "index.mjs"),
    `const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export const projectReview = {
      id: 'projectReview',
      input: schema,
      output: schema,
      start: (input) => ({ kind: 'done', output: input }),
    };`,
    "utf8",
  );
}

function options(projectRoot: string): ResolveWorkflowReferenceOptions {
  return { cwd: projectRoot, projectRoot, homeDir: join(projectRoot, "home") };
}

async function captureError(run: () => Promise<unknown>): Promise<CliCommandError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(CliCommandError);
    return error as CliCommandError;
  }
  throw new Error("expected a typed CliCommandError");
}

describe("saved-flow resolver", () => {
  it("resolves flow://<name> from .mountain/flows into a compiled composition", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "stage");
    await writeSavedFlow(projectRoot, "demo", {
      schemaVersion: 1,
      description: "Demo saved flow",
      inputSchema: {
        type: "object",
        properties: { task: { type: "string" } },
        required: ["task"],
        additionalProperties: false,
      },
      steps: [{ id: "only", use: "./workflows/stage.mjs" }],
    });

    const resolved = await resolveWorkflowReference("flow://demo", options(projectRoot));
    expect(resolved).toBeDefined();
    expect(resolved?.id).toBe("flow://demo");
    expect(resolved?.workflow.id).toBe("flow://demo");
    expect(resolved?.workflow.description).toBe("Demo saved flow");
    expect(resolved?.workflowRef).toEqual({
      kind: "saved-flow",
      name: "demo",
      exportName: "demo",
    });
    expect(resolved?.composition?.compositionId).toBe("flow://demo");
    expect(resolved?.composition?.stages).toHaveLength(1);
    expect(resolved?.composition?.stages[0]).toMatchObject({
      stageId: "only",
      ref: "./workflows/stage.mjs",
      resolvedWorkflowId: expect.stringContaining("workflows"),
    });
  });

  it("resolves the repository's real .mountain/flows/review-suite.json saved flow with a self-contained package fixture", async () => {
    const repoRoot = join(import.meta.dirname, "../../../../../../");
    const descriptorText = await readFile(
      join(repoRoot, ".mountain", "flows", "review-suite.json"),
      "utf8",
    );
    const projectRoot = await makeProject();
    await writeProjectReviewPackage(projectRoot);
    await writeSavedFlow(projectRoot, "review-suite", descriptorText);

    const resolved = await resolveWorkflowReference("flow://review-suite", options(projectRoot));

    expect(resolved?.id).toBe("flow://review-suite");
    expect(resolved?.workflowRef).toEqual({
      kind: "saved-flow",
      name: "review-suite",
      exportName: "review-suite",
    });
    const stages = resolved?.composition?.stages ?? [];
    expect(stages.map((stage) => stage.stageId)).toEqual(["architecture", "docs", "bug-hunt"]);
    expect(stages.map((stage) => stage.ref)).toEqual([
      "@mountain/flows#projectReview",
      "@mountain/flows#projectReview",
      "@mountain/flows#projectReview",
    ]);
    expect(stages.map((stage) => stage.resolvedWorkflowId)).toEqual([
      "@mountain/flows#projectReview",
      "@mountain/flows#projectReview",
      "@mountain/flows#projectReview",
    ]);
  });

  it("reports saved_flow_not_found with bounded suggestions and a recovery hint", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "stage");
    await writeSavedFlow(projectRoot, "review-suite", {
      schemaVersion: 1,
      steps: [{ id: "only", use: "./workflows/stage.mjs" }],
    });

    const error = await captureError(() =>
      resolveWorkflowReference("flow://review-suiet", options(projectRoot)),
    );
    expect(error.code).toBe("saved_flow_not_found");
    expect(error.message).toContain("Run trailstep workflows to see available workflows.");
    expect(error.details).toMatchObject({
      name: "review-suiet",
      hint: "Run trailstep workflows to see available workflows.",
    });
    const details = error.details as { readonly suggestions: readonly string[] };
    expect(details.suggestions).toContain("flow://review-suite");
    expect(details.suggestions.length).toBeLessThanOrEqual(5);
  });

  it("reports saved_flow_not_found when the store directory is absent", async () => {
    const projectRoot = await makeProject();
    const error = await captureError(() =>
      resolveWorkflowReference("flow://missing", options(projectRoot)),
    );
    expect(error.code).toBe("saved_flow_not_found");
  });

  it("fails closed on malformed descriptor files", async () => {
    const projectRoot = await makeProject();
    await writeSavedFlow(projectRoot, "broken", "{ not json");

    const error = await captureError(() =>
      resolveWorkflowReference("flow://broken", options(projectRoot)),
    );
    expect(error.code).toBe("saved_flow_invalid");
    expect(error.details).toMatchObject({ reason: "malformed_json" });
  });

  it("rejects malformed flow:// refs before bundle or not-found resolution", async () => {
    const projectRoot = await makeProject();
    for (const ref of ["flow://x#y", "flow://../x", "flow://bad/name", "flow://", "flow://Bad"]) {
      const error = await captureError(() => resolveWorkflowReference(ref, options(projectRoot)));
      expect(error.code).toBe("saved_flow_invalid");
      expect(error.details).toMatchObject({ reason: "malformed_saved_flow_ref" });
    }
  });

  it("rejects malformed pipe:// refs with pipe_ref_invalid before bundle resolution", async () => {
    const projectRoot = await makeProject();
    for (const ref of ["pipe://", "pipe://not-base64!", "pipe://x#y", "pipe://bad"]) {
      const error = await captureError(() => resolveWorkflowReference(ref, options(projectRoot)));
      expect(error.code).toBe("pipe_ref_invalid");
      expect((error.details as { readonly reason: string }).reason).toEqual(expect.any(String));
    }
  });

  it("keeps existing disjoint reference forms unaffected", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "stage");

    const direct = await resolveWorkflowReference("./workflows/stage.mjs", options(projectRoot));
    expect(direct?.workflowRef.kind).toBe("direct-file");

    for (const ref of ["flow/name", "flow:name", "pkg#flow", "pkg:export"]) {
      let code: string | undefined;
      try {
        const resolved = await resolveWorkflowReference(ref, options(projectRoot));
        expect(resolved).toBeUndefined();
      } catch (error) {
        code =
          error instanceof CliCommandError
            ? error.code
            : error instanceof WorkflowResolutionError
              ? "workflow_resolution_failed"
              : "unexpected";
      }
      expect(["saved_flow_not_found", "saved_flow_invalid", "pipe_ref_invalid"]).not.toContain(
        code,
      );
    }
  });

  it("rejects self, two-node and three-node saved-flow cycles with saved_flow_cycle", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "stage");
    await writeSavedFlow(projectRoot, "self", {
      schemaVersion: 1,
      steps: [{ id: "again", use: "flow://self" }],
    });
    await writeSavedFlow(projectRoot, "a", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://b" }],
    });
    await writeSavedFlow(projectRoot, "b", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://a" }],
    });
    await writeSavedFlow(projectRoot, "c1", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://c2" }],
    });
    await writeSavedFlow(projectRoot, "c2", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://c3" }],
    });
    await writeSavedFlow(projectRoot, "c3", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://c1" }],
    });

    const selfError = await captureError(() =>
      resolveWorkflowReference("flow://self", options(projectRoot)),
    );
    expect(selfError.code).toBe("saved_flow_cycle");
    expect((selfError.details as { readonly cycle: readonly string[] }).cycle).toEqual([
      "self",
      "self",
    ]);

    const twoError = await captureError(() =>
      resolveWorkflowReference("flow://a", options(projectRoot)),
    );
    expect(twoError.code).toBe("saved_flow_cycle");
    expect((twoError.details as { readonly cycle: readonly string[] }).cycle).toEqual([
      "a",
      "b",
      "a",
    ]);

    const threeError = await captureError(() =>
      resolveWorkflowReference("flow://c1", options(projectRoot)),
    );
    expect(threeError.code).toBe("saved_flow_cycle");
    expect((threeError.details as { readonly cycle: readonly string[] }).cycle).toEqual([
      "c1",
      "c2",
      "c3",
      "c1",
    ]);
  });

  it("resolves acyclic nested saved flows and wraps nested resolution failures", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "stage");
    await writeSavedFlow(projectRoot, "inner", {
      schemaVersion: 1,
      steps: [{ id: "inner-stage", use: "./workflows/stage.mjs" }],
    });
    await writeSavedFlow(projectRoot, "outer", {
      schemaVersion: 1,
      steps: [
        { id: "inner", use: "flow://inner" },
        { id: "tail", use: "./workflows/stage.mjs" },
      ],
    });

    const resolved = await resolveWorkflowReference("flow://outer", options(projectRoot));
    expect(resolved?.composition?.stages).toHaveLength(2);
    expect(resolved?.composition?.stages[0]).toMatchObject({
      stageId: "inner",
      ref: "flow://inner",
      resolvedWorkflowId: "flow://inner",
    });

    await writeSavedFlow(projectRoot, "outer-missing", {
      schemaVersion: 1,
      steps: [{ id: "missing", use: "flow://does-not-exist" }],
    });
    const missing = await captureError(() =>
      resolveWorkflowReference("flow://outer-missing", options(projectRoot)),
    );
    expect(missing.code).toBe("composition_ref_unresolved");
    expect(missing.details).toMatchObject({
      ref: "flow://does-not-exist",
      stepId: "missing",
      cause: { code: "saved_flow_not_found" },
    });
  });

  it("compiles pipe:// refs into a canonical sequential composition", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "first");
    await writeStageWorkflow(projectRoot, "second");
    const pipeRef = encodePipeReference(["./workflows/first.mjs", "./workflows/second.mjs"]);

    const resolved = await resolveWorkflowReference(pipeRef, options(projectRoot));
    expect(resolved?.id).toBe(pipeRef);
    expect(resolved?.workflow.id).toBe(pipeRef);
    expect(resolved?.workflowRef).toEqual({
      kind: "pipe",
      refs: ["./workflows/first.mjs", "./workflows/second.mjs"],
      exportName: "pipe",
    });
    expect(resolved?.composition?.stages.map((stage) => stage.stageId)).toEqual([
      "step-1",
      "step-2",
    ]);
  });

  it("wraps an unresolved pipe segment as composition_ref_unresolved with suggestions", async () => {
    const projectRoot = await makeProject();
    await writeStageWorkflow(projectRoot, "first");
    const pipeRef = encodePipeReference(["./workflows/first.mjs", "./workflows/missing.mjs"]);

    const error = await captureError(() => resolveWorkflowReference(pipeRef, options(projectRoot)));
    expect(error.code).toBe("composition_ref_unresolved");
    expect(error.details).toMatchObject({
      ref: "./workflows/missing.mjs",
      stepId: "segment 2",
    });
  });
});

describe("parsePipeReference", () => {
  it("round-trips trimmed segment arrays canonically", () => {
    const ref = encodePipeReference(["@pkg#name", "./a.mjs"]);
    expect(parsePipeReference(ref)).toEqual({ ok: true, refs: ["@pkg#name", "./a.mjs"] });
  });

  it("rejects non-canonical and non-string payloads", () => {
    const nonCanonical = `pipe://${Buffer.from(JSON.stringify([" trimmed "]), "utf8").toString("base64url")}`;
    expect(parsePipeReference(nonCanonical)).toEqual({
      ok: false,
      reason: "non_canonical_pipe_ref",
    });
    const empty = `pipe://${Buffer.from(JSON.stringify([]), "utf8").toString("base64url")}`;
    expect(parsePipeReference(empty)).toEqual({ ok: false, reason: "invalid_pipe_segment_count" });
    const nonString = `pipe://${Buffer.from(JSON.stringify([1]), "utf8").toString("base64url")}`;
    expect(parsePipeReference(nonString)).toEqual({ ok: false, reason: "invalid_pipe_segment" });
    const notArray = `pipe://${Buffer.from(JSON.stringify({ a: 1 }), "utf8").toString("base64url")}`;
    expect(parsePipeReference(notArray)).toEqual({ ok: false, reason: "invalid_pipe_payload" });
  });
});
