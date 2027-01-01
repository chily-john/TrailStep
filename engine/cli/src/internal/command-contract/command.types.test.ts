import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { COMMAND_CATALOG, commandUsageLines } from "./command-catalog.js";
import type {
  CliCommandContext,
  PackageCommandRunner,
  TrailStepCliPrompts,
} from "./command-contract.js";
import { usageText } from "./command-contract.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function fencedBlockAfterHeading(markdown: string, heading: string): string {
  const headingIndex = markdown.indexOf(heading);
  expect(headingIndex, `missing heading ${heading}`).toBeGreaterThanOrEqual(0);
  const fenceStart = markdown.indexOf("```bash\n", headingIndex);
  expect(fenceStart, `missing bash block after ${heading}`).toBeGreaterThanOrEqual(0);
  const contentStart = fenceStart + "```bash\n".length;
  const fenceEnd = markdown.indexOf("\n```", contentStart);
  expect(fenceEnd, `missing closing fence after ${heading}`).toBeGreaterThanOrEqual(0);
  return markdown.slice(contentStart, fenceEnd);
}

describe("usageText", () => {
  it("derives the usage block from the single command catalog", () => {
    const expectedBlock = commandUsageLines()
      .map((line) => `  ${line}`)
      .join("\n");
    expect(usageText.startsWith(`Usage:\n${expectedBlock}\n\nCancellation lifecycle:`)).toBe(true);
  });

  it("keeps every catalog entry's documented flags equal to its canonical flag spec", () => {
    for (const entry of COMMAND_CATALOG) {
      const documented = new Set(
        entry.usage.flatMap((line) => line.match(/--[a-z][a-z-]*/gu) ?? []),
      );
      const canonical = new Set([...entry.flags.booleanFlags, ...entry.flags.valueFlags]);
      expect([...documented].sort(), entry.literal).toEqual([...canonical].sort());
    }
  });

  it("keeps the README common command block equal to the catalog command surface", async () => {
    const readme = await readFile(join(packageRoot, "README.md"), "utf8");
    expect(
      fencedBlockAfterHeading(readme, "## Common commands"),
      "README command block drifted; run `pnpm arch:sync` to update engine/cli/README.md.",
    ).toBe(commandUsageLines().join("\n"));
  });

  it("documents the machine contract, discovery, and watch sections in the README", async () => {
    const readme = await readFile(join(packageRoot, "README.md"), "utf8");
    expect(readme).toContain("## Machine JSON contract");
    expect(readme).toContain('{"error":{"code"');
    expect(readme).toContain("validation_failed");
    expect(readme).toContain("details.suggestions");
    expect(readme).toContain("## Workflow discovery and tags");
    expect(readme).toContain('detail: "full"');
    expect(readme).toContain("hasInputs: false");
    expect(readme).toContain("## Watch");
    expect(readme).toContain("blocking **wait-for-attention** call");
    expect(readme).toContain("no-live-process");
    expect(readme).toContain("--progress-jsonl");
  });

  it("documents watch stop conditions from the event trail and run.lock (HS5-1)", () => {
    expect(usageText).toContain("blocking wait-for-attention call");
    expect(usageText).toContain("never merely because more events are appended");
    expect(usageText).toContain("no live run.lock owner or stale owner");
    expect(usageText).toContain("empty event trail with no live owner");
    expect(usageText).toContain("no hidden ceiling");
    expect(usageText).not.toMatch(/track (?:that )?reports|track-driven/iu);
  });
  it("documents managed agent session command forms", () => {
    for (const surface of [
      "  trailstep",
      "trailstep help | --help | -h",
      "trailstep <agent-or-provider>",
      "trailstep open [agent-or-provider]",
      "trailstep <workflow-ref> [workflowRunName]",
      "--input-file <path|->",
      "--set <path=value>",
    ]) {
      expect(usageText).toContain(surface);
    }
  });

  it("keeps managed session docs on TrailStep naming", async () => {
    // The canonical docs live in the OpenViking store; only the docs that
    // remain in-repo are checked here.
    const paths = ["../../README.md", "../../OPENVIKING.md", "README.md"];
    const docs = await Promise.all(paths.map((path) => readFile(path, "utf8")));

    for (const doc of docs) {
      expect(doc).not.toMatch(/stepkit/i);
    }
  });

  it("documents the command surface and flags for each command family", () => {
    const lines = usageText.split("\n");
    const lineFor = (command: string): string => {
      const line = lines.find((candidate) => candidate.startsWith(`  trailstep ${command}`));
      expect(line, `missing usage line for ${command}`).toBeDefined();
      return line ?? "";
    };

    expect(lineFor("add")).toMatch(/--scope/);
    expect(lineFor("add")).toMatch(/--namespace/);
    expect(lineFor("add")).toMatch(/--name/);
    expect(lineFor("add")).toMatch(/--workflow/);
    expect(lineFor("add")).toMatch(/--force/);
    expect(lineFor("add")).toMatch(/--yes/);
    expect(lineFor("add")).toMatch(/--dry-run/);
    expect(lineFor("remove")).toMatch(/--scope/);
    expect(lineFor("init")).toMatch(/--install-skill/);
    expect(lineFor("init")).toMatch(/--no-install-skill/);
    expect(lineFor("init")).toMatch(/--yes/);
    expect(lineFor("agents delete")).toMatch(/--scope/);
    expect(lineFor("agents rename")).toMatch(/--scope/);
    expect(lineFor("doctor")).toBeTruthy();
    expect(lineFor("update")).toMatch(/--all/);
    expect(lineFor("update")).toMatch(/--project/);
    expect(lineFor("update")).toMatch(/--workflows/);
    expect(lineFor("update")).toMatch(/--workflow <name>/);
    expect(lineFor("update")).toMatch(/--force/);
    expect(lineFor("update")).toMatch(/--yes \| --assume-yes/);
  });

  it("documents schedule commands, schema, state, and external cron invocation", async () => {
    for (const surface of ["list", "add", "remove", "due"]) {
      expect(usageText).toContain(`trailstep schedule ${surface}`);
    }
    expect(usageText).toContain("trailstep schedule due [--dry-run] [--now <iso>] [--json]");
    expect(usageText).toContain(".mountain/schedules.json");
    expect(usageText).toContain(".mountain/schedules-state.json");
    expect(usageText).toContain(".mountain/schedules-state.lock");
    expect(usageText).toContain("no daemon or remote scheduler");
    expect(usageText).toContain(
      "*/15 * * * * cd /path/to/project && trailstep schedule due --json",
    );
    expect(usageText).toContain("starts at most 4 runs per invocation");
    expect(usageText).toContain("no cron expressions");
    const readme = await readFile(join(packageRoot, "README.md"), "utf8");
    expect(readme).toContain("## Schedules");
    expect(readme).toContain("schemaVersion: 1");
    expect(readme).toContain(".mountain/schedules-state.json");
    expect(readme).toContain("*/15 * * * * cd /path/to/project && trailstep schedule due --json");
    expect(readme).toContain("no background daemon or remote scheduler");
  });

  it("documents init --yes defaults and non-TTY behavior", () => {
    expect(usageText).toContain("trailstep init defaults:");
    expect(usageText).toContain("uses local with --yes");
    expect(usageText).toContain("@trailstep/provider-claude");
    expect(usageText).toContain("skips skill installation unless --install-skill is passed");
    expect(usageText).toContain("prints the manual MCP registration command without prompting");
    expect(usageText).toContain("trailstep init requires --yes");
  });

  it("documents storage lifecycle commands and safety behavior", () => {
    for (const subcommand of ["status", "gc", "restore", "pin", "unpin", "delete"]) {
      expect(usageText).toContain(`trailstep storage ${subcommand}`);
    }
    expect(usageText).toContain("trailstep storage gc [--dry-run]");
    expect(usageText).toContain("trailstep storage status [--json]");
    expect(usageText).toContain("trailstep storage gc [--dry-run] [--json]");
    expect(usageText).toContain("storage.lifecycle");
    expect(usageText).toContain('archiveAfter: "7d"');
    expect(usageText).not.toContain("compressAfter");
    expect(usageText).toContain("trailstep init writes the explicit defaults");
    expect(usageText).toContain("refuses pinned runs");
    expect(usageText).toContain(
      "trailstep run, trailstep open, and trailstep runs automatically run the same storage sweep",
    );
    expect(usageText).toContain(".storage-lifecycle.json");
    expect(usageText).toContain(".storage-lifecycle.lock");
    expect(usageText).toContain("bypasses the automatic throttle");
    expect(usageText).toContain("TRAILSTEP_TMP_DIR");
    expect(usageText).toContain(".trailstep/tmp/<runId>");
    expect(usageText).toContain("without prompting");
    expect(usageText).toContain("schema-version-2 sidecar manifest");
    expect(usageText).toContain(".trailstep/tmp/reclaimed/<timestamp>-<name>");
    expect(usageText).toContain("tmp hot/archived, reclaimed, and pending action counts");
    expect(usageText).toContain("stale .trailstep/mcp/.cursor records");
    expect(usageText).toContain("terminal sessions older than 30d");
  });

  it("documents the .trailstep registry, .mountain/arch outputs, and scratch-folder hygiene guard", async () => {
    const readme = await readFile(join(packageRoot, "README.md"), "utf8");
    for (const surface of [usageText, readme]) {
      expect(surface).toContain(".mountain/arch/");
      expect(surface).toContain(".mountain/arch.manifest.json");
      expect(surface).toContain(".mountain/arch-scorecard.json");
      expect(surface).toContain(".trailstep/tmp/reclaimed/<timestamp>-<name>");
      expect(surface).toContain(".storage-lifecycle.lock");
      expect(surface).toContain("scratch-shaped folders");
      expect(surface).toContain("work-orders");
      expect(surface).toContain("inputs");
      expect(surface).toContain("case-insensitive");
      expect(surface).toContain("check-local-artifact-ignore.ts");
    }
    expect(usageText).toContain(
      ".trailstep top-level entries are .gitignore, config.json, config-local.json, runs/, tmp/, sessions/, worktrees/, mcp/, .storage-lifecycle.json, and .storage-lifecycle.lock",
    );
    expect(readme).toContain(
      "`.gitignore`, `config.json`, `config-local.json`, `runs/`, `tmp/`, `sessions/`, `worktrees/`, `mcp/`, `.storage-lifecycle.json`, and `.storage-lifecycle.lock`",
    );
  });

  it("documents optional model and thinking override flags for agents set", () => {
    expect(usageText).toContain("trailstep agents set <name> --provider <provider>");
    expect(usageText).toContain("--model <model>");
    expect(usageText).toContain("--thinking <low|medium|high|xhigh|max>");
    expect(usageText).toContain("--scope <local|project|global>");
  });

  it("documents custom provider optional override placeholders", () => {
    expect(usageText).toContain("{{thinking}}");
    expect(usageText).toContain("{{#model}}");
    expect(usageText).toContain("{{#thinking}}");
  });

  it("documents the machine JSON contract, validation errors, and workflow discovery", () => {
    expect(usageText).toContain("Machine JSON contract:");
    expect(usageText).toContain("--json (or --machine-json for answer/continue)");
    expect(usageText).toContain("one bare JSON payload on stdout");
    expect(usageText).toContain("stdout stays empty");
    expect(usageText).toContain('error":{"code"');
    expect(usageText).toContain("error.code is the canonical machine discriminator");
    expect(usageText).toContain("validation_failed");
    expect(usageText).toContain("details.diagnostics");
    expect(usageText).toContain("details.inputSchema");
    expect(usageText).toContain("details.exampleInput");
    expect(usageText).toContain("details.suggestions");
    expect(usageText).toContain("trailstep update --workflows --check is retired");
    expect(usageText).toContain("Workflow discovery and tags:");
    expect(usageText).toContain("saved/registered catalog only");
    expect(usageText).toContain("--detail full");
    expect(usageText).toContain("hasInputs: false means run directly with {}");
    expect(usageText).toContain("trim, lowercase, drop empties, dedupe");
  });

  it("documents watch flags for both follow modes", () => {
    const watchLine = usageText.split("\n").find((line) => line.startsWith("  trailstep watch "));
    expect(watchLine).toContain("--json | --jsonl");
    expect(watchLine).toContain("--since beginning");
    expect(watchLine).toContain("--follow | --no-follow");
    expect(watchLine).toContain("--verbosity brief|normal|full");
    expect(watchLine).toContain("--wait-for attention|terminal");
    expect(watchLine).toContain("--max-wait-ms <n>");
    expect(watchLine).toContain("--cursor <n>");
    expect(watchLine).toContain("--progress-jsonl");
    expect(usageText).toContain("--jsonl streams each event");
    expect(usageText).toContain("--json prints one JSON snapshot document");
    expect(usageText).toContain("sinceCursor");
    expect(usageText).toContain("progress-jsonl");
  });

  it("documents direct source workflow refs and bulk add selection syntax", () => {
    expect(usageText).toContain("./workflow.ts#reviewWorkflow");
    expect(usageText).toContain("./workflows#takeItAway");
    expect(usageText).toContain("path#exportName");
    expect(usageText).toContain("--workflow review,release,cleanup");
    expect(usageText).toContain("--workflow '*'");
  });

  it("documents workflow package lifecycle commands and safety flags", () => {
    expect(usageText).toContain("Package-backed workflow lifecycle:");
    expect(usageText).toContain("trailstep update --project");
    expect(usageText).toContain("trailstep update --workflows");
    expect(usageText).toContain("trailstep update --workflow <name>");
    expect(usageText).toContain("trailstep update --all");
  });

  it("documents output --message, runs --json, mcp, and skill-check surfaces (AS5-14)", () => {
    const lines = usageText.split("\n");
    const outputLine = lines.find((line) => line.startsWith("  trailstep output "));
    const runsLine = lines.find((line) => line.startsWith("  trailstep runs"));
    expect(outputLine).toContain("--json");
    expect(outputLine).toContain("--field <path>");
    expect(outputLine).toContain("--message");
    expect(runsLine).toContain("[--json]");
    expect(lines).toContain("  trailstep mcp [--project <path>]");
    expect(lines).toContain("  trailstep skill-check");
  });

  it("does not promise continue resumes a cancelled run; points to retry (AS5-4)", () => {
    expect(usageText).not.toContain("resumes the cancelled run");
    expect(usageText).toContain(
      "trailstep continue <run> clears a pending cancellation marker, then resumes the run only if it is waiting",
    );
    expect(usageText).toContain("recover a cancelled run with trailstep retry");
  });

  it("allows CLI prompts to expose multiSelect choices", async () => {
    const prompts: TrailStepCliPrompts = {
      text: async () => "",
      select: async () => "a",
      multiSelect: async () => ["a", "b"],
    };

    await expect(prompts.multiSelect?.("Label", ["a", "b"])).resolves.toEqual(["a", "b"]);
  });

  it("threads a generic package command runner through command context", async () => {
    const requests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const packageCommandRunner: PackageCommandRunner = async (request) => {
      requests.push(request);
      return { exitCode: 0, stdout: "ok" };
    };
    const context: CliCommandContext = {
      cwd: "/repo",
      io: { writeLine: () => {}, writeError: () => {} },
      packageCommandRunner,
    };

    await expect(
      context.packageCommandRunner?.({
        command: "npm",
        args: ["view", "@trailstep/core"],
        cwd: context.cwd,
      }),
    ).resolves.toEqual({ exitCode: 0, stdout: "ok" });
    expect(requests).toEqual([{ command: "npm", args: ["view", "@trailstep/core"], cwd: "/repo" }]);
  });
});
