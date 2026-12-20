import { readFileSync } from "node:fs";
import path from "node:path";
import type { DeadCodeBacklog } from "@mountains/arch";
import {
  type DeadCodeCliOptions,
  findRepoRoot,
  parseAllowlist,
  reviewKnipConfig,
  runDeadCodeCli,
  todayIso,
} from "@mountains/arch";
import { describe, expect, it } from "vitest";
import { manifest } from "../trailstep-manifest.js";
import { COMMITTED_KNIP_REVIEW } from "./knip-review.js";

const repoRoot = findRepoRoot();
const fixtureKnip = JSON.parse(
  readFileSync(new URL("./fixtures/knip-report.json", import.meta.url), "utf8"),
) as unknown;
const committedKnipConfig = readFileSync(path.join(repoRoot, "knip.jsonc"), "utf8");

const NOW = new Date("2026-12-11T12:00:00.000Z");
const REPO = "/repo";
const ALLOWLIST = "/repo/dead-code.allowlist.json";
const CONFIG = "/repo/knip.jsonc";
const BACKLOG = "/repo/.trailstep/arch/dead-code-backlog.json";

/**
 * A synthetic published-package tree covering the dead-code classes. `core`
 * re-exports `anchor.ts` from its entry (the PA3 bug shape: public API with no
 * in-repo consumer) and a test also imports it (public beats test-only).
 * `cli`'s `internal/thing/thing.ts` is not reachable from its entry, and its
 * test is its only consumer (test-only). `scripts/arch-inventory.ts` has no
 * consumer at all (internal dead). The fixture knip report's findings land in
 * exactly those three lists.
 */
const SURFACE_FILES: Record<string, string> = {
  "engine/core/package.json": '{"name":"@trailstep/core"}',
  "engine/core/src/index.ts":
    'export { orphanExport } from "./anchor.js";\nexport type { OrphanType } from "./anchor.js";\n',
  "engine/core/src/anchor.ts": "export const orphanExport = 1;\nexport type OrphanType = string;\n",
  "engine/core/src/anchor.test.ts":
    'import { orphanExport } from "./anchor.js";\nvoid orphanExport;\n',
  "engine/cli/package.json": '{"name":"@trailstep/cli"}',
  "engine/cli/src/index.ts": "export const cliRoot = 1;\n",
  "engine/cli/src/internal/thing/thing.ts": "export type SecondType = number;\n",
  "engine/cli/src/internal/thing/thing.test.ts":
    'import type { SecondType } from "./thing.js";\nconst value: SecondType = 1;\nvoid value;\n',
};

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
  const allFiles: Record<string, string> = {};
  for (const [file, text] of Object.entries(SURFACE_FILES)) {
    allFiles[`${REPO}/${file}`] = text;
  }
  for (const [file, text] of Object.entries(files)) {
    allFiles[file] = text;
  }

  const repoRelative = (file: string): string | null => {
    const prefix = `${REPO}/`;
    return file.startsWith(prefix) ? file.slice(prefix.length) : null;
  };

  return {
    io: {
      readText: (file: string) => {
        const text = allFiles[file];
        if (text === undefined) {
          throw new Error(`ENOENT: ${file}`);
        }
        return text;
      },
      tryReadText: (file: string) => allFiles[`${REPO}/${file}`] ?? allFiles[file],
      writeText: (file: string, text: string) => {
        written.set(file, text);
      },
      runKnip: () => ({ json: fixtureKnip, exitCode: knipExitCode }),
      listWorkspacePackages: () =>
        [
          ...new Set(
            Object.keys(allFiles)
              .map(repoRelative)
              .filter(
                (relative): relative is string => relative?.endsWith("/package.json") === true,
              )
              .map((relative) => relative.slice(0, -"/package.json".length)),
          ),
        ].sort(),
      listFiles: (dir: string) => {
        const prefix = `${dir}/`;
        return Object.keys(allFiles)
          .map(repoRelative)
          .filter((file): file is string => file?.startsWith(prefix) === true)
          .sort();
      },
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
    registry: manifest,
    knipConfigReview: COMMITTED_KNIP_REVIEW,
    surfaceConsumers: {
      testConsumedFiles: [
        { file: "scripts/arch-inventory.ts", reason: "fixture pathToFileURL import" },
      ],
      devToolingConfigs: [
        { file: "engine/dashboard/vite.config.ts", reason: "fixture dev config" },
      ],
    },
    allowlistPath: ALLOWLIST,
    backlogPath: BACKLOG,
    ...overrides,
  };
}

