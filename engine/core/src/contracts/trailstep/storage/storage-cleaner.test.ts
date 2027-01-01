import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import type {
  RunLockOwnerState,
  StorageCleanerReport,
  StorageLockObservation,
} from "../trailstep.js";
import {
  parseStorageCleanerRef,
  parseStorageCleanerReport,
  STORAGE_CLEANER_PROTOCOL_VERSION,
} from "./storage-cleaner.js";

const HERE = dirname(fileURLToPath(import.meta.url));

function minimalReport(): StorageCleanerReport {
  return {
    schemaVersion: STORAGE_CLEANER_PROTOCOL_VERSION,
    actions: [{ kind: "worktree-remove", target: "/tmp/wt", reason: "eligible" }],
    skipped: [{ target: "/tmp/other", reason: "unknown-owner", ownerRunId: "run-1" }],
    failures: [{ target: "/tmp/bad", message: "git failed", ownerRunId: "run-2" }],
    warnings: ["inventory warning"],
    summary: "1 action",
  };
}

describe("storage cleaner ref grammar", () => {
  it("accepts package, subpath and relative module refs with an export name", () => {
    for (const ref of [
      "@mountain/flows#worktreesCleaner",
      "@mountain/flows/cleaner#worktreesCleaner",
      "some-package#default",
      "./local-cleaner.js#clean",
      "../shared/cleaner.ts#clean",
      "./nested/path/cleaner#clean-main",
    ]) {
      expect(parseStorageCleanerRef(ref)).toEqual({ ok: true, ref });
    }
  });

  it.each([
    ["", "non-empty string"],
    [42, "non-empty string"],
    [null, "non-empty string"],
    ["  #clean", "whitespace or control"],
    ["pkg# clean", "whitespace or control"],
    ["p k g#clean", "whitespace or control"],
    ["pkg\n#clean", "whitespace or control"],
    ["pkg\u0000#clean", "whitespace or control"],
    ["pkg", "must include a #"],
    ["pkg#clean#extra", "exactly one #"],
    ["#clean", "module part before # must be non-empty"],
    ["pkg#", "export name after # must be non-empty"],
    ["/abs/path#clean", "absolute path"],
    ["//server/share#clean", "absolute path"],
    ["C:/abs/path#clean", "absolute path"],
    ["C:\\abs\\path#clean", "absolute path"],
    ["pkg\\sub#clean", "forward slashes"],
    ["file:./local.js#clean", "URL scheme"],
    ["https://example.com/cleaner.js#clean", "URL scheme"],
    ["node:fs#clean", "URL scheme"],
    ["node_modules/pkg#clean", "node_modules segment"],
    ["pkg/node_modules/sub#clean", "node_modules segment"],
  ])("rejects %j", (raw, expectedReason) => {
    const parsed = parseStorageCleanerRef(raw);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      throw new Error("Expected the ref to be rejected.");
    }
    expect(parsed.reason).toContain(expectedReason);
  });
});

