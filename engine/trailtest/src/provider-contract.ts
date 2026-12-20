import assert from "node:assert/strict";

import {
  buildProviderHygieneArgs,
  type ProviderHygieneArgs,
  parseTrailStepProviderManifest,
  type TrailStepProviderHygieneCapability,
  type TrailStepProviderHygieneManifest,
  type TrailStepProviderManifest,
  type TrailStepProviderOutputStyle,
  type TrailStepProviderPackageDefinition,
} from "@trailstep/core";

/**
 * Reusable typed contract harness for provider packages. It owns the shared
 * manifest assertions once, through `@trailstep/core`'s public parser and
 * hygiene builder; provider packages supply only their expected behavior.
 */
export interface ProviderManifestContractExpectation {
  readonly id: string;
  readonly working: {
    readonly outputStyle: TrailStepProviderOutputStyle;
    readonly followUp: { readonly supported: boolean };
  };
  readonly model: { readonly hasFlag: boolean };
  readonly thinking: {
    readonly supported: boolean;
    readonly hasFlag: boolean;
    readonly hasLevels: boolean;
  };
  readonly interactive: {
    readonly hasModelFlag: boolean;
    readonly requiresSystemPromptFile: boolean;
  };
  readonly hygiene: {
    readonly dimensions: readonly string[];
    readonly rendered: ProviderHygieneArgs;
  };
}

const EXECUTION = {
  tools: ["probe-tool"],
  skills: [],
  mcp: false,
  extensions: [],
  contextFiles: false,
} as const;

const HYGIENE_PLACEHOLDERS = [
  "{{tools}}",
  "{{skills}}",
  "{{mcpArgs}}",
  "{{extensionsArgs}}",
  "{{contextFilesArgs}}",
] as const;

function splitFlag(flag: string, message: string): readonly string[] {
  const tokens = flag.split(/\s+/u).filter(Boolean);
  assert.ok(tokens.length > 0, `${message}: flag ${JSON.stringify(flag)} must produce argv tokens`);
  return tokens;
}

function between(
  args: readonly string[],
  open: string,
  close: string,
  label: string,
): readonly string[] {
  const start = args.indexOf(open);
  const end = args.indexOf(close);
  assert.ok(start >= 0, `${label}: ${open} must be present`);
  assert.ok(end > start, `${label}: ${close} must follow ${open}`);
  return args.slice(start + 1, end);
}

function restriction(
  capability: TrailStepProviderHygieneCapability | undefined,
  dimension: string,
): readonly string[] {
  assert.ok(capability !== undefined, `declared hygiene capability "${dimension}" is missing`);
  const flag = capability.disableFlag ?? capability.flag;
  assert.ok(
    flag !== undefined,
    `declared hygiene capability "${dimension}" must carry a restriction flag`,
  );
  return splitFlag(flag, `hygiene capability "${dimension}"`);
}

/**
 * Assert every shared provider-manifest invariant for one provider package.
 * Every assertion is unconditional: removing a declared flag, capability,
 * placeholder, or follow-up behavior fails here instead of skipping a branch.
 */
