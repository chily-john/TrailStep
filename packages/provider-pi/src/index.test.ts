import { describe, expect, it } from "vitest";

import * as providerPi from "./index.js";

interface ProviderManifestShape {
  readonly id: string;
  readonly displayName: string;
  readonly working: {
    readonly supported: boolean;
    readonly command?: string;
    readonly args?: readonly string[];
    readonly prompt?: { readonly kind?: string; readonly reference?: string };
    readonly output?: {
      readonly style?: string;
      readonly parsing?: { readonly resultField?: string };
    };
    readonly followUp?: {
      readonly supported: boolean;
      readonly reason?: string;
      readonly sessionIdFlag?: string;
      readonly resumeArgs?: readonly string[];
    };
  };
  readonly interactive: {
    readonly supported: boolean;
    readonly command?: string;
    readonly modelFlag?: string;
    readonly requiresSystemPromptFile?: boolean;
    readonly systemPromptFileFlag?: string;
  };
  readonly model: { readonly supported: boolean; readonly flag?: string; readonly reason?: string };
  readonly thinking: {
    readonly supported: boolean;
    readonly flag?: string;
    readonly levels?: readonly string[];
    readonly reason?: string;
  };
  readonly hygiene?: {
    readonly tools?: HygieneCapability;
    readonly skills?: HygieneCapability;
    readonly mcp?: HygieneCapability;
    readonly extensions?: HygieneCapability;
    readonly contextFiles?: HygieneCapability;
    readonly contextSuppression?: HygieneCapability;
  };
}

interface HygieneCapability {
  readonly flag?: string;
  readonly disableFlag?: string;
  readonly enableFlag?: string;
  readonly supported?: boolean;
  readonly reason?: string;
}

interface CoreProvidersApi {
  readonly parseTrailStepProviderManifest: (
    path: string,
    value: unknown,
    diagnostics: string[],
  ) => Record<string, unknown> | undefined;
  readonly buildProviderHygieneArgs: (options: {
    readonly execution: {
      readonly tools: "*" | readonly string[];
      readonly skills: readonly string[];
      readonly mcp: boolean;
      readonly extensions: readonly string[];
      readonly contextFiles: boolean | "project-only";
    };
    readonly hygiene?: unknown;
  }) => Record<string, readonly string[] | undefined>;
}

// Same core parser the `trailstep providers inspect` path uses; loaded from
// workspace source so the package tests do not depend on a built core dist.
const core = (await import(
  new URL("../../core/src/index.ts", import.meta.url).href
)) as CoreProvidersApi;

const manifest = providerPi.trailstepProvider.manifest as unknown as ProviderManifestShape;
const execution = {
  tools: ["probe-tool"],
  skills: [],
  mcp: false,
  extensions: [],
  contextFiles: false,
} as const;

function splitFlag(flag: string): readonly string[] {
  const tokens = flag.split(/\s+/u).filter(Boolean);
  expect(tokens.length, `flag "${flag}" must produce argv tokens`).toBeGreaterThan(0);
  return tokens;
}

function restriction(capability: HygieneCapability | undefined): readonly string[] {
  if (capability === undefined) {
    throw new Error("declared capability is missing");
  }
  const flag = capability.disableFlag ?? capability.flag;
  expect(flag, "declared capability must carry a restriction flag").toBeDefined();
  return splitFlag(flag ?? "");
}

function between(args: readonly string[], open: string, close: string): readonly string[] {
  const start = args.indexOf(open);
  const end = args.indexOf(close);
  expect(start, `${open} present`).toBeGreaterThanOrEqual(0);
  expect(end, `${close} after ${open}`).toBeGreaterThan(start);
  return args.slice(start + 1, end);
}

