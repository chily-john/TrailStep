import { assertProviderManifestContract } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import * as providerPi from "./index.js";

describe("@trailstep/provider-pi manifest", () => {
  it("satisfies the shared provider manifest contract", () => {
    assertProviderManifestContract(providerPi.trailstepProvider, {
      id: "pi",
      working: {
        outputStyle: "stdout-jsonl-transcript",
        followUp: { supported: true },
      },
      model: { hasFlag: false },
      thinking: { supported: true, hasFlag: false, hasLevels: true },
      interactive: { hasModelFlag: false, requiresSystemPromptFile: false },
      hygiene: {
        dimensions: ["tools", "skills", "mcp", "extensions", "contextFiles"],
        rendered: {
          tools: ["--tools", "probe-tool"],
          skills: ["--no-skills"],
          mcpArgs: ["--no-mcp"],
          extensionsArgs: ["--no-extensions"],
          contextFilesArgs: ["--no-context-files"],
        },
      },
    });
  });

  it("exports the executable evidence adapter beside the serializable manifest", () => {
    expect(providerPi.trailstepProvider.evidence).toMatchObject({
      schemaVersion: 1,
      adapterRevision: "1",
    });
    expect(typeof providerPi.trailstepProvider.evidence.readUsage).toBe("function");
  });

  it("keeps the runtime export surface frozen", () => {
    // The sessions/ front door move is a shape change; the package surface is
    // not. Pin the exact runtime names so a dropped or renamed re-export fails
    // here instead of disappearing silently from the published surface.
    expect(Object.keys(providerPi).sort()).toEqual([
      "PI_EVIDENCE_ADAPTER_REVISION",
      "PI_SESSION_MAX_SUPPORTED_VERSION",
      "PI_SESSION_MIN_SUPPORTED_VERSION",
      "PI_SESSION_PROVIDER_ID",
      "piEvidenceAdapter",
      "trailstepProvider",
    ]);
  });
});
