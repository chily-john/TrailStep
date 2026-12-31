import { describe, expect, it } from "vitest";

import {
  ARTIFACT_KINDS,
  type ArtifactKind,
  type LoadSurfaceContractOptions,
  loadSurfaceContract,
  READINESS_KINDS,
  type ReadinessKind,
  SURFACE_CONTRACT_FAILURE_CODES,
  SURFACE_CONTRACT_LIMITS,
  SURFACE_CONTRACT_PATH,
  SURFACE_CONTRACT_SCHEMA_VERSION,
  SURFACE_CONTRACT_SUPPORTED_VERSIONS,
  SURFACE_KINDS,
  type SurfaceArtifactExpectation,
  type SurfaceArtifactsSpec,
  type SurfaceContractDocument,
  type SurfaceContractFailure,
  type SurfaceContractFailureCode,
  type SurfaceContractResolution,
  type SurfaceDefinition,
  type SurfaceDriveExpectation,
  type SurfaceDriveScenario,
  type SurfaceKind,
  type SurfaceLaunch,
  type SurfaceReadiness,
  type SurfaceSimulation,
  surfaceContractSection,
  validateSurfaceContractDocument,
} from "./surface-contract.js";

const contract: SurfaceContractDocument = {
  schemaVersion: 1,
  surfaces: {
    web: {
      kind: "web",
      cwd: ".",
      launch: {
        command: ["node", "server.mjs"],
        env: { SECRET_TOKEN: "do-not-render-this-secret", PORT: "{{port}}" },
      },
      readiness: { kind: "http", url: "http://127.0.0.1:{{port}}", timeoutMs: 5_000 },
      drive: [
        {
          id: "play",
          command: ["node", "drive.mjs"],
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
        },
      ],
      artifacts: {
        dir: "{{artifacts}}",
        expect: [{ kind: "screenshot", glob: "*.png", mediaType: "image/png", required: true }],
      },
    },
  },
};

describe("surface-contract public surface", () => {
  it("exports the contract constants and callable API from the front door", () => {
    expect(SURFACE_CONTRACT_PATH).toBe(".mountain/validation.json");
    expect(SURFACE_CONTRACT_SCHEMA_VERSION).toBe(1);
    expect(SURFACE_CONTRACT_SUPPORTED_VERSIONS).toContain(1);
    expect(SURFACE_CONTRACT_FAILURE_CODES.invalid).toBe("surface_contract_invalid");
    expect(SURFACE_CONTRACT_LIMITS.maxSurfaces).toBe(5);
    expect(SURFACE_KINDS).toContain("web");
    expect(READINESS_KINDS).toContain("http");
    expect(ARTIFACT_KINDS).toContain("screenshot");
    expect(loadSurfaceContract).toBeTypeOf("function");
    expect(validateSurfaceContractDocument).toBeTypeOf("function");

    const typeSurface = () => {
      const options = null as unknown as LoadSurfaceContractOptions;
      const document = null as unknown as SurfaceContractDocument;
      const failure = null as unknown as SurfaceContractFailure;
      const code = null as unknown as SurfaceContractFailureCode;
      const resolution = null as unknown as SurfaceContractResolution;
      const definition = null as unknown as SurfaceDefinition;
      const launch = null as unknown as SurfaceLaunch;
      const readiness = null as unknown as SurfaceReadiness;
      const drive = null as unknown as SurfaceDriveScenario;
      const driveExpect = null as unknown as SurfaceDriveExpectation;
      const simulation = null as unknown as SurfaceSimulation;
      const artifacts = null as unknown as SurfaceArtifactsSpec;
      const expectation = null as unknown as SurfaceArtifactExpectation;
      const kind = null as unknown as SurfaceKind;
      const readinessKind = null as unknown as ReadinessKind;
      const artifactKind = null as unknown as ArtifactKind;
      return [
        options,
        document,
        failure,
        code,
        resolution,
        definition,
        launch,
        readiness,
        drive,
        driveExpect,
        simulation,
        artifacts,
        expectation,
        kind,
        readinessKind,
        artifactKind,
      ];
    };
    expect(typeSurface()).toHaveLength(16);
  });
});

describe("surfaceContractSection", () => {
  it("renders a no-surfaces notice when the contract is absent", () => {
    const text = surfaceContractSection(undefined);
    expect(text).toContain("## Project surface contract");
    expect(text).toContain("Source: none");
    expect(text).toContain("verification realSurface command");
  });

  it("renders surfaces, probes, simulations and artifacts without env values", () => {
    const text = surfaceContractSection(contract);
    expect(text).toContain("Source: .mountain/validation.json");
    expect(text).toContain("### Surface `web` (web)");
    expect(text).toContain("launch: `node server.mjs`");
    expect(text).toContain("launch env keys: PORT, SECRET_TOKEN");
    expect(text).not.toContain("do-not-render-this-secret");
    expect(text).toContain("readiness: http http://127.0.0.1:{{port}} (timeout 5000ms)");
    expect(text).toContain("`play`: `node drive.mjs` (expect exit 0, stdout /OK/)");
    expect(text).toContain(
      "`bots`: `node sim.mjs`, sizes [10, 100000], seed --seed 1234, metrics {{artifacts}}/metrics.json",
    );
    expect(text).toContain("artifacts dir: `{{artifacts}}`");
    expect(text).toContain("screenshot `*.png` (image/png) required");
  });

  it("sanitizes control characters and code-span delimiters in rendered values", () => {
    const dirty: SurfaceContractDocument = {
      schemaVersion: 1,
      surfaces: {
        "web`inject": {
          kind: "web",
          cwd: ".",
          launch: {
            command: ["node", "arg\nwith\u0000controls"],
            env: { "BAD\n`KEY`": "secret-value" },
          },
          readiness: { kind: "http", url: "http://127.0.0.1:{{port}}/\n`x`" },
        },
      },
    };
    const text = surfaceContractSection(dirty);
    expect(text).not.toContain("arg\nwith");
    expect(text).not.toContain("\u0000");
    expect(text).not.toContain("BAD\n");
    expect(text).not.toContain("web`inject");
    // The value cannot add a markdown line or close a rendered code span.
    expect(text).toContain("### Surface `web'inject` (web)");
    expect(text).toContain("- launch env keys: BAD 'KEY'");
    expect(text).toContain("http://127.0.0.1:{{port}}/ 'x'");
    expect(text.split("\n").every((line) => !line.includes("\u0000"))).toBe(true);
  });
});
