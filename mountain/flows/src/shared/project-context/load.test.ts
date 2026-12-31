import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { loadOptionalProjectContext } from "./load.js";

const STEP_ID = "prepare-review";

const VALID_CONTRACT = {
  schemaVersion: 1,
  commands: {
    edit: "pnpm lint",
    focusedTests: "pnpm --filter pkg test:fast",
    fullGate: "pnpm verify",
    realSurface: "pnpm build",
    generatedSync: "pnpm generated:check",
  },
};

async function writeFileAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function writeAcceptedMountain(
  root: string,
  options: { readonly readme?: string; readonly decisions?: number } = {},
): Promise<void> {
  await writeFileAt(root, ".mountain/README.md", options.readme ?? "# Project architecture\n");
  await writeFileAt(root, ".mountain/charter.md", "# Charter\n\nDurable boundaries.\n");
  await writeFileAt(root, ".mountain/open-questions.md", "# Open questions\n\nNone.\n");
  const count = options.decisions ?? 1;
  for (let index = 1; index <= count; index += 1) {
    const id = String(index).padStart(3, "0");
    await writeFileAt(
      root,
      `.mountain/decisions/ARCH-${id}.md`,
      `# ARCH-${id}\n\nDecision ${index}.\n`,
    );
  }
}

describe("loadOptionalProjectContext", () => {
  it("returns absent for a project with no .mountain directory and does not throw", async () => {
    const root = tmpProject("trailstep-optional-context-absent-");

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.architecture).toEqual({ availability: "absent" });
    expect(context.verification.availability).toBe("absent");
    expect(context.verification.contract?.source).toBe("none");
    expect(context.verification.section).toContain("No verification commands are available");
  });

  it("renders the bounded published architecture set and verification contract when present", async () => {
    const root = tmpProject("trailstep-optional-context-present-");
    await writeAcceptedMountain(root);
    await writeFileAt(root, ".mountain/verification.json", JSON.stringify(VALID_CONTRACT));

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.architecture.availability).toBe("present");
    expect(context.architecture.section).toContain("## Project architecture context");
    expect(context.architecture.section).toContain("Durable boundaries.");
    expect(context.architecture.section).toContain(".mountain/decisions/ARCH-001.md");
    expect(context.architecture.notes).toBeUndefined();
    expect(context.verification.availability).toBe("present");
    expect(context.verification.contract?.source).toBe("file");
    expect(context.verification.section).toContain("- edit: `pnpm lint`");
  });

  it("degrades with bounded notes when the published architecture set is incomplete", async () => {
    const root = tmpProject("trailstep-optional-context-incomplete-");
    await writeFileAt(root, ".mountain/README.md", "# Project architecture\n");

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.architecture.availability).toBe("degraded");
    expect(context.architecture.section).toContain("# Project architecture");
    expect(context.architecture.notes).toEqual(
      expect.arrayContaining([
        expect.stringContaining(".mountain/charter.md is missing"),
        expect.stringContaining(".mountain/decisions/ is missing"),
      ]),
    );
  });

  it("bounds decision count and document size with truthful notes", async () => {
    const root = tmpProject("trailstep-optional-context-bounded-");
    await writeAcceptedMountain(root, { decisions: 25 });
    await writeFileAt(root, ".mountain/charter.md", `x${"y".repeat(20_000)}`);

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.architecture.availability).toBe("present");
    expect(context.architecture.notes).toEqual(
      expect.arrayContaining([
        expect.stringContaining("first 20 of 25 decision documents"),
        expect.stringContaining(".mountain/charter.md was truncated"),
      ]),
    );
    expect(context.architecture.section?.length).toBeLessThanOrEqual(40_000);
    expect(context.architecture.section).not.toContain("ARCH-021");
  });

  it("degrades malformed verification JSON without throwing", async () => {
    const root = tmpProject("trailstep-optional-context-malformed-json-");
    await writeAcceptedMountain(root);
    await writeFileAt(root, ".mountain/verification.json", "{ not json");

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.verification.availability).toBe("degraded");
    expect(context.verification.contract).toBeUndefined();
    expect(context.verification.notes?.[0]).toContain("verification_contract_invalid");
    expect(context.verification.notes?.[0]).toContain("not valid JSON");
    expect(context.verification.section).toContain("Source: degraded");
    expect(context.verification.section).toContain("verification_contract_invalid");
  });

  it("degrades an unsupported verification schemaVersion without throwing", async () => {
    const root = tmpProject("trailstep-optional-context-unsupported-version-");
    await writeAcceptedMountain(root);
    await writeFileAt(
      root,
      ".mountain/verification.json",
      JSON.stringify({ ...VALID_CONTRACT, schemaVersion: 2 }),
    );

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.verification.availability).toBe("degraded");
    expect(context.verification.notes?.[0]).toContain("verification_contract_unsupported_version");
    expect(context.verification.section).toContain("verification_contract_unsupported_version");
  });

  it("degrades invalid verification fields without throwing", async () => {
    const root = tmpProject("trailstep-optional-context-invalid-fields-");
    await writeAcceptedMountain(root);
    await writeFileAt(
      root,
      ".mountain/verification.json",
      JSON.stringify({ ...VALID_CONTRACT, extra: true }),
    );

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.verification.availability).toBe("degraded");
    expect(context.verification.contract).toBeUndefined();
    expect(context.verification.notes?.[0]).toContain("verification_contract_invalid");
    expect(context.verification.section).toContain("Source: degraded");
  });

  it("uses the generic package.json script fallback when .mountain/ is absent", async () => {
    const root = tmpProject("trailstep-optional-context-fallback-");
    await writeFileAt(
      root,
      "package.json",
      JSON.stringify({
        scripts: { lint: "eslint .", "test:fast": "vitest run", verify: "npm run lint" },
      }),
    );

    const context = await loadOptionalProjectContext({ projectDirectory: root, stepId: STEP_ID });

    expect(context.architecture.availability).toBe("absent");
    expect(context.verification.availability).toBe("present");
    expect(context.verification.contract?.source).toBe("package_json_fallback");
    expect(context.verification.section).toContain("- edit: `pnpm run lint`");
  });

  it("treats a missing project directory as absent context without throwing", async () => {
    const context = await loadOptionalProjectContext({
      projectDirectory: undefined,
      stepId: STEP_ID,
    });

    expect(context.architecture.availability).toBe("absent");
    expect(context.verification.availability).toBe("absent");
  });
});
