import { describe, expect, it } from "vitest";
import {
  SURFACE_CONTRACT_FAILURE_CODES,
  SURFACE_CONTRACT_LIMITS,
  SURFACE_CONTRACT_PATH,
  validateSurfaceContractDocument,
} from "./surface-contract.js";

const STEP_ID = "load-surface-contract";

function validDocument(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    surfaces: {
      web: {
        kind: "web",
        cwd: ".",
        launch: { command: ["node", "server.mjs"], env: { NODE_ENV: "test" } },
        readiness: { kind: "http", url: "http://127.0.0.1:{{port}}", timeoutMs: 10_000 },
        drive: [
          {
            id: "play",
            command: ["node", "drive.mjs"],
            timeoutMs: 10_000,
            expect: { exitCode: 0, stdoutPattern: "OK" },
          },
        ],
        simulations: [
          {
            id: "bots",
            command: ["node", "sim.mjs"],
            sizes: [10, 100_000],
            seedFlag: "--seed",
            seed: 1234,
            metricsPath: "{{artifacts}}/metrics.json",
            timeoutMs: 30_000,
          },
        ],
        artifacts: {
          dir: "{{artifacts}}",
          expect: [
            { kind: "screenshot", glob: "*.png", mediaType: "image/png", required: true },
            { kind: "report", glob: "reports/*.md", required: false },
          ],
        },
        timeoutMs: 60_000,
      },
    },
  };
}

function expectInvalid(value: unknown, expected: Record<string, unknown>): void {
  const result = validateSurfaceContractDocument(value, STEP_ID);
  expect(result.ok).toBe(false);
  if (result.ok) {
    return;
  }
  expect(result.failure.code).toBe(SURFACE_CONTRACT_FAILURE_CODES.invalid);
  expect(result.failure.details).toMatchObject({
    path: SURFACE_CONTRACT_PATH,
    stepId: STEP_ID,
    ...expected,
  });
}

