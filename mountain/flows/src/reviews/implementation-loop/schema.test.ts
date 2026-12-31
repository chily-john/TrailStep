import { describe, expect, it } from "vitest";
import {
  normalizeChangedFiles,
  normalizeImplementationLoopInput,
  parseInputResult,
  validatePersistedImplementationLoopPrepared,
} from "./normalize.js";
import {
  IMPLEMENTATION_LOOP_LIMITS,
  implementationLoopInput,
  implementationLoopOutput,
} from "./schema.js";

describe("implementationLoop input schema and bounds", () => {
  it("accepts a required-only request and rejects invalid bounds and unknown keys", () => {
    expect(
      implementationLoopInput.validate({ request: "Add a bounded implementation loop." }),
    ).toBe(true);
    expect(
      implementationLoopInput.validate({
        request: "Add a bounded implementation loop.",
        context: "Keep the diff small.",
        verificationTier: "preflight",
        maxFixAttempts: 5,
      }),
    ).toBe(true);

    expect(implementationLoopInput.validate({ request: "" })).toBe(false);
    expect(implementationLoopInput.validate({ request: "   " })).toBe(false);
    expect(implementationLoopInput.validate({})).toBe(false);
    expect(implementationLoopInput.validate({ request: "Do it", unexpected: true })).toBe(false);
    expect(
      implementationLoopInput.validate({ request: "Do it", verificationTier: "surface" }),
    ).toBe(false);
    expect(implementationLoopInput.validate({ request: "Do it", maxFixAttempts: -1 })).toBe(false);
    expect(implementationLoopInput.validate({ request: "Do it", maxFixAttempts: 6 })).toBe(false);
    expect(implementationLoopInput.validate({ request: "Do it", maxFixAttempts: 1.5 })).toBe(false);
    expect(
      implementationLoopInput.validate({
        request: "x".repeat(IMPLEMENTATION_LOOP_LIMITS.maxRequestLength + 1),
      }),
    ).toBe(false);
  });

  it("normalizes defaults and validates the required-only result", () => {
    const parsed = parseInputResult({ request: "  Ship the slice.  " });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.input).toEqual({
      request: "Ship the slice.",
      verificationTier: "gate",
      maxFixAttempts: IMPLEMENTATION_LOOP_LIMITS.defaultFixAttempts,
    });
    expect(implementationLoopInput.validate(parsed.input)).toBe(true);

    const normalized = normalizeImplementationLoopInput({
      request: "Focused change",
      verificationTier: "focused",
      maxFixAttempts: 0,
    });
    expect(normalized).toMatchObject({ verificationTier: "focused", maxFixAttempts: 0 });
  });

  it("rejects invalid input with a typed failure", () => {
    const parsed = parseInputResult({ request: "" });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      return;
    }
    expect(parsed.failure.code).toBe("implementation_loop_invalid_input");
    expect(parsed.failure.details).toHaveProperty("diagnostics");
  });

  it("declares the typed output shape and bounded changedFiles normalizer", () => {
    const output = {
      status: "completed",
      summary: "Implemented and validated.",
      findings: [],
      checks: [{ command: "node -e exit", passed: true, provenance: "runner" }],
      changedFiles: ["src/a.ts"],
    };
    expect(implementationLoopOutput.validate(output)).toBe(true);
    expect(
      implementationLoopOutput.validate({
        ...output,
        checks: [{ command: "node -e exit", passed: true, provenance: "cell" }],
      }),
    ).toBe(false);
    expect(implementationLoopOutput.validate({ ...output, checks: [] })).toBe(true);
    expect(implementationLoopOutput.validate({ ...output, status: "blocked" })).toBe(true);
    expect(implementationLoopOutput.validate({ ...output, status: "done" })).toBe(false);
    expect(implementationLoopOutput.validate({ ...output, extra: true })).toBe(false);

    const files = normalizeChangedFiles([
      " src/a.ts ",
      "src/a.ts",
      "",
      42,
      "x".repeat(IMPLEMENTATION_LOOP_LIMITS.maxChangedFileLength + 5),
    ]);
    expect(files[0]).toBe("src/a.ts");
    expect(files).toHaveLength(2);
    expect(files[1]?.length).toBe(IMPLEMENTATION_LOOP_LIMITS.maxChangedFileLength);
  });

  it("validates persisted prepared state fail-closed", () => {
    expect(validatePersistedImplementationLoopPrepared(undefined)).toMatchObject({ ok: false });
    expect(validatePersistedImplementationLoopPrepared({ input: {} })).toMatchObject({ ok: false });
    const contracts = {
      schemaVersion: 1,
      consumer: "implementationLoop",
      snapshot: {
        schemaVersion: 1,
        consumer: "implementationLoop",
        architecture: { mode: "optional", context: { availability: "absent" } },
        verification: {
          ok: true,
          contract: { schemaVersion: 1, source: "none", commands: {} },
        },
        surface: { ok: true, present: false },
      },
      sections: {
        verification: "## Project verification contract\n\nnone",
        surface: "## Project surface contract\n\nnone",
      },
    };
    const validPrepared = {
      input: { request: "x", verificationTier: "gate", maxFixAttempts: 2 },
      projectDirectory: "/tmp/project",
      contracts,
      readiness: "ready",
      blockers: [],
    };
    expect(validatePersistedImplementationLoopPrepared(validPrepared)).toMatchObject({ ok: true });
    expect(
      validatePersistedImplementationLoopPrepared({ ...validPrepared, extra: true }),
    ).toMatchObject({ ok: false });
    expect(
      validatePersistedImplementationLoopPrepared({ ...validPrepared, readiness: "blocked" }),
    ).toMatchObject({ ok: false });
    expect(
      validatePersistedImplementationLoopPrepared({
        ...validPrepared,
        contracts: { ...contracts, consumer: "validation" },
      }),
    ).toMatchObject({ ok: false });
  });
});
