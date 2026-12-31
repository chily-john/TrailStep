import { mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import { resolveRunDirectory } from "../directory/directory.js";
import { listRunSummaries } from "../summaries/summaries.js";
import {
  branchStatePath,
  branchStatesDirPath,
  createRunDirectory,
  readRunEvents,
  runStatePath,
  TRAILSTEP_GITIGNORE_BODY,
} from "./artifacts.js";

describe("run directory creation", () => {
  it("exposes run and branch state path helpers through the artifacts front door", () => {
    const runDir = join("runs-root", "example-run");
    expect(runStatePath(runDir)).toBe(join(runDir, "state.json"));
    expect(branchStatesDirPath(runDir)).toBe(join(runDir, "branches"));
    expect(branchStatePath(runDir, "root")).toBe(join(runDir, "branches", "root.state.json"));
  });

  it("stages the first event line before returning a newly created run directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    const { runDir } = await createRunDirectory({
      cwd,
      runName: "initial-event-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(contents).toBe(`${JSON.stringify(startEvent("initial-event-run"))}\n`);
    await expect(stat(join(runDir, "track.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a new run directory when the initial event cannot be written", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await expect(
      createRunDirectory({
        cwd,
        runName: "broken-event-run",
        initialEvent: ({ runId }) => ({ ...startEvent(runId), runId: 1n as unknown as string }),
      }),
    ).rejects.toMatchObject({ failure: { code: "run_track_initialization_failed" } });
    await expect(stat(join(cwd, ".trailstep", "runs", "broken-event-run"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readdir(join(cwd, ".trailstep", "runs"))).resolves.toEqual([]);
  });

  it("preserves the underlying cause code when initial event initialization fails", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await expect(
      createRunDirectory({
        cwd,
        runName: "cause-code-run",
        initialEvent: () => {
          throw Object.assign(new Error("event write denied"), { code: "EACCES" });
        },
      }),
    ).rejects.toMatchObject({
      failure: {
        code: "run_track_initialization_failed",
        details: { causeCode: "EACCES" },
      },
    });
    await expect(readdir(join(cwd, ".trailstep", "runs"))).resolves.toEqual([]);
  });

  it("never exposes a run directory before its first event line is readable", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    const runName = "atomic-event-run";
    const runDir = join(runsRoot, runName);

    let releaseEvent!: () => void;
    const eventGate = new Promise<void>((resolve) => {
      releaseEvent = resolve;
    });
    let markEventFactoryStarted!: () => void;
    const eventFactoryStarted = new Promise<void>((resolve) => {
      markEventFactoryStarted = resolve;
    });
    let markAbsentSeen!: () => void;
    const absentSeen = new Promise<void>((resolve) => {
      markAbsentSeen = resolve;
    });
    let markEventSeen!: () => void;
    const eventSeen = new Promise<void>((resolve) => {
      markEventSeen = resolve;
    });

    let done = false;
    const observations: ("absent" | "event" | "eventless")[] = [];
    const observer = (async () => {
      while (!done) {
        try {
          await readdir(runDir);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            observations.push("absent");
            markAbsentSeen();
            await new Promise<void>((resolve) => setImmediate(resolve));
            continue;
          }
          throw error;
        }

        try {
          const firstLine = (await readFile(join(runDir, "events.jsonl"), "utf8"))
            .split("\n")
            .find((line) => line.trim().length > 0);
          const event = JSON.parse(firstLine ?? "") as { readonly runId?: unknown };
          if (event.runId === runName) {
            observations.push("event");
            markEventSeen();
          } else {
            observations.push("eventless");
          }
        } catch {
          observations.push("eventless");
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    })();

    const creation = createRunDirectory({
      cwd,
      runName,
      initialEvent: async ({ runId }) => {
        markEventFactoryStarted();
        await eventGate;
        return startEvent(runId);
      },
    });

    await eventFactoryStarted;
    await absentSeen;
    releaseEvent();

    let created: { readonly runId: string; readonly runDir: string };
    try {
      created = await creation;
      await eventSeen;
    } finally {
      done = true;
    }
    await observer;

    expect(created.runDir).toBe(runDir);
    expect(observations).toContain("event");
    expect(observations).not.toContain("eventless");
    await expect(readFile(join(created.runDir, "events.jsonl"), "utf8")).resolves.toContain(
      `"runId":"${runName}"`,
    );
  });

  it("publishes a run directory with no staging marker or staging residue", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");

    const created = await createRunDirectory({
      cwd,
      runName: "clean-publish-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    const runEntries = await readdir(created.runDir);
    expect(runEntries).toEqual(["events.jsonl"]);
    expect(runEntries).not.toContain(".trailstep-staging");
    expect(created.runDir).not.toContain(".tmp-");

    const runsRootEntries = await readdir(runsRoot);
    expect(runsRootEntries).toContain("clean-publish-run");
    expect(runsRootEntries.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("keeps stale staging invisible as a run and reclaims it on the next creation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    const stagingDir = join(runsRoot, ".staging", "run-stale-staging");
    await mkdir(stagingDir, { recursive: true });
    const old = new Date(0);
    await utimes(stagingDir, old, old);

    // Staging is infrastructure, never a phantom run.
    await expect(listRunSummaries({ cwd, runsRoot })).resolves.toEqual([]);

    await createRunDirectory({
      cwd,
      runName: "after-crash-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    await expect(stat(stagingDir)).rejects.toMatchObject({ code: "ENOENT" });
    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries.map((summary) => summary.runId)).toEqual(["after-crash-run"]);
  });

  it("never reclaims an aged staging entry that lacks the run- prefix", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    const foreignDir = join(runsRoot, ".staging", "operator-notes");
    const notePath = join(foreignDir, "note.txt");
    await mkdir(foreignDir, { recursive: true });
    await writeFile(notePath, "not ours\n", "utf8");
    const old = new Date(0);
    await utimes(notePath, old, old);
    await utimes(foreignDir, old, old);

    await createRunDirectory({
      cwd,
      runName: "after-foreign-staging-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    // The entry holds no run artifacts, so only the mkdtemp `run-` naming rule
    // protects it. The sibling artifact-bearing test covers the other rule.
    await expect(stat(foreignDir)).resolves.toBeDefined();
    await expect(readFile(notePath, "utf8")).resolves.toBe("not ours\n");
  });

  it("never reclaims a run-* staging candidate that holds run artifacts", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    const candidateDir = join(runsRoot, ".staging", "run-artifact-bearing");
    const eventsPath = join(candidateDir, "events.jsonl");
    const trackPath = join(candidateDir, "track.json");
    await mkdir(candidateDir, { recursive: true });
    await writeFile(
      eventsPath,
      `${JSON.stringify({ ...makeEvent("workflow.started"), runId: "artifact-bearing" })}\n`,
      "utf8",
    );
    await writeFile(trackPath, `${JSON.stringify({ runId: "artifact-bearing" })}\n`, "utf8");
    const old = new Date(0);
    await utimes(candidateDir, old, old);

    // Defence in depth: a run artifact inside the candidate blocks deletion even
    // though its `run-` name matches the staging rule; it also stays invisible
    // to run listings.
    await expect(listRunSummaries({ cwd, runsRoot })).resolves.toEqual([]);
    await createRunDirectory({
      cwd,
      runName: "after-defence-in-depth-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    await expect(readFile(eventsPath, "utf8")).resolves.toContain('"type":"workflow.started"');
    await expect(readFile(trackPath, "utf8")).resolves.toContain('"runId":"artifact-bearing"');
  });

  it("never prunes a legacy run stored at the .staging path and keeps it readable", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    const legacyRunDir = join(runsRoot, ".staging");
    const stepsDir = join(legacyRunDir, "steps");
    const stepDir = join(stepsDir, "0001-review");
    const eventsPath = join(legacyRunDir, "events.jsonl");
    const trackPath = join(legacyRunDir, "track.json");
    const outputPath = join(stepDir, "output.md");
    const runNamedChildDir = join(legacyRunDir, "run-legacy-child");
    const runNamedChildPath = join(runNamedChildDir, "output.txt");

    await mkdir(stepDir, { recursive: true });
    await mkdir(runNamedChildDir, { recursive: true });
    await writeFile(
      eventsPath,
      `${JSON.stringify({ ...makeEvent("workflow.started"), runId: "legacy-staging-run" })}\n`,
      "utf8",
    );
    await writeFile(
      trackPath,
      `${JSON.stringify({ runId: "legacy-staging-run", status: "completed", branches: [] })}\n`,
      "utf8",
    );
    await writeFile(outputPath, "legacy step output\n", "utf8");
    await writeFile(runNamedChildPath, "legacy child output\n", "utf8");
    const old = new Date(0);
    await utimes(outputPath, old, old);
    await utimes(runNamedChildPath, old, old);
    await utimes(stepDir, old, old);
    await utimes(stepsDir, old, old);
    await utimes(runNamedChildDir, old, old);
    await utimes(legacyRunDir, old, old);

    // Reserved infrastructure stays out of run listings by design.
    await expect(listRunSummaries({ cwd, runsRoot })).resolves.toEqual([]);

    await createRunDirectory({
      cwd,
      runName: "after-legacy-staging-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    // The review fixture: a three-day-old steps subtree must survive the next
    // creation intact, together with the legacy events and track.
    await expect(readFile(eventsPath, "utf8")).resolves.toContain('"runId":"legacy-staging-run"');
    await expect(readFile(trackPath, "utf8")).resolves.toContain('"runId":"legacy-staging-run"');
    await expect(readFile(outputPath, "utf8")).resolves.toBe("legacy step output\n");
    // Even a staging-looking child of a legacy run is run content, not ours.
    await expect(readFile(runNamedChildPath, "utf8")).resolves.toBe("legacy child output\n");

    // An operator reaches the legacy run by explicit path with read-only
    // inspection; the reserved name only blocks mutating resolution.
    const resolved = await resolveRunDirectory(
      legacyRunDir,
      { projectRoot: cwd },
      { access: "inspect" },
    );
    expect(resolved.runDir).toBe(legacyRunDir);
    await expect(readRunEvents(resolved.runDir)).resolves.toEqual([
      expect.objectContaining({ runId: "legacy-staging-run" }),
    ]);

    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries.map((summary) => summary.runId)).toEqual(["after-legacy-staging-run"]);
  });

  it("treats a run named like the retired legacy staging pattern as a normal run", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const legacyLookingName = ".legit-run.tmp-abc123";

    const created = await createRunDirectory({
      cwd,
      runName: legacyLookingName,
      initialEvent: ({ runId }) => startEvent(runId),
    });
    // Backdate the run so the retired legacy reclaimer would have deleted it.
    const old = new Date(0);
    await utimes(created.runDir, old, old);
    await createRunDirectory({
      cwd,
      runName: "another-run",
      initialEvent: ({ runId }) => startEvent(runId),
    });

    await expect(stat(created.runDir)).resolves.toBeDefined();
    const summaries = await listRunSummaries({ cwd });
    expect(summaries.map((summary) => summary.runId)).toContain(legacyLookingName);
  });

  it.each([
    ".staging",
    ".archive",
    ".STAGING",
    ".Archive",
    ".staging.",
    ".staging ",
    ".archive.",
    ".archive ",
  ])("rejects the reserved run name %s before creating anything", async (runName) => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await expect(createRunDirectory({ cwd, runName })).rejects.toMatchObject({
      failure: { code: "run_name_reserved" },
    });
    await expect(stat(join(cwd, ".trailstep", "runs"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([".", "..", "...", ". ", ".. ", ". .", " ..."])(
    "rejects the runs-root alias name %j before creating anything",
    async (runName) => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

      await expect(createRunDirectory({ cwd, runName })).rejects.toMatchObject({
        failure: { code: "run_name_reserved" },
      });
      await expect(stat(join(cwd, ".trailstep", "runs"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("still creates a dotted near-miss name that is not reserved", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runName = ".near-miss-run";

    const created = await createRunDirectory({
      cwd,
      runName,
      initialEvent: ({ runId }) => startEvent(runId),
    });

    expect(created.runId).toBe(runName);
    await expect(stat(join(created.runDir, "events.jsonl"))).resolves.toBeDefined();
  });

  it.each([".staging-run", ".archive-run", ".stagingx", ".archivex"])(
    "still creates the reserved-looking near-miss name %s",
    async (runName) => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

      const created = await createRunDirectory({
        cwd,
        runName,
        initialEvent: ({ runId }) => startEvent(runId),
      });

      expect(created.runId).toBe(runName);
      await expect(stat(created.runDir)).resolves.toBeDefined();
    },
  );

  it("rejects an initial event that does not record the created run id", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await expect(
      createRunDirectory({
        cwd,
        runName: "foreign-event-run",
        initialEvent: () => startEvent("someone-else"),
      }),
    ).rejects.toMatchObject({ failure: { code: "run_track_initialization_failed" } });
    await expect(readdir(join(cwd, ".trailstep", "runs"))).resolves.toEqual([]);
  });

  it("takes the next suffix when the published trail belongs to another run", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    let calls = 0;

    const created = await createRunDirectory({
      cwd,
      runName: "contested-event-run",
      initialEvent: ({ runId }) => {
        calls += 1;
        if (calls === 1) {
          // Simulate a concurrent writer replacing the published trail after
          // our rename: the on-disk first event records a different run id
          // even though the in-memory value validated before publication.
          const event = startEvent(runId);
          return {
            ...event,
            toJSON: () => ({ ...event, runId: "other-owner" }),
          } as Event;
        }
        return startEvent(runId);
      },
    });

    expect(created.runId).toBe("contested-event-run-2");
    // The contested directory is left for its trail's owner, never deleted.
    await expect(
      readFile(join(runsRoot, "contested-event-run", "events.jsonl"), "utf8"),
    ).resolves.toContain('"runId":"other-owner"');
    await expect(readFile(join(created.runDir, "events.jsonl"), "utf8")).resolves.toContain(
      '"runId":"contested-event-run-2"',
    );
  });

  it("creates a long but legal run name without embedding it in the staging path", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const runName = "r".repeat(244);

    const created = await createRunDirectory({
      cwd,
      runName,
      initialEvent: ({ runId }) => startEvent(runId),
    });

    expect(created.runId).toBe(runName);
    expect(basename(created.runDir)).toBe(runName);
    await expect(stat(join(created.runDir, "events.jsonl"))).resolves.toBeDefined();
  });

  it("rejects run names that would escape the runs root", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await expect(createRunDirectory({ cwd, runName: "../escape" })).rejects.toMatchObject({
      failure: { code: "run_name_invalid" },
    });
  });

  it("creates a .trailstep/.gitignore that ignores run artifacts but not the committed config", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await createRunDirectory({ cwd, runName: "first-run" });

    const gitignorePath = join(cwd, ".trailstep", ".gitignore");
    const contents = await readFile(gitignorePath, "utf8");
    expect(contents).toBe(TRAILSTEP_GITIGNORE_BODY);
    const lines = contents.split("\n");
    expect(lines).toContain("runs/");
    expect(lines).toContain("tmp/");
    expect(lines).toContain(".storage-lifecycle.json");
    expect(lines).toContain(".storage-lifecycle.lock");
    expect(contents).toContain("config-local.json");
    expect(lines).not.toContain("*");
    expect(lines).not.toContain("inputs/");
    expect(contents).not.toContain("!config.json");
  });

  it("repairs the legacy blanket .gitignore body in place", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const gitignorePath = join(cwd, ".trailstep", ".gitignore");
    await writeFile(gitignorePath, "*\n!.gitignore\n", "utf8");

    await createRunDirectory({ cwd, runName: "legacy-gitignore-run" });

    await expect(readFile(gitignorePath, "utf8")).resolves.toBe(TRAILSTEP_GITIGNORE_BODY);
  });

  it("never rewrites a hand-edited .gitignore", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const gitignorePath = join(cwd, ".trailstep", ".gitignore");
    // This repo's hand-fixed body: not the legacy generated one, so it is the user's.
    const handEdited = "*\n!.gitignore\n!config.json\n";
    await writeFile(gitignorePath, handEdited, "utf8");

    await createRunDirectory({ cwd, runName: "hand-edited-gitignore-run" });

    await expect(readFile(gitignorePath, "utf8")).resolves.toBe(handEdited);
  });

  it("does not throw or corrupt the .gitignore file on a second run in the same cwd", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));

    await createRunDirectory({ cwd, runName: "first-run" });
    const gitignorePath = join(cwd, ".trailstep", ".gitignore");
    const firstContents = await readFile(gitignorePath, "utf8");

    await expect(createRunDirectory({ cwd, runName: "second-run" })).resolves.toMatchObject({
      runId: "second-run",
    });

    const secondContents = await readFile(gitignorePath, "utf8");
    expect(secondContents).toBe(firstContents);
    expect(secondContents).toBe(TRAILSTEP_GITIGNORE_BODY);
  });
});

function startEvent(runId: string): Event {
  return {
    ...makeEvent("workflow.started"),
    id: `evt_workflow.started_${runId}`,
    runId,
  };
}

function makeEvent(type: Event["type"]): Event {
  return {
    id: `evt_${type}`,
    runId: "run-storage-test",
    workflowId: "workflow-storage-test",
    type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: {},
  };
}