describe("validateSurfaceContractDocument", () => {
  it("accepts a complete schemaVersion-1 document and applies defaults", () => {
    const result = validateSurfaceContractDocument(validDocument(), STEP_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const surface = result.document.surfaces.web;
    expect(surface?.kind).toBe("web");
    expect(surface?.cwd).toBe(".");
    expect(surface?.launch?.command).toEqual(["node", "server.mjs"]);
    expect(surface?.readiness?.kind).toBe("http");
    expect(surface?.drive?.[0]?.id).toBe("play");
    expect(surface?.simulations?.[0]?.sizes).toEqual([10, 100_000]);
    expect(surface?.artifacts?.expect[0]?.required).toBe(true);
    expect(surface?.artifacts?.expect[1]?.required).toBe(false);

    const minimal = validateSurfaceContractDocument(
      { schemaVersion: 1, surfaces: { cli: { kind: "cli" } } },
      STEP_ID,
    );
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect(minimal.document.surfaces.cli?.cwd).toBe(".");
      expect(minimal.document.surfaces.cli?.launch).toBeUndefined();
    }
  });

  it("rejects non-object documents and unsupported schema versions", () => {
    for (const value of [null, [], "contract", 1]) {
      expectInvalid(value, { reason: "not_an_object" });
    }
    const result = validateSurfaceContractDocument(
      { ...validDocument(), schemaVersion: 2 },
      STEP_ID,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe(SURFACE_CONTRACT_FAILURE_CODES.unsupportedVersion);
      expect(result.failure.details).toMatchObject({ schemaVersion: 2, supportedVersions: [1] });
    }
  });

  it("rejects unknown fields at every level and shell-string commands", () => {
    expectInvalid({ ...validDocument(), extra: true }, { field: "extra", reason: "unknown_field" });
    const document = validDocument();
    const surfaces = document.surfaces as Record<string, Record<string, unknown>>;
    surfaces.web = { ...surfaces.web, unexpected: 1 };
    expectInvalid(document, { field: "surfaces.web.unexpected", reason: "unknown_field" });

    const stringCommand = validDocument();
    const s2 = stringCommand.surfaces as Record<string, Record<string, unknown>>;
    s2.web = { ...s2.web, launch: { command: "node server.mjs" } };
    expectInvalid(stringCommand, { field: "surfaces.web.launch.command", reason: "wrong_type" });
  });

  it("rejects empty commands and missing execution shapes", () => {
    const empty = validDocument();
    const s = empty.surfaces as Record<string, Record<string, unknown>>;
    s.web = { ...s.web, launch: { command: [] } };
    expectInvalid(empty, { field: "surfaces.web.launch.command", reason: "empty_command" });

    const emptyFirst = validDocument();
    const s3 = emptyFirst.surfaces as Record<string, Record<string, unknown>>;
    s3.web = { ...s3.web, launch: { command: ["", "arg"] } };
    expectInvalid(emptyFirst, { field: "surfaces.web.launch.command.0", reason: "empty_command" });

    expectInvalid(
      { schemaVersion: 1, surfaces: { web: { kind: "web" } } },
      { field: "surfaces.web.launch", reason: "missing_required_key" },
    );
    expectInvalid(
      { schemaVersion: 1, surfaces: { cli: { kind: "cli", readiness: { kind: "exit" } } } },
      { field: "surfaces.cli.readiness", reason: "requires_launch" },
    );
  });

  it("enforces surface, drive, size and timeout limits", () => {
    const tooManySurfaces: Record<string, unknown> = {};
    for (let index = 0; index <= SURFACE_CONTRACT_LIMITS.maxSurfaces; index += 1) {
      tooManySurfaces[`s${index}`] = { kind: "cli" };
    }
    expectInvalid(
      { schemaVersion: 1, surfaces: tooManySurfaces },
      { field: "surfaces", reason: "above_limit" },
    );
    expectInvalid(
      { schemaVersion: 1, surfaces: {} },
      { field: "surfaces", reason: "empty_object" },
    );

    const tooManyDrive = validDocument();
    const s = tooManyDrive.surfaces as Record<string, Record<string, unknown>>;
    s.web = {
      ...s.web,
      drive: Array.from({ length: SURFACE_CONTRACT_LIMITS.maxDriveScenarios + 1 }, (_, index) => ({
        id: `d${index}`,
        command: ["node", "x.mjs"],
      })),
    };
    expectInvalid(tooManyDrive, { field: "surfaces.web.drive", reason: "above_limit" });

    const tooManySizes = validDocument();
    const s2 = tooManySizes.surfaces as Record<string, Record<string, unknown>>;
    s2.web = {
      ...s2.web,
      simulations: [{ id: "bots", command: ["node", "sim.mjs"], sizes: [1, 2, 3, 4] }],
    };
    expectInvalid(tooManySizes, {
      field: "surfaces.web.simulations.0.sizes",
      reason: "above_limit",
    });

    const badTimeout = validDocument();
    const s3 = badTimeout.surfaces as Record<string, Record<string, unknown>>;
    s3.web = { ...s3.web, timeoutMs: SURFACE_CONTRACT_LIMITS.maxTimeoutMs + 1 };
    expectInvalid(badTimeout, { field: "surfaces.web.timeoutMs", reason: "above_limit" });

    const badSize = validDocument();
    const s4 = badSize.surfaces as Record<string, Record<string, unknown>>;
    s4.web = {
      ...s4.web,
      simulations: [{ id: "bots", command: ["node", "sim.mjs"], sizes: [0] }],
    };
    expectInvalid(badSize, {
      field: "surfaces.web.simulations.0.sizes.0",
      reason: "wrong_type",
    });
  });

  it("validates readiness variants and patterns fail closed", () => {
    const base = (readiness: unknown): Record<string, unknown> => ({
      schemaVersion: 1,
      surfaces: {
        cli: {
          kind: "cli",
          launch: { command: ["node", "x.mjs"] },
          readiness,
        },
      },
    });
    expect(
      validateSurfaceContractDocument(base({ kind: "stdout", pattern: "ready" }), STEP_ID).ok,
    ).toBe(true);
    expect(validateSurfaceContractDocument(base({ kind: "exit" }), STEP_ID).ok).toBe(true);
    expect(
      validateSurfaceContractDocument(base({ kind: "tcp", url: "127.0.0.1:{{port}}" }), STEP_ID).ok,
    ).toBe(true);
    expect(
      validateSurfaceContractDocument(base({ kind: "file", url: "{{artifacts}}/ready" }), STEP_ID)
        .ok,
    ).toBe(true);

    expectInvalid(base({ kind: "http" }), {
      field: "surfaces.cli.readiness.url",
      reason: "missing_required_key",
    });
    expectInvalid(base({ kind: "http", url: "not a url" }), {
      field: "surfaces.cli.readiness.url",
      reason: "invalid_url",
    });
    expectInvalid(base({ kind: "stdout" }), {
      field: "surfaces.cli.readiness.pattern",
      reason: "missing_required_key",
    });
    expectInvalid(base({ kind: "stdout", pattern: "[" }), {
      field: "surfaces.cli.readiness.pattern",
      reason: "invalid_pattern",
    });
    expectInvalid(base({ kind: "exit", url: "http://x" }), {
      field: "surfaces.cli.readiness.url",
      reason: "not_allowed_for_kind",
    });
    expectInvalid(base({ kind: "tcp", url: "127.0.0.1" }), {
      field: "surfaces.cli.readiness.url",
      reason: "invalid_url",
    });
    expectInvalid(base({ kind: "bogus" }), {
      field: "surfaces.cli.readiness.kind",
      reason: "invalid_enum",
    });
  });

  it("rejects unsafe cwd paths, invalid ids and unpaired simulation seeds", () => {
    const absolute = validDocument();
    const s = absolute.surfaces as Record<string, Record<string, unknown>>;
    s.web = { ...s.web, cwd: "/tmp" };
    expectInvalid(absolute, { field: "surfaces.web.cwd", reason: "absolute_path" });

    const traversal = validDocument();
    const s2 = traversal.surfaces as Record<string, Record<string, unknown>>;
    s2.web = { ...s2.web, cwd: "../outside" };
    expectInvalid(traversal, { field: "surfaces.web.cwd", reason: "path_traversal" });

    expectInvalid(
      { schemaVersion: 1, surfaces: { "bad id": { kind: "cli" } } },
      { field: "surfaces.bad id", reason: "invalid_id" },
    );

    const unpaired = validDocument();
    const s3 = unpaired.surfaces as Record<string, Record<string, unknown>>;
    s3.web = {
      ...s3.web,
      simulations: [{ id: "bots", command: ["node", "sim.mjs"], sizes: [1], seedFlag: "--seed" }],
    };
    expectInvalid(unpaired, {
      field: "surfaces.web.simulations.0",
      reason: "seed_flag_and_seed_must_pair",
    });
  });

  it("validates artifact expectations and rejects bad media types", () => {
    const badKind = validDocument();
    const s = badKind.surfaces as Record<string, Record<string, unknown>>;
    s.web = {
      ...s.web,
      artifacts: { expect: [{ kind: "unknown", glob: "*.png" }] },
    };
    expectInvalid(badKind, {
      field: "surfaces.web.artifacts.expect.0.kind",
      reason: "invalid_enum",
    });

    const badMedia = validDocument();
    const s2 = badMedia.surfaces as Record<string, Record<string, unknown>>;
    s2.web = {
      ...s2.web,
      artifacts: { expect: [{ kind: "screenshot", glob: "*.png", mediaType: "not a mime" }] },
    };
    expectInvalid(badMedia, {
      field: "surfaces.web.artifacts.expect.0.mediaType",
      reason: "invalid_media_type",
    });
  });
});
