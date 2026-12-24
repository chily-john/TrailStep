import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  isReservedRunsRootEntry,
  resolveContainedRunArtifactPath,
  validateRunIdentifier,
} from "./run-identifier.js";

async function makeFixture(): Promise<{
  readonly root: string;
  readonly runsRoot: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-core-run-identifier-"));
  const runsRoot = join(root, ".trailstep", "runs");
  await mkdir(runsRoot, { recursive: true });
  return { root, runsRoot };
}

describe("canonical run identifier validation", () => {
  it.each(["", "   "])("rejects the empty identifier %j as invalid", async (identifier) => {
    const { runsRoot } = await makeFixture();

    await expect(
      validateRunIdentifier(identifier, {
        cwd: dirname(runsRoot),
        runsRoot,
        access: "mutate",
      }),
    ).rejects.toMatchObject({ failure: { code: "run_name_invalid" } });
  });

  it.each([".", "..", "...", ". ", ".. ", ". .", " ...", ".  "])(
    "rejects the runs-root alias %j as reserved",
    async (identifier) => {
      const { runsRoot } = await makeFixture();

      await expect(
        validateRunIdentifier(identifier, {
          cwd: dirname(runsRoot),
          runsRoot,
          access: "mutate",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    },
  );

  it.each([".staging", ".archive", ".STAGING", ".Archive", ".staging.", ".archive "])(
    "rejects the reserved name %j as reserved",
    async (identifier) => {
      const { runsRoot } = await makeFixture();

      await expect(
        validateRunIdentifier(identifier, {
          cwd: dirname(runsRoot),
          runsRoot,
          access: "mutate",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    },
  );

  it.each(["run", "run.", "run ", ".near-miss", ".staging-run", ".archivex"])(
    "accepts the non-reserved bare name %j",
    async (identifier) => {
      const { runsRoot } = await makeFixture();

      const validated = await validateRunIdentifier(identifier, {
        cwd: dirname(runsRoot),
        runsRoot,
        access: "mutate",
      });

      expect(validated.kind).toBe("name");
      expect(validated.runDir).toBe(join(runsRoot, identifier));
      expect(validated.canonicalization).toMatch(/realpath/u);
    },
  );

  it.each(["", ".archive", ".archive/run", ".archive/run/steps", ".staging/tmp/run"])(
    "rejects the reserved or root path %j for mutation",
    async (suffix) => {
      const { root, runsRoot } = await makeFixture();
      const path = suffix.length === 0 ? runsRoot : join(runsRoot, suffix);

      await expect(
        validateRunIdentifier(path, {
          cwd: root,
          runsRoot,
          access: "mutate",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    },
  );

  it("rejects a reserved directory outside the runs root for mutation", async () => {
    const { root, runsRoot } = await makeFixture();

    await expect(
      validateRunIdentifier(join(root, ".archive", "run"), {
        cwd: root,
        runsRoot,
        access: "mutate",
      }),
    ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
  });

  it("does not reject a runs root that merely lives below a directory named .archive", async () => {
    const outer = await mkdtemp(join(tmpdir(), "trailstep-core-run-identifier-archive-"));
    const root = join(outer, ".archive", "project");
    const runsRoot = join(root, ".trailstep", "runs");
    await mkdir(runsRoot, { recursive: true });

    const validated = await validateRunIdentifier(join(runsRoot, "normal-run"), {
      cwd: root,
      runsRoot,
      access: "mutate",
    });
    expect(validated.runDir).toBe(join(runsRoot, "normal-run"));
  });

  it("rejects the runs root parent and any ancestor", async () => {
    const { root, runsRoot } = await makeFixture();

    for (const path of [dirname(runsRoot), root, dirname(root)]) {
      await expect(
        validateRunIdentifier(path, {
          cwd: root,
          runsRoot,
          access: "mutate",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    }
  });

  it.each(["...", ". ", ".. ", ".. ."])(
    "rejects the dot/space alias %j of the runs root through the explicit path form",
    async (alias) => {
      const { root, runsRoot } = await makeFixture();

      await expect(
        validateRunIdentifier(join(runsRoot, alias), {
          cwd: root,
          runsRoot,
          access: "mutate",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    },
  );

  it("accepts a normal explicit run path and a path outside the runs root", async () => {
    const { root, runsRoot } = await makeFixture();
    const outside = join(root, "elsewhere", "run");

    const inside = await validateRunIdentifier(join(runsRoot, "normal-run"), {
      cwd: root,
      runsRoot,
      access: "mutate",
    });
    expect(inside.kind).toBe("path");
    expect(inside.runDir).toBe(join(runsRoot, "normal-run"));

    const external = await validateRunIdentifier(outside, {
      cwd: root,
      runsRoot,
      access: "mutate",
    });
    expect(external.runDir).toBe(outside);
  });

  it("allows reserved paths only through the explicit inspect access", async () => {
    const { root, runsRoot } = await makeFixture();
    const archivedRun = join(runsRoot, ".archive", "run", "steps");

    await expect(
      validateRunIdentifier(archivedRun, {
        cwd: root,
        runsRoot,
        access: "mutate",
      }),
    ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });

    const inspected = await validateRunIdentifier(archivedRun, {
      cwd: root,
      runsRoot,
      access: "inspect",
    });
    expect(inspected.runDir).toBe(archivedRun);

    // Inspection still never resolves the runs root or its parents as a run.
    for (const path of [runsRoot, dirname(runsRoot)]) {
      await expect(
        validateRunIdentifier(path, {
          cwd: root,
          runsRoot,
          access: "inspect",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    }
  });

  it("rejects a path passed where the caller requires a bare name", async () => {
    const { root, runsRoot } = await makeFixture();

    await expect(
      validateRunIdentifier(join(runsRoot, "run"), {
        cwd: root,
        runsRoot,
        access: "mutate",
        form: "name",
      }),
    ).rejects.toMatchObject({ failure: { code: "run_name_invalid" } });
  });

  it.skipIf(process.platform === "win32")(
    "uses realpath so a symlink under the runs root cannot escape it",
    async () => {
      const { root, runsRoot } = await makeFixture();
      const outside = join(root, "outside");
      await mkdir(outside, { recursive: true });
      await symlink(outside, join(runsRoot, "escaped"), "dir");

      await expect(
        validateRunIdentifier("escaped", {
          cwd: root,
          runsRoot,
          access: "mutate",
        }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    },
  );

  it("canonicalises an existing path with realpath and a missing path through its ancestor", async () => {
    const { root, runsRoot } = await makeFixture();
    await mkdir(join(runsRoot, "existing"));

    const existing = await validateRunIdentifier(join(runsRoot, "existing"), {
      cwd: root,
      runsRoot,
      access: "mutate",
    });
    expect(existing.canonicalization).toBe("realpath");

    const missing = await validateRunIdentifier(join(runsRoot, "missing", "nested"), {
      cwd: root,
      runsRoot,
      access: "mutate",
    });
    expect(missing.canonicalization).toBe("realpath-ancestor");
  });

  it("trims trailing dots and spaces without quadratic backtracking", () => {
    // CodeQL js/polynomial-redos: `/[. ]+$/u` backtracks quadratically on a long
    // run of dots/spaces that does not end the value, and the value is
    // caller-supplied. Linear scanning keeps this instant; measured ~0.05 ms
    // per 100k-character input on this tree. The 1 s bound is an unavoidable
    // CPU-time regression guard for a quadratic scan (which would take minutes
    // at this length), not a benchmark.
    const adversarial = `run${" ".repeat(100_000)}tail`;
    const startedAt = performance.now();
    expect(isReservedRunsRootEntry(adversarial)).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(1_000);

    // The end-anchored aliases must still be caught at the same length.
    expect(isReservedRunsRootEntry(`.archive${" ".repeat(100_000)}`)).toBe(true);
    expect(isReservedRunsRootEntry(`.staging${" .".repeat(50_000)}`)).toBe(true);
  });

  const POSIX = process.platform !== "win32";
  const CAN_CHMOD = POSIX && process.getuid?.() !== 0;

  it.skipIf(!POSIX)(
    "returns the canonical contained target only when requested and preserves lexical default",
    async () => {
      const { runsRoot } = await makeFixture();
      const runDir = join(runsRoot, "run");
      await mkdir(runDir, { recursive: true });
      await writeFile(join(runDir, "target.txt"), "contained", "utf8");
      await symlink("target.txt", join(runDir, "link.txt"));

      const lexical = join(runDir, "link.txt");
      expect(await resolveContainedRunArtifactPath(runDir, "link.txt")).toBe(lexical);

      const canonical = await resolveContainedRunArtifactPath(runDir, "link.txt", {
        canonical: true,
      });
      const canonicalTarget = await resolveContainedRunArtifactPath(runDir, "target.txt", {
        canonical: true,
      });
      expect(canonical).toBe(canonicalTarget);
      expect(canonical).not.toBe(lexical);
      expect(canonical.endsWith("target.txt")).toBe(true);
    },
  );

  it.skipIf(!POSIX)(
    "rejects an escaping artifact symlink in lexical and canonical modes",
    async () => {
      const { root, runsRoot } = await makeFixture();
      const runDir = join(runsRoot, "run");
      await mkdir(runDir, { recursive: true });
      const outside = join(root, "outside.txt");
      await writeFile(outside, "secret", "utf8");
      await symlink(outside, join(runDir, "escape.txt"));

      await expect(resolveContainedRunArtifactPath(runDir, "escape.txt")).rejects.toMatchObject({
        failure: { code: "run_name_reserved" },
      });
      await expect(
        resolveContainedRunArtifactPath(runDir, "escape.txt", { canonical: true }),
      ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
    },
  );

  it.skipIf(!POSIX)("rejects an in-root reserved-directory symlink for mutate access", async () => {
    const { root, runsRoot } = await makeFixture();
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await symlink(join(runsRoot, ".archive"), join(runsRoot, "alias"), "dir");

    await expect(
      validateRunIdentifier("alias", {
        cwd: root,
        runsRoot,
        access: "mutate",
      }),
    ).rejects.toMatchObject({ failure: { code: "run_name_reserved" } });
  });

  it.skipIf(!POSIX)("propagates ELOOP from helper canonicalization", async () => {
    const { runsRoot } = await makeFixture();
    const runDir = join(runsRoot, "run");
    await mkdir(runDir, { recursive: true });
    await symlink("loop.txt", join(runDir, "loop.txt"));

    await expect(resolveContainedRunArtifactPath(runDir, "loop.txt")).rejects.toMatchObject({
      code: "ELOOP",
    });
    await expect(
      resolveContainedRunArtifactPath(runDir, "loop.txt", { canonical: true }),
    ).rejects.toMatchObject({ code: "ELOOP" });
  });

  it.skipIf(!CAN_CHMOD)("propagates EACCES from helper canonicalization", async () => {
    const { runsRoot } = await makeFixture();
    const runDir = join(runsRoot, "run");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "target.txt"), "contained", "utf8");
    await chmod(runDir, 0o000);
    try {
      await expect(
        resolveContainedRunArtifactPath(runDir, "target.txt", { canonical: true }),
      ).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      await chmod(runDir, 0o755);
    }
  });
});
