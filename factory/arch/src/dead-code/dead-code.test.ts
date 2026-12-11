import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findRepoRoot } from "../repo/repo.js";
import { parseAllowlist, todayIso } from "./allowlist.js";
import type { DeadCodeBacklog } from "./backlog.js";
import { type DeadCodeCliOptions, runDeadCodeCli } from "./dead-code.js";
import { reviewKnipConfig } from "./knip-config.js";

const repoRoot = findRepoRoot();
const fixtureKnip = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/knip-report.json", import.meta.url)), "utf8"),
) as unknown;
const committedKnipConfig = readFileSync(path.join(repoRoot, "knip.jsonc"), "utf8");

const NOW = new Date("2026-12-11T12:00:00.000Z");
const REPO = "/repo";
const ALLOWLIST = "/repo/dead-code.allowlist.json";
const CONFIG = "/repo/knip.jsonc";
const BACKLOG = "/repo/.trailstep/arch/dead-code-backlog.json";

interface FakeIo {
  readonly io: NonNullable<Parameters<typeof runDeadCodeCli>[1]>;
  readonly written: Map<string, string>;
  readonly stdout: string[];
  readonly stderr: string[];
}

function fakeIo(files: Record<string, string>, knipExitCode = 1): FakeIo {
  const written = new Map<string, string>();
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    io: {
      readText: (file: string) => {
        const text = files[file];
        if (text === undefined) {
          throw new Error(`ENOENT: ${file}`);
        }
        return text;
      },
      writeText: (file: string, text: string) => {
        written.set(file, text);
      },
      runKnip: () => ({ json: fixtureKnip, exitCode: knipExitCode }),
      stdout: (text: string) => {
        stdout.push(text);
      },
      stderr: (text: string) => {
        stderr.push(text);
      },
      now: () => NOW,
    },
    written,
    stdout,
    stderr,
  };
}

function options(overrides: Partial<DeadCodeCliOptions> = {}): DeadCodeCliOptions {
  return {
    repoRoot: REPO,
    cwd: REPO,
    out: null,
    gate: false,
    failOnUnallowlisted: false,
    json: false,
    ...overrides,
  };
}

function allowlistText(entries: readonly Record<string, unknown>[]): string {
  return JSON.stringify(entries);
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    file: "packages/core/src/anchor.ts",
    symbol: "orphanExport",
    finding: "OI-003",
    reason: "waiting on the retry move",
    expires: "2027-01-10",
    ...overrides,
  };
}

function backlogFrom(fake: FakeIo): DeadCodeBacklog {
  const text = fake.written.get(BACKLOG);
  if (text === undefined) {
    throw new Error("the backlog artifact was not written");
  }

  return JSON.parse(text) as DeadCodeBacklog;
}

