import { assertProviderManifestContract } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import * as providerGemini from "./index.js";

describe("@trailstep/provider-gemini manifest", () => {
  it("satisfies the shared provider manifest contract", () => {
    expect(providerGemini.trailstepProvider.manifest.id).toBe("gemini");
    assertProviderManifestContract(providerGemini.trailstepProvider, {
      id: "gemini",
      working: {
        outputStyle: "stdout-json-envelope",
        followUp: { supported: true },
      },
      model: { hasFlag: true },
      thinking: { supported: false, hasFlag: false, hasLevels: false },
      interactive: { hasModelFlag: true, requiresSystemPromptFile: false },
      hygiene: {
        dimensions: ["tools"],
        rendered: {
          tools: ["--allowed-tools", "probe-tool"],
        },
      },
    });
  });
});
