import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ArchRegistry,
  type DeadCodeIo,
  normalizeArchRegistry,
  runCli,
  runDeadCodeCli,
} from "../index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const REPO = "/consumer";
const NOW = new Date("2026-12-11T12:00:00.000Z");

const DECLARED_REGISTRY = normalizeArchRegistry({
  schemaVersion: 1,
  trees: [
    { id: "lib", root: "packages/lib" },
    { id: "app", root: "packages/app" },
  ],
  packageModel: { packages: ["packages/app", "packages/lib"] },
}) as ArchRegistry;

const NO_PACKAGE_MODEL_REGISTRY = normalizeArchRegistry({
  schemaVersion: 1,
  trees: [
    { id: "lib", root: "packages/lib" },
    { id: "app", root: "packages/app" },
  ],
}) as ArchRegistry;

interface FakeIo {
  readonly io: DeadCodeIo;
  readonly written: Map<string, string>;
  readonly requested: string[];
  readonly stdout: string[];
  readonly stderr: string[];
}

function fakeIo(
  files: Record<string, string>,
  options: {
    readonly comboRunnerThrows?: boolean;
  } = {},
): FakeIo {
  const written = new Map<string, string>();
  const requested: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const all: Record<string, string> = {
    "packages/app/package.json": '{"name":"@fixture/app"}',
    "packages/app/src/index.ts": "export const app = 1;\n",
    "packages/lib/package.json": '{"name":"@fixture/lib"}',
    "packages/lib/src/index.ts": "export const lib = 1;\n",
    "packages/stray/package.json": '{"name":"@fixture/stray"}',
    "packages/stray/src/index.ts": "export const stray = 1;\n",
    "config/knip.custom.jsonc": "{}",
    "config/allowlist.json": "[]",
    "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
    ...files,
  };
  const absolute = (file: string): string =>
    file.startsWith(`${REPO}/`) ? file : `${REPO}/${file}`;
  const relative = (file: string): string | null =>
    file.startsWith(`${REPO}/`) ? file.slice(REPO.length + 1) : file;
  const sortedKeys = Object.keys(all).sort();
  return {
    io: {
      readText: (file: string) => {
        requested.push(file);
        const key = absolute(file);
        const relativeKey = relative(file);
        const text = relativeKey === null ? all[key] : (all[relativeKey] ?? all[key]);
        if (text === undefined) throw new Error(`ENOENT: ${file}`);
        return text;
      },
      tryReadText: (file: string) => {
        const relativeKey = relative(file);
        return relativeKey === null ? all[file] : (all[relativeKey] ?? all[file]);
      },
      writeText: (file: string, text: string) => {
        written.set(file, text);
      },
      runKnip: () => {
        if (options.comboRunnerThrows === true) {
          throw new Error("the injected runner must replace io.runKnip");
        }
        return { json: { issues: [] }, exitCode: 0 };
      },
      listFiles: (dir: string) => {
        const prefix = `${dir}/`;
        return sortedKeys.filter((file) => file.startsWith(prefix));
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
    requested,
    stdout,
    stderr,
  };
}

const DEFAULT_OPTIONS = {
  repoRoot: REPO,
  cwd: REPO,
  out: null,
  gate: false,
  failOnUnallowlisted: false,
  json: false,
} as const;

describe("dead-code lane seams", () => {
  it("uses injected paths, runner, and declared packageModel roots", () => {
    const fake = fakeIo({}, { comboRunnerThrows: true });
    let runnerCalls = 0;
    const exit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: DECLARED_REGISTRY,
        allowlistPath: "config/allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        backlogPath: "artifacts/backlog.json",
        runKnip: () => {
          runnerCalls += 1;
          return {
            json: {
              issues: [
                {
                  file: "packages/app/src/dead.ts",
                  exports: [{ name: "deadExport" }],
                },
              ],
            },
            exitCode: 1,
          };
        },
      },
      fake.io,
    );

    expect(exit).toBe(0);
    expect(runnerCalls).toBe(1);
    expect(fake.requested).toContain(`${REPO}/config/allowlist.json`);
    expect(fake.requested).toContain(`${REPO}/config/knip.custom.jsonc`);
    expect(fake.requested).not.toContain(`${REPO}/dead-code.allowlist.json`);
    expect(fake.requested).not.toContain(`${REPO}/knip.jsonc`);
    expect(fake.written.has(`${REPO}/artifacts/backlog.json`)).toBe(true);
    expect(fake.written.has(`${REPO}/.mountain/arch/dead-code-backlog.json`)).toBe(false);

    const backlogText = fake.written.get(`${REPO}/artifacts/backlog.json`);
    expect(backlogText).toBeDefined();
    const backlog = JSON.parse(backlogText ?? "{}") as {
      surface: { packages: string[]; internal: { findings: number } };
    };
    expect(backlog.surface.packages).toEqual(["@fixture/app", "@fixture/lib"]);
    expect(backlog.surface.packages).not.toContain("@fixture/stray");
    expect(backlog.surface.internal.findings).toBe(1);
  });

  it("uses no implicit workspace discovery when packageModel is absent", () => {
    const fake = fakeIo({});
    const exit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: NO_PACKAGE_MODEL_REGISTRY,
        allowlistPath: "config/allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        backlogPath: "artifacts/backlog.json",
        runKnip: () => ({ json: { issues: [] }, exitCode: 0 }),
      },
      fake.io,
    );

    expect(exit).toBe(0);
    const backlog = JSON.parse(fake.written.get(`${REPO}/artifacts/backlog.json`) ?? "{}") as {
      surface: { packages: string[] };
    };
    expect(backlog.surface.packages).toEqual([]);
  });

  it("accepts paths, runner and explicit packageRoots through the third-arg config", () => {
    const fake = fakeIo({}, { comboRunnerThrows: true });
    let runnerCalls = 0;
    const exit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: DECLARED_REGISTRY,
      },
      fake.io,
      {
        allowlistPath: "config/allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        backlogPath: "artifacts/configured-backlog.json",
        packageRoots: ["packages/stray"],
        runKnip: () => {
          runnerCalls += 1;
          return { json: { issues: [] }, exitCode: 0 };
        },
      },
    );

    expect(exit).toBe(0);
    expect(runnerCalls).toBe(1);
    expect(fake.requested).toContain(`${REPO}/config/allowlist.json`);
    expect(fake.requested).toContain(`${REPO}/config/knip.custom.jsonc`);
    expect(fake.requested).not.toContain(`${REPO}/knip.jsonc`);
    expect(fake.requested).not.toContain(`${REPO}/dead-code.allowlist.json`);
    expect(fake.written.has(`${REPO}/artifacts/configured-backlog.json`)).toBe(true);
    const summary = fake.stdout.join("");
    expect(summary).toContain("config/knip.custom.jsonc");
    expect(summary).not.toContain("knip.jsonc ");
    const backlog = JSON.parse(
      fake.written.get(`${REPO}/artifacts/configured-backlog.json`) ?? "{}",
    ) as { surface: { packages: string[] }; knipConfig: { configPath: string } };
    expect(backlog.surface.packages).toEqual(["@fixture/stray"]);
    expect(backlog.knipConfig.configPath).toBe("config/knip.custom.jsonc");
  });

  it("does not read knip/allowlist or workspace files unless the dead-code lane is invoked", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-no-dead-code-"));
    roots.push(root);
    mkdirSync(join(root, ".mountain"), { recursive: true });
    writeFileSync(
      join(root, ".mountain", "arch.manifest.json"),
      JSON.stringify({ schemaVersion: 1, trees: [{ id: "app", root: "." }] }),
      "utf8",
    );
    writeFileSync(join(root, "tsconfig.json"), "{}\n", "utf8");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "app.ts"), "export const app = 1;\n", "utf8");
    expect(existsSync(join(root, "knip.jsonc"))).toBe(false);
    expect(existsSync(join(root, "dead-code.allowlist.json"))).toBe(false);
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(false);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const io = {
      stdout: (text: string) => {
        stdout.push(text);
      },
      stderr: (text: string) => {
        stderr.push(text);
      },
      cwd: root,
    };
    const checkExit = runCli(["--check", "--json"], {
      repoRoot: root,
      io,
      deadCode: () => {
        throw new Error("the dead-code lane must not run for --check");
      },
    });
    expect(checkExit).toBe(0);
    expect(stderr).toEqual([]);
    expect(existsSync(join(root, "knip.jsonc"))).toBe(false);
    expect(existsSync(join(root, "dead-code.allowlist.json"))).toBe(false);
    expect(existsSync(join(root, ".mountain", "arch", "architecture-scorecard.json"))).toBe(true);

    const laneExit = runCli(["--dead-code"], {
      repoRoot: root,
      io: { stdout: () => {}, stderr: () => {}, cwd: root },
    });
    expect(laneExit).toBe(2);
    expect(existsSync(join(root, "knip.jsonc"))).toBe(false);

    const missing = fakeIo({});
    const missingExit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: DECLARED_REGISTRY,
        allowlistPath: "missing-allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        runKnip: () => ({ json: { issues: [] }, exitCode: 0 }),
      },
      missing.io,
    );
    expect(missingExit).toBe(2);
    expect(missing.stderr.join("")).toContain("cannot read the dead-code allowlist");
  });

  it("names the configured knip config path when knip config JSON is malformed", () => {
    const fake = fakeIo({
      "config/knip.custom.jsonc": "{",
      "config/allowlist.json": "[]",
    });
    const exit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: DECLARED_REGISTRY,
        allowlistPath: "config/allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        runKnip: () => ({ json: { issues: [] }, exitCode: 0 }),
      },
      fake.io,
    );

    expect(exit).toBe(2);
    const errors = fake.stderr.join("");
    expect(errors).toContain("config/knip.custom.jsonc");
    expect(errors).toContain("is not valid JSON");
  });

  it("names the configured allowlist path when allowlist JSON is malformed", () => {
    const fake = fakeIo({
      "config/knip.custom.jsonc": "{}",
      "config/allowlist.json": "{",
    });
    const exit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: DECLARED_REGISTRY,
        allowlistPath: "config/allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        runKnip: () => ({ json: { issues: [] }, exitCode: 0 }),
      },
      fake.io,
    );

    expect(exit).toBe(0);
    const errors = fake.stderr.join("");
    expect(errors).toContain("config/allowlist.json");
    expect(errors).toContain("is not valid JSON");
  });

  it("wraps an injected runner throw with dead-code runner context", () => {
    const fake = fakeIo({
      "config/knip.custom.jsonc": "{}",
      "config/allowlist.json": "[]",
    });
    const exit = runDeadCodeCli(
      {
        ...DEFAULT_OPTIONS,
        registry: DECLARED_REGISTRY,
        allowlistPath: "config/allowlist.json",
        knipConfigPath: "config/knip.custom.jsonc",
        runKnip: () => {
          throw new Error("boom from runner");
        },
      },
      fake.io,
    );

    expect(exit).toBe(2);
    const errors = fake.stderr.join("");
    expect(errors).toContain("dead-code runner failed");
    expect(errors).toContain("boom from runner");
  });
});
