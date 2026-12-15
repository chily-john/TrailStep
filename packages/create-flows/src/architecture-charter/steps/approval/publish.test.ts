import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ArchitecturePublicationConflictError,
  PUBLISHED_ARCHITECTURE_DIRECTORY,
  PUBLISHED_ARCHITECTURE_MARKER,
  type PublishedArchitectureArtifactSet,
  planArchitecturePublication,
  publishArchitectureArtifacts,
} from "./publish.js";

function artifacts(
  overrides: Partial<PublishedArchitectureArtifactSet> = {},
): PublishedArchitectureArtifactSet {
  return {
    charter:
      "# Task Log — Accepted Architecture Charter\n\n## Product purpose\n\nDurable task log.\n",
    openQuestions: "# Accepted Open Questions and Assumptions\n\n- ARCH-Q-001\n",
    decisions: [
      { id: "ARCH-002", content: "# ARCH-002: Second decision\n" },
      { id: "ARCH-001", content: "# ARCH-001: First decision\n" },
    ],
    checkpointId: "architecture-checkpoint",
    projectName: "Task Log",
    ...overrides,
  };
}

async function projectDirectory(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "trailstep-architecture-publish-"));
}

describe("planArchitecturePublication", () => {
  it("copies the accepted documents verbatim and sorts decisions by id", () => {
    const planned = planArchitecturePublication(artifacts());
    const byPath = Object.fromEntries(planned.map((file) => [file.relativePath, file.content]));

    expect(Object.keys(byPath)).toEqual([
      "README.md",
      "charter.md",
      "open-questions.md",
      "decisions/ARCH-001.md",
      "decisions/ARCH-002.md",
    ]);
    expect(byPath["charter.md"]).toBe(artifacts().charter);
    expect(byPath["open-questions.md"]).toBe(artifacts().openQuestions);
    expect(byPath["decisions/ARCH-001.md"]).toBe("# ARCH-001: First decision\n");
  });

  it("writes an index that carries the ownership marker and links every document", () => {
    const [index] = planArchitecturePublication(artifacts());

    expect(index?.relativePath).toBe("README.md");
    expect(index?.content.startsWith(PUBLISHED_ARCHITECTURE_MARKER)).toBe(true);
    expect(index?.content).toContain("# Task Log — architecture");
    expect(index?.content).toContain("`architecture-checkpoint`");
    expect(index?.content).toContain("[`charter.md`](charter.md)");
    expect(index?.content).toContain("[`decisions/ARCH-001.md`](decisions/ARCH-001.md)");
    expect(index?.content).toContain("[`decisions/ARCH-002.md`](decisions/ARCH-002.md)");
  });

  it("does not embed a timestamp, so an unchanged acceptance republishes identical bytes", () => {
    const first = planArchitecturePublication(artifacts());
    const second = planArchitecturePublication(artifacts());

    expect(second).toEqual(first);
  });
});

