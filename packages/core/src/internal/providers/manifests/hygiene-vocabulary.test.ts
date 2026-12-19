import { describe, expect, it } from "vitest";

import type {
  ProviderHygieneDimension,
  TrailStepProviderHygieneCapability,
  TrailStepProviderHygieneManifest,
} from "../../../contracts/agents/agents.types.js";
import { renderCustomProviderArgs } from "../../execution/agents/agent-process/custom-provider/render-custom-provider-args.js";
import { resolveAgentExecutionConfig } from "../../execution/policy/agent-execution.js";
import { resolveExecutionPolicy } from "../../execution/policy/execution-policy.js";
import {
  buildProviderHygieneArgs,
  PROVIDER_HYGIENE_DIMENSIONS,
  parseTrailStepProviderManifest,
} from "./manifests.js";

function baseManifest(hygiene: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "probe",
    displayName: "Probe",
    working: { supported: false },
    interactive: { supported: false },
    model: { supported: false },
    thinking: { supported: false },
    hygiene,
  };
}

describe("provider hygiene vocabulary table", () => {
  it("covers every field resolved by the execution policy", () => {
    expect(PROVIDER_HYGIENE_DIMENSIONS.map((dimension) => dimension.field).sort()).toEqual(
      Object.keys(resolveAgentExecutionConfig({})).sort(),
    );
  });

  it("drives parsing, argv rendering, policy merge, and placeholder validation per row", () => {
    const execution = resolveAgentExecutionConfig({
      tools: ["Read"],
      skills: [],
      mcp: false,
      extensions: [],
      contextFiles: false,
    });
    const role = {
      tools: "*",
      skills: ["role"],
      mcp: false,
      extensions: ["role"],
      contextFiles: true,
    } as const;
    const overrides: Record<ProviderHygieneDimension, unknown> = {
      tools: ["step"],
      skills: ["step"],
      mcp: true,
      extensions: ["step"],
      contextFiles: false,
    };

    for (const dimension of PROVIDER_HYGIENE_DIMENSIONS) {
      // Parser: canonical capability key, plus the legacy alias when declared.
      const parsedDiagnostics: string[] = [];
      const parsed = parseTrailStepProviderManifest(
        "probe.manifest",
        baseManifest({ [dimension.capability]: { flag: "--flag" } }),
        parsedDiagnostics,
      );
      expect(parsedDiagnostics).toEqual([]);
      expect(parsed?.hygiene?.[dimension.capability]).toEqual({ flag: "--flag" });

      if ("manifestAlias" in dimension) {
        const aliasDiagnostics: string[] = [];
        const aliased = parseTrailStepProviderManifest(
          "probe.manifest",
          baseManifest({ [dimension.manifestAlias]: { flag: "--alias" } }),
          aliasDiagnostics,
        );
        expect(aliasDiagnostics).toEqual([]);
        expect(aliased?.hygiene?.[dimension.capability]).toEqual({ flag: "--alias" });
      }

      // Hygiene argv builder: the row's placeholder receives the rendered flag.
      const hygiene: Partial<Record<ProviderHygieneDimension, TrailStepProviderHygieneCapability>> =
        { [dimension.capability]: { disableFlag: "--dim" } };
      const hygieneArgs = buildProviderHygieneArgs({
        execution,
        hygiene: hygiene as TrailStepProviderHygieneManifest,
      });
      expect(hygieneArgs).toEqual({
        [dimension.placeholder]:
          dimension.render === "tools-allowlist" ? ["--dim", "Read"] : ["--dim"],
      });

      // Custom-provider renderer: the placeholder is recognized as a list var.
      const values: Partial<Record<(typeof dimension)["placeholder"], readonly string[]>> = {};
      values[dimension.placeholder] = ["--arg"];
      expect(
        renderCustomProviderArgs({
          argv: [`{{${dimension.placeholder}}}`],
          values,
          errorCode: "agent_provider_invalid",
          commandDescription: "probe command",
        }),
      ).toEqual(["--arg"]);

      // Execution policy: the field participates in the field-level merge.
      const override = overrides[dimension.field];
      const resolved = resolveExecutionPolicy({
        role,
        global: {
          path: "settings.execution",
          block: { [dimension.field]: override },
        },
      });
      expect(resolved?.[dimension.field]).toEqual(override);
    }
  });
});
