import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import {
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP,
} from "./feature-implementation-refs.js";
import { architectureSection } from "./render.js";
import { resolveArchitectureContext } from "./resolve.js";

async function acceptedCharter(): Promise<string> {
  return readFile(new URL("./fixtures/accepted/architecture/charter.md", import.meta.url), "utf8");
}

describe("feature-implementation architecture refs", () => {
  it("unions every step's declared refs exactly once", () => {
    const declared = Object.values(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP).flat();

    expect(new Set(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS).size).toBe(
      FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS.length,
    );
    expect(new Set(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS)).toEqual(new Set(declared));
  });

  it("resolves and renders every ref a step declares from the accepted fixture", async () => {
    const charter = await acceptedCharter();

    for (const [stepId, refs] of Object.entries(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP)) {
      const resolved = resolveArchitectureContext({
        refs,
        files: { "charter.md": charter },
        stepId,
      });

      expect(resolved.ok, `${stepId} refs must resolve`).toBe(true);
      if (!resolved.ok) {
        return;
      }
      expect(architectureSection(refs, resolved.context)).toContain("## Project architecture");
    }
  });
});
