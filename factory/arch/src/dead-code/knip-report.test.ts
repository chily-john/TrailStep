import { describe, expect, it } from "vitest";
import { readKnipReport } from "./knip-report.js";

function issue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { file: "packages/core/src/example.ts", ...overrides };
}

describe("knip report normalization", () => {
  it("turns exports and types into symbol findings and keeps other kinds", () => {
    const findings = readKnipReport({
      issues: [
        issue({
          exports: [{ name: "zValue" }, { name: "aValue" }],
          types: [{ name: "SomeType" }],
          files: [{ name: "packages/core/src/example.ts" }],
          dependencies: [{ name: "left-pad" }],
          duplicates: [[{ name: "alpha" }, { name: "beta" }]],
          enumMembers: [{ name: "EnumMember" }],
          unknownFutureKey: [{ name: "futureName" }],
        }),
      ],
    });

    expect(findings.findings).toEqual([
      { file: "packages/core/src/example.ts", symbol: "SomeType", kind: "type" },
      { file: "packages/core/src/example.ts", symbol: "aValue", kind: "export" },
      { file: "packages/core/src/example.ts", symbol: "zValue", kind: "export" },
    ]);
    expect(findings.other).toEqual([
      { kind: "dependency", file: "packages/core/src/example.ts", symbol: "left-pad" },
      { kind: "duplicate", file: "packages/core/src/example.ts", symbol: "alpha|beta" },
      { kind: "enum-member", file: "packages/core/src/example.ts", symbol: "EnumMember" },
      {
        kind: "file",
        file: "packages/core/src/example.ts",
        symbol: "packages/core/src/example.ts",
      },
      { kind: "unknown-future-key", file: "packages/core/src/example.ts", symbol: "futureName" },
    ]);
  });

  it("sorts by file then symbol and deduplicates exact repeats", () => {
    const findings = readKnipReport({
      issues: [
        issue({
          file: "packages/b/src/b.ts",
          exports: [{ name: "same" }, { name: "same" }],
        }),
        issue({ file: "packages/a/src/a.ts", exports: [{ name: "other" }] }),
      ],
    });

    expect(findings.findings.map(({ file, symbol }) => `${file} ${symbol}`)).toEqual([
      "packages/a/src/a.ts other",
      "packages/b/src/b.ts same",
    ]);
  });

  it("tolerates a missing key and an empty issue", () => {
    expect(readKnipReport({ issues: [issue()] })).toEqual({ findings: [], other: [] });
  });

  it("fails closed on a report it cannot read", () => {
    expect(() => readKnipReport({})).toThrow('"issues" array');
    expect(() => readKnipReport({ issues: [7] })).toThrow("every issue must be an object");
    expect(() => readKnipReport({ issues: [{ file: "" }] })).toThrow("must name its file");
    expect(() => readKnipReport({ issues: [{ file: "a.ts", exports: {} }] })).toThrow(
      '"exports" must be an array',
    );
    expect(() => readKnipReport({ issues: [{ file: "a.ts", types: [{}] }] })).toThrow(
      "without a name",
    );
    expect(() => readKnipReport({ issues: [{ file: "a.ts", duplicates: [{}] }] })).toThrow(
      "must group names in arrays",
    );
  });
});