describe("publishArchitectureArtifacts", () => {
  it("creates architecture/ at the project root and reports every file as created", async () => {
    const project = await projectDirectory();

    const result = await publishArchitectureArtifacts({
      projectDirectory: project,
      artifacts: artifacts(),
    });

    expect(result.directory).toBe(join(project, PUBLISHED_ARCHITECTURE_DIRECTORY));
    expect(result.charterPath).toBe(join(result.directory, "charter.md"));
    expect(result.decisions.map((decision) => decision.id)).toEqual(["ARCH-001", "ARCH-002"]);
    expect(result.created).toHaveLength(5);
    expect(result.overwritten).toEqual([]);

    await expect(readFile(result.charterPath, "utf8")).resolves.toBe(artifacts().charter);
    await expect(readFile(result.indexPath, "utf8")).resolves.toContain(
      PUBLISHED_ARCHITECTURE_MARKER,
    );
    expect((await readdir(result.directory)).sort()).toEqual([
      "README.md",
      "charter.md",
      "decisions",
      "open-questions.md",
    ]);
  });

  it("replaces its own earlier publication instead of conflicting with it", async () => {
    const project = await projectDirectory();
    await publishArchitectureArtifacts({ projectDirectory: project, artifacts: artifacts() });

    const second = await publishArchitectureArtifacts({
      projectDirectory: project,
      artifacts: artifacts({ charter: "# Task Log — Accepted Architecture Charter\n\nRevised.\n" }),
    });

    expect(second.created).toEqual([]);
    expect(second.overwritten).toHaveLength(5);
    await expect(readFile(second.charterPath, "utf8")).resolves.toContain("Revised.");
  });

  it("removes retired files but leaves foreign files when republishing", async () => {
    const project = await projectDirectory();
    const directory = join(project, PUBLISHED_ARCHITECTURE_DIRECTORY);
    await publishArchitectureArtifacts({
      projectDirectory: project,
      artifacts: artifacts({
        decisions: [
          { id: "ARCH-001", content: "# ARCH-001: First decision\n" },
          { id: "ARCH-002", content: "# ARCH-002: Retired later\n" },
        ],
        limits: { coverage: "# Coverage\n" },
      }),
    });

    const foreignRootPath = join(directory, "notes.md");
    const foreignDecisionPath = join(directory, "decisions", "FOREIGN.md");
    await writeFile(foreignRootPath, "# Keep my notes\n", "utf8");
    await writeFile(foreignDecisionPath, "# Keep my decision\n", "utf8");

    const second = await publishArchitectureArtifacts({
      projectDirectory: project,
      artifacts: artifacts({
        decisions: [{ id: "ARCH-001", content: "# ARCH-001: Revised decision\n" }],
      }),
    });

    await expect(
      readFile(join(directory, "decisions", "ARCH-002.md"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(directory, "coverage.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(join(directory, "decisions", "ARCH-001.md"), "utf8")).resolves.toBe(
      "# ARCH-001: Revised decision\n",
    );
    await expect(readFile(foreignRootPath, "utf8")).resolves.toBe("# Keep my notes\n");
    await expect(readFile(foreignDecisionPath, "utf8")).resolves.toBe("# Keep my decision\n");

    expect(second.created).toEqual([]);
    expect(second.overwritten).toContain(join(directory, "decisions", "ARCH-001.md"));
    expect(await readdir(join(directory, "decisions"))).toEqual(
      expect.arrayContaining(["ARCH-001.md", "FOREIGN.md"]),
    );
  });

  it("refuses a directory whose README it did not generate, without writing anything", async () => {
    const project = await projectDirectory();
    const directory = join(project, PUBLISHED_ARCHITECTURE_DIRECTORY);
    await mkdir(directory, { recursive: true });
    const indexPath = join(directory, "README.md");
    await writeFile(indexPath, "# Our own architecture notes\n", "utf8");

    const attempt = publishArchitectureArtifacts({
      projectDirectory: project,
      artifacts: artifacts(),
    });

    await expect(attempt).rejects.toBeInstanceOf(ArchitecturePublicationConflictError);
    await expect(attempt).rejects.toMatchObject({ paths: [indexPath] });
    expect((await readdir(directory)).sort()).toEqual(["README.md"]);
    await expect(readFile(indexPath, "utf8")).resolves.toBe("# Our own architecture notes\n");
  });

  it("refuses stray files in a directory that has no generated index", async () => {
    const project = await projectDirectory();
    const directory = join(project, PUBLISHED_ARCHITECTURE_DIRECTORY);
    await mkdir(directory, { recursive: true });
    const strayPath = join(directory, "charter.md");
    await writeFile(strayPath, "# Hand-written charter\n", "utf8");

    const attempt = publishArchitectureArtifacts({
      projectDirectory: project,
      artifacts: artifacts(),
    });

    await expect(attempt).rejects.toMatchObject({ paths: [strayPath] });
    expect((await readdir(directory)).sort()).toEqual(["charter.md"]);
    await expect(readFile(strayPath, "utf8")).resolves.toBe("# Hand-written charter\n");
  });
});
