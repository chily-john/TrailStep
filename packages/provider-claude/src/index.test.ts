import { assertProviderManifestContract } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import * as providerClaude from "./index.js";

describe("@trailstep/provider-claude manifest", () => {
  it("satisfies the shared provider manifest contract", () => {
    expect(providerClaude.trailstepProvider.manifest.id).toBe("claude");
    assertProviderManifestContract(providerClaude.trailstepProvider, {
      id: "claude",
      working: {
        outputStyle: "stdout-json-envelope",
        followUp: { supported: true },
      },
      model: { hasFlag: true },
      thinking: { supported: true, hasFlag: true, hasLevels: true },
      interactive: { hasModelFlag: false, requiresSystemPromptFile: true },
      hygiene: {
        dimensions: ["tools", "skills", "mcp"],
        rendered: {
          tools: ["--tools", "probe-tool"],
          skills: ["--disable-slash-commands"],
          mcpArgs: ["--strict-mcp-config"],
        },
      },
    });
  });
});
