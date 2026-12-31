import { describe, expect, it } from "vitest";

import { tmpDir } from "../../../../test/fixtures/isolated.test-support.js";
import { createRunDirectory } from "../../run-store/artifacts/artifacts.js";
import { createRunContext, runContextStorage } from "../../run-store/run-context/run-context.js";
import { state } from "./state.js";

async function withRunContext<T>(options: { readonly tmpDir?: string }, call: () => T): Promise<T> {
  const cwd = tmpDir("trailstep-core-state-");
  const { runId, runDir } = await createRunDirectory({ cwd, runName: "state-run" });
  const runContext = createRunContext({
    runId,
    runName: "state-run",
    runDir,
    ...options,
  });
  return await runContextStorage.run(runContext, call);
}

describe("state.tmpDir", () => {
  it("reads the active run context's scratch directory", async () => {
    const scratch = tmpDir("trailstep-core-scratch-");
    const reported = await withRunContext({ tmpDir: scratch }, () => state.tmpDir);

    expect(reported).toBe(scratch);
  });

  it("is undefined when the run context has no scratch directory", async () => {
    const reported = await withRunContext({}, () => state.tmpDir);

    expect(reported).toBeUndefined();
  });

  it("throws when called outside an active TrailStep run", () => {
    expect(() => state.tmpDir).toThrow(/state\.\* called outside an active TrailStep run/);
  });
});
