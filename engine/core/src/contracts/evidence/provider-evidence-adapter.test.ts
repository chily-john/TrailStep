import { describe, expect, it } from "vitest";
import { TrailStepFailureError } from "../failures/failures.js";
import {
  parseProviderEvidenceAdapter,
  parseProviderUsageEvidence,
  parseProviderUsageEvidenceRequest,
  providerUsageEvidenceRequestSchema,
  providerUsageEvidenceSchema,
} from "./provider-evidence-adapter.schema.js";
import {
  PROVIDER_EVIDENCE_DIAGNOSTIC_CODES,
  PROVIDER_EVIDENCE_REQUEST_KIND,
  PROVIDER_EVIDENCE_RESPONSE_KIND,
  PROVIDER_EVIDENCE_SCHEMA_VERSION,
  type ProviderUsageEvidenceRequestV1,
  type ProviderUsageEvidenceV1,
} from "./provider-evidence-adapter.types.js";

function runRef(): ProviderUsageEvidenceRequestV1["candidates"][number]["run"] {
  return {
    project: { kind: "explicit", key: "trailstep" },
    runId: "run-1",
    startedEventId: "evt-original",
    workflowId: "workflow-a",
    identityQuality: "explicit",
  };
}

function request(
  overrides: Partial<ProviderUsageEvidenceRequestV1> = {},
): ProviderUsageEvidenceRequestV1 {
  return {
    kind: "trailstep.provider-evidence-request",
    schemaVersion: 1,
    observedAt: "2026-11-11T14:00:00.000Z",
    provider: { registrationId: "pi", manifestProviderId: "pi" },
    providerRoots: ["/authorized/pi/sessions"],
    candidates: [
      {
        run: runRef(),
        spawnEventId: "evt-spawn-1",
        sessionId: "session-1",
      },
    ],
    limits: {
      maxCandidateRuns: 8,
      maxSessions: 8,
      maxFiles: 8,
      maxTotalBytes: 1024 * 1024,
      maxLineBytes: 64 * 1024,
      maxEntries: 100,
      maxActivities: 32,
      maxResponseBytes: 64 * 1024,
      deadlineMs: 500,
    },
    ...overrides,
  };
}

function response(overrides: Partial<ProviderUsageEvidenceV1> = {}): Record<string, unknown> {
  return {
    kind: "trailstep.provider-usage-evidence",
    schemaVersion: 1,
    observedAt: "2026-11-11T14:00:01.000Z",
    status: "complete",
    coverage: "complete",
    activities: [
      {
        activityId: "pi/session-1/entry-1/assistant",
        sessionId: "session-1",
        sessionFormatVersion: 3,
        kind: "assistant",
        model: "pi-model",
        provider: "pi",
        responseId: "resp-1",
        attribution: "run",
        run: runRef(),
        counters: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        cost: { total: 0.01, basis: "reported" },
      },
    ],
    subtotals: [
      {
        attribution: "run",
        run: runRef(),
        model: "pi-model",
        kind: "assistant",
        counters: { inputTokens: 10, outputTokens: 5 },
        cost: { total: 0.01, basis: "reported" },
      },
    ],
    diagnostics: [],
    ...overrides,
  };
}

function hasControlCharacters(value: string): boolean {
  return [...value].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
}

