import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  isDirectWorkflowFileReference,
  lookupRegisteredWorkflowTarget,
  parseWorkflowRegistryConfig,
  resolveDirectWorkflowSourcePath,
} from "./workflow-reference.js";

describe("workflow reference resolution contract", () => {
  it("keeps project-over-global namespace shadowing (HS9-5)", () => {
    expect(
      lookupRegisteredWorkflowTarget("flows/demo", {
        projectRegistry: { flows: { other: "./flows/other.mjs" } },
        globalRegistry: { flows: { demo: "./flows/demo.mjs" } },
      }),
    ).toEqual({ status: "name-missing", namespace: "flows", name: "demo" });
  });

  it("falls back to global only when the project registry has no such namespace", () => {
    expect(
      lookupRegisteredWorkflowTarget("flows/demo", {
        projectRegistry: { project: { local: "./local.mjs" } },
        globalRegistry: { flows: { demo: "./flows/demo.mjs" } },
      }),
    ).toEqual({
      status: "matched",
      canonicalRef: "flows/demo",
      namespace: "flows",
      name: "demo",
      targetRef: "./flows/demo.mjs",
      registryScope: "global",
    });
  });

  it("maps the reserved project/global namespaces to their own layers only", () => {
    expect(
      lookupRegisteredWorkflowTarget("global/demo", {
        projectRegistry: { global: { demo: "./flows/demo.mjs" } },
        globalRegistry: {},
      }),
    ).toEqual({ status: "namespace-missing", namespace: "global", name: "demo" });
    expect(
      lookupRegisteredWorkflowTarget("global/demo", {
        projectRegistry: {},
        globalRegistry: { global: { demo: "./flows/demo.mjs" } },
      }),
    ).toMatchObject({ status: "matched", registryScope: "global", targetRef: "./flows/demo.mjs" });
  });

  it("resolves unqualified names project-first, then global", () => {
    expect(
      lookupRegisteredWorkflowTarget("demo", {
        projectRegistry: { project: { demo: "./project.mjs" } },
        globalRegistry: { global: { demo: "./global.mjs" } },
      }),
    ).toEqual({
      status: "matched",
      canonicalRef: "project/demo",
      namespace: "project",
      name: "demo",
      targetRef: "./project.mjs",
      registryScope: "project",
    });
  });

  it("merges project/local workflow config deeply and filters non-string targets", () => {
    const config = parseWorkflowRegistryConfig([
      {
        workflows: {
          flows: { keep: "./keep.mjs", override: "./old.mjs", dropped: { agents: {} } },
        },
      },
      {
        workflows: {
          flows: { override: "./new.mjs", dropped: { agents: {} }, added: "./added.mjs" },
          local: { x: "./x.mjs" },
        },
      },
    ]);
    expect(config).toEqual({
      flows: { keep: "./keep.mjs", override: "./new.mjs", added: "./added.mjs" },
      local: { x: "./x.mjs" },
    });
  });

  it("detects direct refs with the CLI prefix rule", () => {
    expect(isDirectWorkflowFileReference("./workflows/review.mjs#main")).toBe(true);
    expect(isDirectWorkflowFileReference("../review.mjs")).toBe(true);
    expect(isDirectWorkflowFileReference("flows/review")).toBe(false);
    expect(isDirectWorkflowFileReference("@acme/workflows#review")).toBe(false);
  });

  it("resolves direct source candidates in the CLI order and reports tsx/xm/not-found kinds", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-workflow-ref-"));
    await writeFile(join(root, "flow.ts"), "export {};\n", "utf8");
    expect(resolveDirectWorkflowSourcePath(join(root, "flow"))).toEqual({
      status: "found",
      path: join(root, "flow.ts"),
    });
    await mkdir(join(root, "dir"), { recursive: true });
    await writeFile(join(root, "dir", "index.mjs"), "export {};\n", "utf8");
    expect(resolveDirectWorkflowSourcePath(join(root, "dir"))).toEqual({
      status: "found",
      path: join(root, "dir", "index.mjs"),
    });
    await writeFile(join(root, "bad.tsx"), "export {};\n", "utf8");
    expect(resolveDirectWorkflowSourcePath(join(root, "bad.tsx"))).toEqual({
      status: "tsx-unsupported",
      path: join(root, "bad.tsx"),
    });
    expect(resolveDirectWorkflowSourcePath(join(root, "missing.js"))).toEqual({
      status: "file-not-found",
      path: join(root, "missing.js"),
    });
    expect(resolveDirectWorkflowSourcePath(join(root, "missing"))).toEqual({
      status: "source-not-found",
      path: join(root, "missing"),
    });
  });
});
