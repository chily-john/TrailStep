import { describe, expect, it } from "vitest";

describe("migrateLegacyCustomProvidersConfig", () => {
  it("rewrites legacy customProviders into providers without dropping interactiveArgs or env", async () => {
    const { migrateLegacyCustomProvidersConfig } = await import("./provider-config-migration.js");

    expect(
      migrateLegacyCustomProvidersConfig({
        customProviders: {
          local: {
            binary: "local-agent",
            args: ["--json"],
            interactiveArgs: ["--tty", "--session", "{{sessionId}}"],
            cwd: "./agents/local",
            env: { API_KEY: "secret", FEATURE_FLAG: "on" },
            model: { supported: true, flag: "--model" },
            thinking: { supported: true, flag: "--thinking", levels: ["low", "high"] },
          },
        },
        agents: {
          default: [{ provider: "local", model: "fast", thinking: "high" }],
        },
      }),
    ).toEqual({
      config: {
        providers: {
          local: {
            source: { type: "legacy-custom-provider" },
            manifest: {
              schemaVersion: 1,
              id: "local",
              displayName: "local",
              working: {
                supported: true,
                command: "local-agent",
                args: ["--json"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: {
                supported: true,
                command: "local-agent",
                args: ["--tty", "--session", "{{sessionId}}"],
              },
              model: { supported: true, flag: "--model" },
              thinking: { supported: true, flag: "--thinking", levels: ["low", "high"] },
              cwd: "./agents/local",
              env: { API_KEY: "secret", FEATURE_FLAG: "on" },
            },
          },
        },
        agents: {
          default: [{ provider: "local", model: "fast", thinking: "high" }],
        },
      },
      diagnostics: [],
    });
  });

  it("keeps refused entries in customProviders and says they were kept in place", async () => {
    const { migrateLegacyCustomProvidersConfig } = await import("./provider-config-migration.js");
    const existingCollision = {
      source: { type: "legacy-custom-provider" },
      manifest: { schemaVersion: 1, id: "collide" },
    };

    const result = migrateLegacyCustomProvidersConfig({
      customProviders: {
        good: { binary: "good-agent" },
        bad: { binary: "" },
        collide: { binary: "colliding-agent" },
        nonObject: "nope",
      },
      providers: { collide: existingCollision },
    });

    expect(result.config.providers).toMatchObject({
      good: { source: { type: "legacy-custom-provider" } },
      collide: existingCollision,
    });
    expect(result.config.customProviders).toEqual({
      bad: { binary: "" },
      collide: { binary: "colliding-agent" },
      nonObject: "nope",
    });
    expect(result.diagnostics).toEqual([
      expect.stringContaining(
        "customProviders.bad.binary must be a non-empty string to migrate; kept in place.",
      ),
      expect.stringContaining(
        "providers.collide already exists; customProviders.collide was not migrated and was kept in place.",
      ),
      expect.stringContaining(
        "customProviders.nonObject must be an object to migrate; kept in place.",
      ),
    ]);
  });
});