describe("dead-code runner", () => {
  it("writes the grouped backlog and never fails in report mode", () => {
    const fake = fakeIo({
      [ALLOWLIST]: "[]",
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options(), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(0);
    expect(backlog.counts).toMatchObject({
      findings: 4,
      files: 3,
      allowed: 0,
      unallowlisted: 4,
      expired: 0,
    });
    expect(backlog.byKind).toEqual({ export: 2, type: 2 });
    expect(backlog.trees.map(({ id, count }) => ({ id, count }))).toEqual([
      { id: "core", count: 2 },
      { id: "cli", count: 1 },
      { id: "(repo root)", count: 1 },
    ]);
    expect(backlog.other.map(({ kind }) => kind)).toEqual(["dependency", "duplicate", "file"]);
    expect(fake.stdout.join("")).toContain("allowed 0 / unallowlisted 4 / expired 0");
    expect(fake.stderr.join("")).toContain("report mode does not fail");
  });

  it("fails gate mode on an expired entry and leaves its finding in the backlog", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([entry({ expires: "2020-01-01" })]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(1);
    expect(fake.stderr.join("")).toContain("gate failed");
    expect(fake.stderr.join("")).toContain("expired allowlist entry");
    expect(backlog.counts).toMatchObject({ allowed: 0, unallowlisted: 4, expired: 1 });
    expect(backlog.expiredEntries.map(({ symbol }) => symbol)).toEqual(["orphanExport"]);
  });

  it("fails gate mode on a malformed allowlist", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([entry({ finding: "" })]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);

    expect(exit).toBe(1);
    expect(fake.stderr.join("")).toContain("malformed allowlist");
    expect(fake.stderr.join("")).toContain("test-only fixture");
  });

  it("keeps unallowlisted findings report-only in gate mode without the promotion flag", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        entry({ file: "packages/core/src/anchor.ts", symbol: "orphanExport" }),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);

    expect(exit).toBe(0);
    expect(fake.stderr.join("")).toContain("gate passed");
  });

  it("fails on the backlog only when --fail-on-unallowlisted is set", () => {
    const fake = fakeIo({
      [ALLOWLIST]: "[]",
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true, failOnUnallowlisted: true }), fake.io);

    expect(exit).toBe(1);
    expect(fake.stderr.join("")).toContain("--fail-on-unallowlisted");
  });

  it("reports expiry and malformed entries without failing in report mode", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        entry({ expires: "2020-01-01" }),
        entry({ symbol: "x", finding: "" }),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options(), fake.io);

    expect(exit).toBe(0);
    expect(fake.stderr.join("")).toContain("expired entry");
    expect(fake.stderr.join("")).toContain("allowlist problem");
  });

  it("prints the backlog JSON on stdout in json mode", () => {
    const fake = fakeIo({
      [ALLOWLIST]: "[]",
      [CONFIG]: committedKnipConfig,
    });

    expect(runDeadCodeCli(options({ json: true }), fake.io)).toBe(0);
    const printed = fake.stdout.join("");
    expect((JSON.parse(printed) as DeadCodeBacklog).counts.findings).toBe(4);
  });

  it("resolves a relative --out against the caller's directory", () => {
    const fake = fakeIo({
      [ALLOWLIST]: "[]",
      [CONFIG]: committedKnipConfig,
    });

    expect(runDeadCodeCli(options({ out: "out/backlog.json" }), fake.io)).toBe(0);
    expect(fake.written.has("/repo/out/backlog.json")).toBe(true);
    expect(fake.written.has(BACKLOG)).toBe(false);
  });

  it("exits 2 when the allowlist cannot be read", () => {
    const fake = fakeIo({ [CONFIG]: committedKnipConfig });

    const exit = runDeadCodeCli(options(), fake.io);

    expect(exit).toBe(2);
    expect(fake.stderr.join("")).toContain("cannot read the dead-code allowlist");
  });

  it("exits 2 when knip itself fails", () => {
    const fake = fakeIo({ [ALLOWLIST]: "[]", [CONFIG]: committedKnipConfig }, 2);

    const exit = runDeadCodeCli(options(), fake.io);

    expect(exit).toBe(2);
    expect(fake.stderr.join("")).toContain("knip --production exited 2");
  });

  it("exits 2 when the knip report is not parseable", () => {
    const fake = fakeIo({ [ALLOWLIST]: "[]", [CONFIG]: committedKnipConfig });
    const io = { ...fake.io, runKnip: () => ({ json: { nope: true }, exitCode: 0 }) };

    expect(runDeadCodeCli(options(), io)).toBe(2);
  });
});

describe("committed dead-code data", () => {
  it("parses the committed allowlist cleanly", () => {
    const text = readFileSync(path.join(repoRoot, "dead-code.allowlist.json"), "utf8");
    const parsed = parseAllowlist(JSON.parse(text) as unknown, todayIso(new Date()));

    expect(parsed.problems).toEqual([]);
  });

  it("has a recorded verdict for every committed knip exemption", () => {
    const review = reviewKnipConfig(committedKnipConfig);

    expect(review.unreviewed).toEqual([]);
    expect(review.missing).toEqual([]);
  });
});