function allowlistText(entries: readonly Record<string, unknown>[]): string {
  return JSON.stringify(entries);
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    file: "engine/core/src/anchor.ts",
    symbol: "orphanExport",
    finding: "OI-003",
    reason: "waiting on the retry move",
    expires: "2027-01-10",
    ...overrides,
  };
}

function otherEntry(
  kind: string,
  file: string,
  symbol: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    file,
    symbol,
    surface: "other",
    kind,
    finding: "AS13-5",
    reason: "waiting on removal",
    expires: "2027-01-10",
    ...overrides,
  };
}

function fixtureOtherEntries(): Record<string, unknown>[] {
  return [
    otherEntry("dependency", "package.json", "@trailstep/provider-pi"),
    otherEntry("duplicate", "engine/core/src/dup.ts", "alpha|beta"),
    otherEntry(
      "file",
      "engine/cli/src/test-support/fixture.ts",
      "engine/cli/src/test-support/fixture.ts",
      { finding: "", reason: "test-only fixture", expires: undefined },
    ),
  ].map(({ expires, ...rest }) => (expires === undefined ? rest : { ...rest, expires }));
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
    expect(backlog.surface).toMatchObject({
      packages: ["@trailstep/cli", "@trailstep/core"],
      problems: [],
      testRoots: 2,
      testProblems: [],
      public: { findings: 2, allowed: 0, unallowlisted: 2 },
      test: { findings: 1, allowed: 0, unallowlisted: 1 },
      internal: { findings: 1, allowed: 0, unallowlisted: 1 },
    });
    expect(backlog.declaredPublicSurface.map(({ symbol }) => symbol)).toEqual([
      "OrphanType",
      "orphanExport",
    ]);
    expect(backlog.testOnlyExports.map(({ symbol }) => symbol)).toEqual(["SecondType"]);
    expect(backlog.internalDeadExports.map(({ symbol }) => symbol)).toEqual(["buildInventory"]);
    expect(backlog.trees.map(({ id, count }) => ({ id, count }))).toEqual([
      { id: "(repo root)", count: 1 },
    ]);
    expect(backlog.other.map(({ kind }) => kind)).toEqual(["dependency", "duplicate", "file"]);
    expect(fake.stdout.join("")).toContain("declared public surface 2");
    expect(fake.stdout.join("")).toContain("test-only exports 1");
    expect(fake.stdout.join("")).toContain("required-by-rule exports 0");
    expect(fake.stdout.join("")).toContain("internal dead exports 1");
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
    expect(backlog.surface.public.unallowlisted).toBe(2);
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
        entry({ file: "engine/core/src/anchor.ts", symbol: "orphanExport" }),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);

    expect(exit).toBe(0);
    expect(fake.stderr.join("")).toContain("gate passed");
  });

  it("fails on the internal backlog only when --fail-on-unallowlisted is set", () => {
    const fake = fakeIo({
      [ALLOWLIST]: "[]",
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true, failOnUnallowlisted: true }), fake.io);

    expect(exit).toBe(1);
    expect(fake.stderr.join("")).toContain("--fail-on-unallowlisted");
  });

  it("never fails on unallowlisted declared public surface or test-only exports", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        entry({
          file: "engine/cli/src/internal/thing/thing.ts",
          symbol: "SecondType",
          surface: "test",
        }),
        entry({ file: "scripts/arch-inventory.ts", symbol: "buildInventory" }),
        ...fixtureOtherEntries(),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true, failOnUnallowlisted: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(0);
    expect(backlog.surface.internal.unallowlisted).toBe(0);
    expect(backlog.surface.public.unallowlisted).toBe(2);
    expect(backlog.surface.test.unallowlisted).toBe(0);
  });

  it("lets an allowlist entry suppress a finding only in its own surface list", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        entry({ symbol: "orphanExport", surface: "public" }),
        entry({
          file: "engine/cli/src/internal/thing/thing.ts",
          symbol: "SecondType",
          surface: "test",
        }),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(0);
    expect(backlog.surface.public).toEqual({ findings: 2, allowed: 1, unallowlisted: 1 });
    expect(backlog.surface.test).toEqual({ findings: 1, allowed: 1, unallowlisted: 0 });
    expect(backlog.surface.internal).toEqual({ findings: 1, allowed: 0, unallowlisted: 1 });
  });

  it("accepts a permanent test-only entry without an expiry in gate mode", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        {
          file: "engine/cli/src/internal/thing/thing.ts",
          symbol: "SecondType",
          surface: "test",
          finding: "",
          reason: "test-only fixture",
        },
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(0);
    expect(backlog.expiredEntries).toEqual([]);
    expect(backlog.surface.test).toEqual({ findings: 1, allowed: 1, unallowlisted: 0 });
    expect(backlog.counts.expired).toBe(0);
  });

  it("still fails gate mode on an expired internal entry", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        entry({
          file: "scripts/arch-inventory.ts",
          symbol: "buildInventory",
          expires: "2020-01-01",
        }),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(1);
    expect(fake.stderr.join("")).toContain("expired allowlist entry");
    expect(backlog.expiredEntries.map(({ symbol }) => symbol)).toEqual(["buildInventory"]);
    expect(backlog.surface.internal.unallowlisted).toBe(1);
  });

  it("keeps a public entry's finding in the public list when the entry is internal", () => {
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([entry({ symbol: "orphanExport" })]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(0);
    expect(backlog.surface.public.unallowlisted).toBe(2);
    expect(backlog.staleEntries.map(({ symbol }) => symbol)).toEqual(["orphanExport"]);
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

describe("dead-code other-class gate", () => {
  it("fails the strict gate on one unallowlisted other finding even when all symbol findings are allowlisted", () => {
    // Seed only the other classes that are NOT the target of this proof; the
    // unused test-support file is deliberately left unallowlisted.
    const fullOther = fixtureOtherEntries();
    const fake = fakeIo({
      [ALLOWLIST]: allowlistText([
        entry({ symbol: "orphanExport", surface: "public" }),
        entry({ file: "engine/core/src/anchor.ts", symbol: "OrphanType", surface: "public" }),
        entry({
          file: "engine/cli/src/internal/thing/thing.ts",
          symbol: "SecondType",
          surface: "test",
        }),
        entry({ file: "scripts/arch-inventory.ts", symbol: "buildInventory" }),
        ...fullOther.slice(0, 2),
      ]),
      [CONFIG]: committedKnipConfig,
    });

    const exit = runDeadCodeCli(options({ gate: true, failOnUnallowlisted: true }), fake.io);
    const backlog = backlogFrom(fake);

    expect(exit).toBe(1);
    expect(fake.stderr.join("")).toContain("unallowlisted other finding");
    expect(backlog.counts).toMatchObject({
      otherFindings: 3,
      otherAllowed: 2,
      otherUnallowlisted: 1,
    });
    expect(backlog.surface.internal.unallowlisted).toBe(0);
  });

  it("passes the strict gate once every other finding is allowlisted and fails when one entry expires", () => {
    const allowlist = [
      entry({ symbol: "orphanExport", surface: "public" }),
      entry({ file: "engine/core/src/anchor.ts", symbol: "OrphanType", surface: "public" }),
      entry({
        file: "engine/cli/src/internal/thing/thing.ts",
        symbol: "SecondType",
        surface: "test",
      }),
      entry({ file: "scripts/arch-inventory.ts", symbol: "buildInventory" }),
      ...fixtureOtherEntries(),
    ];
    const passing = fakeIo({
      [ALLOWLIST]: allowlistText(allowlist),
      [CONFIG]: committedKnipConfig,
    });
    expect(runDeadCodeCli(options({ gate: true, failOnUnallowlisted: true }), passing.io)).toBe(0);
    expect(passing.stderr.join("")).toContain("gate passed");

    const expiredAllowlist = allowlist.map((item) =>
      item.symbol === "@trailstep/provider-pi" ? { ...item, expires: "2020-01-01" } : item,
    );
    const failing = fakeIo({
      [ALLOWLIST]: allowlistText(expiredAllowlist),
      [CONFIG]: committedKnipConfig,
    });
    expect(runDeadCodeCli(options({ gate: true, failOnUnallowlisted: true }), failing.io)).toBe(1);
    expect(failing.stderr.join("")).toContain("expired allowlist entry");
    expect(failing.stderr.join("")).toContain("unallowlisted other finding");
  });
});

describe("committed dead-code data", () => {
  it("parses the committed allowlist cleanly", () => {
    const text = readFileSync(path.join(repoRoot, "dead-code.allowlist.json"), "utf8");
    const parsed = parseAllowlist(JSON.parse(text) as unknown, todayIso(new Date()));

    expect(parsed.problems).toEqual([]);
  });

  it("has a recorded verdict for every committed knip exemption", () => {
    const review = reviewKnipConfig(committedKnipConfig, COMMITTED_KNIP_REVIEW);

    expect(review.unreviewed).toEqual([]);
    expect(review.missing).toEqual([]);
  });
});