describe("storage cleaner report parser", () => {
  it("pins the protocol version literal to 1 and accepts a valid report shape", () => {
    expect(STORAGE_CLEANER_PROTOCOL_VERSION).toBe(1);
    const parsed = parseStorageCleanerReport(minimalReport());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      throw new Error(parsed.reason);
    }
    expect(parsed.report).toEqual(minimalReport());
    expect(parsed.report).not.toHaveProperty("status");
  });

  it("accepts empty arrays and omits optional summary/ownerRunId when absent", () => {
    const parsed = parseStorageCleanerReport({
      schemaVersion: 1,
      actions: [],
      skipped: [],
      failures: [],
      warnings: [],
    });
    expect(parsed).toEqual({
      ok: true,
      report: {
        schemaVersion: 1,
        actions: [],
        skipped: [],
        failures: [],
        warnings: [],
      },
    });
  });

  it("fails closed on bad version, non-plain values and missing or wrong-typed fields", () => {
    const badInputs: readonly unknown[] = [
      null,
      [],
      "report",
      { ...minimalReport(), schemaVersion: 2 },
      { ...minimalReport(), actions: {} },
      { ...minimalReport(), skipped: "none" },
      { ...minimalReport(), failures: {} },
      { ...minimalReport(), warnings: "none" },
      { ...minimalReport(), summary: 42 },
      { ...minimalReport(), summary: "" },
      { ...minimalReport(), summary: "x".repeat(1001) },
      { ...minimalReport(), extra: true },
      { ...minimalReport(), actions: [{ kind: "", target: "/tmp", reason: "ok" }] },
      { ...minimalReport(), actions: [{ kind: "noop", target: "/tmp", reason: "ok", extra: 1 }] },
      { ...minimalReport(), skipped: [{ target: "/tmp", reason: "ok", ownerRunId: "" }] },
      { ...minimalReport(), failures: [{ target: "/tmp", message: "" }] },
      { ...minimalReport(), warnings: [1] },
    ];
    for (const input of badInputs) {
      const parsed = parseStorageCleanerReport(input);
      expect(parsed.ok, `expected rejection for ${JSON.stringify(input)}`).toBe(false);
      if (!parsed.ok) {
        expect(parsed.reason.length).toBeGreaterThan(0);
      }
    }
  });

  it("enforces collection caps and bounded text fail-closed", () => {
    const actions = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        kind: "noop",
        target: `/tmp/${index}`,
        reason: "ok",
      }));
    const skipped = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ target: `/tmp/${index}`, reason: "ok" }));
    const failures = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        target: `/tmp/${index}`,
        message: "failed",
      }));

    expect(
      parseStorageCleanerReport({
        ...minimalReport(),
        actions: actions(500),
        skipped: skipped(500),
      }).ok,
    ).toBe(true);
    expect(
      parseStorageCleanerReport({
        ...minimalReport(),
        failures: failures(100),
        warnings: Array.from({ length: 100 }, () => "warning"),
      }).ok,
    ).toBe(true);

    expect(parseStorageCleanerReport({ ...minimalReport(), actions: actions(501) }).ok).toBe(false);
    expect(parseStorageCleanerReport({ ...minimalReport(), skipped: skipped(501) }).ok).toBe(false);
    expect(parseStorageCleanerReport({ ...minimalReport(), failures: failures(101) }).ok).toBe(
      false,
    );
    expect(
      parseStorageCleanerReport({
        ...minimalReport(),
        warnings: Array.from({ length: 101 }, () => "warning"),
      }).ok,
    ).toBe(false);

    const maxText = "x".repeat(1000);
    const tooLongText = "x".repeat(1001);
    expect(
      parseStorageCleanerReport({
        ...minimalReport(),
        actions: [{ kind: "noop", target: "/tmp", reason: maxText }],
        failures: [{ target: "/tmp", message: maxText }],
        warnings: [maxText],
        summary: maxText,
      }).ok,
    ).toBe(true);
    expect(
      parseStorageCleanerReport({
        ...minimalReport(),
        actions: [{ kind: "noop", target: "/tmp", reason: tooLongText }],
      }).ok,
    ).toBe(false);
    expect(
      parseStorageCleanerReport({
        ...minimalReport(),
        failures: [{ target: "/tmp", message: tooLongText }],
      }).ok,
    ).toBe(false);
    expect(parseStorageCleanerReport({ ...minimalReport(), warnings: [tooLongText] }).ok).toBe(
      false,
    );
  });
});

describe("storage cleaner rank-0 source guards and lock literals", () => {
  it("keeps storage-eligibility a leaf with no imports and single-homes the lock literals", () => {
    const eligibilitySource = readFileSync(join(HERE, "storage-eligibility.ts"), "utf8");
    const cleanerSource = readFileSync(join(HERE, "storage-cleaner.ts"), "utf8");

    expect(eligibilitySource).not.toMatch(/\bimport\b/u);
    expect(eligibilitySource).not.toMatch(/\bfrom\s+["']/u);
    expect(eligibilitySource).toContain(
      'export type RunLockOwnerState = "live" | "dead" | "unknown";',
    );
    expect(eligibilitySource).toContain(
      'export type StorageLockObservation = "missing" | RunLockOwnerState | "malformed" | "unreadable";',
    );
    expect(cleanerSource).not.toContain("export type RunLockOwnerState");
    expect(cleanerSource).not.toMatch(/\bfrom\s+["'][^"']*internal\//u);
    expect(cleanerSource).not.toMatch(/\bfrom\s+["']node:/u);
    expect(cleanerSource).not.toContain("RunSummary");
    expect(cleanerSource).not.toMatch(/\breadonly status\??:/u);

    const owners: readonly RunLockOwnerState[] = ["live", "dead", "unknown"];
    const locks: readonly StorageLockObservation[] = [
      "missing",
      "live",
      "dead",
      "unknown",
      "malformed",
      "unreadable",
    ];
    expect(owners).toEqual(["live", "dead", "unknown"]);
    expect(locks).toHaveLength(6);
  });

  it("keeps cleaner imports rank-0 only", () => {
    const cleanerSource = readFileSync(join(HERE, "storage-cleaner.ts"), "utf8");
    const importSpecifiers = [...cleanerSource.matchAll(/\bfrom\s+["']([^"']+)["']/gu)].map(
      (match) => match[1],
    );
    expect(importSpecifiers.length).toBeGreaterThan(0);
    for (const specifier of importSpecifiers) {
      expect(specifier?.startsWith("../") || specifier?.startsWith("./")).toBe(true);
      expect(specifier).not.toContain("internal/");
    }
  });
});
