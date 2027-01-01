import { describe, expect, it } from "vitest";
import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import { parseTrailStepConfig } from "./parse-trailstep-config.js";

function storageDiagnostics(storage: unknown): readonly string[] {
  try {
    parseTrailStepConfig({ version: 1, customProviders: {}, agents: {}, storage });
  } catch (error) {
    if (!(error instanceof TrailStepFailureError)) {
      throw error;
    }
    expect(error.failure.code).toBe("validation_failed");
    const details = error.failure.details as { readonly diagnostics?: readonly string[] };
    return details.diagnostics ?? [];
  }
  throw new Error("Expected parseTrailStepConfig to reject invalid storage lifecycle config.");
}

describe("parseTrailStepConfig", () => {
  it("parses top-level provider registrations and validates agent targets against providers", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      providers: {
        "echo-agent": {
          source: { type: "local-manifest", path: "./echo-provider.json" },
          manifest: {
            schemaVersion: 1,
            id: "echo-agent",
            displayName: "Echo Agent",
            working: {
              supported: true,
              command: "echo-agent",
              args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
              prompt: { kind: "prompt-file" },
              output: { style: "provider-output-file" },
            },
            interactive: { supported: false, reason: "No interactive mode" },
            model: { supported: false },
            thinking: { supported: false },
          },
        },
      },
      agents: {
        default: [{ provider: "echo-agent" }],
      },
    });

    expect(parsed.providers["echo-agent"]?.manifest.displayName).toBe("Echo Agent");
    expect(parsed.agents.default).toEqual([{ provider: "echo-agent" }]);
    expect(parsed.customProviders).toEqual({});
  });

  it("parses literal unified agent entries and custom providers", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {
        local: {
          binary: "local-agent",
          args: ["--json"],
          interactiveArgs: ["--tty"],
          cwd: ".",
          env: { STEP: "kit" },
        },
      },
      agents: {
        default: [{ provider: "local", model: "fast" }],
      },
      workflows: {
        review: {
          agents: {
            reviewer: [{ provider: "local", thinking: "high" }],
          },
        },
      },
    });

    expect(parsed).toEqual({
      version: 1,
      customProviders: {
        local: {
          binary: "local-agent",
          args: ["--json"],
          interactiveArgs: ["--tty"],
          cwd: ".",
          env: { STEP: "kit" },
        },
      },
      agents: {
        default: [{ provider: "local", model: "fast" }],
      },
      workflows: {
        review: {
          agents: {
            reviewer: [{ provider: "local", thinking: "high" }],
          },
        },
      },
    });
  });

  it("parses custom provider capability fields", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {
        local: {
          binary: "local-agent",
          model: { supported: true, flag: "--model" },
          thinking: { supported: true, flag: "--thinking", levels: ["low", "high"] },
        },
      },
      agents: {
        default: [{ provider: "local" }],
      },
    });

    expect(parsed.customProviders.local).toEqual({
      binary: "local-agent",
      model: { supported: true, flag: "--model" },
      thinking: { supported: true, flag: "--thinking", levels: ["low", "high"] },
    });
  });

  it("exposes legacy customProviders through the unified providers path after parsing", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {
        local: {
          binary: "local-agent",
          args: ["--json"],
          interactiveArgs: ["--tty"],
          env: { API_KEY: "secret" },
          cwd: "./agents/local",
        },
      },
      agents: {
        default: [{ provider: "local" }],
      },
    });

    expect(parsed.providers).toHaveProperty("local");
    expect(parsed.agents.default).toEqual([{ provider: "local" }]);
  });

  it("fails when providers and customProviders declare the same provider id", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        providers: {
          local: {
            source: { type: "local-manifest", path: "./providers/local.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "local",
              displayName: "Local Provider",
              working: {
                supported: true,
                command: "local-agent",
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: { supported: false, reason: "No interactive mode" },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        customProviders: {
          local: {
            binary: "legacy-local-agent",
          },
        },
        agents: {
          default: [{ provider: "local" }],
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject duplicate provider ids.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "providers.local conflicts with legacy customProviders.local. Rename one provider id or migrate customProviders.local to providers.local.",
        ],
      });
    }
  });

  it("normalizes empty model override strings to omitted values", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {
        claude: { binary: "claude" },
        codex: { binary: "codex" },
      },
      agents: {
        default: [{ provider: "claude", model: "" }],
      },
      workflows: {
        review: {
          agents: {
            reviewer: [{ provider: "codex", model: "   " }],
          },
        },
      },
    });

    expect(parsed.agents.default?.[0]).toEqual({ provider: "claude" });
    expect(parsed.agents.default?.[0]).not.toHaveProperty("model");
    expect(parsed.workflows?.review?.agents?.reviewer?.[0]).toEqual({ provider: "codex" });
    expect(parsed.workflows?.review?.agents?.reviewer?.[0]).not.toHaveProperty("model");
  });

  it("expands agent refs from the top-level reusable agents map", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {
        claude: { binary: "claude" },
        codex: { binary: "codex" },
        gemini: { binary: "gemini" },
      },
      agents: {
        workerA: [{ provider: "claude", model: "haiku" }],
        workerB: [{ provider: "codex" }, { ref: "workerA" }],
        medium: [{ ref: "workerB" }],
      },
      workflows: {
        review: {
          agents: {
            workerA: [{ provider: "gemini" }],
            reviewer: [{ ref: "workerA" }],
          },
        },
      },
    });

    expect(parsed.agents.medium).toEqual([
      { provider: "codex" },
      { provider: "claude", model: "haiku" },
    ]);
    expect(parsed.workflows?.review?.agents?.reviewer).toEqual([
      { provider: "claude", model: "haiku" },
    ]);
  });

  it("fails with diagnostics for unknown agent refs", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {
          medium: [{ ref: "missing" }],
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject unknown refs.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("agent_ref_unknown");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: ["agents.medium[0].ref references unknown agent 'missing'."],
      });
    }
  });

  it("fails with diagnostics for cyclic agent refs", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {
          workerA: [{ ref: "workerB" }],
          workerB: [{ ref: "workerA" }],
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject cyclic refs.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("agent_ref_cycle");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "agents.workerA[0].ref creates an agent ref cycle: workerA -> workerB -> workerA.",
        ],
      });
    }
  });

  it("parses retry and numeric timeout settings", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      settings: { retry: { maxAttempts: 3 }, timeout: 30_000 },
      workflows: {
        review: { settings: { retry: { maxAttempts: 4 }, timeout: 10_000 } },
      },
    });

    expect(parsed.settings?.retry).toEqual({ maxAttempts: 3 });
    expect(parsed.settings?.timeout).toBe(30_000);
    expect(parsed.workflows?.review?.settings?.retry).toEqual({ maxAttempts: 4 });
    expect(parsed.workflows?.review?.settings?.timeout).toBe(10_000);
  });

  it("parses opt-in evidence settings and defaults usage to false", () => {
    const disabled = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      settings: { evidence: { schemaVersion: 1 } },
    });
    expect(disabled.settings?.evidence).toEqual({ schemaVersion: 1, usage: false });

    const enabled = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      settings: {
        evidence: {
          schemaVersion: 1,
          usage: true,
          providerRoots: { pi: ["/authorized/pi", "relative/root"] },
          futureKey: "drop-me",
        },
      },
      workflows: {
        review: {
          settings: {
            evidence: { schemaVersion: 1, usage: false, providerRoots: { pi: [] } },
          },
        },
      },
    });

    expect(enabled.settings?.evidence).toEqual({
      schemaVersion: 1,
      usage: true,
      providerRoots: { pi: ["/authorized/pi", "relative/root"] },
    });
    expect(enabled.workflows?.review?.settings?.evidence).toEqual({
      schemaVersion: 1,
      usage: false,
      providerRoots: { pi: [] },
    });
  });

  it("rejects unsupported evidence versions, bad usage flags and unsafe roots", () => {
    const expectDiagnostic = (evidence: unknown, diagnostic: string): void => {
      try {
        parseTrailStepConfig({
          version: 1,
          customProviders: {},
          agents: {},
          settings: { evidence },
        });
        throw new Error("Expected parseTrailStepConfig to reject invalid evidence settings.");
      } catch (error) {
        expect(error).toBeInstanceOf(TrailStepFailureError);
        expect((error as TrailStepFailureError).failure.details).toEqual({
          diagnostics: [diagnostic],
        });
      }
    };

    expectDiagnostic(
      { schemaVersion: 2, usage: false },
      "settings.evidence.schemaVersion must be 1.",
    );
    expectDiagnostic(
      { schemaVersion: 1, usage: "yes" },
      "settings.evidence.usage must be a boolean when present.",
    );
    expectDiagnostic(
      { schemaVersion: 1, usage: true, providerRoots: { pi: "not-an-array" } },
      "settings.evidence.providerRoots.pi must be an array of authorized root paths.",
    );
    expectDiagnostic(
      { schemaVersion: 1, usage: true, providerRoots: { pi: ["bad\u0000root"] } },
      "settings.evidence.providerRoots.pi roots must be non-empty bounded strings without control characters.",
    );
  });

  it("normalizes empty retry settings so they do not shadow lower-precedence policies", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      settings: { retry: {} },
      workflows: {
        review: { settings: { retry: {} } },
      },
    });

    expect(parsed.settings).toEqual({});
    expect(parsed.workflows?.review?.settings).toEqual({});
  });

  it("tolerates and ignores the retired mcp.perWorkflowTools key", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      mcp: { perWorkflowTools: false },
    });

    expect(parsed.mcp).toBeUndefined();
  });

  it("ignores malformed legacy mcp.perWorkflowTools without diagnostics", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      mcp: { perWorkflowTools: "yes" },
    });

    expect(parsed.mcp).toBeUndefined();
  });

  it("parses storage lifecycle retention durations, tmp retention, and workflow overrides", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      storage: {
        lifecycle: {
          enabled: true,
          archiveAfter: "7d",
          deleteAfter: "30d",
          tmp: { archiveAfter: "1d", deleteAfter: "2d" },
          runOn: ["run", "runs"],
          throttle: "12h",
          workflows: {
            review: { archiveAfter: "2d", deleteAfter: false },
          },
        },
      },
    });

    expect(parsed.storage?.lifecycle).toEqual({
      enabled: true,
      archiveAfter: "7d",
      deleteAfter: "30d",
      tmp: { archiveAfter: "1d", deleteAfter: "2d" },
      runOn: ["run", "runs"],
      throttle: "12h",
      workflows: {
        review: { archiveAfter: "2d", deleteAfter: false },
      },
    });
  });

  it("accepts throttle false and per-field false retention opt-outs", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      storage: {
        lifecycle: {
          enabled: false,
          archiveAfter: false,
          deleteAfter: false,
          tmp: { archiveAfter: false, deleteAfter: "4d" },
          throttle: false,
        },
      },
    });

    expect(parsed.storage?.lifecycle).toEqual({
      enabled: false,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: false, deleteAfter: "4d" },
      throttle: false,
    });
  });

  it("parses explicit storage lifecycle cleaners and omits the field when absent", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      storage: {
        lifecycle: {
          cleaners: [
            { ref: "@mountain/flows#worktrees" },
            {
              ref: "./local-cleaner.js#clean",
              options: { mode: "safe", depth: 2, nested: { flags: [true, null] } },
              timeoutMs: 600_000,
            },
          ],
        },
      },
    });

    expect(parsed.storage?.lifecycle).toEqual({
      cleaners: [
        { ref: "@mountain/flows#worktrees" },
        {
          ref: "./local-cleaner.js#clean",
          options: { mode: "safe", depth: 2, nested: { flags: [true, null] } },
          timeoutMs: 600_000,
        },
      ],
    });

    const withoutCleaners = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      agents: {},
      storage: { lifecycle: { enabled: true } },
    });
    expect(withoutCleaners.storage?.lifecycle).toEqual({ enabled: true });
    expect(withoutCleaners.storage?.lifecycle).not.toHaveProperty("cleaners");
  });

  it("rejects unknown storage lifecycle cleaner keys with path-specific diagnostics", () => {
    expect(
      storageDiagnostics({
        lifecycle: {
          cleaners: [
            {
              ref: "@mountain/flows#worktrees",
              argv: ["rm"],
              command: "rm",
              schedule: "daily",
              runOn: ["run"],
              enabled: true,
            },
          ],
        },
      }),
    ).toEqual([
      "storage.lifecycle.cleaners.0.argv is not a supported cleaner field; supported fields are ref, options, timeoutMs.",
      "storage.lifecycle.cleaners.0.command is not a supported cleaner field; supported fields are ref, options, timeoutMs.",
      "storage.lifecycle.cleaners.0.schedule is not a supported cleaner field; supported fields are ref, options, timeoutMs.",
      "storage.lifecycle.cleaners.0.runOn is not a supported cleaner field; supported fields are ref, options, timeoutMs.",
      "storage.lifecycle.cleaners.0.enabled is not a supported cleaner field; supported fields are ref, options, timeoutMs.",
    ]);
  });

  it("rejects malformed storage lifecycle cleaners, duplicate refs and invalid bounds", () => {
    expect(storageDiagnostics({ lifecycle: { cleaners: "@mountain/flows#worktrees" } })).toEqual([
      "storage.lifecycle.cleaners must be an array when present.",
    ]);
    expect(storageDiagnostics({ lifecycle: { cleaners: [17] } })).toEqual([
      "storage.lifecycle.cleaners.0 must be a plain object.",
    ]);
    expect(storageDiagnostics({ lifecycle: { cleaners: [{}] } })).toEqual([
      "storage.lifecycle.cleaners.0.ref is required.",
    ]);
    expect(
      storageDiagnostics({
        lifecycle: { cleaners: [{ ref: "node_modules/pkg#clean" }] },
      }),
    ).toEqual([
      "storage.lifecycle.cleaners.0.ref is invalid: cleaner ref must not contain a node_modules segment.",
    ]);
    expect(
      storageDiagnostics({
        lifecycle: {
          cleaners: [
            { ref: "@mountain/flows#worktrees" },
            { ref: "@mountain/flows#worktrees", timeoutMs: 1000 },
          ],
        },
      }),
    ).toEqual([
      'storage.lifecycle.cleaners.1.ref duplicates ref "@mountain/flows#worktrees" declared at storage.lifecycle.cleaners.0.ref.',
    ]);
    for (const timeoutMs of [0, -1, 1.5, 600_001, "1000"]) {
      expect(
        storageDiagnostics({
          lifecycle: { cleaners: [{ ref: "./local.js#clean", timeoutMs }] },
        }),
      ).toEqual([
        "storage.lifecycle.cleaners.0.timeoutMs must be a positive integer at most 600000.",
      ]);
    }
    expect(
      storageDiagnostics({
        lifecycle: { cleaners: [{ ref: "./local.js#clean", options: [] }] },
      }),
    ).toEqual(["storage.lifecycle.cleaners.0.options must be a plain JSON object when present."]);
    expect(
      storageDiagnostics({
        lifecycle: {
          cleaners: [{ ref: "./local.js#clean", options: { bad: undefined } }],
        },
      }),
    ).toEqual(["storage.lifecycle.cleaners.0.options.bad must be a plain JSON value."]);
    expect(
      storageDiagnostics({
        lifecycle: {
          cleaners: [{ ref: "./local.js#clean", options: { n: Number.NaN } }],
        },
      }),
    ).toEqual(["storage.lifecycle.cleaners.0.options.n must be a finite JSON number."]);
  });

  it("reports storage lifecycle parsing diagnostics", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {},
        storage: {
          lifecycle: {
            enabled: "yes",
            archiveAfter: "soon",
            deleteAfter: 30,
            tmp: { archiveAfter: "1fortnight", deleteAfter: 2 },
            runOn: ["run", "invalid"],
            throttle: 1,
            workflows: {
              review: { archiveAfter: "1fortnight" },
            },
          },
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject invalid storage lifecycle config.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "storage.lifecycle.runOn entries must be one of run, open, or runs.",
          "storage.lifecycle.enabled must be a boolean when present.",
          "storage.lifecycle.throttle must be a duration string (for example 1h, 30m, or 2w) or false when present.",
          "storage.lifecycle.archiveAfter must be a duration string (for example 7d, 12h, or 2w) or false when present.",
          "storage.lifecycle.deleteAfter must be a duration string (for example 7d, 12h, or 2w) or false when present.",
          "storage.lifecycle.tmp.archiveAfter must be a duration string (for example 7d, 12h, or 2w) or false when present.",
          "storage.lifecycle.tmp.deleteAfter must be a duration string (for example 7d, 12h, or 2w) or false when present.",
          "storage.lifecycle.workflows.review.archiveAfter must be a duration string (for example 7d, 12h, or 2w) or false when present.",
        ],
      });
    }
  });

  it("rejects an invalid throttle duration string with a clear diagnostic", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {},
        storage: { lifecycle: { throttle: "soon" } },
      });
      throw new Error("Expected parseTrailStepConfig to reject an invalid throttle duration.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "storage.lifecycle.throttle must be a duration string (for example 1h, 30m, or 2w) or false when present.",
        ],
      });
    }
  });

  it("reports the legacy compressAfter key as renamed at every lifecycle scope", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {},
        storage: {
          lifecycle: {
            compressAfter: "7d",
            tmp: { compressAfter: "1d" },
            workflows: {
              review: { compressAfter: "2d" },
            },
          },
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject the legacy compressAfter key.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "storage.lifecycle.compressAfter has been renamed to archiveAfter; use archiveAfter.",
          "storage.lifecycle.tmp.compressAfter has been renamed to archiveAfter; use archiveAfter.",
          "storage.lifecycle.workflows.review.compressAfter has been renamed to archiveAfter; use archiveAfter.",
        ],
      });
    }
  });

  it("rejects object timeout settings", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {},
        settings: { timeout: { timeoutMs: 30_000 } },
        workflows: {
          review: { settings: { timeout: { timeoutMs: 10_000 } } },
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject object timeout settings.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "settings.timeout must be an integer number of milliseconds greater than or equal to 1.",
          "workflows.review.settings.timeout must be an integer number of milliseconds greater than or equal to 1.",
        ],
      });
    }
  });

  it("rejects invalid timeout and stallTimeout values at parse time with full config paths", () => {
    for (const value of [0, -1, 1.5, "1000", true]) {
      try {
        parseTrailStepConfig({
          version: 1,
          customProviders: {},
          agents: {},
          settings: { timeout: value, stallTimeout: value },
          workflows: {
            review: { settings: { timeout: value, stallTimeout: value } },
          },
        });
        throw new Error(`Expected parseTrailStepConfig to reject ${String(value)}.`);
      } catch (error) {
        expect(error).toBeInstanceOf(TrailStepFailureError);
        expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
        expect((error as TrailStepFailureError).failure.details).toEqual({
          diagnostics: [
            "settings.timeout must be an integer number of milliseconds greater than or equal to 1.",
            "settings.stallTimeout must be an integer number of milliseconds greater than or equal to 1.",
            "workflows.review.settings.timeout must be an integer number of milliseconds greater than or equal to 1.",
            "workflows.review.settings.stallTimeout must be an integer number of milliseconds greater than or equal to 1.",
          ],
        });
      }
    }
  });

  it("normalises legacy customProviders cwd and env into the typed manifest shape", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {
        local: {
          binary: "local-agent",
          cwd: "/tmp/provider-root",
          env: { API_KEY: "secret", required: "not-an-array" },
        },
      },
      agents: { default: [{ provider: "local" }] },
    });

    const registration = parsed.providers.local;
    expect(registration).toBeDefined();
    if (registration === undefined) {
      throw new Error("Expected legacy customProvider registration to be present.");
    }
    expect(registration.source).toEqual({ type: "legacy-custom-provider" });
    expect(registration.manifest.cwd).toBe("/tmp/provider-root");
    expect(registration.manifest.env).toEqual({
      values: { API_KEY: "secret", required: "not-an-array" },
    });
    expect(registration.manifest.env?.required).toBeUndefined();
    expect(parsed.customProviders.local).toEqual({
      binary: "local-agent",
      cwd: "/tmp/provider-root",
      env: { API_KEY: "secret", required: "not-an-array" },
    });
  });

  it("normalises a stored legacy-custom-provider manifest env map and cwd", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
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
              prompt: { kind: "prompt-file" },
              output: { style: "provider-output-file" },
            },
            interactive: { supported: true, command: "local-agent", args: ["{{prompt}}"] },
            model: { supported: false },
            thinking: { supported: false },
            cwd: "./agents/local",
            env: { API_KEY: "secret" },
          },
        },
      },
      agents: { default: [{ provider: "local" }] },
    });

    expect(parsed.providers.local?.manifest.cwd).toBe("./agents/local");
    expect(parsed.providers.local?.manifest.env).toEqual({ values: { API_KEY: "secret" } });
  });

  it("validates retry and spawnRetry settings at parse time with full config paths", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {},
        settings: {
          retry: { maxAttempts: "2", retryOn: "sometimes" },
          spawnRetry: {
            maxAttempts: 0,
            baseDelayMs: -1,
            factor: 0.5,
            maxDelayMs: Number.POSITIVE_INFINITY,
          },
        },
        workflows: {
          review: {
            settings: {
              retry: { maxAttempts: 1.5 },
              spawnRetry: { factor: 0.5 },
            },
          },
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject invalid retry settings.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "settings.retry.maxAttempts must be an integer greater than or equal to 1.",
          'settings.retry.retryOn must be either "transient" or "always".',
          "settings.spawnRetry.maxAttempts must be an integer greater than or equal to 1.",
          "settings.spawnRetry.baseDelayMs must be a non-negative finite number.",
          "settings.spawnRetry.factor must be a finite number greater than or equal to 1.",
          "settings.spawnRetry.maxDelayMs must be a non-negative finite number.",
          "workflows.review.settings.retry.maxAttempts must be an integer greater than or equal to 1.",
          "workflows.review.settings.spawnRetry.factor must be a finite number greater than or equal to 1.",
        ],
      });
    }
  });

  it("rejects non-object spawnRetry settings at parse time", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {},
        settings: { spawnRetry: "fast" },
      });
      throw new Error("Expected parseTrailStepConfig to reject non-object spawnRetry.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: ["settings.spawnRetry must be an object when present."],
      });
    }
  });

  it("requires the unified custom provider and agent mapping keys", () => {
    expect(() =>
      parseTrailStepConfig({
        version: 1,
      }),
    ).toThrow(TrailStepFailureError);
  });

  it("requires top-level and workflow agent mappings to use plain arrays", () => {
    try {
      parseTrailStepConfig({
        version: 1,
        customProviders: {},
        agents: {
          default: { items: [{ provider: "claude" }] },
        },
        workflows: {
          review: {
            agents: {
              reviewer: { items: [{ provider: "claude" }] },
            },
          },
        },
      });
      throw new Error("Expected parseTrailStepConfig to reject items-wrapped agent entries.");
    } catch (error) {
      expect(error).toBeInstanceOf(TrailStepFailureError);
      expect((error as TrailStepFailureError).failure.code).toBe("validation_failed");
      expect((error as TrailStepFailureError).failure.details).toEqual({
        diagnostics: [
          "agents.default must be an array.",
          "workflows.review.agents.reviewer must be an array.",
        ],
      });
    }
  });
});
