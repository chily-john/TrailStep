import { assertProviderManifestContract } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import * as providerCodex from "./index.js";

describe("@trailstep/provider-codex manifest", () => {
  it("satisfies the shared provider manifest contract", () => {
    expect(providerCodex.trailstepProvider.manifest.id).toBe("codex");
    assertProviderManifestContract(providerCodex.trailstepProvider, {
      id: "codex",
      working: {
        outputStyle: "provider-output-file",
        followUp: { supported: false },
      },
      model: { hasFlag: true },
      thinking: { supported: true, hasFlag: true, hasLevels: true },
      interactive: { hasModelFlag: true, requiresSystemPromptFile: false },
      hygiene: {
        dimensions: ["mcp", "extensions"],
        rendered: {
          mcpArgs: ["--config=mcp_servers={}"],
          extensionsArgs: ["--disable=plugins"],
        },
      },
    });
  });
});
