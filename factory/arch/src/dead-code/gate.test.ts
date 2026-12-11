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
});
