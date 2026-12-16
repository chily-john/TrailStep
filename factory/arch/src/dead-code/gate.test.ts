import { describe, expect, it } from "vitest";
import type { AllowlistEntry } from "./allowlist.js";
import { evaluateDeadCode } from "./gate.js";
import type { DeadCodeFinding } from "./knip-report.js";

const TODAY = "2026-12-11";

function finding(file: string, symbol: string, kind: DeadCodeFinding["kind"] = "export") {
  return { file, symbol, kind } as const;
}

function entry(
  file: string,
  symbol: string,
  overrides: Partial<AllowlistEntry> = {},
): AllowlistEntry {
  return {
    file,
    symbol,
    surface: "internal",
    finding: "OI-003",
    reason: "waiting on the retry move",
    expires: "2027-01-10",
    ...overrides,
  };
}

describe("dead-code allowlist join", () => {
  it("splits findings into allowed and unallowlisted and reports expired entries", () => {
    const findings = [
      finding("packages/core/src/a.ts", "allowedExport"),
      finding("packages/core/src/a.ts", "expiredExport"),
      finding("packages/core/src/a.ts", "unlistedType", "type"),
    ];
    const allowlist = [
      entry("packages/core/src/a.ts", "allowedExport"),
      entry("packages/core/src/a.ts", "expiredExport", { expires: "2020-01-01" }),
    ];

    const evaluation = evaluateDeadCode(findings, allowlist, TODAY);

    expect(evaluation.allowed.map((item) => item.symbol)).toEqual(["allowedExport"]);
    expect(evaluation.unallowlisted.map((item) => item.symbol)).toEqual([
      "expiredExport",
      "unlistedType",
    ]);
    expect(evaluation.expired.map((item) => item.symbol)).toEqual(["expiredExport"]);
    expect(evaluation.allowed.length + evaluation.unallowlisted.length).toBe(findings.length);
  });

  it("keeps an entry valid through the end of its UTC date", () => {
    const evaluation = evaluateDeadCode(
      [finding("a.ts", "today")],
      [entry("a.ts", "today", { expires: TODAY })],
      TODAY,
    );

    expect(evaluation.allowed).toHaveLength(1);
    expect(evaluation.expired).toEqual([]);
  });

  it("reports an unexpired entry that matched nothing as stale but not expired", () => {
    const evaluation = evaluateDeadCode(
      [finding("a.ts", "present")],
      [entry("a.ts", "present"), entry("a.ts", "gone")],
      TODAY,
    );

    expect(evaluation.stale.map((item) => item.symbol)).toEqual(["gone"]);
    expect(evaluation.expired).toEqual([]);
  });

  it("does not double-count an expired unmatched entry as stale", () => {
    const evaluation = evaluateDeadCode(
      [],
      [entry("a.ts", "gone", { expires: "2020-01-01" })],
      TODAY,
    );

    expect(evaluation.expired.map((item) => item.symbol)).toEqual(["gone"]);
    expect(evaluation.stale).toEqual([]);
  });

  it("rejects a clock that is not an ISO date", () => {
    expect(() => evaluateDeadCode([], [], "not-a-date")).toThrow("today must be an ISO date");
  });

  it("keeps a permanent test entry allowed and never expired", () => {
    const evaluation = evaluateDeadCode(
      [{ ...finding("a.ts", "fixture"), surface: "test" }],
      [entry("a.ts", "fixture", { surface: "test", finding: "", expires: null })],
      TODAY,
    );

    expect(evaluation.allowed.map(({ symbol }) => symbol)).toEqual(["fixture"]);
    expect(evaluation.expired).toEqual([]);
    expect(evaluation.stale).toEqual([]);
  });

  it("still expires an internal entry that matches an internal finding", () => {
    const evaluation = evaluateDeadCode(
      [{ ...finding("a.ts", "dead"), surface: "internal" }],
      [entry("a.ts", "dead", { expires: "2020-01-01" })],
      TODAY,
    );

    expect(evaluation.allowed).toEqual([]);
    expect(evaluation.unallowlisted.map(({ symbol }) => symbol)).toEqual(["dead"]);
    expect(evaluation.expired.map(({ symbol }) => symbol)).toEqual(["dead"]);
  });

  it("matches an entry only in its own surface list", () => {
    const allowlist = [
      entry("a.ts", "publicOne", { surface: "public" }),
      entry("a.ts", "internalOne"),
    ];

    const evaluation = evaluateDeadCode(
      [
        { file: "a.ts", symbol: "publicOne", kind: "export", surface: "public" },
        { file: "a.ts", symbol: "internalOne", kind: "export", surface: "internal" },
      ],
      allowlist,
      TODAY,
    );

    expect(evaluation.allowed.map((item) => item.symbol)).toEqual(["publicOne", "internalOne"]);
    expect(evaluation.unallowlisted).toEqual([]);
    expect(evaluation.stale).toEqual([]);
  });

  it("does not let a public entry suppress an internal finding", () => {
    const evaluation = evaluateDeadCode(
      [{ ...finding("a.ts", "same"), surface: "internal" }],
      [entry("a.ts", "same", { surface: "public" })],
      TODAY,
    );

    expect(evaluation.allowed).toEqual([]);
    expect(evaluation.unallowlisted.map((item) => item.surface)).toEqual(["internal"]);
    expect(evaluation.stale.map((item) => item.surface)).toEqual(["public"]);
  });

  it("treats a finding without an explicit surface as internal", () => {
    const evaluation = evaluateDeadCode([finding("a.ts", "same")], [entry("a.ts", "same")], TODAY);

    expect(evaluation.allowed.map((item) => item.surface)).toEqual(["internal"]);
  });

  it("joins other findings by kind, file and symbol and expires their entries", () => {
    const other = [
      { kind: "file", file: "a.ts", symbol: "a.ts" },
      { kind: "dependency", file: "package.json", symbol: "left-pad" },
    ];
    const allowlist = [
      entry("a.ts", "a.ts", {
        surface: "other",
        kind: "file",
        finding: "",
        reason: "test-only fixture",
        expires: null,
      }),
      entry("package.json", "left-pad", {
        surface: "other",
        kind: "dependency",
        expires: "2020-01-01",
      }),
    ];

    const evaluation = evaluateDeadCode([], allowlist, TODAY, other);

    expect(evaluation.otherAllowed).toEqual([other[0]]);
    expect(evaluation.otherUnallowlisted).toEqual([other[1]]);
    expect(evaluation.expired.map(({ symbol }) => symbol)).toEqual(["left-pad"]);
    expect(evaluation.stale).toEqual([]);
  });
});