export function assertProviderManifestContract(
  provider: TrailStepProviderPackageDefinition,
  expectation: ProviderManifestContractExpectation,
): void {
  const manifest: TrailStepProviderManifest = provider.manifest;

  const diagnostics: string[] = [];
  const parsed = parseTrailStepProviderManifest(
    "trailstepProvider.manifest",
    manifest,
    diagnostics,
  );
  assert.deepStrictEqual(
    diagnostics,
    [],
    "parser must accept the shipped manifest without diagnostics",
  );
  assert.ok(parsed !== undefined, "parser must return the parsed manifest");
  assert.deepStrictEqual(parsed, manifest, "parser must preserve every exported capability");
  assert.strictEqual(parsed.id, expectation.id, "manifest id must match the provider package");

  const args = [...(manifest.working.args ?? [])];
  assert.ok(manifest.working.supported, "working Agent support must be declared");
  assert.ok(manifest.working.command, "working command must be declared");
  assert.strictEqual(
    manifest.working.prompt?.kind,
    "prompt-file",
    "working prompt must be a prompt-file reference",
  );
  assert.ok(args.includes("@{{promptFile}}"), "working args must reference @{{promptFile}}");
  assert.strictEqual(
    manifest.working.output?.style,
    expectation.working.outputStyle,
    "working output style must match the provider contract",
  );
  if (expectation.working.outputStyle === "provider-output-file") {
    assert.ok(
      args.includes("{{outputFile}}"),
      "provider-output-file args must carry {{outputFile}}",
    );
  }
  for (const placeholder of HYGIENE_PLACEHOLDERS) {
    assert.ok(args.includes(placeholder), `working args must carry the ${placeholder} placeholder`);
  }

  assert.ok(manifest.model.supported, "model support must be declared");
  const modelBlock = between(args, "{{#model}}", "{{/model}}", "working args");
  assert.ok(modelBlock.join(" ").includes("{{model}}"), "model block must carry {{model}}");
  if (expectation.model.hasFlag) {
    assert.ok(manifest.model.flag !== undefined, "model flag must be declared");
    splitFlag(manifest.model.flag, "model");
    assert.ok(
      modelBlock.join(" ").includes(manifest.model.flag),
      "model block must include the declared model flag",
    );
  } else {
    assert.strictEqual(manifest.model.flag, undefined, "model flag must stay absent");
  }

  assert.strictEqual(
    manifest.thinking.supported,
    expectation.thinking.supported,
    "thinking support must match the provider contract",
  );
  if (expectation.thinking.supported) {
    if (expectation.thinking.hasLevels) {
      assert.ok(
        (manifest.thinking.levels ?? []).length > 0,
        "supported thinking must declare at least one level",
      );
    }
    const thinkingBlock = between(args, "{{#thinking}}", "{{/thinking}}", "working args");
    assert.ok(
      thinkingBlock.join(" ").includes("{{thinking}}"),
      "thinking block must carry {{thinking}}",
    );
    if (expectation.thinking.hasFlag) {
      assert.ok(manifest.thinking.flag !== undefined, "thinking flag must be declared");
      splitFlag(manifest.thinking.flag, "thinking");
      assert.ok(
        thinkingBlock.join(" ").includes(manifest.thinking.flag),
        "thinking block must include the declared thinking flag",
      );
    } else {
      assert.strictEqual(manifest.thinking.flag, undefined, "thinking flag must stay absent");
    }
  } else {
    assert.ok(
      !args.includes("{{#thinking}}") && !args.includes("{{thinking}}"),
      "unsupported thinking must not add a thinking template block",
    );
  }

  assert.ok(manifest.interactive.supported, "interactive support must be declared");
  assert.ok(manifest.interactive.command, "interactive command must be declared");
  assert.strictEqual(
    manifest.interactive.requiresSystemPromptFile === true,
    expectation.interactive.requiresSystemPromptFile,
    "interactive system-prompt-file requirement must match the provider contract",
  );
  if (expectation.interactive.requiresSystemPromptFile) {
    assert.ok(
      manifest.interactive.systemPromptFileFlag !== undefined,
      "system-prompt-file requirement must declare its flag",
    );
    assert.strictEqual(
      splitFlag(manifest.interactive.systemPromptFileFlag, "interactive system-prompt-file").length,
      1,
      "interactive system-prompt-file flag must be one argv token",
    );
  } else {
    assert.strictEqual(
      manifest.interactive.requiresSystemPromptFile,
      undefined,
      "interactive system-prompt-file requirement must stay absent",
    );
  }
  if (expectation.interactive.hasModelFlag) {
    assert.ok(
      manifest.interactive.modelFlag !== undefined,
      "interactive model flag must be declared",
    );
    splitFlag(manifest.interactive.modelFlag, "interactive model");
  } else {
    assert.strictEqual(
      manifest.interactive.modelFlag,
      undefined,
      "interactive model flag must stay absent",
    );
  }

  const followUp = manifest.working.followUp;
  assert.ok(followUp !== undefined, "follow-up capability must be declared");
  assert.strictEqual(
    followUp.supported,
    expectation.working.followUp.supported,
    "follow-up support must match the provider contract",
  );
  if (expectation.working.followUp.supported) {
    assert.ok(
      followUp.sessionIdFlag !== undefined,
      "supported follow-up must declare sessionIdFlag",
    );
    splitFlag(followUp.sessionIdFlag, "follow-up session id");
    const resumeArgs = [...(followUp.resumeArgs ?? [])];
    assert.ok(
      resumeArgs.includes("{{sessionId}}"),
      "follow-up resume args must carry {{sessionId}}",
    );
    const resumeModelBlock = between(
      resumeArgs,
      "{{#model}}",
      "{{/model}}",
      "follow-up resume args",
    );
    assert.ok(
      resumeModelBlock.join(" ").includes("{{model}}"),
      "resume model block must carry {{model}}",
    );
    if (expectation.model.hasFlag) {
      assert.ok(
        resumeModelBlock.join(" ").includes(manifest.model.flag ?? ""),
        "resume model block must include the declared model flag",
      );
    }
    if (expectation.thinking.supported) {
      const resumeThinkingBlock = between(
        resumeArgs,
        "{{#thinking}}",
        "{{/thinking}}",
        "follow-up resume args",
      );
      assert.ok(
        resumeThinkingBlock.join(" ").includes("{{thinking}}"),
        "resume thinking block must carry {{thinking}}",
      );
      if (expectation.thinking.hasFlag) {
        assert.ok(
          resumeThinkingBlock.join(" ").includes(manifest.thinking.flag ?? ""),
          "resume thinking block must include the declared thinking flag",
        );
      }
    } else {
      assert.ok(
        !resumeArgs.includes("{{#thinking}}") && !resumeArgs.includes("{{thinking}}"),
        "resume args must not add thinking when thinking is unsupported",
      );
    }
  } else {
    assert.ok(
      followUp.reason !== undefined && followUp.reason.trim() !== "",
      "unsupported follow-up must declare a reason",
    );
    assert.strictEqual(
      followUp.sessionIdFlag,
      undefined,
      "unsupported follow-up must not declare sessionIdFlag",
    );
    assert.strictEqual(
      followUp.resumeArgs,
      undefined,
      "unsupported follow-up must not declare resumeArgs",
    );
  }

  const hygiene = manifest.hygiene;
  assert.ok(hygiene !== undefined, "hygiene capability block must be declared");
  const dimensions = expectation.hygiene.dimensions;
  const actualDimensions = Object.keys(hygiene).sort();
  assert.deepStrictEqual(
    actualDimensions,
    [...dimensions].sort(),
    "hygiene capability dimensions must match the provider contract",
  );
  for (const dimension of dimensions) {
    const capability = hygiene[dimension as keyof TrailStepProviderHygieneManifest];
    restriction(capability, dimension);
  }
  assert.deepStrictEqual(
    buildProviderHygieneArgs({ execution: EXECUTION, hygiene }),
    expectation.hygiene.rendered,
    "hygiene argv must stay byte-identical to the golden lean rendering",
  );
}