describe("provider evidence contract parsing", () => {
  it("parses a V1 request and drops a legacy operation field and unknown keys", () => {
    const input = request() as unknown as Record<string, unknown>;
    input.operation = "readUsage";
    input.futureField = { anything: true };

    const parsed = parseProviderUsageEvidenceRequest(input);
    expect(parsed.status).toBe("valid");
    if (parsed.status === "valid") {
      expect(parsed.request.kind).toBe("trailstep.provider-evidence-request");
      expect("operation" in parsed.request).toBe(false);
      expect("futureField" in parsed.request).toBe(false);
      expect(parsed.request.providerRoots).toEqual(["/authorized/pi/sessions"]);
    }
  });

  it("preserves a declared AbortSignal and rejects a non-signal value", () => {
    const controller = new AbortController();
    const parsed = parseProviderUsageEvidenceRequest({ ...request(), signal: controller.signal });
    expect(parsed.status).toBe("valid");
    if (parsed.status === "valid") {
      expect(parsed.request.signal).toBe(controller.signal);
    }

    const malformed = parseProviderUsageEvidenceRequest({ ...request(), signal: "abort" });
    expect(malformed.status).toBe("malformed");
    if (malformed.status === "malformed") {
      expect(malformed.diagnostics).toEqual([
        { path: "/signal", message: "must be an AbortSignal when present" },
      ]);
    }
  });

  it("distinguishes future request versions from malformed V1 requests", () => {
    const future = { ...request(), schemaVersion: 2 };
    expect(parseProviderUsageEvidenceRequest(future).status).toBe("unsupported-version");

    const missingProvider = request();
    delete (missingProvider as unknown as Record<string, unknown>).provider;
    expect(parseProviderUsageEvidenceRequest(missingProvider).status).toBe("malformed");
  });

  it("redacts an untrusted kind and version from unsupported request diagnostics", () => {
    const maliciousKind = `evil\n\r\t\u0000\u001b[31m"quote"${"x".repeat(100)}`;
    const result = parseProviderUsageEvidenceRequest({
      ...request(),
      kind: maliciousKind,
      schemaVersion: 7,
    });
    expect(result.status).toBe("unsupported-version");
    if (result.status === "unsupported-version") {
      expect(result.kind).toBe(maliciousKind);
      expect(result.schemaVersion).toBe(7);
      expect(result.diagnostics[0]?.code).toBe("unsupported-version");
      const message = result.diagnostics[0]?.message ?? "";
      expect(message.length).toBeGreaterThan(0);
      expect(message).toContain(PROVIDER_EVIDENCE_REQUEST_KIND);
      expect(message).toContain(`version ${PROVIDER_EVIDENCE_SCHEMA_VERSION}`);
      expect(message).not.toContain("evil");
      expect(message).not.toContain(maliciousKind);
      expect(message).not.toContain('"quote"');
      expect(hasControlCharacters(message)).toBe(false);
    }
  });

  it("requires a callable readUsage and a V1 adapter version", () => {
    expect(parseProviderEvidenceAdapter({ schemaVersion: 1 }).status).toBe("malformed");
    const futureAdapter = parseProviderEvidenceAdapter({
      schemaVersion: 999,
      readUsage: () => undefined,
    });
    expect(futureAdapter.status).toBe("unsupported-version");
    if (futureAdapter.status === "unsupported-version") {
      expect(futureAdapter.schemaVersion).toBe(999);
      expect(futureAdapter.diagnostics[0]?.message).toContain(
        `version ${PROVIDER_EVIDENCE_SCHEMA_VERSION}`,
      );
      expect(futureAdapter.diagnostics[0]?.message).not.toContain("999");
    }

    const valid = parseProviderEvidenceAdapter({
      schemaVersion: 1,
      adapterRevision: "r1",
      readUsage: async () => response() as unknown as ProviderUsageEvidenceV1,
      extra: "drop",
    });
    expect(valid.status).toBe("valid");
    if (valid.status === "valid") {
      expect(valid.adapter.adapterRevision).toBe("r1");
      expect(typeof valid.adapter.readUsage).toBe("function");
      expect("extra" in valid.adapter).toBe(false);
    }
  });

  it("accepts complete/partial/unknown/unsupported/unavailable responses and rebuilds an allowlist", () => {
    const complete = response();
    complete.futureField = "drop-me";
    complete.providerRoots = ["/private/authorized/root"];
    complete.leakFunction = () => "never serialized";
    const firstActivity = (complete.activities as Record<string, unknown>[])[0];
    if (firstActivity === undefined) throw new Error("fixture activity is missing");
    firstActivity.rawPath = "/private/transcript.jsonl";
    firstActivity.secretCanary = "sk-live-do-not-leak";

    const parsed = parseProviderUsageEvidence(complete);
    expect(parsed.status).toBe("valid");
    if (parsed.status === "valid") {
      const serialized = JSON.stringify(parsed.evidence);
      expect(serialized).not.toContain("sk-live-do-not-leak");
      expect(serialized).not.toContain("/private/transcript.jsonl");
      expect(serialized).not.toContain("/private/authorized/root");
      expect(serialized).not.toContain("leakFunction");
      expect("futureField" in parsed.evidence).toBe(false);
      expect(parsed.evidence.activities[0]?.counters).toEqual({
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
      });
    }

    const partial = response({
      status: "partial",
      coverage: "partial",
      diagnostics: [{ code: "partial-coverage", message: "scan budget reached" }],
    });
    expect(parseProviderUsageEvidence(partial).status).toBe("valid");

    for (const status of ["unknown", "unsupported", "unavailable"] as const) {
      const result = parseProviderUsageEvidence(
        response({
          status,
          coverage: "unknown",
          activities: [],
          subtotals: [],
          diagnostics: [{ code: "unreadable-source", message: "redacted" }],
        }),
      );
      expect(result.status).toBe("valid");
    }
  });

  it("rejects future versions, malformed V1 responses and invalid counters", () => {
    const futureResponse = parseProviderUsageEvidence({ ...response(), schemaVersion: 2 });
    expect(futureResponse.status).toBe("unsupported-version");
    if (futureResponse.status === "unsupported-version") {
      expect(futureResponse.diagnostics[0]?.message).toContain(PROVIDER_EVIDENCE_RESPONSE_KIND);
      expect(futureResponse.diagnostics[0]?.message).toContain(
        `version ${PROVIDER_EVIDENCE_SCHEMA_VERSION}`,
      );
    }
    const maliciousKind = `evil\n\r\t\u0000\u001b[31m"quote"${"x".repeat(100)}`;
    const maliciousResponse = parseProviderUsageEvidence({
      ...response(),
      kind: maliciousKind,
      schemaVersion: 7,
    });
    expect(maliciousResponse.status).toBe("unsupported-version");
    if (maliciousResponse.status === "unsupported-version") {
      expect(maliciousResponse.kind).toBe(maliciousKind);
      expect(maliciousResponse.schemaVersion).toBe(7);
      const message = maliciousResponse.diagnostics[0]?.message ?? "";
      expect(message.length).toBeGreaterThan(0);
      expect(message).toContain(PROVIDER_EVIDENCE_RESPONSE_KIND);
      expect(message).toContain(`version ${PROVIDER_EVIDENCE_SCHEMA_VERSION}`);
      expect(message).not.toContain("evil");
      expect(message).not.toContain(maliciousKind);
      expect(message).not.toContain('"quote"');
      expect(hasControlCharacters(message)).toBe(false);
    }
    expect(parseProviderUsageEvidence({ ...response(), status: "partial" }).status).toBe(
      "malformed",
    );
    expect(
      parseProviderUsageEvidence(
        response({
          status: "unknown",
          coverage: "unknown",
          activities: response().activities as unknown as ProviderUsageEvidenceV1["activities"],
          diagnostics: [{ code: "partial-coverage" }],
        }),
      ).status,
    ).toBe("malformed");

    const negative = response();
    const negativeActivity = (negative.activities as Record<string, unknown>[])[0];
    if (negativeActivity === undefined) throw new Error("fixture activity is missing");
    (negativeActivity.counters as Record<string, unknown>).inputTokens = -1;
    expect(parseProviderUsageEvidence(negative).status).toBe("malformed");

    const noDiagnostics = response({ status: "partial", coverage: "partial", diagnostics: [] });
    expect(parseProviderUsageEvidence(noDiagnostics).status).toBe("malformed");

    const missingRun = response();
    delete ((missingRun.activities as Record<string, unknown>[])[0] as Record<string, unknown>).run;
    expect(parseProviderUsageEvidence(missingRun).status).toBe("malformed");

    const sharedWithRun = response();
    (
      (sharedWithRun.activities as Record<string, unknown>[])[0] as Record<string, unknown>
    ).attribution = "shared";
    expect(parseProviderUsageEvidence(sharedWithRun).status).toBe("malformed");
  });

  it("derives the diagnostic schema enum from the runtime code list", () => {
    const keys = ["properties", "diagnostics", "items", "properties", "code", "enum"] as const;
    let node: unknown = providerUsageEvidenceSchema.jsonSchema;
    for (const key of keys) {
      expect(typeof node, key).toBe("object");
      node = (node as Record<string, unknown>)[key];
    }

    expect(Array.isArray(node)).toBe(true);
    expect(node).toEqual([...PROVIDER_EVIDENCE_DIAGNOSTIC_CODES]);
  });

  it("accepts every diagnostic code and rejects an unknown one", () => {
    for (const code of PROVIDER_EVIDENCE_DIAGNOSTIC_CODES) {
      const parsed = parseProviderUsageEvidence(
        response({ status: "partial", coverage: "partial", diagnostics: [{ code }] }),
      );
      expect(parsed.status, code).toBe("valid");
      if (parsed.status === "valid") {
        expect(parsed.evidence.diagnostics[0]?.code).toBe(code);
      }
    }

    expect(
      parseProviderUsageEvidence(
        response({
          status: "partial",
          coverage: "partial",
          diagnostics: [{ code: "not-a-code" as never }],
        }),
      ).status,
    ).toBe("malformed");
  });
});

describe("provider evidence schema assert", () => {
  it("throws the typed validation failure with the diagnostics in details", () => {
    const value = {};
    const diagnostics = providerUsageEvidenceRequestSchema.diagnostics(value);
    let caught: unknown;
    try {
      providerUsageEvidenceRequestSchema.assert(value, "request");
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("validation_failed");
    expect(failure.message).toBe(
      `request failed schema validation: ${diagnostics
        .map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`)
        .join("; ")}`,
    );
    expect(failure.details).toEqual({ diagnostics });
  });
});
