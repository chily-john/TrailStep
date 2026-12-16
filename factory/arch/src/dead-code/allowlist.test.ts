import { describe, expect, it } from "vitest";
import { dayNumber, parseAllowlist, todayIso } from "./allowlist.js";

const TODAY = "2026-12-11";

function validEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    file: "packages/core/src/example.ts",
    symbol: "orphanExport",
    finding: "OI-003",
    reason: "waiting on the retry move",
    expires: "2027-01-10",
    ...overrides,
  };
}

function messages(entry: Record<string, unknown>): string[] {
  return parseAllowlist([entry], TODAY).problems.map((problem) => problem.message);
}

describe("dead-code allowlist parsing", () => {
  it("accepts a well-formed entry and keeps its fields", () => {
    const parsed = parseAllowlist([validEntry()], TODAY);

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries).toEqual([
      {
        file: "packages/core/src/example.ts",
        symbol: "orphanExport",
        surface: "internal",
        finding: "OI-003",
        reason: "waiting on the retry move",
        expires: "2027-01-10",
      },
    ]);
  });

  it("accepts an explicit public-surface entry and defaults an omitted surface to internal", () => {
    const parsed = parseAllowlist(
      [
        validEntry({ surface: "public" }),
        validEntry({ symbol: "internalExport", surface: "internal" }),
        validEntry({ symbol: "defaulted" }),
      ],
      TODAY,
    );

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries.map(({ symbol, surface }) => ({ symbol, surface }))).toEqual([
      { symbol: "orphanExport", surface: "public" },
      { symbol: "internalExport", surface: "internal" },
      { symbol: "defaulted", surface: "internal" },
    ]);
  });

  it("accepts the test surface and rejects one that is not a V-10 list", () => {
    const parsed = parseAllowlist(
      [validEntry({ surface: "test" }), validEntry({ symbol: "internal", surface: "internal" })],
      TODAY,
    );
    expect(parsed.problems).toEqual([]);
    expect(parsed.entries.map(({ surface }) => surface)).toEqual(["test", "internal"]);

    expect(messages(validEntry({ surface: "global" }))).toEqual([
      expect.stringContaining('surface must be "public", "test", "internal" or "other"'),
    ]);
    expect(messages(validEntry({ surface: true }))).toEqual([
      expect.stringContaining('surface must be "public", "test", "internal" or "other"'),
    ]);
  });

  it("allows an empty finding only for the exact test-only-fixture reason", () => {
    const fixture = parseAllowlist(
      [validEntry({ symbol: "fixtureValue", finding: "", reason: "test-only fixture" })],
      TODAY,
    );
    expect(fixture.problems).toEqual([]);
    expect(fixture.entries[0]?.finding).toBe("");

    expect(messages(validEntry({ finding: "" }))).toEqual([
      expect.stringContaining("test-only fixture"),
    ]);
    expect(messages(validEntry({ finding: "", reason: "test-only fixture (core)" }))).toEqual([
      expect.stringContaining("test-only fixture"),
    ]);
  });

  it("lets a test-only fixture entry omit expires and keeps it permanent", () => {
    const withoutExpiry = validEntry({
      surface: "test",
      finding: "",
      reason: "test-only fixture",
    });
    delete withoutExpiry.expires;
    const parsed = parseAllowlist([withoutExpiry], TODAY);

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries[0]?.expires).toBeNull();
  });

  it("requires expires for internal, public and non-permanent test entries", () => {
    const withoutExpiry = validEntry();
    delete withoutExpiry.expires;

    for (const surface of ["internal", "public", "test"] as const) {
      expect(messages({ ...withoutExpiry, surface }), surface).toEqual([
        expect.stringContaining("expires is required unless surface is"),
      ]);
    }
    expect(
      messages({
        ...withoutExpiry,
        surface: "test",
        reason: "waiting on the retry move",
      }),
    ).toEqual([expect.stringContaining("expires is required")]);
  });

  it("honors an explicit expiry even on a permanent-reason test entry", () => {
    const parsed = parseAllowlist(
      [
        validEntry({
          surface: "test",
          finding: "",
          reason: "test-only fixture",
          expires: "2020-01-01",
        }),
      ],
      TODAY,
    );

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries[0]?.expires).toBe("2020-01-01");
  });

  it("rejects a finding that is not an OI/BH/AS id", () => {
    expect(messages(validEntry({ finding: "BUG-1" }))).toEqual([
      expect.stringContaining("not an OI/BH id"),
    ]);
    expect(parseAllowlist([validEntry({ finding: "BH4-1" })], TODAY).problems).toEqual([]);
    expect(parseAllowlist([validEntry({ finding: "OI-012" })], TODAY).problems).toEqual([]);
    expect(parseAllowlist([validEntry({ finding: "AS13-5" })], TODAY).problems).toEqual([]);
  });

  it("accepts an other-surface entry with a kind and permanent test-only file fixtures", () => {
    const withKind = validEntry({
      surface: "other",
      kind: "dependency",
      file: "package.json",
      symbol: "@trailstep/provider-pi",
    });
    const permanentFile: Record<string, unknown> = {
      file: "packages/cli/src/test-support/fixture.ts",
      symbol: "packages/cli/src/test-support/fixture.ts",
      surface: "other",
      kind: "file",
      finding: "",
      reason: "test-only fixture",
    };
    const parsed = parseAllowlist([withKind, permanentFile], TODAY);

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries[0]).toMatchObject({ surface: "other", kind: "dependency" });
    expect(parsed.entries[1]?.expires).toBeNull();

    expect(messages(validEntry({ surface: "other" }))).toEqual([
      expect.stringContaining("kind must be a string naming the knip class"),
    ]);
    expect(messages(validEntry({ surface: "other", kind: "Bad Class" }))).toEqual([
      expect.stringContaining("must be a lowercase knip class name"),
    ]);
    expect(messages(validEntry({ kind: "file" }))).toEqual([
      'kind is only allowed with surface "other"',
    ]);
  });

  it("rejects a file path that is not normalized repo-relative POSIX", () => {
    for (const file of [
      "",
      "/abs/a.ts",
      "./src/a.ts",
      "src//a.ts",
      "src/./a.ts",
      "src/a\\b.ts",
      "..",
      "../a.ts",
      ".",
    ]) {
      expect(messages(validEntry({ file })).length, file).toBeGreaterThan(0);
    }
  });

  it("rejects an impossible calendar date and a non-ISO expiry", () => {
    expect(messages(validEntry({ expires: "2026-02-30" }))).toEqual([
      expect.stringContaining("not an ISO calendar date"),
    ]);
    expect(messages(validEntry({ expires: "10/01/2027" }))).toEqual([
      expect.stringContaining("not an ISO calendar date"),
    ]);
  });

  it("enforces the 90-day ceiling exactly at the boundary", () => {
    // 2026-12-11 + 90 days = 2027-03-11.
    expect(parseAllowlist([validEntry({ expires: "2027-03-11" })], TODAY).problems).toEqual([]);
    expect(messages(validEntry({ expires: "2027-03-12" }))).toEqual([
      expect.stringContaining("more than 90 days"),
    ]);
  });

  it("keeps an already-expired entry as valid data for the gate", () => {
    const parsed = parseAllowlist([validEntry({ expires: "2020-01-01" })], TODAY);

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries).toHaveLength(1);
  });

  it("rejects missing, unknown and mistyped fields with the entry index", () => {
    const withoutReason = {
      file: "packages/core/src/example.ts",
      symbol: "orphanExport",
      finding: "OI-003",
      expires: "2027-01-10",
    };
    const missing = parseAllowlist([withoutReason], TODAY);
    expect(missing.problems.map((problem) => problem.message)).toEqual([
      "missing field(s): reason",
      "reason must say why the exception exists",
    ]);

    const unknown = parseAllowlist([validEntry({ widht: 1 })], TODAY);
    expect(unknown.problems[0]?.message).toContain("unknown field(s): widht");

    const mistyped = parseAllowlist([validEntry({ symbol: 7, expires: 20270101 })], TODAY);
    expect(mistyped.problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining("symbol must be a string"),
      expect.stringContaining("expires must be an ISO date string"),
    ]);
  });

  it("rejects a duplicate (file, symbol, surface) pair and keeps the first", () => {
    const parsed = parseAllowlist(
      [validEntry({ finding: "OI-003" }), validEntry({ finding: "OI-004" })],
      TODAY,
    );

    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]?.finding).toBe("OI-003");
    expect(parsed.problems).toEqual([
      { index: 1, message: expect.stringContaining("duplicates entry 0") },
    ]);
  });

  it("keeps the same (file, symbol) in another surface as a distinct entry", () => {
    const parsed = parseAllowlist(
      [
        validEntry({ surface: "public" }),
        validEntry({ surface: "test" }),
        validEntry({ surface: "internal" }),
      ],
      TODAY,
    );

    expect(parsed.problems).toEqual([]);
    expect(parsed.entries.map(({ surface }) => surface)).toEqual(["public", "test", "internal"]);
  });

  it("rejects a document that is not an array of entries", () => {
    expect(parseAllowlist({ entries: [] }, TODAY).problems).toEqual([
      { index: null, message: expect.stringContaining("must be a JSON array") },
    ]);
    expect(parseAllowlist([7], TODAY).problems).toEqual([
      { index: 0, message: "entry must be a JSON object" },
    ]);
  });

  it("compares UTC calendar days, so a local clock cannot buy a day", () => {
    // 23:30 at UTC-5 is already 04:30 the next day in UTC.
    expect(todayIso(new Date("2026-12-11T23:30:00-05:00"))).toBe("2026-12-12");
    expect(todayIso(new Date("2026-12-11T00:30:00Z"))).toBe("2026-12-11");
    expect(dayNumber("2026-12-11") - dayNumber("2026-12-10")).toBe(1);
    expect(Number.isNaN(dayNumber("not-a-date"))).toBe(true);
  });
});