describe("@trailstep/provider-pi manifest", () => {
  it("parses through the core manifest parser and preserves the exported capabilities", () => {
    const diagnostics: string[] = [];
    const parsed = core.parseTrailStepProviderManifest(
      "trailstepProvider.manifest",
      manifest,
      diagnostics,
    );
    expect(diagnostics).toEqual([]);
    expect(parsed).toBeDefined();
    expect(parsed?.id).toBe("pi");
    expect(parsed?.displayName).toBe(manifest.displayName);
    expect(parsed?.working).toEqual(manifest.working);
    expect(parsed?.interactive).toEqual(manifest.interactive);
    expect(parsed?.model).toEqual(manifest.model);
    expect(parsed?.thinking).toEqual(manifest.thinking);
    expect(parsed?.hygiene).toEqual(manifest.hygiene);
  });

  it("wires model, thinking, interactive, and follow-up flags into the manifest templates", () => {
    const args = [...(manifest.working.args ?? [])];
    expect(manifest.working.supported).toBe(true);
    expect(manifest.working.command).toBeTruthy();
    expect(manifest.working.prompt?.kind).toBe("prompt-file");
    expect(args).toContain("@{{promptFile}}");
    expect(["provider-output-file", "stdout-json-envelope", "stdout-jsonl-transcript"]).toContain(
      manifest.working.output?.style,
    );
    if (manifest.working.output?.style === "provider-output-file") {
      expect(args).toContain("{{outputFile}}");
    }

    expect(manifest.model.supported).toBe(true);
    const modelBlock = between(args, "{{#model}}", "{{/model}}");
    expect(modelBlock.join(" ")).toContain("{{model}}");
    if (manifest.model.flag !== undefined) {
      expect(splitFlag(manifest.model.flag).length).toBeGreaterThan(0);
      expect(modelBlock.join(" ")).toContain(manifest.model.flag);
    }

    expect(manifest.thinking.supported).toBe(true);
    expect((manifest.thinking.levels ?? []).length).toBeGreaterThan(0);
    const thinkingBlock = between(args, "{{#thinking}}", "{{/thinking}}");
    expect(thinkingBlock.join(" ")).toContain("{{thinking}}");
    if (manifest.thinking.flag !== undefined) {
      expect(splitFlag(manifest.thinking.flag).length).toBeGreaterThan(0);
      expect(thinkingBlock.join(" ")).toContain(manifest.thinking.flag);
    }

    expect(manifest.interactive.supported).toBe(true);
    expect(manifest.interactive.command).toBeTruthy();

    const followUp = manifest.working.followUp;
    if (followUp === undefined) {
      throw new Error("follow-up capability must be declared");
    }
    expect(followUp.supported).toBe(true);
    expect(splitFlag(followUp.sessionIdFlag ?? "").length).toBeGreaterThan(0);
    const resumeArgs = [...(followUp.resumeArgs ?? [])];
    expect(resumeArgs).toContain("{{sessionId}}");
    const resumeModelBlock = between(resumeArgs, "{{#model}}", "{{/model}}");
    expect(resumeModelBlock.join(" ")).toContain("{{model}}");
    if (manifest.model.flag !== undefined) {
      expect(resumeModelBlock.join(" ")).toContain(manifest.model.flag);
    }
    const resumeThinkingBlock = between(resumeArgs, "{{#thinking}}", "{{/thinking}}");
    expect(resumeThinkingBlock.join(" ")).toContain("{{thinking}}");
    if (manifest.thinking.flag !== undefined) {
      expect(resumeThinkingBlock.join(" ")).toContain(manifest.thinking.flag);
    }
  });

  it("renders every declared hygiene flag into core argv fragments", () => {
    const hygiene = manifest.hygiene;
    if (hygiene === undefined) {
      throw new Error("hygiene capability block must be declared");
    }
    const rendered = core.buildProviderHygieneArgs({ execution, hygiene });
    expect(rendered.tools).toEqual(
      hygiene.tools === undefined ? undefined : [...restriction(hygiene.tools), "probe-tool"],
    );
    expect(rendered.skills).toEqual(
      hygiene.skills === undefined ? undefined : [...restriction(hygiene.skills)],
    );
    expect(rendered.mcpArgs).toEqual(
      hygiene.mcp === undefined ? undefined : [...restriction(hygiene.mcp)],
    );
    expect(rendered.extensionsArgs).toEqual(
      hygiene.extensions === undefined ? undefined : [...restriction(hygiene.extensions)],
    );
    const contextFiles = hygiene.contextFiles ?? hygiene.contextSuppression;
    expect(rendered.contextFilesArgs).toEqual(
      contextFiles === undefined ? undefined : [...restriction(contextFiles)],
    );
    const args = [...(manifest.working.args ?? [])];
    for (const placeholder of [
      "{{tools}}",
      "{{skills}}",
      "{{mcpArgs}}",
      "{{extensionsArgs}}",
      "{{contextFilesArgs}}",
    ]) {
      expect(args).toContain(placeholder);
    }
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
  it("renders a golden byte-identical lean hygiene argv", () => {
    const hygiene = manifest.hygiene;
    if (hygiene === undefined) {
      throw new Error("hygiene capability block must be declared");
    }
    expect(core.buildProviderHygieneArgs({ execution, hygiene })).toEqual({
      tools: ["--tools", "probe-tool"],
      skills: ["--no-skills"],
      mcpArgs: ["--no-mcp"],
      extensionsArgs: ["--no-extensions"],
      contextFilesArgs: ["--no-context-files"],
    });
  });
});
